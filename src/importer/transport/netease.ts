/**
 * A Transport for a NetEase rental server.
 *
 * Everything here differs from the vanilla path in `bedrock.ts`, and each difference is
 * something that silently breaks a session if missed:
 *
 *   - RakNet handshake protocol byte is 8 (official servers: 11)
 *   - batches are one continuous deflate stream with no algorithm byte (`netease/batch.ts`)
 *   - protocol version 898
 *   - commands go out as AI commands on PyRpc (packet 200), never `CommandRequest`
 *   - after StartGame a 7-message burst is mandatory, and `S2CHeartBeat` must be answered
 *
 * Facts: `docs/导入器-网易事实.md`.
 */
import { Reader, Writer } from '../net/bytes.ts';
import { deriveSessionKey, SessionCipher, type KeyPair } from '../net/crypto.ts';
import { LoginClient, LoginError, PacketId, type LoginLayout } from '../net/login.ts';
import { RaknetSession } from '../net/session.ts';
import type { Link, RawChannel } from '../net/link.ts';
import { NeteaseBatcher } from '../netease/batch.ts';
import { linkLogin } from '../naccount/link.ts';
import { transferCheckNum } from '../naccount/api.ts';
import { decodePyRpc, encodePyRpc } from '../netease/frame.ts';
import { readJwt } from '../net/crypto.ts';
import { buildBlockEntityData, buildClickBlock, buildCommandBlockUpdate, buildSignNbt, parseBlockActorData, parseUpdateBlock } from '../netease/block-entity.ts';
import { encodeAiCommand, newUuid } from '../netease/commands.ts';
import { Challenge, checkNumReply, handleChallenge } from '../netease/challenge.ts';
import { joinSequence } from '../netease/join.ts';
import type { AuthProvider, Identity } from '../auth/types.ts';
import type { SendOutcome, SendResult, Transport, TransportStats } from '../transport.ts';
import { CommandPacer } from '../runner.ts';

export const NETEASE_PROTOCOL_VERSION = 898;
export const RAKNET_PROTOCOL_RENTAL = 8;

export interface NeteaseTransportOptions {
  address: string;
  auth: AuthProvider;
  /** Overrides the chain's protocol version; 898 is what `c1.25.0` speaks. */
  protocolVersion?: number;
  checksum?: boolean;
  layout?: LoginLayout;
  /** Commands per second; the flood detector counts commands (2400 measured). */
  commandRatePerSecond?: number;
  connectTimeoutMs?: number;
  /** Numeric NetEase uid for the join burst; read from the chain when omitted. */
  uid?: string;
  /** 租赁服号（4-8 位）：连服之后补发 link GameStart 要用。 */
  serverCode?: string;
  /** 内部 server_id：同上。 */
  serverIdForLink?: string;
  /** user-token：同上。 */
  linkToken?: string;
  /** Answers GetMCPCheckNum; without it the reply is skipped and the server may drop us later. */
  checkNum?: () => Promise<string>;
  /** Trace hook, same shape as the Bedrock transport. */
  trace?: (dir: 'in' | 'out', bytes: Uint8Array, note: string) => void;
  /** Called for every inbound PyRpc value, for debugging the join burst. */
  onPyRpc?: (value: unknown, op: number) => void;
  /** Sends Login without RequestNetworkSettings (experiment switch). */
  skipNetworkSettings?: boolean;
  /** Compresses from the first Bedrock packet instead of waiting for NetworkSettings. */
  compressFromStart?: boolean;
  /** Signing/ECDH key when the identity comes from a session file (the key the chain ends with). */
  key?: KeyPair;
  /** Gets the exact Login packet bytes we send (for diffing against a real client). */
  onLoginPacket?: (packet: Uint8Array) => void;
  /** Test seam: supplies the payload channel instead of opening a RakNet session. */
  connectRaw?: () => Promise<RawChannel>;
}

/**
 * NetEase link: continuous-deflate batches plus the session cipher, with an async send queue
 * because compressing one batch is a Promise.
 */

/** Bedrock 包 id 一律 varint：200 → `c8 01`，175(0xaf) → `af 01`。写单字节会让服务端读到错位的包。 */
function packetWithId(id: number): number[] {
  const out: number[] = [];
  let v = id;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}


/** varint 包 id 的长度：0x80 起就是两字节（200 → 2）。 */
function idLength(packet: Uint8Array): number {
  return packet.length && packet[0] & 0x80 ? 2 : 1;
}

export class NeteaseLink implements Link {
  /** Switches the framing to continuous deflate once the server announced it. */
  setCompression(mode: 'none' | 'deflate') {
    this.mode = mode;
    this.batcher.setMode(mode);
  }

