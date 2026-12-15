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
import { StackRequest, SlotType } from '../netease/item-stack.ts';
import { buildBlockEntityData, buildBlockEntityDataRaw, buildClickBlock, buildCommandBlockUpdate, buildMobEquipment, buildSignClick, buildSignNbt, buildSignNbtClientOrder, buildSignNbtMinimal, parseBlockActorData, parseUpdateBlock, replaceBytesEqualLength } from '../netease/block-entity.ts';
import type { Nbt } from '../../nbt/nbt.ts';
import type { SignTask, SignResult } from '../nbt/sign.ts';
import { compareSignText, setSignText, signSides, signTextSnapshot } from '../netease/nbt-network.ts';
import { encodeAiCommand, newUuid } from '../netease/commands.ts';
import { Challenge, checkNumReply, handleChallenge } from '../netease/challenge.ts';
import { joinSequence } from '../netease/join.ts';
import { appendFileSync, writeFileSync } from 'node:fs';
import { buildPlayerAuthInput, readMovePlayer, readStartGameSpawn } from '../proto/player-auth-input.ts';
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
  signReadTimeoutMs?: number;
  signSettleMs?: number;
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
      this.signWait?.resolve(undefined);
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
    const spawn = readStartGameSpawn(result.startGame);
    if (spawn) {
      this.selfPos = spawn.position;
      this.selfPitch = spawn.pitch;
      this.selfYaw = spawn.yaw;
      if (process.env.NC_AUTH_DEBUG) {
        process.stderr.write(`[auth] 出生点 ${spawn.position.map((n) => n.toFixed(2)).join(',')} pitch=${spawn.pitch.toFixed(1)} yaw=${spawn.yaw.toFixed(1)}\n`);
      }
    }
    if (process.env.NC_DEBUG) process.stderr.write(`[ident] uuid=${this.identity?.uuid} xuid=${this.identity?.xuid} name=${this.identity?.displayName}\n`);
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
    // 负的 entityUniqueId 塞进 varint 会变成巨大的无符号数，可能被服务端匹配到别的实体。
    // 取不到真实 runtime id 时宁可不发，也不要污染别人的实体。
    if (!this.runtimeEntityId) {
      process.stderr.write(`[init] 没有 runtimeEntityId（uniqueId=${this.entityUniqueId}），跳过 SetLocalPlayerAsInitialized\n`);
    } else {
      process.stderr.write(`[init] SetLocalPlayerAsInitialized runtimeId=${runtimeId}\n`);
    }
    if (!this.runtimeEntityId) return;
    if (Number.isFinite(runtimeId)) {
      const w = new Writer();
      w.u8(0x71).varint(runtimeId);   // SetLocalPlayerAsInitialized
      link.send(w.end());
    }
    await link.flush();
  }

  /**
   * 传送到目标点，并**确认真的到了**。
   *
   * 实测：刚进服后的第一次 `tp` 常常不生效（服务端回执照发，实体却还在原地），
   * 于是后续所有交互都因为"离得太远"被拒——之前很多次测试就是死在这里。
   * 这里每次发完都等服务端回 `MovePlayer`，距离对不上就重试。
   */
  private async moveTo(target: [number, number, number], yaw?: number, pitch = 0): Promise<boolean> {
    if (!this.link) return false;
    const who = this.identity?.displayName;
    if (!who) return false;
    const tries = Number(process.env.NC_TP_TRIES ?? 3);
    for (let i = 0; i < tries; i += 1) {
      const rotation = yaw === undefined ? '' : ` ${yaw} ${pitch}`;
      await this.sendBatch([`tp @a[name="${who}"] ${target[0]} ${target[1]} ${target[2]}${rotation}`]).catch(() => undefined);
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 120));
        const d = Math.hypot(
          this.selfPos[0] - (target[0] + 0.5),
          this.selfPos[1] - (target[1] + 1.62),
          this.selfPos[2] - (target[2] + 0.5),
        );
        if (d < 6) {
          if (process.env.NC_DEBUG) process.stderr.write(`[tp] 第 ${i + 1} 次成功，距目标 ${d.toFixed(1)} 格\n`);
          return true;
        }
      }
      if (process.env.NC_DEBUG) process.stderr.write(`[tp] 第 ${i + 1} 次没生效（当前位置 ${this.selfPos.map((n) => n.toFixed(1)).join(',')}），重试\n`);
    }
    return false;
  }

  /**
   * 探测 `ItemStackRequest` 通道：发一条最小请求（销毁背包槽 0 的 0 个物品），
   * 只要服务端回 `ItemStackResponse`，就说明包格式被正确解析（内容对不对是下一步的事）。
   */
  async probeStackRequest(): Promise<{ ok: boolean; detail: string }> {
    if (!this.link) return { ok: false, detail: 'not joined' };
    if (process.env.NC_STACK_EMPTY === '1') {
      this.link.send(StackRequest.empty());
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
      return { ok: true, detail: 'sent empty ItemStackRequest' };
    }
    const req = process.env.NC_STACK_NOACTION === '1'
      ? new StackRequest(1)   // 只有头部：request_id + actions=0 + custom_names + cause
      : new StackRequest(1).destroy(1, { container: SlotType.inventory, slot: 0, stackId: 0 });
    if (process.env.NC_STACK_VIA_AUTH === '1') {
      const padN = Number(process.env.NC_STACK_PAD2 ?? 0);
      const obj = req.buildObject();
      const withCount = new Uint8Array(1 + obj.length + padN);
      withCount[0] = 1; withCount.set(obj, 1);
      this.authTick += 1n;
      this.link.send(buildPlayerAuthInput({
        pitch: this.selfPitch,
        yaw: this.selfYaw,
        position: this.selfPos,
        tick: this.authTick,
        inputData: (1n << 42n) | (1n << 36n),
        bitsetStyle: 'varint',
        itemStackRequest: withCount,
        ...(padN > 0 ? { _padAfter: padN } : {}),
      } as never));
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
      return { ok: true, detail: 'sent ItemStackRequest via PlayerAuthInput (pad ' + padN + ')' };
    }
    this.link.send(req.build());
    await this.link.flush();
    await new Promise((r) => setTimeout(r, 800));
    return { ok: true, detail: 'sent destroy(inventory 0, stack 0)' };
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
    // 进服时序实测：先发基础几条，**等约 5 秒**再把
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
    // ClientCacheStatus(0x81)：真实客户端进服必发；不发的话服务端可能一直把玩家当"加载中"，
    // 表现就是命令能跑、但 auth input 的位置/朝向被完全忽略。
    // 实测：在租赁服上发 0x81 会让会话在 5 秒内被断开（包 id/形态与该服不一致），默认关闭。
    if (process.env.NC_CACHE_STATUS === '1') {
      // 包 id 129 是 varint，两个字节 `81 01`；写成 `81 00` 会被解析成 id=1(Login)+垃圾，直接掉线。
      link.send(new Uint8Array([0x81, 0x01, 0x00]));   // enabled=false：没有客户端缓存
    }
    // RequestChunkRadius(32,16) —— 参数和位置都照 nc 的抓包：在 PlayerUiInit 之后、同一批里。
    link.send(new Uint8Array([0x45, 0x20, 0x10]));
    await link.flush();
    // 这里**不能**启动 PlayerAuthInput：join 序列刚发完、服务端还没 ready，此时发完整
    // auth input 会被判违规（Disconnect(180)）。等下面 ready 之后再启动。
    // 等"命令通道就绪"：服务端发来第一条 PyRpc（权限表）之前发命令会被忽略，
    // 可用客户端也是等到这一步才执行初始化命令。
    await new Promise<void>((resolve) => {
      this.ready = resolve;
      setTimeout(resolve, Number(process.env.NC_READY_TIMEOUT_MS ?? 12000));
    });
    this.joined = true;
    this.startAuthTicker();
    // 进服后立刻声明手持状态，避免服务端用默认值渲染"手里拿着东西"。
    if (this.runtimeEntityId && this.link) {
      this.link.send(buildMobEquipment(this.runtimeEntityId, 0));
      await this.link.flush();
    }
  }

  /**
   * PlayerAuthInput(0xaf) 保活。可用客户端进服后按 20Hz 连发这个包，我们的客户端以前一个都不发，
   * 于是服务端几秒后就当我们掉线（命令自然也不落地），而且玩家列表里看不到机器人。
   * 载荷是固定模板，只有 byte[1]（0/1 交替）和 byte[3]（计数器）在变 —— 直接从 nc 的抓包里取。
   */
  /**
   * 上报 `PlayerAuthInput(144)`。
   *
   * **这是"真正进入世界"的关键**：基岩版是服务端权威移动，服务端只根据这个包驱动玩家
   * 实体的位置、朝向和物理。不发它，服务端就认为玩家没在动，表现是：
   *
   *   - 机器人一直**飘着**（不落地、不受重力）
   *   - 玩家列表里**头像不加载**
   *   - `tp <玩家> <坐标> facing <目标>` 的**朝向不生效**
   *   - 方块实体编辑（告示牌写字）被判"玩家不在旁边"而**静默丢弃**
   *
   * 以前这里发的是 `0xaf`（175，根本不是这个包）+ 80 字节固定模板，服务端按别的结构
   * 解析，于是"看着发出去了、其实全错"。正确的包 id 是 144（varint `90 01`），
   * 字段顺序见 `proto/player-auth-input.ts`。
   *
   * 频率默认 2 Hz：20 Hz 会被判违规（Disconnect(180)），2 Hz 足够让服务端维持位置。
   */
  /**
   * 从 `tp` 命令里同步上报坐标。
   *
   * 真客户端是**本地算出新位置再上报**；我们如果一直报出生点，服务端看到"玩家说自己还在
   * 出生点、但命令把他挪走了"这种自相矛盾的状态，既不会让他落地也不会注册实体。
   */
  private syncSelfFromCommand(command: string) {
    const re = /(?:^|\s)tp\s+@a\[name="[^"]*"\]\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/;
    const m = re.exec(command);
    if (!m) return;
    // 方块格点要转成**实体中心**：x/z +0.5，y +1.5（眼睛高度）。报整数格点会让服务端
    // 认为"玩家站在方块角上"，与随后的点击落点对不上。
    this.selfPos = [Number(m[1]) + 0.5, Number(m[2]) + 1.5, Number(m[3]) + 0.5];
    if (process.env.NC_AUTH_DEBUG) {
      process.stderr.write(`[auth] 跟随 tp → ${this.selfPos.join(',')}\n`);
    }
  }

  private startAuthTicker() {
    if (this.authTimer) return;
    // 默认 2 Hz。2026-12-13 打通：之前的实现一律被 Disconnect(180)，根因是服务端在
    // `delta` 之后还期望一个额外的保留字节（公开协议表里没有），漏掉就整体错位一字节。
    // 补上之后连接稳定。
    const hz = Number(process.env.NC_AUTH_HZ ?? 2);
    // 诊断用：每 N 秒把上报的 yaw 在 0/180 之间切换，用来肉眼确认服务端是否采纳我们的 auth input。
    if (process.env.NC_BOT_TURN === '1') {
      setInterval(() => {
        this.selfYaw = Math.abs(this.selfYaw - 180) < 90 ? 0 : 180;
        process.stderr.write(`[turn] 上报 yaw=${this.selfYaw}\n`);
      }, 4000);
    }
    if (!(hz > 0)) return;
    const period = Math.max(50, Math.round(1000 / hz));
    this.authTimer = setInterval(() => {
      if (!this.link) return;
      this.authTick += 1n;
      try {
        this.link.send(buildPlayerAuthInput({
          pitch: this.selfPitch,
          yaw: this.selfYaw,
          position: this.selfPos,
          tick: this.authTick,
          // 抓包实测：客户端 input_data 是 LEB128 变长位图（80 80 80 80 80 80 80 02 = bit50），
          // 不是"个数+id 列表"。用列表编码会让服务端把后面的字段全部读错位。
          bitsetStyle: process.env.NC_AUTH_BITSET_STYLE === 'list' ? 'list' as const : 'varint' as const,
        }));
        void this.link.flush();
        if (process.env.NC_AUTH_DEBUG) {
          process.stderr.write(`[auth] tick=${this.authTick} pos=${this.selfPos.map((n) => n.toFixed(2)).join(',')} yaw=${this.selfYaw.toFixed(1)} pitch=${this.selfPitch.toFixed(1)}\n`);
        }
      } catch {
        /* 连接已关，下一次 close 会清掉定时器 */
      }
    }, period);
  }

  /** 命令 uuid → 回执回调；服务端的 PyRpc 回包里带 {uuid, executeResult}。 */
  private readonly pendingCommands = new Map<string, (ok: boolean, detail?: string) => void>();
  private runtimeEntityId: string | null = null;
  /** MCP 挑战是否已应答。 */
  private mcpPassed = false;
  /** StartGame 之后的同一批包（含权限表），进 join 时先喂给 onPackets。 */
  private pendingInbound: Uint8Array[] = [];
  private authTimer: ReturnType<typeof setInterval> | null = null;
  /** 服务端告诉我们的自身位置/朝向；`PlayerAuthInput` 必须报这个，否则玩家不落地。 */
  private selfPos: [number, number, number] = [0, 0, 0];
  private selfPitch = 0;
  private selfYaw = 0;
  private authTick = 0n;
  /** `NC_SIGN_ECHO` 判别实验用：最近一次收到的编辑态 56 原文。 */
  private lastEditorPacket: Uint8Array | null = null;
  private editorEcho = false;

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
        this.signWait?.resolve(undefined);
        if (this.authTimer) {
          clearInterval(this.authTimer);
          this.authTimer = null;
        }
        continue;
      }
      if (process.env.NC_SIGN_WATCH === '1') {
        let pid = 0, shift = 0, o = 0;
        for (let i = 0; i < 5; i += 1) { const b = packet[o++] ?? 0; pid |= (b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7; }
        if (pid === 56) {
          const rd = (): number => { let r = 0, sh = 0; for (;;) { const b = packet[o++]; r |= (b & 0x7f) << sh; if (!(b & 0x80)) return r; sh += 7; } };
          const zz = (v: number) => (v >>> 1) ^ -(v & 1);
          const x = zz(rd()); const y = rd(); const z = zz(rd());
          const txt = Array.from(packet).map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
          const words = txt.match(/[ -~]{4,}/g) ?? [];
          process.stderr.write(`[be] (${x},${y},${z}) len=${packet.length} 文本: ${words.slice(0, 4).join(' | ')}\n`);
        }
      }
      if (process.env.NC_DEBUG_IDS === '1') {
        let pid = 0, shift = 0;
        for (let i = 0; i < 5; i += 1) { const b = packet[i] ?? 0; pid |= (b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7; }
        process.stderr.write(`[in] id=${pid} len=${packet.length}\n`);
      }
      if (id === 148 || id === 156) {
        // ItemStackResponse：通道是否被服务端接受的直接证据。
        const hex = Array.from(packet.subarray(0, Math.min(24, packet.length))).map((b) => b.toString(16).padStart(2, '0')).join(' ');
        const txt = Array.from(packet.subarray(0, Math.min(220, packet.length))).map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
        process.stderr.write(`[stack] 收到 id=${id} len=${packet.length}\n  hex ${hex}\n  txt ${txt}\n`);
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
      if (process.env.NC_DUMP_IDS) process.stderr.write(`[in] id=${id} len=${packet.length}\n`);
      if (id === 56) {
        // 记下编辑态原文（含位置头），供 NC_SIGN_ECHO 原样回发。
        this.lastEditorPacket = new Uint8Array(packet);
        if (process.env.NC_SIGN_SPLICE === '1') {
          try {
            const be = parseBlockActorData(packet);
            this.signRawByPos.set(be.position.join(','), be.raw);
          } catch {
            /* 不是方块实体 NBT，跳过 */
          }
        }
        // NC_SIGN_DUMP=<file>：把每个 56 按 [u32 长度][原文] 追加进去，用来离线比对字段类型。
        if (process.env.NC_SIGN_DUMP) {
          try {
            const head = Buffer.alloc(4);
            head.writeUInt32LE(packet.length);
            appendFileSync(process.env.NC_SIGN_DUMP, Buffer.concat([head, Buffer.from(packet)]));
          } catch {
            /* 调试用，失败就算了 */
          }
        }
      }
      if (id === 76 && process.env.NC_DUMP_COMMANDS) {
        // AvailableCommands：服务端允许这个玩家执行的命令表。dump 下来看有没有能写方块实体的命令。
        try {
          // 同步写：这里在包循环里，不能 await。
          writeFileSync(process.env.NC_DUMP_COMMANDS as string, packet);
          process.stderr.write(`[cmds] AvailableCommands ${packet.length}B → ${process.env.NC_DUMP_COMMANDS}\n`);
        } catch {
          /* 忽略 */
        }
      }
      if (id === 19) {
        const mv = readMovePlayer(packet);
        if (mv && this.runtimeEntityId && mv.runtimeId === this.runtimeEntityId) {
          if (process.env.NC_DEBUG) process.stderr.write(`[mv] pos=${mv.position.map((n) => n.toFixed(2)).join(',')} pitch=${mv.pitch.toFixed(1)} yaw=${mv.yaw.toFixed(1)}\n`);
          this.selfPos = mv.position;
          this.selfPitch = mv.pitch;
          this.selfYaw = mv.yaw;
        }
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
          if (this.signWait?.key === be.position.join(',')) this.signWait.resolve(be.raw);
          if (process.env.NC_DEBUG) process.stderr.write(`[be] 收到方块实体 ${be.position.join(',')}\n`);
        } catch {
          // Distinguish malformed NBT at the requested position from a missing reply.
          try {
            const r = new Reader(packet);
            r.varint();
            const key = [r.zigzag(), r.varint() | 0, r.zigzag()].join(',');
            this.blockEntities.delete(key);
            if (this.signWait?.key === key) this.signWait.resolve(r.bytes(r.remaining));
          } catch {
            /* 无法确定坐标，继续等待目标回包。 */
          }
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

  private signWait?: { key: string; resolve: (raw?: Uint8Array) => void };

  /** 每个坐标最近一次收到的 56 里的网络 NBT 原文，供 NC_SIGN_SPLICE 原样回发。 */
  private readonly signRawByPos = new Map<string, Uint8Array>();

  /** Listen before interacting. Cached data and replies from other coordinates cannot satisfy this request. */
  private async requestSign(pos: SignTask['pos']): Promise<Uint8Array | undefined> {
    if (this.signWait) throw new Error('已有告示牌回读任务');
    if (!this.link || !this.joined) return;
    const key = pos.join(',');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = new Promise<Uint8Array | undefined>(resolve => {
      this.signWait = { key, resolve };
      timer = setTimeout(() => resolve(undefined), this.o.signReadTimeoutMs ?? 3000);
    });
    try {
      this.link.send(buildClickBlock(pos, this.blockRids.get(key) ?? 0, undefined, 0));
      return await reply;
    } finally {
      clearTimeout(timer);
      this.signWait = undefined;
    }
  }

  /** Batch path. A successful send is never evidence that the sign text changed. */
  async syncSign({ pos, front, back }: SignTask, mode: 'write' | 'verify'): Promise<SignResult> {
    let sent = false;
    let before: ReturnType<typeof signTextSnapshot> | undefined;
    const result = (status: SignResult['status'], detail: string): SignResult => ({ sent, status, detail });
    try {
      for (;;) {
        const raw = await this.requestSign(pos);
        if (!this.joined || !this.link) return result('disconnected', '告示牌交互时断线');
        if (!raw) return result('timeout', sent ? '写入后回读超时' : '未收到告示牌数据');
        let sign;
        try {
          sign = signSides(raw);
        } catch {
          return result('invalid', '回读缺少双面文字或 NBT 格式错误');
        }
        const root = sign.value.v;
        if (root.id?.v !== 'Sign' || ['x', 'y', 'z'].some((k, i) => root[k] && root[k].v !== pos[i])) {
          return result('invalid', '回读的类型或坐标不符');
        }
        const check = compareSignText(sign, front, back, before);
        if (check.ok) return result('match', check.detail);
        if (mode === 'verify' || sent) return result('mismatch', check.detail);
        if (root.IsWaxed?.v) return result('skipped', '目标告示牌已涂蜡');
        const editor = root.LockedForEditingBy?.v;
        if (editor !== undefined && String(editor) !== '-1' && String(editor) !== this.entityUniqueId) {
          return result('skipped', '目标告示牌正被其他玩家编辑');
        }
        before = signTextSnapshot(sign);
        setSignText(sign, front, back);
        const rootNbt = sign.value;
        if (rootNbt.t === 'compound') rootNbt.v.LockedForEditingBy = { t: 'long', v: this.signLock() };
        this.link.send(buildBlockEntityData(pos, rootNbt, sign.name));
        sent = true;
        await this.link.flush();
        const settle = this.o.signSettleMs ?? 800;
        if (settle > 0) await new Promise(resolve => setTimeout(resolve, settle));
      }
    } catch (error) {
      return result(this.joined ? 'error' : 'disconnected', error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * 「官方等价」写牌流程（另一份实现 2026-10-06 在**网易租赁服**上验过）：
   *   清空手持 → 目标设空气 → 目标设**辅助墙牌** `cherry_wall_sign` → tp 到 y+2 面向 →
   *   抓包字节的 `InventoryTransaction` 点击（**不发 PlayerAuthInput**）→
   *   `BlockActorData` 只写 `FrontText/BackText.Text` → 最后 setblock 回目标方块。
   *
   * 与旧实现的差别就三处：辅助块是墙牌、站位高两格、NBT 极简；点击包用抓包字节
   * （`HotBarSlot=8`、`ClickedPosition` 落在方块内部）。
   */
  async writeSignOfficial(pos: [number, number, number], front: string, back: string) {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    const who = this.identity?.displayName;
    if (!who) return { ok: false, detail: 'no display name' };
    const [x, y, z] = pos;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const step = async (cmd: string, ms = 350) => {
      await this.sendBatch([cmd], { lingerMs: 0 }).catch(() => undefined);
      await wait(ms);
    };
    await step(`replaceitem entity @a[name="${who}"] slot.hotbar 0 minecraft:air 1 0`);
    await step(`setblock ${x} ${y} ${z} air`);
    await step(`setblock ${x} ${y} ${z} minecraft:cherry_wall_sign ["facing_direction"=4]`);
    await step(`execute run tp @a[name="${who}"] ${x} ${y + 2} ${z} facing ${x} ${y} ${z}`, 400);

    const rid = this.blockRids.get(pos.join(',')) ?? 0;
    this.link.send(buildSignClick(pos, rid, 0));
    await this.link.flush();
    await wait(500);

    const root: Nbt = { t: 'compound', v: {} };
    if (front) root.v.FrontText = { t: 'compound', v: { Text: { t: 'string', v: front } } };
    if (back) root.v.BackText = { t: 'compound', v: { Text: { t: 'string', v: back } } };
    this.link.send(buildBlockEntityData(pos, root));
    await this.link.flush();
    await wait(700);
    return { ok: true, detail: `official rid=${rid}` };
  }

  /**
   * 编辑锁。抓到的真实客户端明文包里这个值是 **-1**（zigzag 编码 `01`），
   * 不是玩家实体 id —— 早期从"编辑态内存"里读到的实体 id 是编辑器本地状态，不是线上包。
   * `NC_SIGN_LOCK=entity` 可以切回旧行为做对照。
   */
  private signLock(): bigint {
    if (process.env.NC_SIGN_LOCK === 'entity') return BigInt(this.runtimeEntityId ?? -1);
    return -1n;
  }

  /**
   * 把「点击方块」也塞进 `PlayerAuthInput` 的 `item_interact` 分支。
   * 抓包显示真实客户端点开告示牌时发的是**两个包**：很可能 auth input 与传统 InventoryTransaction 各一路。
   */
  private sendAuthInputClick(pos: [number, number, number], face: number, runtimeId: number, itemId = 0) {
    if (!this.link) return;
    const w = new Writer();
    w.zigzag(0);                    // legacy_request_id
    w.varint(0);                    // actions
    w.varint(0);                    // action_type = click_block
    w.varint(1);                    // trigger_type = player_input
    w.zigzag(pos[0]); w.varint(pos[1] >>> 0); w.zigzag(pos[2]);
    w.zigzag(face);
    w.zigzag(0);                    // hotbar slot
    if (itemId > 0) {
      w.zigzag(itemId); w.u16le(1); w.varint(0); w.u8(0); w.zigzag(0);
      const extra = new Writer().u16le(0).u32le(0).u32le(0).end();
      w.varint(extra.length); w.bytes(extra);
    } else {
      w.zigzag(0);
    }
    w.f32le(this.selfPos[0]); w.f32le(this.selfPos[1]); w.f32le(this.selfPos[2]);
    w.f32le(pos[0] + 0.5); w.f32le(pos[1] + 0.5); w.f32le(pos[2] + 0.5);
    w.varint(runtimeId);
    w.varint(1);
    this.authTick += 1n;
    this.link.send(buildPlayerAuthInput({
      pitch: this.selfPitch,
      yaw: this.selfYaw,
      position: this.selfPos,
      tick: this.authTick,
      // 抓到的客户端点击帧只有 bit50（vertical_collision）；这里保留 start_flying 给站姿用。
      inputData: (1n << 50n) | (1n << 34n),
      transaction: w.end(),
      bitsetStyle: process.env.NC_AUTH_BITSET_STYLE === 'list' ? 'list' as const : 'varint' as const,
    }));
  }


  /** 写告示牌：ClickBlock 打开编辑态，再用 BlockEntityData(56) 覆盖 NBT。 */
  async writeSign(pos: [number, number, number], front: string, back = '', faceOverride?: number): Promise<{ ok: boolean; detail: string }> {
    // 实测：刚进服时实体还没"活"，第一次 tp 无效、第二次才生效。
    // 所以写告示牌前先等一会儿，让服务端把玩家实体真正挂进世界。
    const pre = Number(process.env.NC_PRE_SIGN_MS ?? 0);
    if (pre > 0) {
      if (process.env.NC_DEBUG) process.stderr.write(`[sign] 进服后等待 ${pre}ms 再写\n`);
      await new Promise((r) => setTimeout(r, pre));
    }
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    if (process.env.NC_SIGN_OFFICIAL !== '0') return this.writeSignOfficial(pos, front, back);
    // 方块"没有变化"时这个服不推 UpdateBlock（`setblock` 是幂等的），而 `ClickBlock` 的
    // BlockRuntimeID 实测不被校验，所以等不到就用 0 继续——在第二遍导入里放弃才是错的。
    // 参考实现把告示牌的 block runtime id 写死成 3253555881（真人抓包所得）：
    // 这个服不推 UpdateBlock，我们只能靠常量。可用 NC_SIGN_RID 覆盖。
    const rid = (await this.waitBlockRid(pos)) ?? Number(process.env.NC_SIGN_RID ?? 0);
    if (process.env.NC_SIGN_ECHO === '1') {
      // 判别实验：点击之后把服务端发来的编辑态 NBT **原样**回发。
      // 若这个都没反应，说明 56 通道另有前提条件（不是内容问题）。
      this.editorEcho = true;
    }
    if (process.env.NC_SIGN_CLEAR_HAND !== '0') {
      // 写告示牌前把手持槽清成空气：手里拿着东西时 ClickBlock 常被服务端判成
      // "使用物品"而不是"编辑方块"，编辑会话就打不开。
      const who = this.identity?.displayName;
      if (who) {
        await this.sendBatch([`replaceitem entity @a[name="${who}"] slot.weapon.mainhand 0 air`]).catch(() => undefined);
      }
    }
    // BlockFace 传 0：实测传 1 时服务端直接无视这次点击。
    // 命令行传进来的 face 优先；没有再用环境变量/0。0 是"点底面"，服务端通常不认这次交互。
    const face = faceOverride ?? Number(process.env.NC_SIGN_FACE ?? 0);
    if (this.editorEcho) {
      const raw = this.lastEditorPacket;
      if (raw) {
        await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_CLICK_MS ?? 500)));
        this.link.send(raw);
        await this.link.flush();
        process.stderr.write(`[sign] 原样回发编辑态 ${raw.length}B\n`);
        await new Promise((r) => setTimeout(r, 1200));
        return { ok: true, detail: `echo ${raw.length}B` };
      }
      return { ok: false, detail: '没有收到编辑态，无法回发' };
    }
    // 站到告示牌**前面低一格**并面向它：玩家站在方块那一格里、或者背对着它时，
    // 服务端不认这次交互（编辑会话即使打开也提交不了）。
    const who = this.identity?.displayName;
    // `front`：站在告示牌前一格、低一格并面向它（原做法）。
    // `inside`：站进告示牌自己那一格——另一份能写成功的实现就是把牌子放在玩家脚下这一格再点的。
    // 两者用同一个 `NC_SIGN_STAND` 切，别同时改。
    const standMode = process.env.NC_SIGN_STAND ?? 'front';
    // 无论哪种模式，都先确认"真的站在牌子旁边"——刚进服的第一次 tp 经常不生效。
    if (who) {
      const want: [number, number, number] = process.env.NC_SIGN_STAND === 'inside'
        ? [pos[0], pos[1], pos[2]]
        : [pos[0], pos[1] - 1, pos[2] + 1];
      const yawToSign = 180;   // 站在 +z 一侧，面向 -z
      const arrived = await this.moveTo(want, process.env.NC_SIGN_NO_TP === '1' ? yawToSign : undefined);
      if (!arrived) process.stderr.write('[sign] 警告：没能站到牌子旁边，写入大概会被拒\n');
      this.selfPos = [want[0] + 0.5, want[1] + 1.62, want[2] + 0.5];
      const dx = pos[0] + 0.5 - this.selfPos[0];
      const dy = pos[1] + 0.5 - this.selfPos[1];
      const dz = pos[2] + 0.5 - this.selfPos[2];
      this.selfYaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
      this.selfPitch = (-Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI;
    }
    if (false) {
      const stand: [number, number, number] = standMode === 'inside'
        ? [pos[0], pos[1], pos[2]]
        : standMode === 'ref'
          ? [pos[0], pos[1] + 2, pos[2]]
          : [pos[0], pos[1] - 1, pos[2] + 1];
      const tp = standMode === 'inside'
        ? `execute run tp @a[name="${who}"] ${stand[0]} ${stand[1]} ${stand[2]}`
        : `execute run tp @a[name="${who}"] ${stand[0]} ${stand[1]} ${stand[2]} facing ${pos[0]} ${pos[1]} ${pos[2]}`;
      await this.sendBatch([tp]).catch(() => undefined);
      await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_TP_MS ?? 400)));
      this.selfPos = [stand[0] + 0.5, stand[1], stand[2] + 0.5];
      if (standMode !== 'inside') this.selfPos = [stand[0] + 0.5, stand[1] + 1.5, stand[2] + 0.5];
      // tp … facing 的结果会被我们每帧上报的 auth input 覆盖（客户端权威）。
      // 所以这里要把上报的朝向算成"正对目标方块"，否则机器人一直拿旧角度（比如抬头 45°）顶着。
      const eye = this.selfPos;
      const dx = pos[0] + 0.5 - eye[0];
      const dy = pos[1] + 0.5 - eye[1];
      const dz = pos[2] + 0.5 - eye[2];
      const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
      const flat = Math.hypot(dx, dz);
      const pitch = (-Math.atan2(dy, flat) * 180) / Math.PI;
      this.selfYaw = yaw;
      this.selfPitch = pitch;
      if (process.env.NC_DEBUG) {
        process.stderr.write(`[sign] 朝向 → yaw=${yaw.toFixed(1)} pitch=${pitch.toFixed(1)}\n`);
      }
    }
    // 点击落点必须在**方块包围盒之内**。原来用的是 `pos+[0.5,1.5,0.5]`（方块顶面上方半格），
    // 落在告示牌外面，服务端不当成"打开编辑"——编辑态 NBT 里 `LockedForEditingBy` 一直是 -1。
    // 格心 `pos+[0.5,0.5,0.5]` 才是点在这块牌子上。
    const clickAt: [number, number, number] = process.env.NC_SIGN_CLICK_AT === 'top'
      ? [pos[0] + 0.5, pos[1] + 1.5, pos[2] + 0.5]
      : [pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5];
    // 先声明"我选中槽 0、手上是空的"，再点击。不发这个包时服务端对我们手持状态的认知是
    // 默认值，点击可能被判成"用物品碰方块"而不是"打开编辑"。
    if (this.runtimeEntityId) {
      this.link.send(buildMobEquipment(this.runtimeEntityId, 0));
      await this.link.flush();
      await new Promise((r) => setTimeout(r, Number(process.env.NC_EQUIP_MS ?? 200)));
    }
    if (process.env.NC_SIGN_TRIPLE === '1') {
      const eid = this.runtimeEntityId ? BigInt(this.runtimeEntityId) : 0n;
      let [rx, ry, rz] = pos;
      if (face === 2) rz = pos[2] - 1;
      else if (face === 3) rz = pos[2] + 1;
      else if (face === 4) rx = pos[0] - 1;
      else if (face === 5) rx = pos[0] + 1;
      const press = new Writer();
      press.varint(36).varint64(eid).u8(0x38);
      press.zigzag(pos[0]).varint(pos[1] >>> 0).zigzag(pos[2]);
      press.zigzag(rx).varint(ry >>> 0).zigzag(rz).zigzag(face);
      this.link.send(press.end());
      await new Promise((r) => setTimeout(r, 30));
      this.link.send(buildClickBlock(pos, rid, clickAt, face));
      await new Promise((r) => setTimeout(r, 30));
      const rel = new Writer();
      rel.varint(36).varint64(eid).u8(0x3a);
      rel.zigzag(rx).varint(ry >>> 0).zigzag(rz).u8(0).u8(0).u8(0).u8(0);
      this.link.send(rel.end());
    } else {
      this.link.send(process.env.NC_SIGN_CAPTURE_CLICK === '1'
        ? buildSignClick(pos, rid, face)
        : buildClickBlock(pos, rid, this.selfPos, face, Number(process.env.NC_SIGN_ITEM_ID ?? 0), clickAt));
    }
    if (process.env.NC_SIGN_DOUBLECLICK === '1') {
      // 真实客户端点开告示牌时发两个包：传统事务 + auth input 里的交互。两路一起发试试。
      this.sendAuthInputClick(pos, face, rid);
    }
    await this.link.flush();
    await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_CLICK_MS ?? 500)));
    // v1.20.50 之后：点击必须再用 **两帧 PlayerAuthInput** 提交，否则服务端根本不认这次编辑。
    //
    // 这两帧报的必须是**玩家自己**的位置（服务端认知的 `selfPos`），不是点击落点。之前报的是
    // `pos+[0.5,1.5,0.5]`（告示牌格心），在服务端看来等于把玩家瞬移进方块里，交互随即作废：
    // 编辑态能打开，但发回去的 56 一律被静默丢掉。点击落点只出现在 `ClickBlock` 包里。
    const frames = Number(process.env.NC_SIGN_AUTH_FRAMES ?? 2);
    for (let i = 0; i < frames; i += 1) {
      await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_SUBMIT_MS ?? 350)));
      this.authTick += 1n;
      this.link.send(buildPlayerAuthInput({
        pitch: this.selfPitch,
        yaw: this.selfYaw,
        position: this.selfPos,
        tick: this.authTick,
        bitsetStyle: process.env.NC_AUTH_BITSET_STYLE === 'list' ? 'list' as const : 'varint' as const,
      }));
      await this.link.flush();
    }
    // 发两次（间隔 800ms）：56 是静默失败的常客，第二次常能补上
    if (process.env.NC_SIGN_SAMEBATCH === '1') {
      const payload = process.env.NC_SIGN_NBT === 'minimal'
        ? buildSignNbtMinimal(pos, front, back)
        : process.env.NC_SIGN_ORDER === 'client'
          ? buildSignNbtClientOrder(pos, front, back, this.signLock(), process.env.NC_SIGN_TEXTOWNER ?? '')
          : buildSignNbt(pos, front, back, this.signLock());
      // 抓包显示真实客户端两面都带 8 位十六进制的 TextOwner；我们一直是空串。
      const owner = process.env.NC_SIGN_TEXTOWNER ?? '';
      if (owner && payload.t === 'compound') {
        for (const face of ['FrontText', 'BackText'] as const) {
          const node = payload.v[face];
          if (node?.t === 'compound') node.v.TextOwner = { t: 'string', v: owner };
        }
      }
      this.link.send(buildClickBlock(pos, rid, clickAt, face), buildBlockEntityData(pos, payload));
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 900));
      return { ok: true, detail: `samebatch rid=${rid} face=${face}` };
    }
    if (process.env.NC_SIGN_WITHAUTH === '1') {
      // 把 56 和紧随其后的 auth input 放进同一个批次：服务端可能只在"有玩家输入的那一拍"里处理方块实体写入。
      const payload = process.env.NC_SIGN_ORDER === 'client'
        ? buildSignNbtClientOrder(pos, front, back, this.signLock(), process.env.NC_SIGN_TEXTOWNER ?? '')
        : buildSignNbt(pos, front, back, this.signLock());
      const data = buildBlockEntityData(pos, payload);
      this.authTick += 1n;
      const input = buildPlayerAuthInput({
        pitch: this.selfPitch,
        yaw: this.selfYaw,
        position: this.selfPos,
        tick: this.authTick,
      });
      this.link.send(data, input);
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
      return { ok: true, detail: `withauth rid=${rid} face=${face}` };
    }
    for (let i = 0; i < Number(process.env.NC_SIGN_SEND ?? 2); i += 1) {
      let packet: Uint8Array;
      if (process.env.NC_SIGN_SPLICE === '1') {
        const splice = await this.splicePayload(pos, front, back);
        if (typeof splice === 'string') return { ok: false, detail: splice };
        packet = buildBlockEntityDataRaw(pos, splice);
      } else {
        packet = buildBlockEntityData(pos, this.signNbt(pos, front, back));
      }
      this.link.send(packet);
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
    }
    return { ok: true, detail: `rid=${rid} face=${face}` };
  }

  /**
   * 判别实验：取服务端自己下发的这段 NBT，**只做等长文字替换**，其余字节原样回发。
   * 这样服务端的解析器拿到的是一段它自己刚发出来的数据，编码问题被彻底排除。
   */
  private async splicePayload(pos: [number, number, number], front: string, back: string): Promise<Uint8Array | string> {
    const key = pos.join(',');
    let raw = this.signRawByPos.get(key);
    if (!raw) {
      for (let i = 0; i < 30 && !raw; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        raw = this.signRawByPos.get(key);
      }
    }
    if (!raw) return `没有 ${key} 的 56 原文，无法做等长替换`;
    let cur: { front: string; back: string };
    try {
      const sides = signSides(raw);
      cur = {
        front: sides.front.Text?.t === 'string' ? sides.front.Text.v : '',
        back: sides.back.Text?.t === 'string' ? sides.back.Text.v : '',
      };
    } catch (e) {
      return `解析 56 原文失败：${(e as Error).message}`;
    }
    const enc = new TextEncoder();
    let out = raw;
    for (const [from, to] of [[cur.front, front], [cur.back, back]] as [string, string][]) {
      if (!from || from === to) continue;
      if (enc.encode(from).length !== enc.encode(to).length) {
        return `等长替换要求长度相同：${JSON.stringify(from)} → ${JSON.stringify(to)}（${enc.encode(from).length} vs ${enc.encode(to).length} 字节）`;
      }
      const r = replaceBytesEqualLength(out, enc.encode(from), enc.encode(to));
      out = r.out;
      process.stderr.write(`[sign] splice ${JSON.stringify(from)}→${JSON.stringify(to)}，替换 ${r.count} 处\n`);
    }
    return out.length === raw.length ? out : '替换改变了长度';
  }

  /** `NC_SIGN_NBT=minimal` 用另一份能写成功的实现那套形状（无 id / 无 IsWaxed，带 TextIgnoreDeletion）。 */
  private signNbt(pos: [number, number, number], front: string, back: string): Nbt {
    return process.env.NC_SIGN_NBT === 'minimal'
      ? buildSignNbtMinimal(pos, front, back)
      : buildSignNbt(pos, front, back, this.signLock());
  }

  /** 进服时拿到的权限表；没收到就返回 null（调用方应回落到探测命令）。 */
  /**
   * 点击一个方块（`InventoryTransaction` 的 ClickBlock）。
   * 告示牌/容器要在"编辑会话"里才认写入，所以点一下是必要前置。
   */
  async clickBlock(
    pos: [number, number, number],
    face: number,
    botPos?: [number, number, number],
    ridOverride?: number,
  ): Promise<{ ok: boolean; detail: string }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not connected' };
    const rid = ridOverride || 0;
    const from: [number, number, number] = botPos ?? [pos[0] + 0.5, pos[1] + 1.5, pos[2] + 0.5];
    try {
      this.link.send(buildClickBlock(pos, rid, from, face));
      await this.link.flush();
      return { ok: true, detail: `rid=${rid} face=${face}` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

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

  async sendBatch(commands: string[], options: { lingerMs?: number } = {}): Promise<SendResult[]> {
    const started: number[] = [];
    const waits: Promise<SendResult>[] = [];
    const timeoutMs = Number(process.env.NC_CMD_TIMEOUT_MS ?? 4000);
    const gap = Number(process.env.NC_CMD_GAP_MS ?? 0);
    // **先按节奏把命令全发出去，再异步收全部回执**。
    // 之前是"发一条、等一条回执"，实测每条要 9 秒左右（48×48 的 26 条跑了 248 秒）；
    // 命令之间没有依赖，串行等待纯属浪费——服务的执行是并行的，回执也会按序回来。
    for (const command of commands) {
      this.syncSelfFromCommand(command);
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
    // 只有后面没有别的东西的一次性调用（CLI）才需要停一下；批与批之间不等，这里默认 0（曾因为无条件等 1.2 秒，每批慢 1.2 秒）。
    const linger = options.lingerMs ?? 0;
    if (linger > 0) await new Promise((r) => setTimeout(r, linger));
    return out;
  }

  async close(): Promise<void> {
    this.joined = false;
    this.signWait?.resolve(undefined);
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