  private readonly raw: RawChannel;
  private readonly batcher: NeteaseBatcher;
  private readonly checksum: boolean;
  private cipher: SessionCipher | null = null;
  /** 解密失步后置位：CTR 一旦错位就救不回来，上层应立即停止发命令。 */
  private dead = false;
  onDead?: () => void;
  private readonly listeners: ((packets: Uint8Array[]) => void)[] = [];
  // The cipher is captured per item: the Login packet goes out in the clear even though the
  // session cipher is enabled a moment later (compression makes sending asynchronous).
  private sendQueue: { packets: Uint8Array[]; cipher: SessionCipher | null; mode: 'none' | 'deflate' }[] = [];
  private mode: 'none' | 'deflate' = 'none';
  private sending = false;
  private receiveChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(raw: RawChannel, o: { checksum?: boolean; batcher?: NeteaseBatcher } = {}) {
    this.raw = raw;
    this.batcher = o.batcher ?? new NeteaseBatcher();
    // 实测（抓包）：网易租赁服**不追加**尾部 32 字节 SHA-256 校验和——可用客户端加密后的
    // 握手包 body 只有 21 字节，装不下 32 字节的校验和。带上校验和时，服务端会把它连同
    // 密文一起当压缩数据解，解不开就静默丢弃（现象：登录后一直等不到 StartGame）。
    this.checksum = o.checksum ?? process.env.NC_CHECKSUM === '1';
    raw.onPayload((payload) => {
      this.receiveChain = this.receiveChain.then(() => this.receive(payload)).catch((err) => {
        if (process.env.NC_DEBUG) process.stderr.write(`[netease] receive failed: ${(err as Error).message}\n`);
      });
    });
  }

  send(...packets: Uint8Array[]) {
    // Cipher and compression mode are captured per item: both change midway through the login.
    // Experiment: the ClientToServerHandshake may have to leave uncompressed.
    const handshake = packets.length === 1 && packets[0][0] === 0x04 && process.env.NC_HANDSHAKE_UNCOMPRESSED === '1';
    this.sendQueue.push({ packets, cipher: this.cipher, mode: handshake ? 'none' : this.mode });
    void this.pump();
  }

  onPackets(cb: (packets: Uint8Array[]) => void) {
    this.listeners.push(cb);
  }

  close() {
    this.closed = true;
    this.batcher.close();
    this.raw.close();
  }

  enableEncryption(cipher: SessionCipher) {
    this.cipher = cipher;
  }

  get encrypted() {
    return this.cipher !== null;
  }

  /** Resolves when the queue is empty; tests and `close` use it. */
  async flush() {
    while (this.sending || this.sendQueue.length) await new Promise<void>((r) => setTimeout(r, 1));
  }

  private async pump() {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.sendQueue.length) {
        const item = this.sendQueue.shift()!;
        this.batcher.setMode(item.mode);
        const encoded = await this.batcher.encode(item.packets);
        if (process.env.NC_OUT_DEBUG) {
          const ids = item.packets.map((p) => '0x' + p[0].toString(16)).join(',');
          // 打印加密前的明文批次，确认每个包是否单独成批、字节是否与可用实现一致
          process.stderr.write(`  [out] 包[${ids}] 明文 ${encoded.length}B ${Buffer.from(encoded).toString('hex').slice(0, 60)}\n`);
        }
        this.raw.send(item.cipher ? item.cipher.encrypt(encoded, this.checksum) : encoded);
      }
    } catch (err) {
      if (process.env.NC_DEBUG) process.stderr.write(`[netease] send failed: ${(err as Error).message}\n`);
    } finally {
      this.sending = false;
    }
  }

  private async receive(payload: Uint8Array) {
    if (this.closed) return;
    let plain = payload;
    if (this.cipher && payload.length < 10) {
      // 加密批次最短 10 字节（0xFE + ≥1 字节载荷 + 8 字节校验）。实测服务端会夹带 1 字节的
      // 噪声批次（raw=15），拿它去解密会把 CTR 密钥流吃掉一格，之后整条流全错位、连接判死。
      if (process.env.NC_CRYPTO_DEBUG) {
        process.stderr.write(`  [crypto] 跳过 ${payload.length}B 非密文：${Buffer.from(payload).toString('hex')}\n`);
      }
      return;
    }
    if (this.cipher) {
      try {
        plain = this.cipher.decrypt(payload, this.checksum);
      } catch (err) {
        // 解密流一旦失步（CTR 是连续密钥流），后面每个批次都会失败。以前这里只是抛出，
        // 于是：日志刷屏（一次跑出 1.3 万行）+ 每条命令还要傻等 4 秒回执 → 看起来"跑了十分钟"。
        // 现在直接把会话判死，后续命令立刻返回 disconnected，不再空转。
        if (!this.dead) {
          this.dead = true;
          process.stderr.write(`[netease] 解密失步，会话判死：${(err as Error).message}\n`);
          this.onDead?.();
          try {
            this.close();
          } catch {
            /* ignore */
          }
        }
        return;
      }
    }
    const packets = await this.batcher.decode(new Uint8Array(plain));
    if (process.env.NC_BATCH_DUMP) {
      const fs = await import('node:fs');
      const dir = process.env.NC_BATCH_DUMP;
      fs.mkdirSync(dir, { recursive: true });
      const n = fs.readdirSync(dir).length;
      fs.writeFileSync(`${dir}/batch-${String(n).padStart(3, '0')}.hex`, Buffer.from(plain).toString('hex'));
    }
    if (process.env.NC_CRYPTO_DEBUG) {
      const head = Buffer.from(plain).subarray(0, 16).toString('hex');
      const ids = packets.map((p) => `0x${p[0].toString(16)}`).join(',');
      process.stderr.write(`  [crypto] 入站批 ${payload.length}B → 解出 ${packets.length} 包 [${ids}] 头 ${head}\n`);
    }
    for (const cb of this.listeners) cb(packets);
  }
}

export class NeteaseTransport implements Transport {
  readonly kind = 'netease';
  readonly stats: TransportStats = { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 };
  private readonly o: NeteaseTransportOptions;
  private session: RaknetSession | null = null;
  private link: NeteaseLink | null = null;
  private identity: Identity | null = null;
  private pacer: CommandPacer;
  private entityUniqueId = '0';
  private joined = false;

  constructor(o: NeteaseTransportOptions) {
    this.o = o;
    this.pacer = new CommandPacer(o.commandRatePerSecond ?? 2400);
  }

  async connect(): Promise<{ identity: Identity; encrypted: boolean; entityUniqueId: string }> {
    const identity = await this.o.auth.login();
    this.identity = identity;
    // 顺序照 nc 的实测（docs/导入器-网易-gdb发射明文.md §13）：**先 GameStart 拿到回执，再建 RakNet 会话**。
    // 之前是"会话先建、GameStart 后做"，结果 RequestNetworkSettings 只换到 ACK、换不到 NetworkSettings。
    // GameStart 回执即完成（link.ts 已改），这里 await 不会拖住 RakNet。
    if (this.o.serverCode && this.o.serverIdForLink && (this.o.uid ?? uidFromChain(this.identity!))) {
      const gameStart = linkLogin({
        uid: (this.o.uid ?? uidFromChain(this.identity!))!,
        token: this.o.linkToken ?? '',
        serverCode: this.o.serverCode,
        serverId: this.o.serverIdForLink,
        waitAck: true,
        hold: false,
      });
      const capped = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), Number(process.env.NC_GAMESTART_MS ?? 12000)));
      const outcome = await Promise.race([gameStart.then(() => 'ok' as const).catch((e: Error) => e), capped]);
      if (process.env.NC_DEBUG) process.stderr.write(`[netease] GameStart ${typeof outcome === 'string' ? outcome : 'ok'}\n`);
    }
    let raw: RawChannel;
    if (this.o.connectRaw) {
      raw = await this.o.connectRaw();
    } else {
      // UDP 握手偶发无响应（服务端会丢我们的 Request1），可用客户端也是"最多 4 次、间隔十几秒"。
      // 这里照做：每次重开一个 session，失败就退避重试，别让一次丢包把整轮实验废掉。
      const tries = Number(process.env.NC_CONNECT_TRIES ?? 4);
      const gapMs = Number(process.env.NC_CONNECT_GAP_MS ?? 3000);
      let lastError: Error | null = null;
      let session: RaknetSession | null = null;
      for (let attempt = 1; attempt <= tries; attempt += 1) {
        const s = new RaknetSession({
          address: this.o.address,
          protocol: RAKNET_PROTOCOL_RENTAL,
          onPayload: () => {},
          onDatagram: this.o.trace ? (dir, bytes) => this.o.trace!(dir, bytes, 'raknet') : undefined,
        });
        try {
          await s.connect(this.o.connectTimeoutMs ?? 9000);
          session = s;
          break;
        } catch (err) {
          lastError = err as Error;
          s.close();
          if (process.env.NC_DEBUG) process.stderr.write(`[netease] 握手第 ${attempt}/${tries} 次失败：${lastError.message}\n`);
          if (attempt < tries) await new Promise((r) => setTimeout(r, gapMs));
        }
      }
      if (!session) throw lastError ?? new Error('raknet handshake failed');
      this.session = session;
      raw = {
        send: (payload) => session.send(payload),
        onPayload: (cb) => {
          session.onPayload = cb;
        },
        close: () => session.close(),
      };
    }
    // NetEase 不发尾部校验和（见构造函数里的说明）。
    const link = new NeteaseLink(raw, { checksum: this.o.checksum ?? process.env.NC_CHECKSUM === '1' });
    link.onDead = () => {
      this.joined = false;
    };
    if (this.o.compressFromStart) link.setCompression('deflate');
    this.link = link;
    const key = keyFor(this.o.auth, this.o.key);
    const login = new LoginClient({
      protocolVersion: this.o.protocolVersion ?? NETEASE_PROTOCOL_VERSION,
      identity: { chain: identity.chain, clientData: identity.clientData, displayName: identity.displayName, uuid: identity.uuid },
      key,
      link,
      layout: this.o.layout ?? 'modern',
      skipNetworkSettings: this.o.skipNetworkSettings ?? false,
      timeoutMs: 20000,
      onLoginPacket: this.o.onLoginPacket,
      onCompression: (algorithm) => {
        if (process.env.NC_DEBUG) process.stderr.write(`[netease] network settings: compression ${algorithm}\n`);
        // gophertunnel: 0 flate, 1 snappy, 2 NetEase zlib (continuous deflate), 0xffff none.
        link.setCompression(algorithm === 0xffff ? 'none' : 'deflate');
      },
      onPacket: this.o.trace ? (dir, id, packet) => this.o.trace!(dir, packet, `packet 0x${id.toString(16)}`) : undefined,
    });
    // 自检：clientData 必须是链尾那把公钥签的，否则服务端会静默不理（不报错、不断开）。
    if (process.env.NC_VERIFY_IDENTITY !== '0') {
      const msg = verifyIdentityKey(this.identity!);
      process.stderr.write(`  身份自检：${msg}\n`);
    }
    const result = await login.run();
    // login 在 StartGame 处就返回了，**同一批里 StartGame 之后的包**都在 result.leftover：
    // 其中就有服务端下发的 PyRpc PermissionStateInit（权限表）。丢掉它命令通道永远不开，
    // 之后发的命令会被无视，二十几秒后 Disconnect(180)。
    this.pendingInbound = [...((result as { early?: Uint8Array[] }).early ?? []), ...((result.leftover as Uint8Array[]) ?? [])];
    this.entityUniqueId = readEntityUniqueId(result.startGame) ?? '0';
    this.runtimeEntityId = readRuntimeEntityId(result.startGame) ?? null;
    await this.join();
    return { identity, encrypted: result.encrypted, entityUniqueId: this.entityUniqueId };
  }

  /** 进世界后的初始化，顺序照可用实现：区块半径 → 等出生 → 本地玩家初始化 → 网易序列。 */
  private async initWorld() {
    const link = this.link!;
    let spawned: (() => void) | null = null;
    const spawnedPromise = new Promise<void>((resolve) => {
      spawned = () => {
        if (process.env.NC_DEBUG) process.stderr.write('[netease] 收到 PlayStatus(PlayerSpawn)\n');
        resolve();
      };
      setTimeout(() => {
        if (process.env.NC_DEBUG) process.stderr.write('[netease] 等 PlayerSpawn 超时\n');
        resolve();
      }, Number(process.env.NC_SPAWN_TIMEOUT_MS ?? 8000));
    });
    const prev = this.onPackets.bind(this);
    this.onPackets = (packets: Uint8Array[]) => {
      for (const p of packets) {
        if (p[0] !== 0x02) continue;
        const r = new Reader(p);
        r.u8();
        const status = r.i32be();
        if (status === 3) spawned?.();   // PlayStatus.PlayerSpawn
      }
      prev(packets);
    };

    // 网易服务端实测**不发** PlayStatus(PlayerSpawn)（我们等满 8 秒超时，期间会话被服务端判超时，
    // 随后 Disconnect(180)）。所以只给 1 秒宽限，等不到就立刻继续，别再拖。
    await Promise.race([spawnedPromise, new Promise((r) => setTimeout(r, Number(process.env.NC_SPAWN_GRACE_MS ?? 1000)))]);
    const runtimeId = Number(this.runtimeEntityId ?? this.entityUniqueId);
    if (Number.isFinite(runtimeId)) {
      const w = new Writer();
      w.u8(0x71).varint(runtimeId);   // SetLocalPlayerAsInitialized
      link.send(w.end());
    }
    await link.flush();
  }

  /** The burst the rental server requires right after StartGame. */
  private async join() {
    const link = this.link!;
    link.onPackets((packets) => this.onPackets(packets));
    if (this.pendingInbound.length) {
      const early = this.pendingInbound;
      this.pendingInbound = [];
      if (process.env.NC_DEBUG) {
        process.stderr.write(`[netease] 补处理 StartGame 之后的 ${early.length} 个包：${early.map((p) => '0x' + p[0].toString(16)).join(',')}\n`);
      }
      this.onPackets(early);
    }
    await this.initWorld();
    const messages = joinSequence({
      uid: this.o.uid ?? uidFromChain(this.identity!),
      entityUniqueId: this.entityUniqueId,
      uiVariant: 1,
    });
    // 参考实现（ai_fill_bot.py:6252-6272）的时序：进服先发基础几条，**等约 5 秒**再把
    // "模组初始化四连"（ClientLoadAddonsFinishedFromGac / GetLoadedInstances /
    // arenaGamePlayerFinishLoad / PlayerUiInit）以 300ms 间隔发出去 ——
    // 服务端要玩家"完成加载"之后才处理命令方块编辑，也才可能下发 MCP 挑战。
    const modInit = new Set(['ClientLoadAddonsFinishedFromGac', 'GetLoadedInstances', 'arenaGamePlayerFinishLoad', 'PlayerUiInit']);
    const gapMs = Number(process.env.NC_JOIN_GAP_MS ?? 300);
    let modSettled = process.env.NC_MOD_SETTLE_MS === '0';
    for (const m of messages) {
      const isMod = modInit.has(m.name);
      if (isMod && !modSettled) {
        const settle = Number(process.env.NC_MOD_SETTLE_MS ?? 5000);
        if (settle > 0) await new Promise((r) => setTimeout(r, settle));
        modSettled = true;
      } else if (isMod && gapMs > 0) {
        await new Promise((r) => setTimeout(r, gapMs));
      }
      // `joinSequence` yields bare PyRpc frames; on the wire they are Bedrock packet 200.
      if (m.json) link.send(m.json);
      else if (m.pyRpc) link.send(new Uint8Array([...packetWithId(200), ...m.pyRpc]));
    }
    // RequestChunkRadius(32,16) —— 参数和位置都照 nc 的抓包：在 PlayerUiInit 之后、同一批里。
    link.send(new Uint8Array([0x45, 0x20, 0x10]));
    await link.flush();
    // 保活放在 join 串之后立刻开始：等 ready 的那十几秒里一包不发，服务端会判失联（reason=96）。
    this.startAuthTicker();
    // 等"命令通道就绪"：服务端发来第一条 PyRpc（权限表）之前发命令会被忽略，
    // 可用客户端也是等到这一步才执行初始化命令。
    await new Promise<void>((resolve) => {
      this.ready = resolve;
      setTimeout(resolve, Number(process.env.NC_READY_TIMEOUT_MS ?? 12000));
    });
    this.joined = true;
    this.startAuthTicker();
  }

  /**
   * PlayerAuthInput(0xaf) 保活。可用客户端进服后按 20Hz 连发这个包，我们的客户端以前一个都不发，
   * 于是服务端几秒后就当我们掉线（命令自然也不落地），而且玩家列表里看不到机器人。
   * 载荷是固定模板，只有 byte[1]（0/1 交替）和 byte[3]（计数器）在变 —— 直接从 nc 的抓包里取。
   */
  private startAuthTicker() {
    // 默认不发：我们自己的运行里发这个模板包时被服务端断开（Disconnect(180)），不发才能保持连接。
    // 要复现实验时用 NC_AUTH_TICK_MS=200 显式打开。
    const tickMs = Number(process.env.NC_AUTH_TICK_MS ?? 0);
    if (!tickMs || tickMs <= 0) return;
    if (this.authTimer) return;
    const template = Buffer.from(
      '000100071800000000fc0000fd0000fe0000ff0000000000010000020000030000040000050000060000070000' +
        '0800000900000a00000b00000c00000d00000e00000f00001000001100001200001300',
      'hex',
    );
    let tick = 0;
    this.authTimer = setInterval(() => {
      // 0xaf 是**加在** 80 字节模板前面的包 id，不是覆写模板首字节
      // （之前覆写导致模板被截断一位、byte[1] 也被改坏，服务端直接 Disconnect(96)）。
      const body = Buffer.concat([Buffer.from(packetWithId(0xaf)), Buffer.from(template)]);
      body[3] = tick & 0x01;   // 模板 byte[1]
      body[5] = tick & 0xff;   // 模板 byte[3]：计数器
      try {
        this.link?.send(new Uint8Array(body));
      } catch {
        /* 连接已关，下一次 close 会清掉定时器 */
      }
      tick += 1;
    }, tickMs);
  }

  /** 命令 uuid → 回执回调；服务端的 PyRpc 回包里带 {uuid, executeResult}。 */
  private readonly pendingCommands = new Map<string, (ok: boolean, detail?: string) => void>();
  private runtimeEntityId: string | null = null;
  /** MCP 挑战是否已应答。 */
  private mcpPassed = false;
  /** StartGame 之后的同一批包（含权限表），进 join 时先喂给 onPackets。 */
  private pendingInbound: Uint8Array[] = [];
  private authTimer: ReturnType<typeof setInterval> | null = null;

  /** 服务端第一次主动下发 PyRpc（权限表/事件）后，命令通道才算就绪。 */
  private ready: (() => void) | null = null;

  private onPackets(packets: Uint8Array[]) {
    for (const packet of packets) {
      const id = packet[0];
      if (id === 0x05) {
        const r = new Reader(packet);
        r.u8();
        let reason = -1;
        try {
          reason = r.varint();
        } catch {
          /* 载荷不完整 */
        }
        process.stderr.write(`[netease] 服务端断开我们：reason=${reason}\n`);
        this.joined = false;
        if (this.authTimer) {
          clearInterval(this.authTimer);
          this.authTimer = null;
        }
        continue;
      }
      if (id === 0x32) {
        // S2CHeartBeat(0x32) → C2SHeartBeat(0x33)：照抄载荷、只改包 id。
        // 进服后不回这个就是 Disconnect(reason=180)（登录阶段是在 login.ts 里处理的，
        // 进服之后过去没人管）。
        const echo = new Uint8Array(packet);
        echo[0] = 0x33;
        try {
          this.link?.send(echo);
          if (process.env.NC_DEBUG) process.stderr.write(`[netease] 回心跳 ${Buffer.from(packet).toString('hex')}\n`);
        } catch {
          /* 连接已关 */
        }
        continue;
      }
      if (id === 21) {
        const u = parseUpdateBlock(packet);
        if (u) {
          this.blockRids.set(u.position.join(','), u.runtimeId);
          if (process.env.NC_DEBUG && process.env.NC_SHOW_UPDATE) {
            process.stderr.write(`[update] ${u.position.join(',')} rid=${u.runtimeId}\n`);
          }
        }
        continue;
      }
      if (id === 56) {
        try {
          const be = parseBlockActorData(packet);
          this.blockEntities.set(be.position.join(','), be.value);
          if (process.env.NC_DEBUG) process.stderr.write(`[be] 收到方块实体 ${be.position.join(',')}\n`);
        } catch {
          /* 解析失败就忽略 */
        }
        continue;
      }
      if (id !== 200) continue;
      let frame;
      try {
        // 包 id 是 varint：200 在线上是两字节 `c8 01`，载荷从第 2 字节开始。
        // 之前固定 subarray(1)，把第二字节当成了载荷首字节，msgpack 直接解错。
        frame = decodePyRpc(packet.subarray(idLength(packet)));
      } catch {
        continue;
      }
      this.resolveCommandReceipt(frame.value);
      const permission = readPermissionState(frame.value);
      if (permission) this.permission = permission;
      this.o.onPyRpc?.(frame.value, frame.op);
      this.ready?.();
      const action = handleChallenge(frame.value);
      if (action.kind === 'reply') this.link?.send(new Uint8Array([...packetWithId(200), ...encodeReply(action.value)]));
      if (action.kind === 'check-num') {
        // 先把挑战内容记下来（研究"能不能本地算"需要它），再决定要不要应答。
        process.stderr.write(
          `[mcp] GetMCPCheckNum first=${action.first.slice(0, 64)}… second=${String(action.second).slice(0, 64)}…\n`,
        );
        void this.answerCheckNum(action.first, action.second);
      }
    }
  }

  /**
   * 命令回执：服务端把结果放在一个带 `uuid` 和 `executeResult` 的 map 里，嵌在回包的数组中
   * （位置随消息种类不同，所以不按固定下标取）。这里递归找带 uuid 的 map，把 executeResult
   * 交回给等待这条命令的 sendBatch；没有等待者的 uuid 直接忽略。
   */
  private resolveCommandReceipt(value: unknown) {
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (!node || typeof node !== 'object') return;
      const entries = Object.entries(node as Record<string, unknown>);
      let uuid: string | undefined;
      let result: unknown;
      for (const [k, v] of entries) {
        const key = k.toString();
        if (key === 'uuid') uuid = typeof v === 'string' ? v : Buffer.from(v as Uint8Array).toString('utf8');
        if (key === 'executeResult') result = v;
      }
      if (uuid && this.pendingCommands.has(uuid)) {
        const done = this.pendingCommands.get(uuid)!;
        this.pendingCommands.delete(uuid);
        done(result === true);
        return;
      }
      entries.forEach(([, v]) => walk(v));
    };
    walk(value);
  }


  /** 问验证服务器要 MCP 答案并回 SetMCPCheckNum；拿不到就记日志（服务端会重发）。 */
  private async answerCheckNum(first: string, second: string) {
    const uid = this.o.uid ?? uidFromChain(this.identity!);
    const token = this.o.linkToken ?? '';
    if (!uid || !token) {
      if (process.env.NC_DEBUG) process.stderr.write('[mcp] 没有 uid/token，无法应答 GetMCPCheckNum\n');
      return;
    }
    try {
      const list = await transferCheckNum(first, second, String(uid), token);
      if (!list) {
        if (process.env.NC_DEBUG) process.stderr.write('[mcp] transfer_check_num 没给出答案\n');
        return;
      }
      this.link?.send(new Uint8Array([...packetWithId(200), ...encodePyRpc([Challenge.setCheckNum, list, null])]));
      this.mcpPassed = true;
      if (process.env.NC_DEBUG) process.stderr.write(`[mcp] 已应答 SetMCPCheckNum（${list.length} 项）\n`);
    } catch (err) {
      if (process.env.NC_DEBUG) process.stderr.write(`[mcp] 应答失败：${(err as Error).message}\n`);
    }
  }


  /** 等到某个坐标的 UpdateBlock（拿 runtime id），超时返回 null。 */
  private async waitBlockRid(pos: [number, number, number], timeoutMs = 3000): Promise<number | null> {
    const key = pos.join(',');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const rid = this.blockRids.get(key);
      if (rid !== undefined) return rid;
      await new Promise((r) => setTimeout(r, 60));
    }
    return this.blockRids.get(key) ?? null;
  }

  /** 写告示牌：ClickBlock 打开编辑态，再用 BlockEntityData(56) 覆盖 NBT。 */
  async writeSign(pos: [number, number, number], front: string, back = ''): Promise<{ ok: boolean; detail: string }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    const rid = await this.waitBlockRid(pos);
    if (rid === null) return { ok: false, detail: 'no UpdateBlock for that position' };
    // 参考实现里 ClickBlock 的 BlockFace 传 0（我们用默认 1，服务端直接无视）。
    const face = Number(process.env.NC_SIGN_FACE ?? 0);
    this.link.send(buildClickBlock(pos, rid, [pos[0] + 0.5, pos[1] + 1.5, pos[2] + 0.5], face));
    await this.link.flush();
    await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_CLICK_MS ?? 500)));
    // 发两次（间隔 800ms）：56 是静默失败的常客，第二次常能补上
    for (let i = 0; i < Number(process.env.NC_SIGN_SEND ?? 2); i += 1) {
      this.link.send(buildBlockEntityData(pos, buildSignNbt(pos, front, back)));
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
    }
    return { ok: true, detail: `rid=${rid} face=${face}` };
  }

  /** 进服时拿到的权限表；没收到就返回 null（调用方应回落到探测命令）。 */
  permissions(): PermissionState | null {
    return this.permission;
  }

  async probe() {
    return { ok: this.joined && this.link !== null, detail: this.joined ? `netease ${this.entityUniqueId}` : 'not joined' };
  }

  /** 直接发一个 Bedrock 包（78/56 这类没有命令封装的东西用）。 */
  sendRawPacket(packet: Uint8Array): void {
    if (!this.link) {
      process.stderr.write('[raw] link 还没建立，包被丢弃\n');
      return;
    }
    process.stderr.write(`[raw] → id=${packet[0]} 长度=${packet.length}B\n`);
    this.link.send(packet);
  }

  /** 收到的方块实体 NBT（BlockEntityData 56），用于"写进去没有"的回读校验。 */
  private readonly blockEntities = new Map<string, unknown>();
  /** UpdateBlock 学到的 block runtime id，ClickBlock 需要它。 */
  private readonly blockRids = new Map<string, number>();
  /**
   * 服务端在 StartGame 之后推的 `PermissionStateInit`：本玩家在这个服里能干什么。
   * 机器人刚进服通常是普通玩家（build=false），此时 fill/setblock 全会被拒。
   */
  private permission: PermissionState | null = null;
  blockEntityAt(pos: [number, number, number]): unknown {
    return this.blockEntities.get(pos.join(','));
  }

  async send(command: string): Promise<SendResult> {
    return (await this.sendBatch([command]))[0];
  }

  async sendBatch(commands: string[]): Promise<SendResult[]> {
    const started: number[] = [];
    const waits: Promise<SendResult>[] = [];
    const timeoutMs = Number(process.env.NC_CMD_TIMEOUT_MS ?? 4000);
    const gap = Number(process.env.NC_CMD_GAP_MS ?? 0);
    // **先按节奏把命令全发出去，再异步收全部回执**。
    // 之前是"发一条、等一条回执"，实测每条要 9 秒左右（48×48 的 26 条跑了 248 秒）；
    // 命令之间没有依赖，串行等待纯属浪费——服务的执行是并行的，回执也会按序回来。
    for (const command of commands) {
      const at = Date.now();
      if (!this.link || !this.joined) {
        this.stats.disconnected++;
        waits.push(Promise.resolve({ outcome: 'disconnected' as const, command, message: 'not joined', at, ms: 0 }));
        started.push(at);
        continue;
      }
      await this.pacer.wait(1);
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      const id = newUuid();
      const receipt = new Promise<{ ok: boolean; detail?: string }>((resolve) => {
        this.pendingCommands.set(id, (ok, detail) => resolve({ ok, detail }));
        setTimeout(() => {
          if (this.pendingCommands.delete(id)) resolve({ ok: false, detail: 'no receipt' });
        }, timeoutMs);
      });
      this.link.send(new Uint8Array([...packetWithId(200), ...encodeAiCommand(command, id, this.identity?.displayName)]));
      this.stats.sent++;
      started.push(at);
      waits.push(
        receipt.then((r) => ({
          outcome: (r.ok ? 'ok' : r.detail === 'no receipt' ? 'timeout' : 'rejected') as SendOutcome,
          command,
          at,
          ms: Date.now() - at,
          ...(r.ok ? {} : { message: r.detail ?? 'executeResult=false' }),
        })),
      );
    }
    const out = await Promise.all(waits);
    // 留一点时间给服务端处理，否则连接立刻关掉命令可能没落地。
    await new Promise((r) => setTimeout(r, Number(process.env.NC_LINGER_MS ?? 1200)));
    return out;
  }

  async close(): Promise<void> {
    if (this.authTimer) {
      clearInterval(this.authTimer);
      this.authTimer = null;
    }
    this.link?.close();
    this.link = null;
    this.session = null;
  }
}

const encodeReply = (value: unknown): Uint8Array => encodePyRpc(value);

/** StartGame's first fields are EntityID (zigzag64) then RuntimeID; only the first is needed. */
/** 校验 clientData 的签名公钥是否等于链最后一段声明的公钥。 */
export function verifyIdentityKey(identity: { chain: string[]; clientData: string }): string {
  try {
    const b64u = (v: string) => Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const jwtPayload = (t: string) => JSON.parse(b64u(t.split('.')[1]).toString('utf8')) as Record<string, unknown>;
    const jwtHeader = (t: string) => JSON.parse(b64u(t.split('.')[0]).toString('utf8')) as Record<string, unknown>;
    const chainKey = jwtPayload(identity.chain[identity.chain.length - 1]).identityPublicKey as string;
    const dataKey = jwtHeader(identity.clientData).x5u as string;
    const payload = jwtPayload(identity.clientData);
    return chainKey === dataKey
      ? `clientData 签名公钥 == 链尾公钥 ✓（${String(dataKey).slice(0, 18)}…）`
      : `✗ 不匹配：链尾=${String(chainKey).slice(0, 18)}… clientData=${String(dataKey).slice(0, 18)}…`;
  } catch (err) {
    return `无法校验（${(err as Error).message}）`;
  }
}

export function readEntityUniqueId(startGame: Uint8Array): string | null {
  try {
    const r = new Reader(startGame);
    r.u8();
    const id = r.zigzag64();
    return id.toString();
  } catch {
    return null;
  }
}

/** StartGame 里的 runtimeEntityId（SetLocalPlayerAsInitialized 要用的那个）。 */
export function readRuntimeEntityId(startGame: Uint8Array): string | null {
  try {
    const r = new Reader(startGame);
    r.u8();
    r.zigzag64();                    // entityId
    return r.varint64().toString();  // runtimeEntityId
  } catch {
    return null;
  }
}

/** `extraData.uid` from the second chain token: the numeric NetEase uid. */
export function uidFromChain(identity: Identity): string {
  // The chain is [client, t1, t2]; extraData lives in the last token, but scan them all.
  for (const token of identity.chain) {
    const jwt = readJwt(token);
    const extra = (jwt?.payload as { extraData?: { uid?: unknown } } | undefined)?.extraData;
    if (typeof extra?.uid === 'number') return String(extra.uid);
  }
  return '';
}

const keyFor = (auth: AuthProvider, override?: KeyPair): KeyPair => {
  if (override) return override;
  const key = (auth as unknown as { key?: KeyPair }).key;
  if (!key) throw new Error(`${auth.kind} auth has no local key; a NetEase chain must be signed locally (LocalChainAuth)`);
  return key;
};

export { Challenge, LoginError, PacketId, Writer };

/** `PermissionStateInit` 里我们关心的那几项。值可能是布尔，也可能是 0/1/2 —— 两种都认。 */
export interface PermissionState {
  build: boolean;
  teleport: boolean;
  raw: Record<string, unknown>;
}

const truthy = (v: unknown): boolean => v === true || v === 1 || v === 'true' || v === '1';

/**
 * 从 PyRpc 载荷里认 `PermissionStateInit`：
 * `["ModEventS2C", ["Minecraft", "aiPartnerCommand", "PermissionStateInit", { permission: {...} }]]`
 * 结构变了就返回 null，让调用方走探测命令那条路 —— 不要把"解析不到"当成"没权限"。
 */
export function readPermissionState(value: unknown): PermissionState | null {
  const walk = (node: unknown, depth: number): Record<string, unknown> | null => {
    if (depth > 6 || node === null || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      if (node.includes('PermissionStateInit')) {
        const table = node.find((x) => x && typeof x === 'object' && !Array.isArray(x)) as Record<string, unknown> | undefined;
        if (table) return (table.permission ?? table) as Record<string, unknown>;
      }
      for (const item of node) {
        const hit = walk(item, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    const obj = node as Record<string, unknown>;
    if (obj.PermissionStateInit && typeof obj.PermissionStateInit === 'object') {
      const inner = obj.PermissionStateInit as Record<string, unknown>;
      return (inner.permission ?? inner) as Record<string, unknown>;
    }
    for (const v of Object.values(obj)) {
      const hit = walk(v, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  const raw = walk(value, 0);
  if (!raw) return null;
  return { build: truthy(raw.build), teleport: truthy(raw.teleport), raw };
}
