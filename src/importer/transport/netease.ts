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
import { decodePyRpc, encodePyRpc } from '../netease/frame.ts';
import { readJwt } from '../net/crypto.ts';
import { StackRequest, SlotType, pickRenamedInventoryStack, type StackResponseItem } from '../netease/item-stack.ts';
import { buildBlockEntityData, buildBlockEntityDataRaw, buildClickBlock, buildClickTransactionPayload, buildCommandBlockUpdate, buildMobEquipment, buildSignClick, buildSignNbt, buildSignNbtClientOrder, buildSignNbtMinimal, buildStructureBlockUpdate, parseBlockActorData, parseUpdateBlock, replaceBytesEqualLength } from '../netease/block-entity.ts';
import { byte, compound, float, int, list, readNbtPrefix, string, type Nbt } from '../../nbt/nbt.ts';
import { containerItems } from '../../nbt/items.ts';
import { enchantById } from '../../engine/enchant-data.ts';
import { DEFAULT_SMITHING_TRIM_RECIPE_NET_ID, trimMaterialItem, trimTemplateItem } from '../trim-data.ts';
import type { SignTask, SignResult } from '../nbt/sign.ts';
import type { ConsoleContainerResult, ConsoleContainerTask, ConsoleItemSpec, NestedContainerSpec } from '../console-task.ts';
import type { StructureBlockTask } from '../plan.ts';
import { compareSignText, setSignText, signSides, signTextSnapshot } from '../netease/nbt-network.ts';
import { encodeAiCommand, newUuid } from '../netease/commands.ts';
import { Challenge, checkNumReply, handleChallenge } from '../netease/challenge.ts';
import { computeCheckNumAnswerFromChallenge, OFFICIAL_WINDOWS_MCP_ENVIRONMENT } from '../netease/mcp.ts';
import { joinSequence } from '../netease/join.ts';
import { buildConsoleBankCommands, buildConsoleCommands, cleanupConsoleCommands, cloneCommand, copyCommand, CONSOLE_FLOOR_BLOCK, makeConsoleBankLayout, makeConsoleLayout, type ConsoleBankLayout } from '../netease/console.ts';
import { appendFileSync, writeFileSync } from 'node:fs';
import { parseInventoryTransaction } from '../netease/inventory-transaction.ts';
import { nestedContainerProblem, stackContainerForBlock } from '../container-support.ts';
import { buildPlayerAuthInput, DEFAULT_INPUT_DATA, readMovePlayer, readStartGameSpawn } from '../proto/player-auth-input.ts';
import { ABILITY_FLYING, buildRequestAbility, parseUpdateAbilities, type AbilitiesSnapshot } from '../netease/abilities.ts';
import { buildBlockPickRequest } from '../netease/block-pick.ts';
import type { AuthProvider, Identity } from '../auth/types.ts';
import type { ConsoleSessionOptions, SendOutcome, SendResult, TargetTickingAreaOptions, Transport, TransportStats } from '../transport.ts';
import { CommandPacer } from '../runner.ts';
import { fmtStates } from '../../engine/world.ts';

export const NETEASE_PROTOCOL_VERSION = 898;

export type InvSlot = { slot: number; count: number; stackId: number; netId: number; blockRt: number; extra: Uint8Array };

export interface PickBlockWithDataResult {
  ok: boolean;
  detail: string;
  item?: InvSlot;
  nbt?: Nbt | null;
}

export interface PickBlockIntoContainerOptions {
  /** Block to pick with creative +DATA. */
  source: [number, number, number];
  /** An already-placed target container block. */
  target: [number, number, number];
  targetBlockId: string;
  /** The selected hotbar slot. It must be empty: the picked item overwrites this slot. */
  hotbarSlot: number;
  targetSlot?: number;
  timeoutMs?: number;
}
type StackResult = { status: number; rid: number; containers?: StackResponseItem[] } | null;
interface ItemBuildResult { ok: boolean; detail: string; item?: InvSlot }

interface ConsoleSessionState {
  layout: ConsoleBankLayout;
  floorY: number;
  workSlot: number;
  opener: InvSlot;
  borrow?: { slot: number; item: InvSlot; parkSlot: number; parkedStackId: number; restored: boolean };
  tainted: boolean;
  platformBuilt: boolean;
  ticking: boolean;
  /** 目标结构最高点以上的临时站位，用来给 clone 带起目标区块。 */
  safeTargetY: number;
  /** 空的主背包原始槽位（raw window slot），给纹饰模板/材料临时占用。 */
  trimSlots: number[];
  /** 本控制台会话使用的高位 ItemStackRequest id，避免与固定探针 id 冲突。 */
  stackRequestSeq: number;
}

const CONSOLE_TICK_NAME = 'mcsimconsole';
const TARGET_TICK_NAME = 'mcsimtarget';
const MAX_TARGET_TICK_AREAS = 8;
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
  readonly pacesCommands = true;
  readonly stats: TransportStats = { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 };
  private readonly o: NeteaseTransportOptions;
  private session: RaknetSession | null = null;
  private link: NeteaseLink | null = null;
  private identity: Identity | null = null;
  private pacer: CommandPacer;
  private entityUniqueId = '0';
  private joined = false;
  private lost = false;
  private notifyDisconnected!: () => void;
  readonly disconnected = new Promise<void>((resolve) => { this.notifyDisconnected = resolve; });

  private markDisconnected() {
    this.joined = false;
    this.lost = true;
    this.notifyDisconnected();
    this.ready?.();
    this.signWait?.resolve(undefined);
    if (this.authTimer) clearInterval(this.authTimer);
    this.authTimer = null;
  }

  constructor(o: NeteaseTransportOptions) {
    this.o = o;
    this.pacer = new CommandPacer(o.commandRatePerSecond ?? 2400);
  }

  async connect(): Promise<{ identity: Identity; encrypted: boolean; entityUniqueId: string }> {
    this.joinInvSlots = null;
    this.invSeq = 0;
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
          // Ignore failed handshake attempts that never became the active session.
          onState: (state) => { if (state === 'closed' && this.session === s) this.markDisconnected(); },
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
    link.onDead = () => this.markDisconnected();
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
  async moveTo(target: [number, number, number], yaw?: number, pitch = 0, tolerance = 6, skipWithin = 0): Promise<boolean> {
    if (!this.link) return false;
    const who = this.identity?.displayName;
    if (!who) return false;
    if (yaw === undefined) {
      const already = Math.hypot(
        this.selfPos[0] - (target[0] + 0.5),
        this.selfPos[1] - (target[1] + 1.62),
        this.selfPos[2] - (target[2] + 0.5),
      );
      if (already < skipWithin) return true;
    }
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
        if (d < tolerance) {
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
    if (process.env.NC_READ_CHEST_AT) {
      const pos = process.env.NC_READ_CHEST_AT.split(',').map(Number);
      if (pos.length !== 3 || !pos.every(Number.isFinite)) return { ok: false, detail: 'NC_READ_CHEST_AT 需要 x,y,z' };
      return this.readChestAt(pos as [number, number, number], process.env.NC_EXPECT_CHEST_NAME);
    }
    if (process.env.NC_READ_SIGN_AT) {
      const pos = process.env.NC_READ_SIGN_AT.split(',').map(Number);
      if (pos.length !== 3 || !pos.every(Number.isFinite)) return { ok: false, detail: 'NC_READ_SIGN_AT 需要 x,y,z' };
      const r = await this.syncSign({
        pos: pos as [number, number, number],
        front: process.env.NC_EXPECT_SIGN_FRONT ?? '',
        back: process.env.NC_EXPECT_SIGN_BACK ?? '',
      }, 'verify');
      return { ok: r.status === 'match', detail: `readSign ${r.status} ${r.detail}` };
    }
    if (process.env.NC_CONSOLE_DEMO === '1') {
      const t = (process.env.NC_CONSOLE_TARGET ?? '6,105,52').split(',').map(Number) as [number, number, number];
      return this.consoleImportDemo(process.env.NC_ANVIL_NAME ?? 'CONSOLENAME', t);
    }
    if (process.env.NC_CHEST_TEST === '1') {
      return this.chestTest();
    }
    if (process.env.NC_ANVIL_WRAP === '1') {
      const wopts: { pos?: [number, number, number]; slot?: number } = {};
      if (process.env.NC_ANVIL_POS) wopts.pos = process.env.NC_ANVIL_POS.split(',').map(Number) as [number, number, number];
      if (process.env.NC_ANVIL_SLOT) wopts.slot = Number(process.env.NC_ANVIL_SLOT);
      return this.anvilRename(process.env.NC_ANVIL_NAME ?? 'ABCDEFG', wopts);
    }
    if (process.env.NC_SUBCHUNK === '1') {
      const reqs = (process.env.NC_SUBCHUNK_REQS ?? '0,6,3').split(';').map((t) => t.split(',').map(Number));
      const w = new Writer();
      w.varint(175); w.zigzag(0);
      w.zigzag(0); w.zigzag(0); w.zigzag(0);
      w.u32le(reqs.length);
      for (const r of reqs) { w.u8(r[0] & 0xff); w.u8(r[1] & 0xff); w.u8(r[2] & 0xff); }
      this.link.send(w.end()); await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
      process.stderr.write('[subchunk] sent ' + JSON.stringify(reqs) + '\n');
    }
    if (process.env.NC_STACK_DSTSCAN === '1' && this.autoSlot) {
      const cands = (process.env.NC_DST_CANDS ?? '55,56,57,58,59,60,61,62,63,64').split(',').map(Number);
      for (let i = 0; i < cands.length; i += 1) {
        const req = new StackRequest(i + 1);
        req.take(1, { container: 29, slot: 1, stackId: this.autoSlot.stackId },
                    { container: cands[i], slot: 0, stackId: 0 });
        req.withCause(-1);
        this.link.send(req.build());
      }
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 2500));
      return { ok: true, detail: 'dstscan ' + cands.join(',') + ' stack ' + this.autoSlot.stackId };
    }
    if (process.env.NC_OPEN_INV === '1') {
      const ow = new Writer();
      ow.u8(0x21); ow.u8(6); ow.varint64(BigInt(this.runtimeEntityId ?? '0')); ow.bool(false);
      this.link.send(ow.end());
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 1200));
      if (process.env.NC_OPEN_INV_TAKE === '1' && this.invSlots.length) {
        const src = this.invSlots[0];
        const tr = new StackRequest(1);
        tr.take(src.count, { container: 29, slot: src.slot, stackId: src.stackId }, { container: 60, slot: 0, stackId: 0 });
        tr.withCause(-1);
        this.link.send(tr.build());
        await this.link.flush();
        await new Promise((r) => setTimeout(r, 800));
      }
      return { ok: true, detail: 'Interact open_inventory containerOpen=' + JSON.stringify(this.containerOpen) };
    }
    if (process.env.NC_CLICK_TEST === '1') {
      if (process.env.NC_CLICK_OPENCLOSE === '1') {
        const iw = new Writer();
        iw.u8(0x21); iw.u8(6); iw.varint64(BigInt(this.runtimeEntityId ?? '0')); iw.bool(false);
        this.containerOpen = null;
        this.link.send(iw.end()); await this.link.flush();
        await new Promise((r) => setTimeout(r, 700));
        process.stderr.write('[clicktest] after openinv ' + JSON.stringify(this.containerOpen) + '\n');
        const cw = new Writer();
        cw.u8(0x2f); cw.u8((this.containerOpen as { win: number; type: number } | null)?.win ?? 2); cw.u8(0xf7); cw.bool(false);
        this.link.send(cw.end()); await this.link.flush();
        await new Promise((r) => setTimeout(r, 500));
      }
      const q = (process.env.NC_ANVIL_POS ?? '6,105,52').split(',').map(Number);
      const [ax, ay, az] = [q[0], q[1], q[2]];
      const key = [ax, ay, az].join(',');
      this.blockRids.delete(key);
      await this.sendBatch([`setblock ${ax} ${ay} ${az} air`], { lingerMs: 200 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 200));
      const sbRes = await this.sendBatch([`setblock ${ax} ${ay} ${az} ${process.env.NC_CLICK_BLOCK ?? 'stone_button'}`], { lingerMs: 300 }).catch(() => undefined);
      process.stderr.write('[clicktest] setblock -> ' + JSON.stringify(sbRes) + '\n');
      await new Promise((r) => setTimeout(r, 300));
      let before = 0;
      process.stderr.write('[clicktest] wait start ' + Date.now() + '\n');
      for (let t = 0; t < 8000; t += 100) {
        const v = this.blockRids.get(key);
        if (v !== undefined) { before = v; break; }
        await new Promise((r) => setTimeout(r, 100));
      }
      process.stderr.write('[clicktest] wait end ' + Date.now() + ' before=' + before + '\n');
      const eye: [number, number, number] = [this.selfPos[0], this.selfPos[1], this.selfPos[2]];
      let blockFace = 1;
      if (eye[0] < ax) blockFace = 4; else if (eye[0] > ax + 1) blockFace = 5;
      else if (eye[2] < az) blockFace = 2; else if (eye[2] > az + 1) blockFace = 3;
      else if (eye[1] > ay + 1) blockFace = 1; else if (eye[1] < ay) blockFace = 0;
      const fo: [number, number, number] = blockFace === 4 ? [0, 0.5, 0.5] : blockFace === 5 ? [1, 0.5, 0.5]
        : blockFace === 2 ? [0.5, 0.5, 0] : blockFace === 3 ? [0.5, 0.5, 1]
        : blockFace === 1 ? [0.5, 1, 0.5] : [0.5, 0, 0.5];
      const adx = ax + fo[0] - eye[0], ady = ay + fo[1] - eye[1], adz = az + fo[2] - eye[2];
      this.selfYaw = Math.atan2(-adx, adz) * 180 / Math.PI;
      this.selfPitch = Math.atan2(-ady, Math.sqrt(adx * adx + adz * adz)) * 180 / Math.PI;
      await new Promise((r) => setTimeout(r, 200));
      const ridBig = BigInt(this.runtimeEntityId ?? '0');
      const sendAction = async (action: number, pos: number[], result: number[], face: number) => {
        const aw = new Writer();
        aw.varint(0x24); aw.varint64(ridBig); aw.zigzag(action);
        aw.zigzag(pos[0]); aw.varint(pos[1]); aw.zigzag(pos[2]);
        aw.zigzag(result[0]); aw.varint(result[1]); aw.zigzag(result[2]);
        aw.zigzag(face);
        this.link!.send(aw.end()); await this.link!.flush();
      };
      await sendAction(28, [ax, ay, az], [ax, ay, az], blockFace);
      await new Promise((r) => setTimeout(r, 40));
      {
        const aw = new Writer();
        aw.varint(0x2c); aw.u8(1); aw.varint64(ridBig); aw.f32le(0); aw.bool(true);
        const ss = new TextEncoder().encode('interact');
        aw.varint(ss.length); aw.bytes(ss); aw.u8(1);
        this.link.send(aw.end()); await this.link.flush();
      }
      await new Promise((r) => setTimeout(r, 40));
      const src = this.invSlots[0];
      this.link.send(buildClickBlock([ax, ay, az], before ?? 0, eye, blockFace, src?.netId ?? 0, fo, 0, src?.count ?? 1, src?.blockRt ?? 0));
      await this.link.flush();
      await this.sendUseItemAuthInput(buildClickTransactionPayload([ax, ay, az], before ?? 0, eye, blockFace, src?.netId ?? 0, fo, 0, src?.count ?? 1, src?.blockRt ?? 0));
      await new Promise((r) => setTimeout(r, 40));
      await sendAction(29, [ax, ay, az], [0, 0, 0], 0);
      await new Promise((r) => setTimeout(r, 1000));
      return { ok: true, detail: `click test at ${ax},${ay},${az} before=${before} after=${this.blockRids.get(key)} face=${blockFace}` };
    }
    if (process.env.NC_ANVIL_FLOW === '1') {
      if (process.env.NC_POS) {
        const q = process.env.NC_POS.split(',').map(Number);
        if (q.length === 3 && q.every(Number.isFinite)) this.selfPos = [q[0], q[1], q[2]];
      }
      if (process.env.NC_YAW !== undefined) this.selfYaw = Number(process.env.NC_YAW);
      if (process.env.NC_PITCH !== undefined) this.selfPitch = Number(process.env.NC_PITCH);
      if (process.env.NC_ANVIL_NOTP !== '1') {
        await this.sendBatch(['tp @s ~ ~ ~'], { lingerMs: 200 }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 700));
      }
      const px = Math.floor(this.selfPos[0]) + 2;
      const py = Math.floor(this.selfPos[1]);
      const pz = Math.floor(this.selfPos[2]);
      if (!this.invSlots.length) return { ok: false, detail: 'anvil flow: 背包空' };
      const wantSlot = process.env.NC_SRC_SLOT;
      const src = (wantSlot !== undefined ? this.invSlots.find((x) => String(x.slot) === wantSlot) : undefined) ?? this.invSlots[0];
      const cnt = src.count;
      if (process.env.NC_DEBUG) process.stderr.write('[anvil] src=' + JSON.stringify(src) + '\n');
      const hotbar = src.slot < 9 ? src.slot : 0;
      let ax = px, ay = py, az = pz;
      let rid = Number(process.env.NC_ANVIL_RID ?? 0);
      if (process.env.NC_ANVIL_POS) {
        const q = process.env.NC_ANVIL_POS.split(',').map(Number);
        if (q.length === 3 && q.every(Number.isFinite)) { ax = q[0]; ay = q[1]; az = q[2]; }
      } else {
        await this.sendBatch([`setblock ${px} ${py - 1} ${pz} stone`], { lingerMs: 200 }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 400));
        await this.sendBatch([`setblock ${px} ${py} ${pz} ${process.env.NC_ANVIL_BLOCK ?? 'anvil'}`], { lingerMs: 300 }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 800));
        rid = this.blockRids.get([px, py, pz].join(',')) ?? (await this.waitBlockRid([px, py, pz], 2000)) ?? 0;
      }
      // 选面/看向面中心：照 acacia-bot 的 facing_face + face_point（MIT，见 THIRD-PARTY-NOTICES）。
      const eye: [number, number, number] = [this.selfPos[0], this.selfPos[1], this.selfPos[2]];
      const toC: [number, number, number] = [ax + 0.5 - eye[0], ay + 0.5 - eye[1], az + 0.5 - eye[2]];
      let blockFace = 1;
      if (eye[0] < ax) blockFace = 4; else if (eye[0] > ax + 1) blockFace = 5;
      else if (eye[2] < az) blockFace = 2; else if (eye[2] > az + 1) blockFace = 3;
      else if (eye[1] > ay + 1) blockFace = 1; else if (eye[1] < ay) blockFace = 0;
      const faceOff: [number, number, number] = blockFace === 4 ? [0, 0.5, 0.5] : blockFace === 5 ? [1, 0.5, 0.5]
        : blockFace === 2 ? [0.5, 0.5, 0] : blockFace === 3 ? [0.5, 0.5, 1]
        : blockFace === 1 ? [0.5, 1, 0.5] : [0.5, 0, 0.5];
      const fp: [number, number, number] = [ax + faceOff[0], ay + faceOff[1], az + faceOff[2]];
      const adx = fp[0] - eye[0], ady = fp[1] - eye[1], adz = fp[2] - eye[2];
      this.selfYaw = Math.atan2(-adx, adz) * 180 / Math.PI;
      this.selfPitch = Math.atan2(-ady, Math.sqrt(adx * adx + adz * adz)) * 180 / Math.PI;
      await new Promise((r) => setTimeout(r, 150));
      if (process.env.NC_ANVIL_OPENINV === '1') {
        const iw = new Writer();
        iw.u8(0x21); iw.u8(6); iw.varint64(BigInt(this.runtimeEntityId ?? '0')); iw.bool(false);
        this.containerOpen = null;
        this.link.send(iw.end()); await this.link.flush();
        await new Promise((r) => setTimeout(r, 700));
        process.stderr.write('[container after openinv] ' + JSON.stringify(this.containerOpen) + '\n');
      }
      const ridBig = BigInt(this.runtimeEntityId ?? '0');
      const sendAction = async (action: number, pos: number[], result: number[], face: number) => {
        const aw = new Writer();
        aw.varint(0x24); aw.varint64(ridBig); aw.zigzag(action);
        aw.zigzag(pos[0]); aw.varint(pos[1]); aw.zigzag(pos[2]);
        aw.zigzag(result[0]); aw.varint(result[1]); aw.zigzag(result[2]);
        aw.zigzag(face);
        this.link!.send(aw.end()); await this.link!.flush();
      };
      // StartItemUseOn 的 result_position：方块类物品 -> 要放置的相邻格，普通物品 -> 点击的方块
      const faceOffDelta: [number, number, number] = blockFace === 4 ? [-1, 0, 0] : blockFace === 5 ? [1, 0, 0]
        : blockFace === 2 ? [0, 0, -1] : blockFace === 3 ? [0, 0, 1] : blockFace === 1 ? [0, 1, 0] : [0, -1, 0];
      const resPos: [number, number, number] = src.blockRt !== 0
        ? [ax + faceOffDelta[0], ay + faceOffDelta[1], az + faceOffDelta[2]] : [ax, ay, az];
      // 选槽：MobEquipment(0x1f) 带真实物品，selected_slot = 源槽
      {
        const mw = new Writer();
        mw.varint(0x1f); mw.varint64(ridBig);
        mw.zigzag(src.netId); mw.u16le(src.count); mw.varint(0); mw.u8(0); mw.zigzag(src.blockRt);
        mw.varint(src.extra.length); mw.bytes(src.extra);
        mw.u8(src.slot); mw.u8(src.slot); mw.u8(0);
        this.link.send(mw.end()); await this.link.flush();
        await new Promise((r) => setTimeout(r, 80));
      }
      await sendAction(28, [ax, ay, az], resPos, blockFace);
      await new Promise((r) => setTimeout(r, 40));
      {
        const aw = new Writer();
        aw.varint(0x2c); aw.u8(1); aw.varint64(ridBig); aw.f32le(0); aw.bool(true);
        const ss = new TextEncoder().encode('interact');
        aw.varint(ss.length); aw.bytes(ss); aw.u8(1);
        this.link.send(aw.end()); await this.link.flush();
      }
      await new Promise((r) => setTimeout(r, 40));
      this.link.send(buildClickBlock([ax, ay, az], rid, eye, blockFace,
        src.netId, faceOff, hotbar, cnt, src.blockRt, src.extra));
      await this.link.flush();
      if (process.env.NC_NO_AUTHTX !== '1') {
        await this.sendUseItemAuthInput(buildClickTransactionPayload([ax, ay, az], rid, eye, blockFace,
          src.netId, faceOff, hotbar, cnt, src.blockRt));
      }
      await new Promise((r) => setTimeout(r, 40));
      await sendAction(29, [ax, ay, az], [0, 0, 0], 0);
      await new Promise((r) => setTimeout(r, 1200));
      const r1 = new StackRequest(1);
      r1.take(cnt, { container: 29, slot: src.slot, stackId: src.stackId }, { container: 60, slot: 0, stackId: 0 });
      r1.withCause(-1);
      this.link.send(r1.build());
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 300));
      const r2 = new StackRequest(2);
      r2.place(cnt, { container: 60, slot: 0, stackId: src.stackId }, { container: 0, slot: 1, stackId: 0 });
      r2.withCause(-1);
      this.link.send(r2.build());
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 300));
      // req3: optional + consume + place + custom_names + cause=3
      const w = new Writer();
      w.varint(147); w.varint(1); w.varint(13); w.varint(3);
      w.u8(15); w.varint(0); w.u32le(0);                       // optional recipe 0, filtered index 0
      w.u8(5); w.u8(cnt);                                     // consume
      w.u8(0); w.u8(0); w.u8(1); w.zigzag(src.stackId);       // src anvil_input(0) slot1 stack
      w.u8(1); w.u8(cnt);                                     // place
      w.u8(61); w.u8(0); w.u8(50); w.zigzag(-7);              // src created output
      w.u8(12); w.u8(0); w.u8(src.slot); w.zigzag(0);               // dst hotbar_and_inventory（放回 take 的那个槽）
      w.varint(1); w.varint(7);
      w.bytes(new TextEncoder().encode('ABCDEFG'));
      w.u32le(3);                                              // cause = 3 (anvil_text)
      this.link.send(w.end());
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
      return { ok: true, detail: `anvil flow src=${src.slot} stack=${src.stackId} count=${cnt}` };
    }
    if (process.env.NC_ANVIL_OPEN === '1') {
      const px = Math.floor(this.selfPos[0]) + 2;
      const py = Math.floor(this.selfPos[1]);
      const pz = Math.floor(this.selfPos[2]);
      // 铁砧是重力方块：先在下面垫石头，再放铁砧，否则会掉下去。
      await this.sendBatch([`setblock ${px} ${py - 1} ${pz} stone`], { lingerMs: 200 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 400));
      await this.sendBatch([`setblock ${px} ${py} ${pz} ${process.env.NC_ANVIL_BLOCK ?? 'anvil'}`], { lingerMs: 300 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 800));
      const rid = this.blockRids.get([px, py, pz].join(',')) ?? (await this.waitBlockRid([px, py, pz], 2000)) ?? 0;
      this.containerOpen = null;
      this.link.send(buildClickBlock([px, py, pz], rid, [this.selfPos[0], this.selfPos[1] + 1, this.selfPos[2]], 1));
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 1200));
      if (process.env.NC_ANVIL_MOVE === '1' && this.invSlots.length) {
        const src = this.invSlots[0];
        const req = new StackRequest(1);
        req.take(1, { container: 29, slot: src.slot, stackId: src.stackId },
                    { container: 0, slot: 0, stackId: 0 });
        req.withCause(-1);
        this.link.send(req.build());
        await this.link.flush();
        await new Promise((r) => setTimeout(r, 800));
      }
      return { ok: true, detail: `anvil ${px},${py},${pz} rid=${rid} containerOpen=${JSON.stringify(this.containerOpen)}` };
    }
    if (process.env.NC_CRAFTSCAN === '1') {
      // craft_creative 扫 item_id：只有 craft_creative 一个动作
      for (let i = 0; i < 64; i += 1) {
        const w = new Writer();
        w.varint(147); w.varint(1); w.varint(4 * (i + 1) + 1); w.varint(1);
        w.u8(14); w.varint(i); w.u8(1); w.varint(0); w.u32le(0xffffffff);
        this.link.send(w.end());
      }
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 2500));
      return { ok: true, detail: 'craftscan item_id 0..63' };
    }
    if (process.env.NC_STACK_MOVE === '1' && this.invSlots.length) {
      const wantSlot = process.env.NC_MOVE_SRC;
      const src = (wantSlot !== undefined ? this.invSlots.find((x) => String(x.slot) === wantSlot) : undefined) ?? this.invSlots[0];
      const occupied = new Set(this.invSlots.map((x) => x.slot));
      let dst = Number(process.env.NC_MOVE_DST ?? -1);
      if (!(dst >= 0)) { dst = 0; while (occupied.has(dst)) dst += 1; }
      const count = Number(process.env.NC_MOVE_COUNT ?? 1);
      const req = new StackRequest(1);
      req.take(count, { container: 29, slot: src.slot, stackId: src.stackId },
                      { container: 29, slot: dst, stackId: 0 });
      req.withCause(-1);
      this.link.send(req.build());
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
      return { ok: true, detail: `move ${count} slot${src.slot}(stack ${src.stackId}) -> slot${dst}` };
    }
    if (process.env.NC_STACK_SCAN === '1' && this.autoSlot) {
      for (let i = 0; i < 36; i += 1) {
        const req = new StackRequest(i + 1);
        req.take(1, { container: 29, slot: i, stackId: this.autoSlot.stackId },
                    { container: 60, slot: 0, stackId: 0 });
        req.withCause(-1);
        this.link.send(req.build());
      }
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 2500));
      return { ok: true, detail: 'scan slots 0..35 with stack ' + this.autoSlot.stackId };
    }
    if (process.env.NC_STACK_AUTO === '1' && this.autoSlot) {
      const req = new StackRequest(1);
      req.take(1, { container: 29, slot: 1, stackId: this.autoSlot.stackId },
                  { container: Number(process.env.NC_DST_CONTAINER ?? 59), slot: 0, stackId: 0 });
      req.withCause(-1);
      this.link.send(req.build());
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
      return { ok: true, detail: 'auto take slot0 stack ' + this.autoSlot.stackId };
    }
    if (process.env.NC_STACK_RAW) {
      // 把捕获到的客户端 147 包原样发出去（验证服务端是否接受这个真实的字节序列）
      const raw = Uint8Array.from(Buffer.from(process.env.NC_STACK_RAW, 'hex'));
      this.link.send(raw);
      await this.link.flush();
      await new Promise((r) => setTimeout(r, 800));
      return { ok: true, detail: 'sent raw ItemStackRequest (' + raw.length + ' bytes)' };
    }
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
    // The skin id in SyncUsingMod must match the one already signed into clientData. The
    // template-less login uses Standard_Custom, while an official client sends its real id.
    let skinId = '';
    try {
      const parts = this.identity!.clientData.split('.');
      const data = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as { SkinId?: unknown };
      if (typeof data.SkinId === 'string') skinId = data.SkinId;
    } catch {
      /* keep the empty default */
    }
    const messages = joinSequence({
      uid: this.o.uid ?? uidFromChain(this.identity!),
      entityUniqueId: this.entityUniqueId,
      skinId,
      skinItemId: null,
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
      link.send(new Uint8Array([0x81, 0x01, process.env.NC_CACHE_STATUS_ENABLED === '1' ? 0x01 : 0x00]));
    }
    await link.flush();
    // 这里**不能**启动 PlayerAuthInput：join 序列刚发完、服务端还没 ready，此时发完整
    // auth input 会被判违规（Disconnect(180)）。等下面 ready 之后再启动。
    // 等"命令通道就绪"：服务端发来第一条 PyRpc（权限表）之前发命令会被忽略，
    // 可用客户端也是等到这一步才执行初始化命令。
    if (this.lost) throw new Error('连接在进服时断开');
    await new Promise<void>((resolve) => {
      this.ready = resolve;
      setTimeout(resolve, Number(process.env.NC_READY_TIMEOUT_MS ?? 12000));
    });
    this.ready = null;
    if (this.lost) throw new Error('连接在进服时断开');
    this.joined = true;
    this.startAuthTicker();
    // 进服后立刻声明手持状态，避免服务端用默认值渲染"手里拿着东西"。
    if (this.runtimeEntityId && this.link) {
      this.link.send(buildMobEquipment(this.runtimeEntityId, 0));
      // Interact(mouse_over_entity, target 0, has_position=false) —— 抓包客户端进服发过一个
      {
        const iw = new Writer();
        iw.u8(0x21); iw.u8(4); iw.varint64(0n); iw.bool(false);
        this.link.send(iw.end());
      }
      // 一轮 SubChunkRequest：请求玩家所在子区块（抓包客户端进服后也在发）
      if (process.env.NC_JOIN_SUBCHUNK !== '0') {
        const cx = Math.floor(this.selfPos[0] / 16) & 0xff;
        const cy = Math.floor(this.selfPos[1] / 16) & 0xff;
        const cz = Math.floor(this.selfPos[2] / 16) & 0xff;
        const sw = new Writer();
        sw.varint(175); sw.zigzag(0);
        sw.zigzag(0); sw.zigzag(0); sw.zigzag(0);
        sw.u32le(1);
        sw.u8(cx); sw.u8(cy); sw.u8(cz);
        this.link.send(sw.end());
      }
      // 网易自定义 id 312/321（标准表里没有；抓包里各出现 2 次）——先照抓包原样发一遍看反应
      if (process.env.NC_JOIN_NETEASE_EXTRA !== '0') {
        this.link.send(new Uint8Array([0xb8, 0x02, 0x02, 0x00]));      // 312: 02 00
        this.link.send(new Uint8Array([0xc1, 0x02, 0x00, 0x01, 0x00])); // 321: 00 01 00
        this.link.send(new Uint8Array([0xb8, 0x02, 0x04, 0x00]));      // 312: 04 00
      }
      // 236 的 UID 来自本次登录。无有效 UID 时跳过，不使用采集样本的账号。
      if (process.env.NC_JOIN_236 !== '0') {
        const info = clientInfo236(this.o.uid ?? uidFromChain(this.identity!));
        if (info) this.link.send(info);
      }
      await this.link.flush();
    }
    const mode = await this.ensureCreativeFlight().catch((err) => ({ ok: false, detail: err instanceof Error ? err.message : String(err) }));
    if (!mode.ok) process.stderr.write(`[mode] ${mode.detail}\n`);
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
        let bits = DEFAULT_INPUT_DATA;
        if (this.pendingHandledTeleport) { bits |= 1n << 37n; this.pendingHandledTeleport = false; }
        if (this.creativeFlightRequested) {
          bits |= 1n << 42n;
          if (this.abilitySnapshot && !this.abilitySnapshot.flying && Date.now() - this.lastFlightRequestAt > 1000) {
            this.requestFlyingAbility();
          }
        }
        this.link.send(buildPlayerAuthInput({
          pitch: this.selfPitch,
          yaw: this.selfYaw,
          position: this.selfPos,
          tick: this.authTick,
          inputData: bits,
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
  /** 最近一次铁砧改名第 3 条响应的 containers（含新 item_stack_id）。 */
  private lastAnvilContainers: StackResponseItem[] = [];
  /** 收到 MovePlayer(19) 后，下一帧 PlayerAuthInput 要置 handled_teleport 位（bit37）。 */
  private pendingHandledTeleport = false;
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
  /** Set after /gamemode creative and a RequestAbility(184) flying request. */
  private creativeFlightRequested = false;
  private abilitySnapshot: AbilitiesSnapshot | null = null;
  private lastFlightRequestAt = 0;
  /** `NC_SIGN_ECHO` 判别实验用：最近一次收到的编辑态 56 原文。 */
  private lastEditorPacket: Uint8Array | null = null;
  /** NC_STACK_AUTO 用：从 window 0 的 InventoryContent 里取的第一个非空槽位（stack_id）。 */
  private autoSlot: { slot: number; stackId: number } | null = null;
  /** window 0 的槽位快照（slot → 非空物品的 stack_id / count）。 */
  private invSlots: InvSlot[] = [];
  /** 刚进服时的完整 window0 快照（36 格）；后续的局部快照不能拿来判断哪些槽是空的。 */
  private joinInvSlots: InvSlot[] | null = null;
  private consoleSession: ConsoleSessionState | null = null;
  private targetTickingActive = false;
  private targetTickNames: string[] = [];
  /** window0 内容包序号；用于确认 replaceitem 的结果不是上一包残留。 */
  private invSeq = 0;
  /** 最近一次 ContainerOpen（0x2e）的窗口信息。 */
  private containerOpen: { win: number; type: number } | null = null;
  /** 控制台容器打开/回读的重试计数，供游戏内面板显示。 */
  private containerOpenRetries = 0;
  /** 已打开容器窗口的内容槽位（来自 InventoryContent 的非 0 窗口）。 */
  private containerSlots: Array<{ slot: number; count: number; stackId: number; netId: number; blockRt: number; extra: Uint8Array }> = [];

  /**
   * 点击一个方块并等待 ContainerOpen。
   *
   * `held` 用于背包快照已经过期（例如铁砧界面打开时服务端清过 window0、关闭后又不补发）的情况：
   * 手持物品的 id/元数据不变，只有服务端分配的 stackId 变了，而 ClickBlock 不需要 stackId。
   */
  private async openAt(p: [number, number, number], held?: { slot: number; count: number; netId: number; blockRt: number; extra: Uint8Array }, opts?: { keepHeld?: boolean; allowRidZero?: boolean; ridOverride?: number }): Promise<{ win: number; type: number } | null> {
    if (!this.link) return null;
    const t0 = Date.now();
    let src = held ?? this.invSlots[0];
    if (!src) { if (process.env.NC_DEBUG) process.stderr.write('[openAt] no inv src\n'); return null; }
    const [ax, ay, az] = p;
    const rid = opts?.ridOverride ?? this.blockRids.get(p.join(',')) ?? (await this.waitBlockRid(p, opts?.allowRidZero ? 600 : 2000)) ?? 0;
    if (!rid && !opts?.allowRidZero) { if (process.env.NC_DEBUG) process.stderr.write('[openAt] no rid for ' + p.join(',') + '\n'); return null; }
    const eye: [number, number, number] = [this.selfPos[0], this.selfPos[1], this.selfPos[2]];
    let face = 1;
    if (eye[0] < ax) face = 4; else if (eye[0] > ax + 1) face = 5;
    else if (eye[2] < az) face = 2; else if (eye[2] > az + 1) face = 3;
    else if (eye[1] > ay + 1) face = 1; else if (eye[1] < ay) face = 0;
    const off: [number, number, number] = face === 4 ? [0, 0.5, 0.5] : face === 5 ? [1, 0.5, 0.5]
      : face === 2 ? [0.5, 0.5, 0] : face === 3 ? [0.5, 0.5, 1]
      : face === 1 ? [0.5, 1, 0.5] : [0.5, 0, 0.5];
    const fp = [ax + off[0], ay + off[1], az + off[2]] as [number, number, number];
    const adx = fp[0] - eye[0]; const ady = fp[1] - eye[1]; const adz = fp[2] - eye[2];
    if (process.env.NC_DEBUG) process.stderr.write(`[openAt] pos=${p.join(',')} rid=${rid} eye=${eye.join(',')} face=${face}\n`);
    this.selfYaw = Math.atan2(-adx, adz) * 180 / Math.PI;
    this.selfPitch = Math.atan2(-ady, Math.sqrt(adx * adx + adz * adz)) * 180 / Math.PI;
    await new Promise((r) => setTimeout(r, 70));
    const ridBig = BigInt(this.runtimeEntityId ?? '0');
    const sendAction = async (action: number, pos: number[], result: number[], fc: number) => {
      const aw = new Writer();
      aw.varint(0x24); aw.varint64(ridBig); aw.zigzag(action);
      aw.zigzag(pos[0]); aw.varint(pos[1]); aw.zigzag(pos[2]);
      aw.zigzag(result[0]); aw.varint(result[1]); aw.zigzag(result[2]);
      aw.zigzag(fc);
      this.link!.send(aw.end()); await this.link!.flush();
    };
    const sendEquipment = async (stack: typeof src) => {
      const slot = stack.slot < 9 ? stack.slot : 0;
      if (process.env.NC_DEBUG) process.stderr.write(`[openAt] equipment +${Date.now() - t0}ms slot=${slot} net=${stack.netId} extra=${stack.extra.length}\n`);
      const mw = new Writer();
      mw.varint(0x1f); mw.varint64(ridBig);
      if (stack.netId === 0) {
        mw.zigzag(0);             // 空手：ItemInstance 只有 NetworkID=0
      } else {
        mw.zigzag(stack.netId); mw.u16le(stack.count); mw.varint(0); mw.u8(0); mw.zigzag(stack.blockRt);
        mw.varint(stack.extra.length); mw.bytes(stack.extra);
      }
      mw.u8(slot); mw.u8(slot); mw.u8(0);
      this.link!.send(mw.end()); await this.link!.flush();
      await new Promise((r) => setTimeout(r, 35));
    };
    // 背包快照可能在关界面/传送之后才补发。先用旧快照选一下槽，服务端会回新的 window0；
    // 等到新快照后再选一次，点击里带的才是改名物品的当前 NBT。
    const refreshHeld = () => {
      const live = this.invSlots.find((x) => x.slot === src.slot) ?? this.invSlots[0];
      if (live) src = live;
    };
    if (!opts?.keepHeld) {
      refreshHeld();
      if (!this.invSlots.length) {
        await sendEquipment(src);
        const deadline = Date.now() + Number(process.env.NC_INV_WAIT_MS ?? 800);
        while (Date.now() < deadline && !this.invSlots.length) await new Promise((r) => setTimeout(r, 25));
        refreshHeld();
      }
    }
    await sendEquipment(src);
    const hotbar = src.slot < 9 ? src.slot : 0;
    if (process.env.NC_DEBUG) process.stderr.write(`[openAt] click +${Date.now() - t0}ms held slot=${src.slot} net=${src.netId} extra=${src.extra.length} inv=${this.invSlots.length}\n`);
    await sendAction(28, [ax, ay, az], [ax, ay, az], face);
    await new Promise((r) => setTimeout(r, 20));
    {
      const aw = new Writer();
      aw.varint(0x2c); aw.u8(1); aw.varint64(ridBig); aw.f32le(0); aw.bool(true);
      const ss = new TextEncoder().encode('interact');
      aw.varint(ss.length); aw.bytes(ss); aw.u8(1);
      this.link.send(aw.end()); await this.link.flush();
    }
    await new Promise((r) => setTimeout(r, 20));
    this.containerOpen = null;
    this.link.send(buildClickBlock([ax, ay, az], rid, eye, face, src.netId, off, hotbar, src.count, src.blockRt, src.extra));
    await this.link.flush();
    await new Promise((r) => setTimeout(r, 20));
    await sendAction(29, [ax, ay, az], [0, 0, 0], 0);
    for (let t = 0; t < 2500; t += 25) {
      if (this.containerOpen) return this.containerOpen;
      await new Promise((r) => setTimeout(r, 25));
    }
    return null;
  }

  /** 控制台整合：容器→背包→铁砧改名→放回容器→clone 到目标→清理。 */
  async consoleImportDemo(name: string, target: [number, number, number], itemId = 'minecraft:diamond'): Promise<{ ok: boolean; detail: string }> {
    if (!this.link) return { ok: false, detail: 'not joined' };
    for (let t = 0; t < 3000 && !this.invSlots.length; t += 100) await new Promise((r) => setTimeout(r, 100));
    // 留下进服时的完整背包快照。后面铁砧/局部刷新只带部分槽位，不能拿它判断哪些槽是空的。
    const initialInv = this.invSlots.slice();
    const layout = makeConsoleLayout(target, target);
    const [cx, cy, cz] = layout.container;
    const floorBlock = process.env.NC_CONSOLE_FLOOR ?? CONSOLE_FLOOR_BLOCK;
    let buildCommands: string[];
    try {
      buildCommands = buildConsoleCommands(layout, floorBlock);
    } catch (error) {
      return { ok: false, detail: 'console: ' + (error instanceof Error ? error.message : String(error)) };
    }
    await this.sendBatch(buildCommands, { lingerMs: 150 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    // 强制一次方块变更以触发 UpdateBlock（同方块 setblock 会被拒、没有更新）
    this.blockRids.delete([cx, cy, cz].join(','));
    await this.sendBatch([`setblock ${cx} ${cy} ${cz} air`], { lingerMs: 100 }).catch(() => undefined);
    await this.sendBatch([`setblock ${cx} ${cy} ${cz} chest`], { lingerMs: 100 }).catch(() => undefined);
    // 铁砧同样强制一次变更拿 rid
    const [ax2, ay2, az2] = layout.anvil;
    this.blockRids.delete([ax2, ay2, az2].join(','));
    await this.sendBatch([`setblock ${ax2} ${ay2} ${az2} air`], { lingerMs: 100 }).catch(() => undefined);
    await this.sendBatch([`setblock ${ax2} ${ay2} ${az2} anvil`], { lingerMs: 100 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    // 传到工作台中央（站在平台地板上）：远端区块不会加载，铁砧/容器也点不到。
    const landed = await this.moveTo([layout.anvil[0] + 2, cy, layout.anvil[2]]);
    if (!landed) return { ok: false, detail: 'console: 没能传送到工作台' };
    // 平台自检：地板、铁砧正下方的支撑、铁砧本身都要在位；铁砧少一格支撑就会往下掉。
    const platformChecks = await this.sendBatch([
      `testforblock ${layout.anvil.join(' ')} minecraft:anvil`,
      `testforblock ${layout.anvil[0]} ${layout.anvil[1] - 1} ${layout.anvil[2]} ${floorBlock}`,
    ], { lingerMs: 100 }).catch(() => null);
    const platformSummary = platformChecks?.map((r) => r.outcome).join(',') ?? 'no-receipt';
    if (process.env.NC_DEBUG) process.stderr.write(`[console] platform floor=${floorBlock} checks=${platformSummary}\n`);
    if (!platformChecks || platformChecks[0]?.outcome !== 'ok' || platformChecks[1]?.outcome !== 'ok') {
      return { ok: false, detail: `console: 平台自检失败 floor=${floorBlock} checks=${platformSummary}` };
    }
    await this.sendBatch([`replaceitem block ${cx} ${cy} ${cz} slot.container 0 ${itemId} 1 0`], { lingerMs: 120 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 250));
    // 固定用热键栏最后一个槽（清空后放物品）——点击事务需要手持物品与选中槽一致
    const hs = 8;
    await this.sendBatch([`replaceitem entity @s slot.hotbar ${hs} air 1 0`], { lingerMs: 100 }).catch(() => undefined);
    await this.sendBatch([`replaceitem entity @s slot.hotbar ${hs} ${itemId} 1 0`], { lingerMs: 120 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 500));
    for (let t = 0; t < 2000; t += 100) {
      if (this.invSlots.some((x) => x.slot === hs)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (process.env.NC_DEBUG) process.stderr.write('[console] before rename hs=' + hs + ' slots=' + JSON.stringify(this.invSlots.map((x) => ({ s: x.slot, net: x.netId, n: x.count, sid: x.stackId }))) + '\n');
    const heldBeforeRename = this.invSlots.find((x) => x.slot === hs) ?? this.invSlots[0];
    if (!heldBeforeRename) return { ok: false, detail: 'console: replaceitem 后没看到热键栏物品' };
    // 改名会改掉 hs 槽物品的 NBT，旧快照不能再拿去发点击。准备另一个没被改过的热键栏槽：
    // 优先用初始快照里真实存在的物品，没有再找一个初始空槽切空手。
    const fallbackHeld = initialInv.find((x) => x.slot < 9 && x.slot !== hs && x.netId !== 0)
      ?? (() => {
        const empty = Array.from({ length: 9 }, (_, s) => s).find((s) => s !== hs && !initialInv.some((x) => x.slot === s));
        return empty === undefined ? undefined : { slot: empty, count: 0, netId: 0, blockRt: 0, extra: new Uint8Array() };
      })();
    const ren = await this.anvilRename(name, { slot: hs, pos: layout.anvil });
    if (!ren.ok) return { ok: false, detail: 'console: ' + ren.detail };
    // 关闭铁砧界面：界面开着时服务端会把 window0 内容置空
    {
      const cw = new Writer();
      cw.u8(0x2f); cw.u8((this.containerOpen as { win: number } | null)?.win ?? 2); cw.u8(0xf7); cw.bool(false);
      this.link.send(cw.end()); await this.link.flush();
    }
    await new Promise((r) => setTimeout(r, 300));
    // 关界面后服务端可能补一份 window0 背包快照（含新 NBT 与新 stackId）；等一小会儿。
    // 不要用 replaceitem 去“触发”：实测空槽命令会让服务端回一份空的 window0，把快照清掉。
    for (let t = 0; t < 300 && !this.invSlots.some((x) => x.slot === hs); t += 50) await new Promise((r) => setTimeout(r, 50));
    if (process.env.NC_DEBUG) process.stderr.write('[console] after rename+close slots=' + JSON.stringify(this.invSlots.map((x) => ({ s: x.slot, net: x.netId, n: x.count, sid: x.stackId, x: x.extra.length }))) + '\n');
    const di = this.invSlots.find((x) => x.slot === hs) ?? this.invSlots[0];
    // 服务端可能不再补发 window0，但第 3 条 148 一定带回改名物品的新 stackId / 槽位。
    const fromResp = pickRenamedInventoryStack(this.lastAnvilContainers, hs, name);
    if (!di && !fromResp) return { ok: false, detail: 'console: 背包里没找到改完名的物品' };
    const itemInfo = fromResp
      ? { slot: fromResp.slot, count: fromResp.count, stackId: fromResp.stackId }
      : { slot: di!.slot, count: di!.count, stackId: di!.stackId };
    if (process.env.NC_DEBUG) process.stderr.write('[console] rename result=' + JSON.stringify(itemInfo) + ' resp=' + JSON.stringify(this.lastAnvilContainers) + '\n');
    // 改名物品的 NBT 已变；旧快照拿去点击会被服务端当成不一致（实测只回一份 window0，不开箱）。
    // 只有拿到与 148 同 stackId 的新快照才用它开箱，否则改拿一个没改过的热键栏物品点箱子。
    let opened2;
    if (di && fromResp && di.stackId === fromResp.stackId) {
      opened2 = await this.openAt(layout.container, di);
    } else if (fallbackHeld) {
      if (process.env.NC_DEBUG) process.stderr.write('[console] 用未改动的热键栏槽 ' + fallbackHeld.slot + ' 开箱\n');
      opened2 = await this.openAt(layout.container, fallbackHeld, { keepHeld: true });
    } else {
      opened2 = await this.openAt(layout.container, di ?? heldBeforeRename);
    }
    if (!opened2) return { ok: false, detail: 'console: 没打开容器' };
    await new Promise((r) => setTimeout(r, 400));
    const p1 = new StackRequest(3).take(itemInfo.count, { container: 29, slot: itemInfo.slot, stackId: itemInfo.stackId }, { container: 60, slot: 0, stackId: 0 }).withCause(-1);
    this.link.send(p1.build()); await this.link.flush();
    const p1r = await this.awaitStackResponse(2500);
    if (!p1r || p1r.status !== 0) return { ok: false, detail: 'console: put-take status=' + (p1r ? p1r.status : 'timeout') };
    // 箱子 slot 0 开头用 replaceitem 放了一颗普通钻石做对照；丢进非空槽会回 status=50。
    const p2 = new StackRequest(4).place(itemInfo.count, { container: 60, slot: 0, stackId: itemInfo.stackId }, { container: 7, slot: 1, stackId: 0 }).withCause(-1);
    this.link.send(p2.build()); await this.link.flush();
    const p2r = await this.awaitStackResponse(2500);
    if (!p2r || p2r.status !== 0) return { ok: false, detail: 'console: put-place status=' + (p2r ? p2r.status : 'timeout') };
    await this.sendBatch([cloneCommand(layout.container, target)], { lingerMs: 150 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
    await this.sendBatch(cleanupConsoleCommands(layout), { lingerMs: 150 }).catch(() => undefined);
    return { ok: true, detail: `consoleImport ok name=${name} target=${target.join(',')} hotbar=${hs}` };
  }

  // ---- 固定控制台：稳定的槽位、读取与清理工具 ----

  private async closeCurrentContainer(waitMs = 150): Promise<void> {
    if (!this.link || !this.containerOpen) return;
    const win = (this.containerOpen as { win: number }).win;
    const cw = new Writer();
    cw.u8(0x2f); cw.u8(win); cw.u8(0xf7); cw.bool(false);
    this.link.send(cw.end()); await this.link.flush();
    this.containerOpen = null;
    await new Promise((r) => setTimeout(r, waitMs));
  }

  /**
   * 只替换一个保留的热键栏槽，并等这一轮 window0 里真的出现该槽。
   * 不能从旧快照里找空槽/开箱物品：连续工作台任务时 window0 可能只含一个槽，
   * 那样会把真实物品误当空槽或把已经搬走的物品当手持物。
   */
  private async setHotbarItemAndRead(slot: number, id: string, count: number, data: number): Promise<InvSlot | undefined> {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const seq = this.invSeq;
    await this.sendBatch([
      `replaceitem entity @s slot.hotbar ${slot} air 1 0`,
      `replaceitem entity @s slot.hotbar ${slot} ${id} ${count} ${data}`,
    ], { lingerMs: 0 }).catch(() => undefined);
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (this.invSeq > seq) {
        const found = this.invSlots.find((v) => v.slot === slot && v.netId !== 0);
        if (found) return found;
      }
      await wait(20);
    }
    return undefined;
  }

  /** 打开一个容器并读取它的全部非空槽；UI/运行时 ID 竞争时重试。 */
  private async readChestContent(pos: [number, number, number], held: InvSlot, ridOverride?: number): Promise<InvSlot[] | null> {
    if (!this.link || !this.joined) return null;
    this.containerSlots = [];
    let opened: { win: number; type: number } | null = null;
    for (let attempt = 1; attempt <= 5 && !opened; attempt += 1) {
      await this.closeCurrentContainer(60).catch(() => undefined);
      // A delayed UpdateBlock can change the RID while we retry; recompute each time.
      const currentRid = this.blockRids.get(pos.join(','));
      const candidates = [currentRid, ridOverride].filter((v, i, all): v is number => v !== undefined && all.indexOf(v) === i);
      const candidate = candidates.length ? candidates[(attempt - 1) % candidates.length] : undefined;
      opened = await this.openAt(pos, held, { keepHeld: true, ...(candidate !== undefined ? { ridOverride: candidate } : {}) });
      if (!opened) {
        this.containerOpenRetries += 1;
        process.stderr.write(`[console] 容器打开失败，重试 ${attempt}/5：${pos.join(',')}\n`);
        if (process.env.NC_DEBUG) {
          process.stderr.write(`[read] candidate=${candidate ?? 'none'} ridOverride=${ridOverride ?? 'none'} blockRids=${this.blockRids.get(pos.join(',')) ?? 'none'} open=${JSON.stringify(this.containerOpen)} self=${this.selfPos.map(n => n.toFixed(2)).join(',')}\n`);
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    if (!opened) return null;
    let slots: InvSlot[] | null = null;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (this.containerSlots.length) { slots = this.containerSlots.slice(); break; }
      await new Promise((r) => setTimeout(r, 50));
    }
    await this.closeCurrentContainer();
    return slots;
  }

  /** 把容器方块放好并等到它的 UpdateBlock runtime id；同状态重复 setblock 不会推 UpdateBlock。 */
  private async placeChestSource(pos: [number, number, number], block: ConsoleContainerTask['block']): Promise<number | undefined> {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const key = pos.join(',');
    this.blockRids.delete(key);
    await this.sendBatch([`setblock ${pos.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
    await wait(90);
    this.blockRids.delete(key);
    await this.sendBatch([`setblock ${pos.join(' ')} ${block.id}${fmtStates(block.states)}`], { lingerMs: 0 }).catch(() => undefined);
    await wait(140);
    return (await this.waitBlockRid(pos, 2500)) ?? this.blockRids.get(key);
  }

  private slotSnapshotEqual(a: InvSlot, b: InvSlot): boolean {
    if (a.slot !== b.slot || a.count !== b.count || a.netId !== b.netId || a.blockRt !== b.blockRt) return false;
    if (a.extra.length !== b.extra.length) return false;
    for (let i = 0; i < a.extra.length; i++) if (a.extra[i] !== b.extra[i]) return false;
    return true;
  }

  private chestContentsMatch(expected: InvSlot[], actual: InvSlot[]): { ok: boolean; detail: string } {
    const a = [...expected].sort((x, y) => x.slot - y.slot);
    const b = [...actual].sort((x, y) => x.slot - y.slot);
    if (a.length !== b.length) return { ok: false, detail: `槽数不一致 expected=${a.length} actual=${b.length}` };
    for (let i = 0; i < a.length; i++) {
      if (!this.slotSnapshotEqual(a[i], b[i])) {
        return { ok: false, detail: `槽 ${a[i].slot} 不一致 expected=(net=${a[i].netId},n=${a[i].count},x=${a[i].extra.length}) actual=(net=${b[i].netId},n=${b[i].count},x=${b[i].extra.length})` };
      }
    }
    return { ok: true, detail: `槽位回读一致 (${a.length} 个非空槽)` };
  }

  /** Compare a block-entity tag's Items list with the nested spec we built (recursive). */
  private validateNestedContainerNbt(tag: Nbt | null | undefined, nested: NestedContainerSpec): { ok: boolean; detail: string } {
    if (!tag || tag.t !== 'compound' || tag.v.Items?.t !== 'list') return { ok: false, detail: '缺少嵌套容器 Items NBT' };
    const inventory = containerItems(tag.v.Items);
    for (const expected of nested.items) {
      const got = inventory[`slot.container:${expected.slot}`];
      if (!got) return { ok: false, detail: `嵌套槽 ${expected.slot} 缺失` };
      if (got.id !== expected.id || got.count !== expected.count || got.data !== expected.data) {
        return { ok: false, detail: `嵌套槽 ${expected.slot} 物品不一致` };
      }
      if (expected.nested) {
        const itemRaw = got.rawNbt?.t === 'compound' ? got.rawNbt.v : undefined;
        const rawTag = itemRaw?.tag;
        let inner: Nbt | undefined;
        if (rawTag?.t === 'compound') {
          inner = rawTag.v.Items?.t === 'list'
            ? rawTag
            : rawTag.v.BlockEntityTag?.t === 'compound'
              ? rawTag.v.BlockEntityTag
              : rawTag.v.block_entity_data?.t === 'compound' ? rawTag.v.block_entity_data : undefined;
        }
        const childCheck = this.validateNestedContainerNbt(inner, expected.nested);
        if (!childCheck.ok) return { ok: false, detail: `嵌套槽 ${expected.slot} ${childCheck.detail}` };
      }
    }
    return { ok: true, detail: '' };
  }

  /** 源容器内容是否符合任务预期（至少检查槽位、数量、命名物品名）。 */
  private validateSourceChest(task: ConsoleContainerTask, slots: InvSlot[]): { ok: boolean; detail: string } {
    if (slots.length !== task.items.length) return { ok: false, detail: `源容器非空槽数 ${slots.length} != 预期 ${task.items.length}` };
    for (const item of task.items) {
      const got = slots.find((s) => s.slot === item.slot);
      if (!got) return { ok: false, detail: `源容器缺少槽 ${item.slot}` };
      if (got.count !== item.count) return { ok: false, detail: `源容器槽 ${item.slot} 数量 ${got.count} != ${item.count}` };
      if (item.customName && !Buffer.from(got.extra).includes(Buffer.from(item.customName, 'utf8'))) {
        return { ok: false, detail: `源容器槽 ${item.slot} 没有命名 ${item.customName}` };
      }
      const nbtCheck = this.validateItemNbt(got, item);
      if (!nbtCheck.ok) return { ok: false, detail: `源容器槽 ${item.slot} ${nbtCheck.detail}` };
      if (item.nested) {
        const nestedCheck = this.validateNestedContainerNbt(this.itemExtraNbt(got.extra), item.nested);
        if (!nestedCheck.ok) return { ok: false, detail: `源容器槽 ${item.slot} ${nestedCheck.detail}` };
      }
    }
    return { ok: true, detail: `源容器 ${slots.length} 槽` };
  }

  /** 在目标附近找一格脚下是空气、下面是实心方块的站位；找不到就返回 null，绝不挖目标。 */
  private async findChestStand(pos: [number, number, number], safeY: number): Promise<[number, number, number] | null> {
    const [x, y, z] = pos;
    // 先把目标区块带起来，再选站位；否则 testforblock 在未加载区块里会全部失败。
    if (!(await this.moveTo([x, safeY, z]))) return null;
    await new Promise((r) => setTimeout(r, 100));
    const candidates: [number, number, number][] = [
      [x - 1, y, z], [x + 1, y, z], [x, y, z - 1], [x, y, z + 1], [x, y + 1, z],
    ];
    for (const cand of candidates) {
      const feet = await this.sendBatch([`testforblock ${cand.join(' ')} air`], { lingerMs: 0 }).catch(() => null);
      if (!feet || feet[0]?.outcome !== 'ok') continue;
      if (cand[1] === y + 1 && cand[0] === x && cand[2] === z) {
        // 站在箱子顶上：下面的箱子本身就是支撑。
      } else {
        const support = await this.sendBatch([`testforblock ${cand[0]} ${cand[1] - 1} ${cand[2]} air`], { lingerMs: 0 }).catch(() => null);
        if (!support || support[0]?.outcome === 'ok') continue; // 下面也是空气，不往目标里垫方块
      }
      if (await this.moveTo(cand)) return cand;
    }
    return null;
  }

  /** 告示牌旁边找能站的位置（先带起目标区块），只站不改目标。 */
  private async findSignStand(pos: [number, number, number], safeY: number): Promise<[number, number, number] | null> {
    const [x, y, z] = pos;
    if (!(await this.moveTo([x, safeY, z]))) return null;
    await new Promise((r) => setTimeout(r, 250));
    const candidates: [number, number, number][] = [
      [x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1], [x, y + 1, z],
    ];
    for (const cand of candidates) {
      const feet = await this.sendBatch([`testforblock ${cand.join(' ')} air`], { lingerMs: 0 }).catch(() => null);
      if (!feet || feet[0]?.outcome !== 'ok') continue;
      const aboveSign = cand[0] === x && cand[1] === y + 1 && cand[2] === z;
      if (!aboveSign) {
        const support = await this.sendBatch([`testforblock ${cand[0]} ${cand[1] - 1} ${cand[2]} air`], { lingerMs: 0 }).catch(() => null);
        if (!support || support[0]?.outcome === 'ok') continue;
      }
      if (await this.moveTo(cand)) return cand;
    }
    return null;
  }

  /** 用固定槽位把热键栏里寄存的物品放回原槽；失败时物品仍留着 staging 箱里。 */
  private async restoreStagingItem(state: ConsoleSessionState): Promise<boolean> {
    const borrow = state.borrow;
    if (!borrow || borrow.restored) return true;
    if (!this.link || !this.joined) return false;
    const opened = await this.openAt(state.layout.staging, state.opener, { keepHeld: true });
    if (!opened) return false;
    await new Promise((r) => setTimeout(r, 250));
    const take = new StackRequest(30)
      .take(borrow.item.count, { container: 7, slot: 0, stackId: borrow.parkedStackId }, { container: 60, slot: 0, stackId: 0 })
      .withCause(-1);
    this.link.send(take.build()); await this.link.flush();
    const tr = await this.awaitStackResponse(2500);
    if (!tr || tr.status !== 0) { await this.closeCurrentContainer(); return false; }
    const place = new StackRequest(31)
      .place(borrow.item.count, { container: 60, slot: 0, stackId: borrow.parkedStackId }, { container: 12, slot: borrow.slot, stackId: 0 })
      .withCause(-1);
    this.link.send(place.build()); await this.link.flush();
    const pr = await this.awaitStackResponse(2500);
    if (!pr || pr.status !== 0) { await this.closeCurrentContainer(); return false; }
    borrow.restored = true;
    await this.closeCurrentContainer();
    return true;
  }

  private async parkStagingItem(state: ConsoleSessionState, item: InvSlot): Promise<boolean> {
    if (!this.link || !this.joined) return false;
    const opened = await this.openAt(state.layout.staging, state.opener, { keepHeld: true });
    if (!opened) return false;
    await new Promise((r) => setTimeout(r, 250));
    const take = new StackRequest(32)
      .take(item.count, { container: 29, slot: item.slot, stackId: item.stackId }, { container: 60, slot: 0, stackId: 0 })
      .withCause(-1);
    this.link.send(take.build()); await this.link.flush();
    const tr = await this.awaitStackResponse(2500);
    if (!tr || tr.status !== 0) { await this.closeCurrentContainer(); return false; }
    const place = new StackRequest(33)
      .place(item.count, { container: 60, slot: 0, stackId: item.stackId }, { container: 7, slot: 0, stackId: 0 })
      .withCause(-1);
    this.link.send(place.build()); await this.link.flush();
    const pr = await this.awaitStackResponse(2500);
    const parked = pr?.containers?.find((c) => c.container === 7 && c.slot === 0)?.stackId;
    if (!pr || pr.status !== 0 || parked === undefined) { await this.closeCurrentContainer(); return false; }
    if (!state.borrow) state.borrow = { slot: item.slot, item, parkSlot: 0, parkedStackId: parked, restored: false };
    else { state.borrow.parkedStackId = parked; state.borrow.restored = false; }
    await this.closeCurrentContainer();
    return true;
  }

  // ---- 方案 A：固定控制台 + 常加载区，机器人分批去目标搬运 ----

  /**
   * 只在结构放置阶段临时把目标区块全部常加载。
   * 每个 ticking area 最多 100 区块，大目标会拆成最多 8 个区域；超过时返回 skipped，由
   * runner 的逐批可靠传送继续兜底。
   */
  async beginTargetTickingArea(bounds: TargetTickingAreaOptions['bounds']): Promise<{ ok: boolean; detail: string; active?: boolean }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    const minX = Math.min(bounds.from[0], bounds.to[0]);
    const maxX = Math.max(bounds.from[0], bounds.to[0]);
    const minZ = Math.min(bounds.from[2], bounds.to[2]);
    const maxZ = Math.max(bounds.from[2], bounds.to[2]);
    const x1 = Math.floor(minX / 16) * 16;
    const x2 = Math.floor(maxX / 16) * 16 + 15;
    const z1 = Math.floor(minZ / 16) * 16;
    const z2 = Math.floor(maxZ / 16) * 16 + 15;
    const cw = (x2 - x1 + 1) / 16;
    const cd = (z2 - z1 + 1) / 16;
    const chunks = cw * cd;
    const y1 = Math.floor(Math.min(bounds.from[1], bounds.to[1])) - 1;
    const y2 = Math.ceil(Math.max(bounds.from[1], bounds.to[1])) + 1;

    // Remove stale target areas from an interrupted run. The legacy single-area name
    // (mcsimtarget) is kept for cleanup compatibility.
    const candidateNames = Array.from({ length: MAX_TARGET_TICK_AREAS }, (_, i) => `${TARGET_TICK_NAME}${i + 1}`);
    const clearCommands = [`tickingarea remove ${TARGET_TICK_NAME}`, ...candidateNames.map((name) => `tickingarea remove ${name}`)];
    const perStrip = Math.floor(100 / cw);
    const areaCount = cw > 100 || perStrip < 1 ? Infinity : Math.ceil(cd / Math.min(perStrip, cd));
    if (!Number.isFinite(areaCount) || areaCount > MAX_TARGET_TICK_AREAS) {
      await this.sendBatch(clearCommands, { lingerMs: 100 }).catch(() => undefined);
      this.targetTickingActive = false;
      this.targetTickNames = [];
      return {
        ok: true,
        detail: `目标跨 ${chunks} 个区块（${cw}x${cd}），${Number.isFinite(areaCount) ? areaCount : '过多'} 块常加载区超过上限 ${MAX_TARGET_TICK_AREAS}，跳过目标常加载`,
        active: false,
      };
    }

    const adds: string[] = [];
    const names: string[] = [];
    const zStep = Math.min(perStrip, cd);
    for (let zChunk = 0; zChunk < cd; zChunk += zStep) {
      const zStart = z1 + zChunk * 16;
      const zEnd = z1 + Math.min(cd, zChunk + zStep) * 16 - 1;
      const name = `${TARGET_TICK_NAME}${names.length + 1}`;
      names.push(name);
      adds.push(`tickingarea add ${x1} ${y1} ${zStart} ${x2} ${y2} ${zEnd} ${name}`);
    }
    const results = await this.sendBatch([...clearCommands, ...adds], { lingerMs: 200 }).catch(() => null);
    const addResults = results?.slice(clearCommands.length) ?? [];
    this.targetTickNames = names.filter((_, i) => addResults[i]?.outcome === 'ok');
    const allOk = addResults.length === adds.length && addResults.every((r) => r?.outcome === 'ok');
    this.targetTickingActive = allOk;
    if (!allOk) {
      await this.sendBatch([...clearCommands, ...names.map((name) => `tickingarea remove ${name}`)], { lingerMs: 100 }).catch(() => undefined);
      this.targetTickNames = [];
      const bad = addResults.find((r) => r?.outcome !== 'ok');
      return { ok: false, detail: `目标常加载失败: ${bad?.outcome ?? 'no result'} ${bad?.message ?? ''}`.trim(), active: false };
    }
    await new Promise((r) => setTimeout(r, 1200));
    return { ok: true, detail: `目标常加载 ${chunks} 区块（${names.length} 块区域）`, active: true };
  }

  async endTargetTickingArea(): Promise<{ ok: boolean; detail: string }> {
    const tracked = this.targetTickNames.slice();
    this.targetTickingActive = false;
    if (!this.link || !this.joined) {
      this.targetTickNames = [];
      return { ok: true, detail: 'not joined' };
    }
    const all = [TARGET_TICK_NAME, ...tracked];
    const results = await this.sendBatch(all.map((name) => `tickingarea remove ${name}`), { lingerMs: 100 }).catch(() => null);
    this.targetTickNames = [];
    const removedTracked = tracked.length
      ? tracked.every((name) => results?.find((r) => r.command === `tickingarea remove ${name}`)?.outcome === 'ok')
      : true;
    return {
      ok: removedTracked,
      detail: results
        ? `removed ${results.filter((r) => r.outcome === 'ok').length}/${results.length} areas`
        : 'no result',
    };
  }

  /**
   * 建立固定控制台。顺序必须是：先常加载/等区块，再建平台，最后把机器人传上去。
   * 旧实现先建平台再传送，换行时目标区块还没加载，平台缺地板、铁砧会掉下来。
   */
  async beginConsole(options: ConsoleSessionOptions): Promise<{ ok: boolean; detail: string }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    if (this.consoleSession) return { ok: false, detail: '控制台会话已经存在' };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const cx = Math.floor((options.bounds.from[0] + options.bounds.to[0]) / 2);
    const cz = Math.floor((options.bounds.from[2] + options.bounds.to[2]) / 2);
    const floorY = options.floorY;
    const safeTargetY = Math.min(318, Math.max(options.bounds.from[1], options.bounds.to[1]) + 3);
    const layout = makeConsoleBankLayout(cx, floorY, cz);
    const floorBlock = process.env.NC_CONSOLE_FLOOR ?? CONSOLE_FLOOR_BLOCK;

    // 常加载控制台所在的区块列；后续机器人去目标时源区仍保持加载。
    const tick = await this.sendBatch([
      `tickingarea remove ${CONSOLE_TICK_NAME}`,
      `tickingarea add circle ${cx} ${floorY} ${cz} 1 ${CONSOLE_TICK_NAME}`,
    ], { lingerMs: 250 }).catch(() => null);
    const tickAdd = tick?.[1];
    if (tickAdd?.outcome !== 'ok') return { ok: false, detail: `控制台常加载失败: ${tickAdd?.outcome ?? 'no result'} ${tickAdd?.message ?? ''}`.trim() };
    await wait(1500);

    const checkPositions: [number, number, number][] = [];
    const seen = new Set<string>();
    for (const p of [layout.anvil, layout.staging, [cx, floorY + 1, cz] as [number, number, number], ...layout.sources, ...layout.signs]) {
      const k = p.join(',');
      if (!seen.has(k)) { seen.add(k); checkPositions.push(p); }
    }
    // 控制台位置必须是空的。发现容器/告示牌/铁砧等遗留物时绝不覆盖，避免把上一轮失败留下的物品删掉。
    let occupied: [number, number, number][] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const checks = await this.sendBatch(checkPositions.map((p) => `testforblock ${p.join(' ')} air`), { lingerMs: 100 }).catch(() => null);
      occupied = checkPositions.filter((_, i) => checks?.[i]?.outcome !== 'ok');
      if (!occupied.length) break;
      await wait(600);
    }
    if (occupied.length) {
      await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
      return { ok: false, detail: `控制台位置 ${occupied[0].join(',')} 不是空气，拒绝覆盖旧控制台` };
    }

    let buildCommands: string[];
    try {
      buildCommands = buildConsoleBankCommands(layout, floorBlock);
    } catch (error) {
      await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
      return { ok: false, detail: 'console: ' + (error instanceof Error ? error.message : String(error)) };
    }

    let ready = false;
    for (let attempt = 0; attempt < 2 && !ready; attempt++) {
      await this.sendBatch(buildCommands, { lingerMs: 150 }).catch(() => undefined);
      await wait(300);
      const landed = await this.moveTo([cx, floorY + 1, cz]);
      if (!landed) { await wait(300); continue; }
      const checks = await this.sendBatch([
        `testforblock ${layout.anvil.join(' ')} minecraft:anvil`,
        `testforblock ${layout.anvil[0]} ${layout.anvil[1] - 1} ${layout.anvil[2]} ${floorBlock}`,
      ], { lingerMs: 100 }).catch(() => null);
      ready = checks?.[0]?.outcome === 'ok' && checks?.[1]?.outcome === 'ok';
      if (!ready) await wait(400);
    }
    if (!ready) {
      await this.sendBatch(cleanupConsoleCommands(layout), { lingerMs: 100 }).catch(() => undefined);
      await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
      return { ok: false, detail: '控制台平台自检失败' };
    }
    // 之前平台是在机器人传送前建的：服务端已经放了铁砧，但客户端可能还没收到该区块的 UpdateBlock，
    // 所以 blockRids 里没有铁砧。现在人已到控制台，强制 air→anvil 重温一次，保证 anvilRename 能拿到 runtime id。
    const anvilKey = layout.anvil.join(',');
    this.blockRids.delete(anvilKey);
    await this.sendBatch([`setblock ${layout.anvil.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
    await wait(90);
    await this.sendBatch([`setblock ${layout.anvil.join(' ')} anvil`], { lingerMs: 0 }).catch(() => undefined);
    await wait(150);
    if (!(await this.waitBlockRid(layout.anvil, 2500))) {
      await this.sendBatch(cleanupConsoleCommands(layout), { lingerMs: 100 }).catch(() => undefined);
      await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
      return { ok: false, detail: '铁砧 runtime id 没拿到，拒绝继续' };
    }

    // 锻造台也强制 air→smithing_table，保证本会话能拿到当前 runtime id。
    // 没拿到不阻止控制台初始化；真正需要纹饰时再报错。
    const smithingKey = layout.smithing.join(',');
    this.blockRids.delete(smithingKey);
    await this.sendBatch([`setblock ${layout.smithing.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
    await wait(90);
    await this.sendBatch([`setblock ${layout.smithing.join(' ')} smithing_table`], { lingerMs: 0 }).catch(() => undefined);
    await wait(150);
    await this.waitBlockRid(layout.smithing, 2500);

    for (let t = 0; t < 2500 && !this.joinInvSlots; t += 100) await wait(100);
    const baseline = this.joinInvSlots ?? (this.invSeq > 0 && this.invSlots.length === 0 ? [] : null);
    if (!baseline) {
      await this.sendBatch(cleanupConsoleCommands(layout), { lingerMs: 100 }).catch(() => undefined);
      await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
      return { ok: false, detail: '没有捕获到进服时的完整背包快照，拒绝使用控制台' };
    }
    const occupiedHotbar = baseline.filter((v) => v.slot >= 0 && v.slot < 9 && v.netId !== 0);
    const emptyHotbar = Array.from({ length: 9 }, (_, s) => s).filter((s) => !occupiedHotbar.some((v) => v.slot === s));
    let workSlot: number;
    let opener: InvSlot;
    let toBorrow: InvSlot | undefined;
    const emptyOpener = (slot: number): InvSlot => ({ slot, count: 0, stackId: 0, netId: 0, blockRt: 0, extra: new Uint8Array() });
    if (emptyHotbar.length) {
      workSlot = emptyHotbar[0];
      const other = occupiedHotbar.find((v) => v.slot !== workSlot);
      const otherEmpty = emptyHotbar.find((s) => s !== workSlot);
      if (!other && otherEmpty === undefined) {
        await this.sendBatch(cleanupConsoleCommands(layout), { lingerMs: 100 }).catch(() => undefined);
        await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
        return { ok: false, detail: '控制台没有可用来开箱的手持物' };
      }
      opener = other ?? emptyOpener(otherEmpty!);
    } else {
      if (occupiedHotbar.length < 2) {
        await this.sendBatch(cleanupConsoleCommands(layout), { lingerMs: 100 }).catch(() => undefined);
        await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
        return { ok: false, detail: '热键栏已满且没有可借用的槽' };
      }
      workSlot = occupiedHotbar[0].slot;
      opener = occupiedHotbar[1];
      toBorrow = occupiedHotbar[0];
    }

    const emptyMain = Array.from({ length: 27 }, (_, i) => i + 9)
      .filter((slot) => !baseline.some((v) => v.slot === slot));
    const state: ConsoleSessionState = {
      layout, floorY, workSlot, opener, tainted: false, platformBuilt: true, ticking: true, safeTargetY,
      trimSlots: emptyMain.slice(0, 2),
      stackRequestSeq: 100,
    };
    if (toBorrow) {
      const staging = layout.staging;
      this.blockRids.delete(staging.join(','));
      await this.sendBatch([`setblock ${staging.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
      await wait(80);
      await this.sendBatch([`setblock ${staging.join(' ')} chest`], { lingerMs: 0 }).catch(() => undefined);
      await wait(150);
      if (!(await this.waitBlockRid(staging, 2500))) {
        await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
        return { ok: false, detail: '寄存箱没拿到 runtime id，拒绝继续' };
      }
      const parked = await this.parkStagingItem(state, toBorrow).catch(() => false);
      if (!parked) {
        // 物品可能还在原槽、cursor 或寄存箱里；不清理平台，避免再删一次。
        await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => undefined);
        return { ok: false, detail: '无法把原热键栏物品寄存到控制台箱，停止以免覆盖用户物品' };
      }
    }
    this.consoleSession = state;
    return { ok: true, detail: `控制台就绪 ${cx},${floorY + 1},${cz} workSlot=${workSlot}${state.borrow ? '（已寄存原物品）' : ''}` };
  }

  async endConsole(): Promise<{ ok: boolean; detail: string }> {
    const state = this.consoleSession;
    if (!state) return { ok: true, detail: '没有控制台会话' };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let ok = true;
    const notes: string[] = [];
    // 成功路径下工作槽是空的；搬回寄存物前先清掉占位物（只清我们保留的槽，绝不清背包）。
    if (!state.tainted && !state.borrow) {
      await this.sendBatch([`replaceitem entity @s slot.hotbar ${state.workSlot} air 1 0`], { lingerMs: 0 }).catch(() => undefined);
      await wait(100);
    }
    // 即使本批失败，也尝试把用户原来寄存的物品放回去；workSlot 被占时 place 会失败，物品仍留在 staging。
    if (state.borrow && !state.borrow.restored) {
      // 失败时铁砧/容器界面可能还开着；先关闭，否则打不开 staging 箱。
      await this.closeCurrentContainer().catch(() => undefined);
      // 此时机器人可能还在目标位；staging 箱在控制台，必须回去才打得开。
      const back = await this.moveTo([state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]]).catch(() => false);
      if (!back) notes.push('没能回到控制台，暂无法取回寄存物');
    }
    if (state.borrow) {
      // 无论会话是否 tainted，workSlot 里的内容都是本会话生成的临时物品：
      // 原物品已经寄存在 staging 箱里。关闭失败界面后，临时物品可能被服务端退回
      // workSlot；必须先清掉这个保留槽，才能把原物品放回去。
      await this.sendBatch([`replaceitem entity @s slot.hotbar ${state.workSlot} air 1 0`], { lingerMs: 0 }).catch(() => undefined);
      await wait(100);
      const restored = await this.restoreStagingItem(state).catch(() => false);
      if (!restored) {
        ok = false;
        state.tainted = true;
        notes.push('热键栏寄存物品没能放回，原物品还在控制台寄存箱');
      }
    }
    if (!state.tainted) {
      const clean = await this.sendBatch(cleanupConsoleCommands(state.layout), { lingerMs: 150 }).catch(() => null);
      if (!clean || clean[0]?.outcome !== 'ok') {
        ok = false;
        notes.push('控制台平台清理未确认');
      }
    }
    const rm = await this.sendBatch([`tickingarea remove ${CONSOLE_TICK_NAME}`], { lingerMs: 100 }).catch(() => null);
    state.ticking = false;
    if (rm?.[0]?.outcome !== 'ok') notes.push('控制台常加载区未能移除');
    if (state.tainted) {
      ok = false;
      notes.push(`控制台源保留在 ${state.layout.anvil[0] + 2},${state.floorY + 1},${state.layout.anvil[2]} 附近`);
    }
    this.consoleSession = null;
    return { ok, detail: notes.join('；') || '控制台已清理' };
  }

  private async selectHotbarItem(slot: number, item: InvSlot): Promise<void> {
    if (!this.link) return;
    const mw = new Writer();
    mw.varint(0x1f);
    mw.varint64(BigInt(this.runtimeEntityId ?? '0'));
    if (item.netId === 0) mw.zigzag(0);
    else {
      mw.zigzag(item.netId); mw.u16le(item.count); mw.varint(0); mw.u8(0); mw.zigzag(item.blockRt);
      mw.varint(item.extra.length); mw.bytes(item.extra);
    }
    mw.u8(slot); mw.u8(slot); mw.u8(0);
    this.link.send(mw.end());
    await this.link.flush();
    await new Promise((r) => setTimeout(r, 40));
  }

  /** 等这一轮 window0 出现指定槽位；不使用旧快照里的物品信息。 */
  private async waitInventorySlot(slot: number, afterSeq: number, timeoutMs = 2500): Promise<InvSlot | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.invSeq > afterSeq) {
        const found = this.invSlots.find((v) => v.slot === slot && v.netId !== 0);
        if (found) return found;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    return undefined;
  }

  /** 放进主背包空槽并读回新的 stack id；slot.inventory 0..26 → window0 9..35。 */
  private async setMainInventoryItemAndRead(rawSlot: number, id: string, count: number, data: number): Promise<InvSlot | undefined> {
    const index = rawSlot - 9;
    if (!this.link || index < 0 || index > 26) return undefined;
    const seq = this.invSeq;
    const result = await this.sendBatch([`replaceitem entity @s slot.inventory ${index} ${id} ${count} ${data}`], { lingerMs: 0 }).catch(() => []);
    if (result[0] && result[0].outcome !== 'ok') return undefined;
    return this.waitInventorySlot(rawSlot, seq, 2500);
  }

  private async sendStackTransaction(state: ConsoleSessionState, request: StackRequest, label: string): Promise<StackResult> {
    if (!this.link) return null;
    this.link.send(request.build());
    await this.link.flush();
    const result = await this.awaitStackResponse(2500);
    if (process.env.NC_DEBUG) process.stderr.write(`[nbtitem] ${label} status=${result ? result.status : 'timeout'}\n`);
    return result;
  }

  /** 直接 place：source container 里的物品送到目标容器（不经过 cursor；光标槽在本服命令更新后容易失败）。 */
  private async moveInventoryItemToContainer(
    state: ConsoleSessionState,
    source: InvSlot,
    sourceContainer: number,
    destContainer: number,
    destSlot: number,
    label: string,
  ): Promise<{ ok: boolean; detail: string; stackId?: number }> {
    const placeId = ++state.stackRequestSeq;
    const place = await this.sendStackTransaction(
      state,
      new StackRequest(placeId).place(source.count, { container: sourceContainer, slot: source.slot, stackId: source.stackId }, { container: destContainer, slot: destSlot, stackId: 0 }).withCause(-1),
      `${label}:place`,
    );
    if (!place || place.status !== 0) return { ok: false, detail: `${label}: place ${place ? 'status=' + place.status : 'timeout'}` };
    const target = place.containers?.find((c) => c.container === destContainer && c.slot === destSlot);
    return { ok: true, detail: '', stackId: target?.stackId ?? source.stackId };
  }

  private async applyEnchantmentsToWorkSlot(
    state: ConsoleSessionState,
    item: InvSlot,
    enchantments: Record<string, number>,
  ): Promise<ItemBuildResult> {
    if (!this.link) return { ok: false, detail: 'not joined' };
    const entries = Object.entries(enchantments);
    if (!entries.length) return { ok: true, detail: '', item };
    await this.selectHotbarItem(state.workSlot, item);
    const seq = this.invSeq;
    // Commands in one batch execute in order. Send all enchants together, then wait for the
    // inventory snapshot that contains the complete enchant list (intermediate snapshots are ignored).
    const results = await this.sendBatch(entries.map(([name, level]) => `enchant @s ${name} ${level}`), { lingerMs: 0 }).catch(() => []);
    const failed = results.find((r) => r.outcome !== 'ok');
    if (failed) return { ok: false, detail: `enchant ${failed.command}: ${failed.outcome}` };
    let current: InvSlot | undefined;
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (this.invSeq > seq) {
        const found = this.invSlots.find((v) => v.slot === state.workSlot && v.netId !== 0);
        if (found && this.validateItemNbt(found, { slot: state.workSlot, id: '', count: found.count, data: 0, enchantments }).ok) {
          current = found;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    if (!current) return { ok: false, detail: 'enchant: 没收到完整附魔快照' };
    return { ok: true, detail: '', item: current };
  }

  /** The anvil works in every non-spectator mode. Survival-like modes may charge an XP level; the creative importer still tops up one level as a safeguard. */
  private async ensureAnvilExperience(): Promise<void> {
    await this.sendBatch(['xp 1L @s'], { lingerMs: 0 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 30));
  }

  private async renameWorkSlotItem(state: ConsoleSessionState, item: InvSlot, name: string): Promise<ItemBuildResult> {
    const stand: [number, number, number] = [state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]];
    await this.ensureAnvilExperience();
    if (!(await this.moveTo(stand, undefined, 0, 6, 0.35))) return { ok: false, detail: `rename: 传送到铁砧站位 ${stand.join(' ')} 失败` };
    await new Promise((r) => setTimeout(r, 30));
    const renamed = await this.anvilRename(name, { slot: state.workSlot, pos: state.layout.anvil, src: item });
    if (!renamed.ok) return { ok: false, detail: renamed.detail };
    await this.closeCurrentContainer();
    const result = pickRenamedInventoryStack(this.lastAnvilContainers, state.workSlot, name);
    if (!result) return { ok: false, detail: `rename: 改名响应里没有槽 ${state.workSlot}` };
    return {
      ok: true, detail: '',
      item: { slot: state.workSlot, count: result.count, stackId: result.stackId, netId: item.netId, blockRt: item.blockRt, extra: item.extra },
    };
  }

  private async applyTrimToWorkSlot(
    state: ConsoleSessionState,
    item: InvSlot,
    trim: { material: string; pattern: string },
  ): Promise<ItemBuildResult> {
    if (!this.link) return { ok: false, detail: 'not joined' };
    const templateId = trimTemplateItem(trim.pattern);
    const materialId = trimMaterialItem(trim.material);
    if (!templateId) return { ok: false, detail: `trim: 不认识的模板 ${trim.pattern}` };
    if (!materialId) return { ok: false, detail: `trim: 不认识的材料 ${trim.material}` };
    if (state.trimSlots.length < 2) return { ok: false, detail: 'trim: 背包没有两个空主槽位可用' };
    if (item.count !== 1 || item.slot !== state.workSlot) return { ok: false, detail: 'trim: 基底物品状态不匹配' };
    await this.closeCurrentContainer();

    // 模板和材料先放进主背包空槽；打开锻造台后 window0 会被服务端清空，因此必须先拿到 stack id。
    const template = await this.setMainInventoryItemAndRead(state.trimSlots[0], templateId, 1, 0);
    if (!template) return { ok: false, detail: `trim: 模板 ${templateId} 没拿到背包快照` };
    const material = await this.setMainInventoryItemAndRead(state.trimSlots[1], materialId, 1, 0);
    if (!material) return { ok: false, detail: `trim: 材料 ${materialId} 没拿到背包快照` };

    if (!(await this.moveTo(state.layout.smithingStand))) return { ok: false, detail: `trim: 传送到锻造台站位 ${state.layout.smithingStand.join(' ')} 失败` };
    await new Promise((r) => setTimeout(r, 60));
    const tableKey = state.layout.smithing.join(',');
    let rid = this.blockRids.get(tableKey);
    if (!rid) {
      this.blockRids.delete(tableKey);
      await this.sendBatch([`setblock ${state.layout.smithing.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 90));
      await this.sendBatch([`setblock ${state.layout.smithing.join(' ')} smithing_table`], { lingerMs: 0 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 150));
      rid = await this.waitBlockRid(state.layout.smithing, 2500) ?? undefined;
    }
    if (!rid) return { ok: false, detail: 'trim: 没拿到锻造台 runtime id' };
    const opened = await this.openAt(state.layout.smithing, state.opener, { keepHeld: true, ridOverride: rid });
    if (!opened || opened.type !== 33) return { ok: false, detail: `trim: 没打开锻造台 (${JSON.stringify(opened)})` };

    const baseMove = await this.moveInventoryItemToContainer(state, item, 29, 3, 51, 'trim:base');
    if (!baseMove.ok || baseMove.stackId === undefined) return { ok: false, detail: baseMove.detail };
    const templateMove = await this.moveInventoryItemToContainer(state, template, 12, 62, 53, 'trim:template');
    if (!templateMove.ok || templateMove.stackId === undefined) return { ok: false, detail: templateMove.detail };
    const materialMove = await this.moveInventoryItemToContainer(state, material, 12, 4, 52, 'trim:material');
    if (!materialMove.ok || materialMove.stackId === undefined) return { ok: false, detail: materialMove.detail };

    const recipeConfigured = Number(process.env.NC_SMITHING_TRIM_RECIPE ?? DEFAULT_SMITHING_TRIM_RECIPE_NET_ID);
    const recipeNetId = Number.isInteger(recipeConfigured) && recipeConfigured > 0 ? recipeConfigured : DEFAULT_SMITHING_TRIM_RECIPE_NET_ID;
    const craftId = ++state.stackRequestSeq;
    const createdStackId = -(craftId * 2 + 1);
    const craft = new StackRequest(craftId)
      .craftRecipe(recipeNetId, 1)
      .consume(1, { container: 62, slot: 53, stackId: templateMove.stackId })
      .consume(1, { container: 3, slot: 51, stackId: baseMove.stackId })
      .consume(1, { container: 4, slot: 52, stackId: materialMove.stackId })
      .place(1, { container: 61, slot: 50, stackId: createdStackId }, { container: 12, slot: state.workSlot, stackId: 0 })
      .withCause(-1);
    const crafted = await this.sendStackTransaction(state, craft, 'trim:craft');
    if (!crafted || crafted.status !== 0) return { ok: false, detail: `trim: craft ${crafted ? 'status=' + crafted.status : 'timeout'}` };
    const output = crafted.containers?.find((c) => c.container === 12 && c.slot === state.workSlot && c.count === 1);
    await this.closeCurrentContainer();
    await this.moveTo([state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]]).catch(() => false);
    await new Promise((r) => setTimeout(r, 30));
    if (!output) return { ok: false, detail: 'trim: craft 响应里没有成品槽' };
    return {
      ok: true, detail: '',
      item: { slot: state.workSlot, count: 1, stackId: output.stackId, netId: item.netId, blockRt: item.blockRt, extra: item.extra },
    };
  }

  /** Apply the name/enchant/trim workbench steps to an item already in the reserved hotbar slot. */
  private async finishWorkbenchItem(state: ConsoleSessionState, current: InvSlot, spec: ConsoleItemSpec): Promise<ItemBuildResult> {
    // Name the plain base first, using the verified name-only anvil path, before
    // appending server-generated enchant/trim NBT. Anvils, smithing tables and
    // enchanting work in all non-spectator modes; a one-level top-up remains only
    // as a safeguard for modes that charge XP.
    if (spec.customName) {
      const renamed = await this.renameWorkSlotItem(state, current, spec.customName);
      if (!renamed.ok || !renamed.item) return renamed;
      current = renamed.item;
    }
    if (spec.enchantments) {
      const enchanted = await this.applyEnchantmentsToWorkSlot(state, current, spec.enchantments);
      if (!enchanted.ok || !enchanted.item) return enchanted;
      current = enchanted.item;
    }
    if (spec.trim) {
      const trimmed = await this.applyTrimToWorkSlot(state, current, spec.trim);
      if (!trimmed.ok || !trimmed.item) return trimmed;
      current = trimmed.item;
    }
    return { ok: true, detail: '', item: current };
  }

  private async prepareWorkbenchItem(state: ConsoleSessionState, spec: ConsoleItemSpec): Promise<ItemBuildResult> {
    const current = await this.setHotbarItemAndRead(state.workSlot, spec.id, spec.count, spec.data);
    if (!current) return { ok: false, detail: `放物品 ${spec.id} 后没收到槽 ${state.workSlot} 的背包快照` };
    return this.finishWorkbenchItem(state, current, spec);
  }

  /** Block-entity NBT for a banner/player-head item built on the console workbench. */
  private nativeBlockActorNbt(spec: ConsoleItemSpec, pos: [number, number, number]): Nbt {
    if (spec.banner) {
      const patterns = list(10, spec.banner.patterns.map((p) => compound({ Pattern: string(p.pattern), Color: int(p.color) })));
      return compound({
        Base: int(spec.data), Patterns: patterns, Type: int(spec.banner.type),
        id: string('Banner'), isMovable: byte(1), x: int(pos[0]), y: int(pos[1]), z: int(pos[2]),
      });
    }
    const skullType = /^(?:minecraft:)?player_head$/.test(spec.id) ? 3 : spec.data;
    return compound({
      DoingAnimation: byte(0), id: string('Skull'), isMovable: byte(1), MouthTickCount: int(0), Rotation: float(0),
      SkullOwner: spec.skullOwner ?? string(''), SkullType: int(skullType),
      x: int(pos[0]), y: int(pos[1]), z: int(pos[2]),
    });
  }

  /**
   * Create a block item carrying block-entity NBT (banner patterns or a player-head owner) on the
   * console: place the plain item natively on the floor, send BlockActorData, then pick the block
   * with creative +DATA. The plain item exists in the player's inventory; this is what avoids
   * needing a command that can write NBT. The returned item is ready for a stack request.
   */
  private async buildNativeBlockItem(
    state: ConsoleSessionState,
    spec: ConsoleItemSpec,
    pool: Array<[number, number, number]>,
    depth: number,
  ): Promise<ItemBuildResult> {
    const pos = pool.pop();
    if (!pos) return { ok: false, detail: `native: 临时位置用尽 (depth=${depth})` };
    const support: [number, number, number] = [pos[0], pos[1] - 1, pos[2]];
    const center: [number, number, number] = [state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]];
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      await this.closeCurrentContainer(60).catch(() => undefined);
      if (!(await this.moveTo(center))) return { ok: false, detail: `native: 没能移动到控制台中心 ${center.join(',')}` };
      // Force an air→stone transition on the support cell. Replacing an already-stone floor
      // with stone is a no-op and produces no UpdateBlock/runtime id (the first live test hit this).
      await this.sendBatch([`setblock ${pos.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
      await this.sendBatch([`setblock ${support.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
      await wait(120);
      this.blockRids.delete(support.join(','));
      await this.sendBatch([`setblock ${support.join(' ')} ${CONSOLE_FLOOR_BLOCK}`], { lingerMs: 0 }).catch(() => undefined);
      await wait(180);
      const rid = await this.waitBlockRid(support, 2500);
      if (!rid) return { ok: false, detail: `native: 支撑方块 ${support.join(',')} 没有 runtime id` };
      const held = await this.setHotbarItemAndRead(state.workSlot, spec.id, 1, spec.data);
      if (!held) return { ok: false, detail: `native: 放 ${spec.id} 后没有收到槽 ${state.workSlot} 的背包快照` };
      await this.selectHotbarItem(state.workSlot, held);
      await wait(150);
      const eye = this.selfPos;
      const point: [number, number, number] = [pos[0] + 0.5, pos[1], pos[2] + 0.5];
      const dx = point[0] - eye[0], dy = point[1] - eye[1], dz = point[2] - eye[2];
      this.selfYaw = Math.atan2(-dx, dz) * 180 / Math.PI;
      this.selfPitch = Math.atan2(-dy, Math.hypot(dx, dz)) * 180 / Math.PI;
      await wait(200);
      this.link!.send(buildClickBlock(support, rid, eye, 1, held.netId, [0.5, 1, 0.5], state.workSlot, held.count, held.blockRt, held.extra));
      await this.link!.flush();
      await wait(450);
      // Refresh the placed block's runtime id where possible, then write the actor.
      await this.waitBlockRid(pos, 1200);
      const probe = process.env.NC_NATIVE_NBT_PROBE === '1';
      const probeKey = pos.join(',');
      if (probe) this.blockEntities.delete(probeKey);
      this.link!.send(buildBlockEntityData(pos, this.nativeBlockActorNbt(spec, pos)));
      await this.link!.flush();
      await wait(450);
      if (probe) {
        // The server only pushes BlockActorData; there is no generic client read request. Wait
        // briefly for an inbound echo/refresh so the probe can tell whether the write reached a
        // block actor or was ignored. An absent inbox packet is recorded as "none".
        const until = Date.now() + 2000;
        while (Date.now() < until && !this.blockEntities.has(probeKey)) await wait(50);
        let seen = this.blockEntities.get(probeKey);
        process.stderr.write(`[native-probe] post-write actor ${probeKey}=${seen ? JSON.stringify(seen).slice(0, 2200) : '(none)'}\n`);
        if (!seen) {
          // A sign-like readback is triggered by interacting with the block. Banners/heads have no
          // vanilla UI, but try one empty-hand click and watch for an authoritative 56 response.
          const rid = this.blockRids.get(probeKey) ?? await this.waitBlockRid(pos, 800);
          this.link!.send(buildClickBlock(pos, rid ?? 0, undefined, 0));
          await this.link!.flush();
          await wait(150);
          const untilClick = Date.now() + 1600;
          while (Date.now() < untilClick && !this.blockEntities.has(probeKey)) await wait(50);
          seen = this.blockEntities.get(probeKey);
          process.stderr.write(`[native-probe] post-click actor ${probeKey}=${seen ? JSON.stringify(seen).slice(0, 2200) : '(none)'}\n`);
        }
      }
      // The held item was consumed by placement. Clear the reserved slot before picking the block
      // back, otherwise the pick request has nowhere to put the data-bearing item.
      await this.sendBatch([`replaceitem entity @s slot.hotbar ${state.workSlot} air 1 0`], { lingerMs: 0 }).catch(() => undefined);
      await wait(150);
      if (!(await this.moveTo(center))) return { ok: false, detail: `native: 没能回到控制台中心` };
      const picked = await this.pickBlockItemWithData(pos, state.workSlot);
      if (!picked.ok || !picked.item) return { ok: false, detail: `native: +DATA 拾取失败：${picked.detail}` };
      if (!picked.nbt) return { ok: false, detail: `native: +DATA 物品没有方块实体 NBT（${spec.id}）` };
      if (process.env.NC_DEBUG) process.stderr.write(`[native] ${spec.id} picked nbt=${JSON.stringify(picked.nbt).slice(0, 1600)}\n`);
      return await this.finishWorkbenchItem(state, picked.item, spec);
    } finally {
      await this.sendBatch([`setblock ${pos.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
      pool.push(pos);
    }
  }

  /** 读取服务器物品 extra 里的 NBT（ffff 01 前缀）。 */
  private itemExtraNbt(extra: Uint8Array): Nbt | null {
    if (extra.length < 3 || extra[0] !== 0xff || extra[1] !== 0xff) return null;
    try { return readNbtPrefix(extra.subarray(3)).value; } catch { return null; }
  }

  private validateItemNbt(slot: InvSlot, spec: ConsoleItemSpec): { ok: boolean; detail: string } {
    if (!spec.enchantments && !spec.trim) return { ok: true, detail: '' };
    const nbt = this.itemExtraNbt(slot.extra);
    if (nbt?.t !== 'compound') return { ok: false, detail: `槽 ${slot.slot} 没有可解析的物品 NBT` };
    if (spec.enchantments) {
      const ench = nbt.v.ench;
      if (ench?.t !== 'list') return { ok: false, detail: `槽 ${slot.slot} 缺少 tag.ench` };
      const actual: Record<string, number> = {};
      for (const entry of ench.v) {
        if (entry.t !== 'compound') return { ok: false, detail: `槽 ${slot.slot} 的附魔条目不是 compound` };
        const id = entry.v.id, lvl = entry.v.lvl;
        if (!id || !lvl || (id.t !== 'short' && id.t !== 'int') || (lvl.t !== 'short' && lvl.t !== 'int')) return { ok: false, detail: `槽 ${slot.slot} 的附魔条目类型不对` };
        const name = enchantById(Number(id.v));
        if (!name) return { ok: false, detail: `槽 ${slot.slot} 有未识别的附魔 id ${id.v}` };
        actual[name] = Number(lvl.v);
      }
      const expected = spec.enchantments;
      const actualKeys = Object.keys(actual), expectedKeys = Object.keys(expected);
      if (actualKeys.length !== expectedKeys.length || expectedKeys.some((name) => actual[name] !== expected[name])) {
        return { ok: false, detail: `槽 ${slot.slot} 附魔不一致 expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}` };
      }
    }
    if (spec.trim) {
      const trim = nbt.v.Trim;
      if (trim?.t !== 'compound') return { ok: false, detail: `槽 ${slot.slot} 缺少 Trim` };
      const material = trim.v.Material, pattern = trim.v.Pattern;
      if (material?.t !== 'string' || pattern?.t !== 'string' || material.v !== spec.trim.material || pattern.v !== spec.trim.pattern) {
        return { ok: false, detail: `槽 ${slot.slot} 纹饰不一致 expected=${spec.trim.material}/${spec.trim.pattern} actual=${material?.t === 'string' ? material.v : '?'}/${pattern?.t === 'string' ? pattern.v : '?'}` };
      }
    }
    return { ok: true, detail: '' };
  }

  /** 打开控制台源容器：确认落点、关闭残留界面，并在超时后重试。 */
  private async openConsoleSource(
    state: ConsoleSessionState,
    pos: [number, number, number],
    rid: number,
  ): Promise<{ win: number; type: number } | null> {
    const center: [number, number, number] = [state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]];
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await this.closeCurrentContainer(80).catch(() => undefined);
      await this.moveTo(center, undefined, 0, 0.9, 0.9).catch(() => false);
      await new Promise((r) => setTimeout(r, 40));
      const currentRid = this.blockRids.get(pos.join(','));
      const candidates = [currentRid, rid].filter((v, i, all): v is number => v !== undefined && all.indexOf(v) === i);
      const candidate = candidates[(attempt - 1) % Math.max(1, candidates.length)];
      const opened = await this.openAt(pos, state.opener, { keepHeld: true, ...(candidate !== undefined ? { ridOverride: candidate } : {}) });
      if (opened) return opened;
      this.containerOpenRetries += 1;
      process.stderr.write(`[console] 源容器打开失败，重试 ${attempt}/5：${pos.join(',')}\n`);
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  }

  /**
   * Temporary container positions used while a nested container item is being built.
   * They sit on the fixed console platform, are not sources/signs/anvil/smithing/staging,
   * and stay within block-pick reach of the centre stand. The pool is allocated per depth;
   * a path deeper than the pool is rejected instead of silently flattening the nesting.
   */
  private nestedStagingPool(state: ConsoleSessionState): Array<[number, number, number]> {
    const [cx, y, cz]: [number, number, number] = [state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]];
    return [
      [cx - 3, y, cz],
      [cx - 1, y, cz - 2],
      [cx + 1, y, cz - 1],
      [cx + 1, y, cz + 1],
      [cx - 1, y, cz + 2],
      [cx - 3, y, cz - 2],
      [cx + 1, y, cz + 2],
      [cx - 3, y, cz + 2],
      [cx - 1, y, cz + 1],
    ];
  }

  /**
   * Build one nested container item: set the container block at a staging spot, fill its
   * ordinary items with commands, prepare named/enchanted/trimmed items through the existing
   * workbench, recursively build deeper nested items, then pick the finished block with
   * creative +DATA into the reserved work slot. The returned item is ready to be moved into
   * the parent container (or the outer source chest).
   */
  private async buildNestedContainerItem(
    state: ConsoleSessionState,
    spec: NestedContainerSpec,
    pool: Array<[number, number, number]>,
    depth: number,
  ): Promise<ItemBuildResult> {
    const pos = pool.pop();
    if (!pos) return { ok: false, detail: `nested: 嵌套层数超过临时位置数量 (depth=${depth})` };
    const containerId = stackContainerForBlock(spec.block.id);
    if (containerId === undefined) {
      pool.push(pos);
      return { ok: false, detail: `nested: 没有测过 ${spec.block.id} 的栈容器号` };
    }
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let placed = false;
    try {
      const rid = await this.placeChestSource(pos, spec.block);
      if (!rid) return { ok: false, detail: `nested: 临时容器 ${pos.join(',')} 拿不到 runtime id` };
      placed = true;
      const ordinary = spec.items.filter((item) =>
        item.nested === undefined && item.customName === undefined && item.enchantments === undefined && item.trim === undefined
        && item.banner === undefined && item.skullOwner === undefined);
      if (ordinary.length) {
        const writes = ordinary.map((item) =>
          `replaceitem block ${pos.join(' ')} slot.container ${item.slot} ${item.id} ${item.count} ${item.data}`);
        await this.sendBatch(writes, { lingerMs: 0 }).catch(() => undefined);
        await wait(80);
      }

      // Named / enchanted / trimmed items use the normal workbench then a direct stack move.
      for (const item of spec.items.filter((v) => v.nested === undefined
        && v.banner === undefined && v.skullOwner === undefined
        && (v.customName !== undefined || v.enchantments !== undefined || v.trim !== undefined))) {
        const built = await this.prepareWorkbenchItem(state, item);
        if (!built.ok || !built.item) return { ok: false, detail: `nested: ${built.detail}` };
        const opened = await this.openConsoleSource(state, pos, rid);
        if (!opened) return { ok: false, detail: `nested: 没打开临时容器 ${pos.join(',')}` };
        await wait(100);
        const moved = await this.moveInventoryItemToContainer(state, built.item, 29, containerId, item.slot, `nested:${depth}:item`);
        if (!moved.ok) return { ok: false, detail: `nested: ${moved.detail}` };
        await this.closeCurrentContainer(100);
        await wait(100);
      }

      // Banner-pattern / player-head items are built from a placed block and picked with +DATA.
      for (const item of spec.items.filter((v) => v.banner !== undefined || v.skullOwner !== undefined)) {
        const built = await this.buildNativeBlockItem(state, item, pool, depth + 1);
        if (!built.ok || !built.item) return { ok: false, detail: `nested: ${built.detail}` };
        const opened = await this.openConsoleSource(state, pos, rid);
        if (!opened) return { ok: false, detail: `nested: 没打开父临时容器 ${pos.join(',')}` };
        await wait(100);
        const moved = await this.moveInventoryItemToContainer(state, built.item, 29, containerId, item.slot, `native:${depth}:item`);
        if (!moved.ok) return { ok: false, detail: `nested: ${moved.detail}` };
        await this.closeCurrentContainer(100);
        await wait(100);
      }

      // Recurse for nested container items, then put the picked child item into this block.
      for (const item of spec.items.filter((v) => v.nested !== undefined)) {
        if (item.customName !== undefined || item.enchantments !== undefined || item.trim !== undefined) {
          return { ok: false, detail: `nested: 嵌套物品槽 ${item.slot} 不支持额外名称/附魔/纹饰` };
        }
        const nestProblem = nestedContainerProblem(spec.block.id, item.nested!.block.id);
        if (nestProblem) return { ok: false, detail: `nested: ${nestProblem}` };
        const child = await this.buildNestedContainerItem(state, item.nested!, pool, depth + 1);
        if (!child.ok || !child.item) return { ok: false, detail: child.detail };
        const opened = await this.openConsoleSource(state, pos, rid);
        if (!opened) return { ok: false, detail: `nested: 没打开父临时容器 ${pos.join(',')}` };
        await wait(100);
        const moved = await this.moveInventoryItemToContainer(state, child.item, 29, containerId, item.slot, `nested:${depth}:child`);
        if (!moved.ok) return { ok: false, detail: `nested: ${moved.detail}` };
        await this.closeCurrentContainer(100);
        await wait(100);
      }

      // Pick the finished block with +DATA into the reserved (empty) work slot.
      await this.sendBatch([`replaceitem entity @s slot.hotbar ${state.workSlot} air 1 0`], { lingerMs: 0 }).catch(() => undefined);
      await wait(100);
      const center: [number, number, number] = [state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]];
      if (!(await this.moveTo(center))) return { ok: false, detail: `nested: 不能移动到控制台中心 ${center.join(',')}` };
      await wait(220);
      const picked = await this.pickBlockItemWithData(pos, state.workSlot);
      if (!picked.ok || !picked.item) return { ok: false, detail: `nested: +DATA 拾取失败：${picked.detail}` };
      if (spec.items.length && !picked.nbt) return { ok: false, detail: `nested: +DATA 物品没有方块实体 NBT（${spec.block.id}）` };
      return { ok: true, detail: '', item: picked.item };
    } finally {
      if (placed) await this.sendBatch([`setblock ${pos.join(' ')} air`], { lingerMs: 0 }).catch(() => undefined);
      pool.push(pos);
    }
  }

  /**
   * 固定控制台批量导入容器：先在控制台把一批（最多 4 个）源容器做好，
   * 再逐个传送到目标位 copy、回读、确认后 move 掉源容器。
   * 任何一步失败都不删除源容器，因此不会重演“失败后清理把物品一起清掉”。
   */
  async consoleContainers(tasks: ConsoleContainerTask[]): Promise<ConsoleContainerResult[]> {
    const state = this.consoleSession;
    const failAll = (detail: string): ConsoleContainerResult[] => {
      if (state) state.tainted = true;
      return tasks.map(() => ({ ok: false, detail }));
    };
    if (!state || !this.link || !this.joined) return failAll('console: 控制台会话不可用');
    if (state.tainted) return failAll('console: 控制台会话已中止');
    if (tasks.length > state.layout.sources.length) return failAll(`console: 单批最多 ${state.layout.sources.length} 个容器`);
    // 上一批结束时机器人停在目标位；先回到固定控制台，否则开不了铁砧/容器。
    if (!(await this.moveTo([state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]]))) {
      return failAll('console: 没能回到固定控制台');
    }
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const results: ConsoleContainerResult[] = tasks.map(() => ({ ok: false, detail: '未处理' }));
    const expected: InvSlot[][] = [];
    const rids: number[] = [];
    const nestedPool = this.nestedStagingPool(state);
    const raw = (n: number, r: string) => (r ? `${r} (request ${n})` : `request ${n}`);

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const src = state.layout.sources[i];
      try {
        const rid = await this.placeChestSource(src, task.block);
        if (!rid) return failAll(`console: 源容器 ${src.join(',')} 拿不到 runtime id`);
        rids[i] = rid;
        const sourceContainer = stackContainerForBlock(task.block.id);
        if (sourceContainer === undefined) return failAll(`console: 容器 ${task.block.id} 暂无工作台容器映射`);

        const ordinary = task.items.filter((item) => item.nested === undefined && item.customName === undefined && item.enchantments === undefined && item.trim === undefined
          && item.banner === undefined && item.skullOwner === undefined);
        if (ordinary.length) {
          const writes = ordinary.map((item) =>
            `replaceitem block ${src.join(' ')} slot.container ${item.slot} ${item.id} ${item.count} ${item.data}`);
          await this.sendBatch(writes, { lingerMs: 0 }).catch(() => undefined);
          await wait(80);
        }

        for (const item of task.items.filter((v) => v.nested === undefined && v.customName !== undefined && v.enchantments === undefined && v.trim === undefined
          && v.banner === undefined && v.skullOwner === undefined)) {
          const source = await this.setHotbarItemAndRead(state.workSlot, item.id, item.count, item.data);
          if (!source) return failAll(`console: 放物品后没收到槽 ${state.workSlot} 的背包快照`);
          await this.ensureAnvilExperience();
          const renamed = await this.anvilRename(item.customName!, { slot: state.workSlot, pos: state.layout.anvil, src: source });
          if (!renamed.ok) return failAll('console: ' + renamed.detail);
          await this.closeCurrentContainer();
          const result = pickRenamedInventoryStack(this.lastAnvilContainers, state.workSlot, item.customName!);
          if (!result) return failAll(`console: 改名响应里没有槽 ${state.workSlot}`);
          const opened = await this.openConsoleSource(state, src, rid);
          if (!opened) return failAll('console: 没打开源容器');
          await wait(100);
          const take = new StackRequest(40)
            .take(result.count, { container: 29, slot: state.workSlot, stackId: result.stackId }, { container: 60, slot: 0, stackId: 0 })
            .withCause(-1);
          this.link!.send(take.build()); await this.link!.flush();
          const tr = await this.awaitStackResponse(2500);
          if (!tr || tr.status !== 0) return failAll('console: 改名物品 take ' + raw(40, tr ? 'status=' + tr.status : 'timeout'));
          const place = new StackRequest(41)
            .place(result.count, { container: 60, slot: 0, stackId: result.stackId }, { container: sourceContainer, slot: item.slot, stackId: 0 })
            .withCause(-1);
          this.link!.send(place.build()); await this.link!.flush();
          const pr = await this.awaitStackResponse(2500);
          if (!pr || pr.status !== 0) return failAll('console: 改名物品 place ' + raw(41, pr ? 'status=' + pr.status : 'timeout'));
          await this.closeCurrentContainer(100);
          await wait(100);
        }

        for (const item of task.items.filter((v) => v.nested === undefined && v.banner === undefined && v.skullOwner === undefined
          && (v.enchantments !== undefined || v.trim !== undefined))) {
          const built = await this.prepareWorkbenchItem(state, item);
          if (!built.ok || !built.item) return failAll('console: ' + built.detail);
          const opened = await this.openConsoleSource(state, src, rid);
          if (!opened) return failAll('console: 没打开源容器');
          await wait(100);
          const moved = await this.moveInventoryItemToContainer(state, built.item, 29, sourceContainer, item.slot, `item:${item.slot}`);
          if (!moved.ok) return failAll('console: ' + moved.detail);
          await this.closeCurrentContainer(100);
          await wait(100);
        }

        for (const item of task.items.filter((v) => v.banner !== undefined || v.skullOwner !== undefined)) {
          const built = await this.buildNativeBlockItem(state, item, nestedPool, 0);
          if (!built.ok || !built.item) return failAll('console: ' + built.detail);
          const opened = await this.openConsoleSource(state, src, rid);
          if (!opened) return failAll('console: 没打开源容器');
          await wait(100);
          const moved = await this.moveInventoryItemToContainer(state, built.item, 29, sourceContainer, item.slot, `native:${item.slot}`);
          if (!moved.ok) return failAll('console: ' + moved.detail);
          await this.closeCurrentContainer(100);
          await wait(100);
        }

        for (const item of task.items.filter((v) => v.nested !== undefined)) {
          if (item.customName !== undefined || item.enchantments !== undefined || item.trim !== undefined) {
            return failAll(`console: nested: 嵌套物品槽 ${item.slot} 不支持额外名称/附魔/纹饰`);
          }
          const nestProblem = nestedContainerProblem(task.block.id, item.nested!.block.id);
          if (nestProblem) return failAll(`console: nested: ${nestProblem}`);
          const built = await this.buildNestedContainerItem(state, item.nested!, nestedPool, 0);
          if (!built.ok || !built.item) return failAll('console: ' + built.detail);
          const opened = await this.openConsoleSource(state, src, rid);
          if (!opened) return failAll('console: 没打开源容器');
          await wait(100);
          const moved = await this.moveInventoryItemToContainer(state, built.item, 29, sourceContainer, item.slot, `nested:${item.slot}`);
          if (!moved.ok) return failAll('console: ' + moved.detail);
          await this.closeCurrentContainer(100);
          await wait(100);
        }

        const sourceSlots = await this.readChestContent(src, state.opener, rid);
        if (!sourceSlots) return failAll(`console: 源容器 ${src.join(',')} 回读失败`);
        const valid = this.validateSourceChest(task, sourceSlots);
        if (!valid.ok) return failAll(`console: ${valid.detail}`);
        expected[i] = sourceSlots;
      } catch (error) {
        return failAll('console: ' + (error instanceof Error ? error.message : String(error)));
      }
    }

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const src = state.layout.sources[i];
      const rid = rids[i];
      try {
        const stand = await this.findChestStand(task.pos, state.safeTargetY);
        if (!stand) {
          state.tainted = true;
          results[i] = { ok: false, detail: 'console: 找不到容器旁安全站位' };
          for (let j = i + 1; j < results.length; j++) results[j] = { ok: false, detail: '前面的容器失败，本批中止' };
          return results;
        }
        await this.sendBatch([copyCommand(src, task.pos)], { lingerMs: 0 }).catch(() => undefined);
        await wait(150);
        const copyRid = this.blockRids.get(src.join(',')) ?? rid;
        let targetSlots = await this.readChestContent(task.pos, state.opener, copyRid);
        let cmp = targetSlots ? this.chestContentsMatch(expected[i], targetSlots) : { ok: false, detail: '目标箱回读失败' };
        if (!cmp.ok) {
          // 目标区块/方块可能刚加载，源还在；重试一次 copy。
          await this.sendBatch([copyCommand(src, task.pos)], { lingerMs: 0 }).catch(() => undefined);
          await wait(150);
          targetSlots = await this.readChestContent(task.pos, state.opener, copyRid);
          cmp = targetSlots ? this.chestContentsMatch(expected[i], targetSlots) : { ok: false, detail: '目标箱回读失败' };
        }
        if (!cmp.ok) {
          state.tainted = true;
          results[i] = { ok: false, detail: `console: 目标 ${task.pos.join(',')} 回读不一致：${cmp.detail}` };
          for (let j = i + 1; j < results.length; j++) results[j] = { ok: false, detail: '前面的容器失败，本批中止' };
          return results;
        }
        // 目标已经通过内容回读，才允许 move 掉源容器；move 只用于清源，不用于第一次写入。
        const moved = await this.sendBatch([cloneCommand(src, task.pos)], { lingerMs: 120 }).catch(() => null);
        if (!moved || moved[0]?.outcome !== 'ok') {
          state.tainted = true;
          results[i] = { ok: false, detail: `console: 目标已回读成功，但源容器 ${src.join(',')} 清理失败，源保留` };
          for (let j = i + 1; j < results.length; j++) results[j] = { ok: false, detail: '前面的容器失败，本批中止' };
          return results;
        }
        await wait(100);
        results[i] = { ok: true, detail: `consoleContainer ok container=${task.pos.join(',')} items=${task.items.length} ${cmp.detail}` };
      } catch (error) {
        state.tainted = true;
        results[i] = { ok: false, detail: 'console: ' + (error instanceof Error ? error.message : String(error)) };
        for (let j = i + 1; j < results.length; j++) results[j] = { ok: false, detail: '前面的容器失败，本批中止' };
        return results;
      }
    }
    return results;
  }

  /**
   * 固定控制台批量写牌：先在控制台源位真实放置并回读确认源牌，
   * 再逐个去目标 copy、回读、确认后才 move 掉源牌。
   */
  async writeSignsPlaced(tasks: SignTask[]): Promise<SignResult[]> {
    const state = this.consoleSession;
    const failAll = (detail: string, sent = false): SignResult[] => {
      if (state) state.tainted = true;
      return tasks.map(() => ({ sent, status: 'error', detail }));
    };
    if (!state || !this.link || !this.joined) return failAll('sign: 控制台会话不可用');
    if (state.tainted) return failAll('sign: 控制台会话已中止');
    if (tasks.length > state.layout.signs.length) return failAll(`sign: 单批最多 ${state.layout.signs.length} 块`);
    if (!(await this.moveTo([state.layout.anvil[0] + 2, state.layout.anvil[1], state.layout.anvil[2]]))) {
      return failAll('sign: 没能回到固定控制台');
    }
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const oakSignId = Number(process.env.NC_SIGN_ITEM_ID ?? 391);
    const held: InvSlot = { slot: state.workSlot, count: 1, stackId: 0, netId: oakSignId, blockRt: 0, extra: new Uint8Array(10) };
    const results: SignResult[] = tasks.map(() => ({ sent: false, status: 'error', detail: '未处理' }));
    const sources = [...state.layout.signs];
    const sourceWritten: boolean[] = tasks.map(() => false);

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const src = sources[i];
      let sourceOk = false;
      for (let attempt = 0; attempt < 2 && !sourceOk; attempt++) {
        await this.sendBatch([`replaceitem entity @s slot.hotbar ${state.workSlot} minecraft:oak_sign 1 0`], { lingerMs: 0 }).catch(() => undefined);
        await wait(180);
        const placed = await this.placeAndWriteSignAt(src, task.front, task.back, { slot: state.workSlot, held }).catch((error) => ({
          ok: false, detail: error instanceof Error ? error.message : String(error),
        }));
        if (!placed.ok) continue;
        const check = await this.syncSign({ pos: src, front: task.front, back: task.back }, 'verify');
        if (check.status === 'match') { sourceOk = true; sourceWritten[i] = true; break; }
      }
      if (!sourceOk) return failAll('sign: 控制台源牌放置/写入未确认，源保留', sourceWritten.some(Boolean));
    }

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const src = sources[i];
      try {
        const stand = await this.findSignStand(task.pos, state.safeTargetY);
        if (!stand) {
          state.tainted = true;
          results[i] = { sent: sourceWritten[i], status: 'error', detail: 'sign: 找不到目标旁安全站位' };
          for (let j = i + 1; j < results.length; j++) results[j] = { sent: sourceWritten[j], status: 'error', detail: '前面的告示牌失败，本批中止' };
          return results;
        }
        await this.sendBatch([copyCommand(src, task.pos)], { lingerMs: 120 }).catch(() => undefined);
        await wait(300);
        if (task.block) {
          await this.sendBatch([`setblock ${task.pos.join(' ')} ${task.block.id}${fmtStates(task.block.states)}`], { lingerMs: 80 }).catch(() => undefined);
          await wait(200);
        }
        let verification = await this.syncSign(task, 'verify');
        if (verification.status !== 'match') {
          // 目标区块刚加载时第一次 copy 可能没落地；源牌还在，重试一次。
          await this.sendBatch([copyCommand(src, task.pos)], { lingerMs: 120 }).catch(() => undefined);
          await wait(300);
          if (task.block) {
            await this.sendBatch([`setblock ${task.pos.join(' ')} ${task.block.id}${fmtStates(task.block.states)}`], { lingerMs: 80 }).catch(() => undefined);
            await wait(200);
          }
          verification = await this.syncSign(task, 'verify');
        }
        if (verification.status !== 'match') {
          state.tainted = true;
          results[i] = { sent: true, status: verification.status, detail: `sign: 目标 ${task.pos.join(',')} 回读未一致：${verification.detail}` };
          for (let j = i + 1; j < results.length; j++) results[j] = { sent: sourceWritten[j], status: 'error', detail: '前面的告示牌失败，本批中止' };
          return results;
        }
        // 目标已确认，才 move 源牌；move 后重新恢复目标方块类型/朝向。
        const moved = await this.sendBatch([cloneCommand(src, task.pos)], { lingerMs: 120 }).catch(() => null);
        if (!moved || moved[0]?.outcome !== 'ok') {
          state.tainted = true;
          results[i] = { sent: true, status: 'error', detail: `sign: 目标已确认，但源牌 ${src.join(',')} 清理失败，源保留` };
          for (let j = i + 1; j < results.length; j++) results[j] = { sent: sourceWritten[j], status: 'error', detail: '前面的告示牌失败，本批中止' };
          return results;
        }
        await wait(200);
        if (task.block) {
          await this.sendBatch([`setblock ${task.pos.join(' ')} ${task.block.id}${fmtStates(task.block.states)}`], { lingerMs: 80 }).catch(() => undefined);
          await wait(200);
        }
        // move 后复查一次，确保恢复方块类型/状态没有把文字弄丢。
        const finalCheck = await this.syncSign(task, 'verify');
        if (finalCheck.status !== 'match') {
          state.tainted = true;
          results[i] = { sent: true, status: finalCheck.status, detail: `sign: 源已清除但目标最终回读未一致：${finalCheck.detail}` };
          for (let j = i + 1; j < results.length; j++) results[j] = { sent: sourceWritten[j], status: 'error', detail: '前面的告示牌失败，本批中止' };
          return results;
        }
        results[i] = { sent: true, status: 'match', detail: finalCheck.detail };
      } catch (error) {
        state.tainted = true;
        results[i] = { sent: sourceWritten[i], status: 'error', detail: 'sign: ' + (error instanceof Error ? error.message : String(error)) };
        for (let j = i + 1; j < results.length; j++) results[j] = { sent: sourceWritten[j], status: 'error', detail: '前面的告示牌失败，本批中止' };
        return results;
      }
    }
    return results;
  }

  /**
   * 导入器用：把一个箱子的全部物品（普通槽 + `display.Name` 槽）在高空控制台重做，
   * 再用 clone 覆盖目标箱子。仅支持单个普通 chest；其它容器在 planner 侧降级。
   */
  async consoleContainer(task: ConsoleContainerTask, options?: { floorY?: number }): Promise<ConsoleContainerResult> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    if (task.block.id !== 'minecraft:chest') return { ok: false, detail: 'console: 目前只支持 chest' };
    if (task.items.some((item) => item.enchantments !== undefined || item.trim !== undefined)) {
      return { ok: false, detail: 'console: 附魔/纹饰物品需要固定控制台批量路径' };
    }
    if (task.items.some((item) => item.nested !== undefined)) {
      return { ok: false, detail: 'console: 嵌套容器物品需要固定控制台批量路径' };
    }
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const step = async (cmd: string, ms = 180) => {
      await this.sendBatch([cmd], { lingerMs: 0 }).catch(() => undefined);
      await wait(ms);
    };
    const floorBlock = process.env.NC_CONSOLE_FLOOR ?? CONSOLE_FLOOR_BLOCK;
    const height = options?.floorY !== undefined ? options.floorY - task.pos[1] : 16;
    const layout = makeConsoleLayout(task.pos, task.pos, Number.isFinite(height) && height > 0 ? height : 16);
    const [cx, cy, cz] = layout.container;
    const [ax, ay, az] = layout.anvil;
    const centerX = ax + 2;
    const centerZ = az;
    for (let t = 0; t < 3000 && !this.invSlots.length; t += 100) await wait(100);
    const initialInv = this.invSlots.slice();

const CONSOLE_TICK_NAME = 'mcsimconsole';
const TARGET_TICK_NAME = 'mcsimtarget';
    const emptyHotbar = Array.from({ length: 9 }, (_, s) => s).filter((s) => !initialInv.some((v) => v.slot === s));
    let workSlot = emptyHotbar[0];
    let opener: InvSlot | undefined;
    let borrow: { slot: number; item: InvSlot; parkSlot: number; parkedStackId: number; restored: boolean } | null = null;

    if (workSlot !== undefined) {
      opener = initialInv.find((v) => v.slot < 9 && v.slot !== workSlot && v.netId !== 0);
      if (!opener) {
        const emptyOpenerSlot = emptyHotbar.find((s) => s !== workSlot);
        if (emptyOpenerSlot !== undefined) {
          opener = { slot: emptyOpenerSlot, count: 0, stackId: 0, netId: 0, blockRt: 0, extra: new Uint8Array() };
        }
      }
      if (!opener) return { ok: false, detail: 'console: 没有可用来开箱的手持物' };
    } else {
      // 热键栏满了：先把一件热键栏物品寄存到工作台箱子，腾出槽位，结束后再放回。
      const candidate = initialInv.find((v) => v.slot < 9 && v.netId !== 0) as InvSlot | undefined;
      const other = candidate ? initialInv.find((v) => v.slot < 9 && v.slot !== candidate.slot && v.netId !== 0) as InvSlot | undefined : undefined;
      if (!candidate || !other) return { ok: false, detail: 'console: 热键栏没有可腾出的槽' };
      const usedSlots = new Set(task.items.map((item) => item.slot));
      const parkSlot = Array.from({ length: 27 }, (_, i) => i).find((s) => !usedSlots.has(s));
      if (parkSlot === undefined) return { ok: false, detail: 'console: 工作台容器没有空档寄存热键栏物品' };
      workSlot = candidate.slot;
      opener = other;
      borrow = { slot: workSlot, item: candidate, parkSlot, parkedStackId: 0, restored: false };
    }
    const heldOpener = opener;
    let buildCommands: string[];
    try {
      buildCommands = buildConsoleCommands(layout, floorBlock);
    } catch (error) {
      return { ok: false, detail: 'console: ' + (error instanceof Error ? error.message : String(error)) };
    }
    const closeOpen = async () => {
      if (!this.link || !this.containerOpen) return;
      const win = (this.containerOpen as { win: number }).win;
      const cw = new Writer();
      cw.u8(0x2f); cw.u8(win); cw.u8(0xf7); cw.bool(false);
      this.link.send(cw.end()); await this.link.flush();
      await wait(250);
    };
    const parkBorrowed = async (): Promise<boolean> => {
      if (!borrow) return true;
      const opened = await this.openAt(layout.container, heldOpener, { keepHeld: true });
      if (!opened) return false;
      await wait(300);
      const take = new StackRequest(8)
        .take(borrow.item.count, { container: 29, slot: borrow.slot, stackId: borrow.item.stackId }, { container: 60, slot: 0, stackId: 0 })
        .withCause(-1);
      this.link!.send(take.build()); await this.link!.flush();
      const tr = await this.awaitStackResponse(2500);
      if (!tr || tr.status !== 0) return false;
      const place = new StackRequest(9)
        .place(borrow.item.count, { container: 60, slot: 0, stackId: borrow.item.stackId }, { container: 7, slot: borrow.parkSlot, stackId: 0 })
        .withCause(-1);
      this.link!.send(place.build()); await this.link!.flush();
      const pr = await this.awaitStackResponse(2500);
      const parked = pr?.containers?.find((c) => c.container === 7 && c.slot === borrow!.parkSlot)?.stackId;
      if (!pr || pr.status !== 0 || parked === undefined) return false;
      borrow.parkedStackId = parked;
      await closeOpen();
      await wait(250);
      return true;
    };
    const restoreBorrowed = async (): Promise<boolean> => {
      if (!borrow || borrow.restored) return true;
      if (!this.link || !this.joined) return false;
      const opened = await this.openAt(layout.container, heldOpener, { keepHeld: true });
      if (!opened) return false;
      await wait(300);
      const take = new StackRequest(20)
        .take(borrow.item.count, { container: 7, slot: borrow.parkSlot, stackId: borrow.parkedStackId }, { container: 60, slot: 0, stackId: 0 })
        .withCause(-1);
      this.link.send(take.build()); await this.link.flush();
      const tr = await this.awaitStackResponse(2500);
      if (!tr || tr.status !== 0) return false;
      const place = new StackRequest(21)
        .place(borrow.item.count, { container: 60, slot: 0, stackId: borrow.parkedStackId }, { container: 12, slot: borrow.slot, stackId: 0 })
        .withCause(-1);
      this.link.send(place.build()); await this.link.flush();
      const pr = await this.awaitStackResponse(2500);
      if (!pr || pr.status !== 0) return false;
      borrow.restored = true;
      await closeOpen();
      await wait(250);
      return true;
    };

    let cleanupPlatform = true;
    try {
      await this.sendBatch(buildCommands, { lingerMs: 150 }).catch(() => undefined);
      await wait(300);
      // 工作台容器必须和目标任务同方块状态，clone 过去才不会把朝向改掉。
      this.blockRids.delete([cx, cy, cz].join(','));
      await step(`setblock ${cx} ${cy} ${cz} air`, 100);
      await step(`setblock ${cx} ${cy} ${cz} ${task.block.id}${fmtStates(task.block.states)}`, 150);
      this.blockRids.delete([ax, ay, az].join(','));
      await step(`setblock ${ax} ${ay} ${az} air`, 100);
      await step(`setblock ${ax} ${ay} ${az} anvil`, 150);
      await wait(250);
      const landed = await this.moveTo([centerX, cy, centerZ]);
      if (!landed) return { ok: false, detail: 'console: 没能传送到工作台' };
      const checks = await this.sendBatch([
        `testforblock ${layout.anvil.join(' ')} minecraft:anvil`,
        `testforblock ${ax} ${ay - 1} ${az} ${floorBlock}`,
      ], { lingerMs: 100 }).catch(() => null);
      if (!checks || checks[0]?.outcome !== 'ok' || checks[1]?.outcome !== 'ok') {
        return { ok: false, detail: `console: 平台自检失败 floor=${floorBlock}` };
      }

      if (borrow && !(await parkBorrowed())) {
        cleanupPlatform = false;
        return { ok: false, detail: 'console: 无法把热键栏物品寄存到工作台容器' };
      }

      if (task.items.some((item) => item.banner !== undefined || item.skullOwner !== undefined)) {
        return { ok: false, detail: 'console: 单容器回退不支持旗帜图案/头颅 NBT（需要固定控制台批量路径）' };
      }
      const ordinary = task.items.filter((item) => item.nested === undefined && item.customName === undefined && item.enchantments === undefined && item.trim === undefined);
      if (ordinary.length) {
        const writes = ordinary.map((item) =>
          `replaceitem block ${cx} ${cy} ${cz} slot.container ${item.slot} ${item.id} ${item.count} ${item.data}`);
        await this.sendBatch(writes, { lingerMs: 150 }).catch(() => undefined);
        await wait(250);
      }

      for (const item of task.items.filter((v) => v.customName)) {
        const name = item.customName!;
        this.invSlots = this.invSlots.filter((v) => v.slot !== workSlot);
        await step(`replaceitem entity @s slot.hotbar ${workSlot} air 1 0`, 100);
        await step(`replaceitem entity @s slot.hotbar ${workSlot} ${item.id} ${item.count} ${item.data}`, 150);
        let source = this.invSlots.find((v) => v.slot === workSlot && v.netId !== 0);
        for (let t = 0; t < 2500 && !source; t += 100) {
          await wait(100);
          source = this.invSlots.find((v) => v.slot === workSlot && v.netId !== 0);
        }
        if (!source) return { ok: false, detail: `console: 放物品后没收到槽 ${workSlot} 的背包快照` };
        await this.ensureAnvilExperience();
        const renamed = await this.anvilRename(name, { slot: workSlot, pos: layout.anvil });
        if (!renamed.ok) return { ok: false, detail: 'console: ' + renamed.detail };
        await closeOpen();
        const result = pickRenamedInventoryStack(this.lastAnvilContainers, workSlot, name);
        if (!result) return { ok: false, detail: `console: 改名响应里没有槽 ${workSlot}` };
        const opened = await this.openAt(layout.container, heldOpener, { keepHeld: true });
        if (!opened) return { ok: false, detail: 'console: 没打开工作台容器' };
        await wait(300);
        const take = new StackRequest(10)
          .take(result.count, { container: 29, slot: workSlot, stackId: result.stackId }, { container: 60, slot: 0, stackId: 0 })
          .withCause(-1);
        this.link!.send(take.build()); await this.link!.flush();
        const tr = await this.awaitStackResponse(2500);
        if (!tr || tr.status !== 0) return { ok: false, detail: 'console: 改名物品 take status=' + (tr ? tr.status : 'timeout') };
        const place = new StackRequest(11)
          .place(result.count, { container: 60, slot: 0, stackId: result.stackId }, { container: 7, slot: item.slot, stackId: 0 })
          .withCause(-1);
        this.link!.send(place.build()); await this.link!.flush();
        const pr = await this.awaitStackResponse(2500);
        if (!pr || pr.status !== 0) return { ok: false, detail: 'console: 改名物品 place status=' + (pr ? pr.status : 'timeout') };
        await closeOpen();
        await wait(250);
      }

      if (borrow && !(await restoreBorrowed())) {
        cleanupPlatform = false;
        return { ok: false, detail: 'console: 热键栏寄存物品没能放回' };
      }
      await this.sendBatch([cloneCommand(layout.container, task.pos)], { lingerMs: 150 }).catch(() => undefined);
      await wait(450);
      return { ok: true, detail: `consoleContainer ok container=${task.pos.join(',')} items=${task.items.length}` };
    } finally {
      await closeOpen().catch(() => undefined);
      if (borrow && !borrow.restored) {
        const restored = await restoreBorrowed().catch(() => false);
        if (!restored) cleanupPlatform = false;
      }
      if (cleanupPlatform) {
        await this.sendBatch(cleanupConsoleCommands(layout), { lingerMs: 150 }).catch(() => undefined);
      }
    }
  }

  /**
   * 回读一个箱子，可选按 NBT 名匹配。
   *
   * 专项验证用：在箱子旁临时垫一格石头、把机器人传过去、用背包里一件未改动的物品开箱，
   * 读完关窗并清掉垫块。目标箱子本身的方块不动。`expectName` 会按 UTF-8 在槽位 extra
   * （物品 NBT 缓冲区）里查找，找不到就判失败。
   */
  async readChestAt(pos: [number, number, number], expectName?: string): Promise<{ ok: boolean; detail: string }> {
    if (!this.link) return { ok: false, detail: 'not joined' };
    for (let t = 0; t < 3000 && !this.invSlots.length; t += 100) await new Promise((r) => setTimeout(r, 100));
    const held = this.invSlots.find((x) => x.slot < 9 && x.netId !== 0) ?? this.invSlots[0];
    if (!held) return { ok: false, detail: 'readChest: 背包里没有可用来开箱的物品' };
    const [x, y, z] = pos;
    const standX = x + 1;
    const standZ = z;
    let opened = false;
    let tempChest: [number, number, number] | null = null;
    try {
      // 先传到箱子斜上方把区块带起来，再垫支撑块站上去。
      await this.moveTo([standX, y + 1, standZ]);
      await this.sendBatch([`setblock ${standX} ${y - 1} ${standZ} stone`], { lingerMs: 150 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 300));
      const arrived = await this.moveTo([standX, y, standZ]);
      if (!arrived) return { ok: false, detail: 'readChest: 没传送到箱子旁' };
      // 目标箱是持久化方块，重连后服务端不会给它补 UpdateBlock，runtime id 拿不到。
      // 在旁边放一个同状态的临时箱子拿 chest 的 runtime id，再用这个 id 点目标箱。
      let rid = this.blockRids.get(pos.join(','));
      if (!rid) {
        tempChest = [x + 2, y, z];
        const key = tempChest.join(',');
        this.blockRids.delete(key);
        await this.sendBatch([`setblock ${tempChest.join(' ')} chest`], { lingerMs: 150 }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 300));
        rid = (await this.waitBlockRid(tempChest, 2000)) ?? undefined;
        if (rid && process.env.NC_DEBUG) process.stderr.write('[readChest] 临时箱子 rid=' + rid + '\n');
      }
      this.containerSlots = [];
      const win = await this.openAt(pos, held, { keepHeld: true, allowRidZero: !rid, ridOverride: rid });
      if (!win) return { ok: false, detail: 'readChest: 没打开箱子' };
      opened = true;
      for (let t = 0; t < 2000 && !this.containerSlots.length; t += 50) await new Promise((r) => setTimeout(r, 50));
      const slots = this.containerSlots.map((s) => ({
        slot: s.slot,
        count: s.count,
        stackId: s.stackId,
        netId: s.netId,
        extraLength: s.extra.length,
        extra: s.extra,
      }));
      const summary = slots.map((s) => `${s.slot}:net=${s.netId},n=${s.count},sid=${s.stackId},x=${s.extraLength}`).join(' ');
      if (expectName) {
        const needle = Buffer.from(expectName, 'utf8');
        const match = slots.find((s) => Buffer.from(s.extra).includes(needle));
        if (!match) return { ok: false, detail: `readChest: 没找到 NBT 名 ${expectName}; slots=[${summary}]` };
        return { ok: true, detail: `readChest ok slot=${match.slot} count=${match.count} stack=${match.stackId} name=${expectName} extra=${match.extraLength}; slots=[${summary}]` };
      }
      return { ok: slots.length > 0, detail: `readChest slots=[${summary}]` };
    } finally {
      if (opened && this.link) {
        const cw = new Writer();
        cw.u8(0x2f); cw.u8((this.containerOpen as { win: number } | null)?.win ?? 3); cw.u8(0xf7); cw.bool(false);
        this.link.send(cw.end()); await this.link.flush();
      }
      await this.sendBatch([`setblock ${standX} ${y - 1} ${standZ} air`], { lingerMs: 100 }).catch(() => undefined);
      if (tempChest) await this.sendBatch([`setblock ${tempChest.join(' ')} air`], { lingerMs: 100 }).catch(() => undefined);
    }
  }

  /** 实验：放箱子→点击→等 ContainerOpen(type=0)→take→cursor→place→container slot 0。 */
  async chestTest(): Promise<{ ok: boolean; detail: string }> {
    if (!this.link) return { ok: false, detail: 'not joined' };
    if (process.env.NC_POS) {
      const q = process.env.NC_POS.split(',').map(Number);
      if (q.length === 3 && q.every(Number.isFinite)) this.selfPos = [q[0], q[1], q[2]];
    }
    for (let t = 0; t < 3000 && !this.invSlots.length; t += 100) await new Promise((r) => setTimeout(r, 100));
    const src = this.invSlots[0];
    if (!src) return { ok: false, detail: 'chestTest: 没有物品' };
    const cnt = src.count;
    let ax = Math.floor(this.selfPos[0]) + 2;
    let ay = Math.floor(this.selfPos[1]);
    let az = Math.floor(this.selfPos[2]);
    if (process.env.NC_CHEST_POS) {
      const cq = process.env.NC_CHEST_POS.split(',').map(Number);
      if (cq.length === 3) [ax, ay, az] = [cq[0], cq[1], cq[2]];
    }
    let rid = 0;
    if (process.env.NC_CHEST_NOSET === '1') {
      rid = this.blockRids.get([ax, ay, az].join(',')) ?? (await this.waitBlockRid([ax, ay, az], 1500)) ?? 0;
      if (!rid) {
        // 没收到过该位置的 UpdateBlock：先 setblock 成别的再设回来以触发更新
        this.blockRids.delete([ax, ay, az].join(','));
        await this.sendBatch([`setblock ${ax} ${ay} ${az} air`], { lingerMs: 120 }).catch(() => undefined);
        await this.sendBatch([`setblock ${ax} ${ay} ${az} chest`], { lingerMs: 120 }).catch(() => undefined);
        rid = (await this.waitBlockRid([ax, ay, az], 2500)) ?? 0;
      }
    } else {
      this.blockRids.delete([ax, ay, az].join(','));
      await this.sendBatch([`setblock ${ax} ${ay - 1} ${az} stone`], { lingerMs: 120 }).catch(() => undefined);
      await this.sendBatch([`setblock ${ax} ${ay} ${az} air`], { lingerMs: 120 }).catch(() => undefined);
      await this.sendBatch([`setblock ${ax} ${ay} ${az} chest`], { lingerMs: 120 }).catch(() => undefined);
      rid = (await this.waitBlockRid([ax, ay, az], 3000)) ?? 0;
    }
    if (!rid) return { ok: false, detail: 'chestTest: 拿不到 rid' };
    if (process.env.NC_DEBUG) process.stderr.write('[chestTest] pos=' + [ax, ay, az].join(',') + ' rid=' + rid + ' selfPos=' + this.selfPos.join(',') + '\n');
    if (process.env.NC_CHEST_FILL) {
      const [name, countS, dataS] = process.env.NC_CHEST_FILL.split(',');
      await this.sendBatch([`replaceitem block ${ax} ${ay} ${az} slot.container 0 ${name} ${countS} ${dataS ?? 0}`], { lingerMs: 100 }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 250));
    }
    const eye: [number, number, number] = [this.selfPos[0], this.selfPos[1], this.selfPos[2]];
    let blockFace = 1;
    if (eye[0] < ax) blockFace = 4; else if (eye[0] > ax + 1) blockFace = 5;
    else if (eye[2] < az) blockFace = 2; else if (eye[2] > az + 1) blockFace = 3;
    else if (eye[1] > ay + 1) blockFace = 1; else if (eye[1] < ay) blockFace = 0;
    const faceOff: [number, number, number] = blockFace === 4 ? [0, 0.5, 0.5] : blockFace === 5 ? [1, 0.5, 0.5]
      : blockFace === 2 ? [0.5, 0.5, 0] : blockFace === 3 ? [0.5, 0.5, 1]
      : blockFace === 1 ? [0.5, 1, 0.5] : [0.5, 0, 0.5];
    const fp: [number, number, number] = [ax + faceOff[0], ay + faceOff[1], az + faceOff[2]];
    const adx = fp[0] - eye[0]; const ady = fp[1] - eye[1]; const adz = fp[2] - eye[2];
    this.selfYaw = Math.atan2(-adx, adz) * 180 / Math.PI;
    this.selfPitch = Math.atan2(-ady, Math.sqrt(adx * adx + adz * adz)) * 180 / Math.PI;
    await new Promise((r) => setTimeout(r, 150));
    const ridBig = BigInt(this.runtimeEntityId ?? '0');
    const sendAction = async (action: number, pos: number[], result: number[], face: number) => {
      const aw = new Writer();
      aw.varint(0x24); aw.varint64(ridBig); aw.zigzag(action);
      aw.zigzag(pos[0]); aw.varint(pos[1]); aw.zigzag(pos[2]);
      aw.zigzag(result[0]); aw.varint(result[1]); aw.zigzag(result[2]);
      aw.zigzag(face);
      this.link!.send(aw.end()); await this.link!.flush();
    };
    const hotbar = src.slot < 9 ? src.slot : 0;
    {
      const mw = new Writer();
      mw.varint(0x1f); mw.varint64(ridBig);
      mw.zigzag(src.netId); mw.u16le(src.count); mw.varint(0); mw.u8(0); mw.zigzag(src.blockRt);
      mw.varint(src.extra.length); mw.bytes(src.extra);
      mw.u8(hotbar); mw.u8(hotbar); mw.u8(0);
      this.link.send(mw.end()); await this.link.flush();
      await new Promise((r) => setTimeout(r, 80));
    }
    await sendAction(28, [ax, ay, az], [ax, ay, az], blockFace);
    await new Promise((r) => setTimeout(r, 40));
    {
      const aw = new Writer();
      aw.varint(0x2c); aw.u8(1); aw.varint64(ridBig); aw.f32le(0); aw.bool(true);
      const ss = new TextEncoder().encode('interact');
      aw.varint(ss.length); aw.bytes(ss); aw.u8(1);
      this.link.send(aw.end()); await this.link.flush();
    }
    await new Promise((r) => setTimeout(r, 40));
    this.containerOpen = null;
    this.link.send(buildClickBlock([ax, ay, az], rid, eye, blockFace, src.netId, faceOff, hotbar, cnt, src.blockRt, src.extra));
    await this.link.flush();
    await new Promise((r) => setTimeout(r, 40));
    await sendAction(29, [ax, ay, az], [0, 0, 0], 0);
    let opened: { win: number; type: number } | null = null;
    for (let t = 0; t < 2500; t += 50) {
      if (this.containerOpen) { opened = this.containerOpen; break; }
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!opened) return { ok: false, detail: 'chestTest: 没收到 ContainerOpen' };

    if (process.env.NC_CHEST_TAKE === '1') {
      for (let t = 0; t < 2000 && !this.containerSlots.length; t += 50) await new Promise((r) => setTimeout(r, 50));
      const cs = this.containerSlots.find((x) => x.slot === 0) ?? this.containerSlots[0];
      if (!cs) return { ok: false, detail: 'chestTake: 容器槽为空 (containerSlots=' + this.containerSlots.length + ')' };
      const t1 = new StackRequest(1).take(cs.count, { container: 7, slot: cs.slot, stackId: cs.stackId }, { container: 60, slot: 0, stackId: 0 }).withCause(-1);
      this.link.send(t1.build()); await this.link.flush();
      const ts1 = await this.awaitStackResponse(2500);
      if (!ts1 || ts1.status !== 0) return { ok: false, detail: 'chestTake: take status=' + (ts1 ? ts1.status : 'timeout') };
      const t2 = new StackRequest(2).place(cs.count, { container: 60, slot: 0, stackId: cs.stackId }, { container: 12, slot: 0, stackId: 0 }).withCause(-1);
      this.link.send(t2.build()); await this.link.flush();
      const ts2 = await this.awaitStackResponse(2500);
      return { ok: !!(ts2 && ts2.status === 0), detail: 'chestTake: slot=' + cs.slot + ' stack=' + cs.stackId + ' count=' + cs.count + ' take=' + ts1.status + ' place=' + (ts2 ? ts2.status : 'timeout') };
    }

    const r1 = new StackRequest(1).take(cnt, { container: 29, slot: src.slot, stackId: src.stackId }, { container: 60, slot: 0, stackId: 0 }).withCause(-1);
    this.link.send(r1.build()); await this.link.flush();
    const s1 = await this.awaitStackResponse(2500);
    if (!s1 || s1.status !== 0) return { ok: false, detail: 'chestTest: req1 status=' + (s1 ? s1.status : 'timeout') + ' containerOpen=' + JSON.stringify(opened) };

    const r2 = new StackRequest(2).place(cnt, { container: 60, slot: 0, stackId: src.stackId }, { container: 7, slot: 0, stackId: 0 }).withCause(-1);
    this.link.send(r2.build()); await this.link.flush();
    const s2 = await this.awaitStackResponse(2500);
    return { ok: !!(s2 && s2.status === 0), detail: 'chestTest: open=' + JSON.stringify(opened) + ' req1=' + s1.status + ' req2=' + (s2 ? s2.status : 'timeout') };
  }

  /** High request ids for nested picked-item placement, away from fixed probe ids. */
  private nestedStackRequestSeq = 10000;

  /** 等待 ItemStackResponse(148) 的队列。 */
  private readonly stackWaiters: Array<(r: { status: number; rid: number; containers?: Array<{ container: number; slot: number; count: number; stackId: number; customName: string }> }) => void> = [];

  /** 等一条 148 响应（超时返回 null）。 */
  private awaitStackResponse(timeoutMs = 3000): Promise<{ status: number; rid: number; containers?: Array<{ container: number; slot: number; count: number; stackId: number; customName: string }> } | null> {
    return new Promise((resolve) => {
      let done = false;
      const fn = (r: { status: number; rid: number; containers?: Array<{ container: number; slot: number; count: number; stackId: number; customName: string }> }) => { if (!done) { done = true; resolve(r); } };
      this.stackWaiters.push(fn);
      setTimeout(() => { if (!done) { done = true; resolve(null); } }, timeoutMs);
    });
  }

  /**
   * 铁砧改名（封装自实测通过的流程）：
   * 放铁砧 → 点击打开（ContainerOpen type=5）→ take→cursor → place→anvil_input →
   * optional+consume+place（custom_names=[name], cause=3 anvil_text）→ 结果放回原槽。
   */
  async anvilRename(name: string, opts?: { slot?: number; pos?: [number, number, number]; src?: InvSlot; held?: InvSlot }): Promise<{ ok: boolean; detail: string }> {
    if (!this.link) return { ok: false, detail: 'not joined' };
    if (process.env.NC_POS) {
      const q = process.env.NC_POS.split(',').map(Number);
      if (q.length === 3 && q.every(Number.isFinite)) this.selfPos = [q[0], q[1], q[2]];
    }
    if (process.env.NC_YAW !== undefined) this.selfYaw = Number(process.env.NC_YAW);
    if (process.env.NC_PITCH !== undefined) this.selfPitch = Number(process.env.NC_PITCH);
    const src = opts?.src ?? (opts?.slot !== undefined ? this.invSlots.find((x) => x.slot === opts.slot) : this.invSlots[0]);
    if (!src) return { ok: false, detail: 'anvilRename: 没有可用的物品槽' };
    // 主背包里的物品（slot >= 9）不能用来选热键栏；开铁砧 UI 时用另一个未改动的手持物品。
    const held = opts?.held ?? src;
    if (process.env.NC_DEBUG) process.stderr.write('[anvilRename] src=' + JSON.stringify(src) + ' selfPos=' + this.selfPos.join(',') + '\n');
    const cnt = src.count;

    let ax: number; let ay: number; let az: number;
    let rid = 0;
    if (opts?.pos) {
      [ax, ay, az] = opts.pos;
      rid = Number(process.env.NC_ANVIL_RID ?? 0)
        || (this.blockRids.get([ax, ay, az].join(',')) ?? (await this.waitBlockRid([ax, ay, az], 2000)) ?? 0);
    } else {
      ax = Math.floor(this.selfPos[0]) + 2;
      ay = Math.floor(this.selfPos[1]);
      az = Math.floor(this.selfPos[2]);
      this.blockRids.delete([ax, ay, az].join(','));
      await this.sendBatch([`setblock ${ax} ${ay - 1} ${az} stone`], { lingerMs: 120 }).catch(() => undefined);
      // 先清空再放，保证一定有 UpdateBlock 回来（同方块 setblock 会被拒、无更新）
      await this.sendBatch([`setblock ${ax} ${ay} ${az} air`], { lingerMs: 120 }).catch(() => undefined);
      await this.sendBatch([`setblock ${ax} ${ay} ${az} anvil`], { lingerMs: 120 }).catch(() => undefined);
      rid = (await this.waitBlockRid([ax, ay, az], 3000)) ?? 0;
    }
    if (!rid) return { ok: false, detail: 'anvilRename: 拿不到铁砧 runtime id' };

    // 看向/选面（照 acacia-bot）
    const eye: [number, number, number] = [this.selfPos[0], this.selfPos[1], this.selfPos[2]];
    let blockFace = 1;
    if (eye[0] < ax) blockFace = 4; else if (eye[0] > ax + 1) blockFace = 5;
    else if (eye[2] < az) blockFace = 2; else if (eye[2] > az + 1) blockFace = 3;
    else if (eye[1] > ay + 1) blockFace = 1; else if (eye[1] < ay) blockFace = 0;
    const faceOff: [number, number, number] = blockFace === 4 ? [0, 0.5, 0.5] : blockFace === 5 ? [1, 0.5, 0.5]
      : blockFace === 2 ? [0.5, 0.5, 0] : blockFace === 3 ? [0.5, 0.5, 1]
      : blockFace === 1 ? [0.5, 1, 0.5] : [0.5, 0, 0.5];
    const fp: [number, number, number] = [ax + faceOff[0], ay + faceOff[1], az + faceOff[2]];
    const adx = fp[0] - eye[0]; const ady = fp[1] - eye[1]; const adz = fp[2] - eye[2];
    this.selfYaw = Math.atan2(-adx, adz) * 180 / Math.PI;
    this.selfPitch = Math.atan2(-ady, Math.sqrt(adx * adx + adz * adz)) * 180 / Math.PI;
    await new Promise((r) => setTimeout(r, 150));
    const ridBig = BigInt(this.runtimeEntityId ?? '0');
    const sendAction = async (action: number, pos: number[], result: number[], face: number) => {
      const aw = new Writer();
      aw.varint(0x24); aw.varint64(ridBig); aw.zigzag(action);
      aw.zigzag(pos[0]); aw.varint(pos[1]); aw.zigzag(pos[2]);
      aw.zigzag(result[0]); aw.varint(result[1]); aw.zigzag(result[2]);
      aw.zigzag(face);
      this.link!.send(aw.end()); await this.link!.flush();
    };
    const faceOffDelta: [number, number, number] = blockFace === 4 ? [-1, 0, 0] : blockFace === 5 ? [1, 0, 0]
      : blockFace === 2 ? [0, 0, -1] : blockFace === 3 ? [0, 0, 1] : blockFace === 1 ? [0, 1, 0] : [0, -1, 0];
    const resPos: [number, number, number] = src.blockRt !== 0
      ? [ax + faceOffDelta[0], ay + faceOffDelta[1], az + faceOffDelta[2]] : [ax, ay, az];
    const hotbar = held.slot < 9 ? held.slot : 0;
    {
      const mw = new Writer();
      mw.varint(0x1f); mw.varint64(ridBig);
      mw.zigzag(held.netId); mw.u16le(held.count); mw.varint(0); mw.u8(0); mw.zigzag(held.blockRt);
      mw.varint(held.extra.length); mw.bytes(held.extra);
      mw.u8(hotbar); mw.u8(hotbar); mw.u8(0);
      this.link.send(mw.end()); await this.link.flush();
      await new Promise((r) => setTimeout(r, 40));
    }
    await sendAction(28, [ax, ay, az], resPos, blockFace);
    await new Promise((r) => setTimeout(r, 20));
    {
      const aw = new Writer();
      aw.varint(0x2c); aw.u8(1); aw.varint64(ridBig); aw.f32le(0); aw.bool(true);
      const ss = new TextEncoder().encode('interact');
      aw.varint(ss.length); aw.bytes(ss); aw.u8(1);
      this.link.send(aw.end()); await this.link.flush();
    }
    await new Promise((r) => setTimeout(r, 20));
    this.containerOpen = null;
    this.link.send(buildClickBlock([ax, ay, az], rid, eye, blockFace, held.netId, faceOff, hotbar, held.count, held.blockRt, held.extra));
    await this.link.flush();
    await new Promise((r) => setTimeout(r, 20));
    await sendAction(29, [ax, ay, az], [0, 0, 0], 0);

    let opened = false;
    for (let t = 0; t < 2500; t += 25) {
      if (this.containerOpen && (this.containerOpen as { type: number }).type === 5) { opened = true; break; }
      await new Promise((r) => setTimeout(r, 25));
    }
    if (process.env.NC_DEBUG) process.stderr.write('[anvilRename] after click containerOpen=' + JSON.stringify(this.containerOpen) + ' rid=' + rid + ' pos=' + [ax, ay, az].join(',') + '\n');
    if (!opened) return { ok: false, detail: 'anvilRename: 没收到 anvil 的 ContainerOpen' };

    const r1 = new StackRequest(1).take(cnt, { container: 29, slot: src.slot, stackId: src.stackId }, { container: 60, slot: 0, stackId: 0 }).withCause(-1);
    this.link.send(r1.build()); await this.link.flush();
    const s1 = await this.awaitStackResponse(2500);
    if (!s1 || s1.status !== 0) return { ok: false, detail: 'anvilRename: req1 status=' + (s1 ? s1.status : 'timeout') };

    const r2 = new StackRequest(2).place(cnt, { container: 60, slot: 0, stackId: src.stackId }, { container: 0, slot: 1, stackId: 0 }).withCause(-1);
    this.link.send(r2.build()); await this.link.flush();
    const s2 = await this.awaitStackResponse(2500);
    if (!s2 || s2.status !== 0) return { ok: false, detail: 'anvilRename: req2 status=' + (s2 ? s2.status : 'timeout') };

    // 结果放回源槽。实测放回“第一个空槽”会回 status=50（FailedToValidateDstSlot），
    // 放回 src.slot 才是 status=0；新 stackId 由第 3 条 148 响应的 containers 带回。
    const r3 = new StackRequest(3)
      .optional(0, 0)
      .consume(cnt, { container: 0, slot: 1, stackId: src.stackId })
      .place(cnt, { container: 61, slot: 50, stackId: -7 }, { container: 12, slot: src.slot, stackId: 0 })
      .name(name)
      .withCause(3);
    this.link.send(r3.build()); await this.link.flush();
    const s3 = await this.awaitStackResponse(2500);
    if (!s3 || s3.status !== 0) return { ok: false, detail: 'anvilRename: req3 status=' + (s3 ? s3.status : 'timeout') + (s3?.status === 9 ? ' (InvalidCraftResult; anvil naming needs 1 XP level)' : '') };
    this.lastAnvilContainers = s3.containers ?? [];
    if (process.env.NC_DEBUG) process.stderr.write('[anvilRename] containers=' + JSON.stringify(this.lastAnvilContainers) + '\n');
    return { ok: true, detail: `anvilRename ok name=${name} slot=${src.slot} count=${cnt}` };
  }

  /** 发一条带 item_interact(bit34) 事务的 PlayerAuthInput（新版点方块交互走这里）。 */
  private async sendUseItemAuthInput(payload: Uint8Array): Promise<void> {
    if (!this.link) return;
    this.authTick += 1n;
    this.link.send(buildPlayerAuthInput({
      pitch: this.selfPitch,
      yaw: this.selfYaw,
      position: this.selfPos,
      tick: this.authTick,
      inputData: DEFAULT_INPUT_DATA | (1n << 34n),
      transaction: payload,
      bitsetStyle: process.env.NC_AUTH_BITSET_STYLE === 'list' ? 'list' as const : 'varint' as const,
    }));
    await this.link.flush();
  }
  private editorEcho = false;

  /** 服务端第一次主动下发 PyRpc（权限表/事件）后，命令通道才算就绪。 */
  private ready: (() => void) | null = null;

  private onPackets(packets: Uint8Array[]) {
    for (const packet of packets) {
      const id = packet[0];
      if (process.env.NC_TRACE_IDS === '1') process.stderr.write(`[trace-in] id=${id} len=${packet.length}\n`);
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
        this.markDisconnected();
        continue;
      }
      if (id === 30) {
        // 命令改动物品（如 /enchant）后，服务端用 NORMAL InventoryTransaction
        // 回传 window 0 的旧/新物品；必须更新 stack_id，否则后续 ItemStackRequest
        // 会使用旧 id 并回 status 49 FailedToValidateSrcSlot。
        try {
          const sync = parseInventoryTransaction(packet);
          if (sync.transactionType === 0) {
            for (const action of sync.actions) {
              if (action.sourceType !== 0 || action.windowId !== 0) continue;
              const item = action.newItem;
              if (item.netId === 0 || item.count === 0) {
                this.invSlots = this.invSlots.filter((v) => v.slot !== action.slot);
              } else {
                const next = { slot: action.slot, count: item.count, stackId: item.stackId, netId: item.netId, blockRt: item.blockRt, extra: item.extra };
                const at = this.invSlots.findIndex((v) => v.slot === action.slot);
                if (at >= 0) this.invSlots[at] = next;
                else this.invSlots.push(next);
                this.invSlots.sort((a, b) => a.slot - b.slot);
              }
              this.invSeq += 1;
              if (process.env.NC_DEBUG) {
                process.stderr.write(`[invtx] window0 slot=${action.slot} net=${item.netId} count=${item.count} stackId=${item.stackId} extra=${item.extra.length}\n`);
              }
            }
          }
        } catch (error) {
          if (process.env.NC_DEBUG) process.stderr.write(`[invtx] parse failed: ${(error as Error).message}\n`);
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
        if (pid === 314) process.stderr.write(`[in314] ${Buffer.from(packet).toString('hex')}\n`);
      }
      if (id === 0x2e) {
        try {
          const r = new Reader(packet);
          r.varint();                 // packet id
          const win = (r.u8() << 24) >> 24;   // WindowID: i8
          const type = (r.u8() << 24) >> 24;  // WindowType: i8
          this.containerOpen = { win, type };
          process.stderr.write(`[container] open win=${win} type=${type}\n`);
        } catch { /* ignore */ }
      }
      if (id === 0x2f) {
        let win = -1;
        let type = -1;
        let server = false;
        try {
          const r = new Reader(packet);
          r.varint();                 // packet id
          win = (r.u8() << 24) >> 24;
          type = (r.u8() << 24) >> 24;
          server = r.bool();
        } catch { /* 旧服务端载荷可能更短 */ }
        // A close for an older window can arrive after we already opened the next container.
        // Clearing unconditionally would hide the new window and make openAt time out.
        if (!this.containerOpen || this.containerOpen.win === win || win === -1) {
          this.containerOpen = null;
        } else if (process.env.NC_DEBUG) {
          process.stderr.write(`[container] ignore stale close win=${win} type=${type} (current=${this.containerOpen.win}) server=${server}\n`);
        }
        if (process.env.NC_DEBUG) process.stderr.write(`[container] close win=${win} type=${type} server=${server}\n`);
      }
      if (id === 51) {
        // OpenSignEditor：玩家放置告示牌（手里拿着牌子点方块）后由服务端下发。
        let pos: [number, number, number] | null = null;
        let isFront: boolean | null = null;
        try {
          const r = new Reader(packet);
          r.varint();                         // packet id
          const x = r.zigzag();
          const y = r.varint();               // UBlockPos
          const z = r.zigzag();
          pos = [x, y, z];
          if (r.remaining > 0) isFront = r.bool();
        } catch { /* 记录到 id 也算收到，坐标解析失败由调用方处理 */ }
        this.signEditorOpen = { pos, isFront, at: Date.now() };
        process.stderr.write(`[sign] OpenSignEditor pos=${pos ? pos.join(',') : '?'} front=${isFront} len=${packet.length}\n`);
      }
      if (id === 0x31) {
        // InventoryContent：window 0 的 ItemStacks = 每个槽位先看 1 字节——
        // 0x01 表示空槽（只有 1 字节），否则直接是 Item（network_id varint / count lu16 /
        // metadata varint / has_stack_id u8 → stack_id zigzag / block_runtime_id zigzag /
        // extra: varint 长度 + 字节）。
        try {
          const r = new Reader(packet);
          r.u8();
          const win = r.varint();
          if (win === 0) {
            const n = r.varint();
            const slots: Array<{ slot: number; count: number; stackId: number; netId: number; blockRt: number; extra: Uint8Array }> = [];
            for (let i = 0; i < n; i += 1) {
              if (r.remaining <= 0) break;
              if (r.buf[r.off] === 1 || r.buf[r.off] === 0) { r.u8(); continue; }
              const netRaw = r.varint();             // network_id（zigzag32）
              const netId = (netRaw >>> 1) ^ -(netRaw & 1);
              const count = r.u16le();
              r.varint();              // metadata
              const hs = r.u8();
              let sid = 0;
              if (hs) sid = r.zigzag();
              const blockRt = r.zigzag(); // block_runtime_id
              const el = r.varint();
              const extra = r.bytes(el);
              if (netId === 0 || count < 1 || count > 64) {
                if (process.env.NC_DEBUG) {
                  process.stderr.write(`[inv] sanity fail slot ${i}: net=${netId} count=${count}\n`);
                  process.stderr.write(`[invbad] ${Buffer.from(packet).toString('hex')}\n`);
                }
                throw new Error(`inv slot ${i} sanity: net=${netId} count=${count}`);
              }
              slots.push({ slot: i, count, stackId: sid, netId, blockRt, extra });
            }
            this.invSlots = slots;
            this.invSeq += 1;
            // 36 格全量包才是进服基线；之后服务端可能只发局部槽位。
            if (!this.joinInvSlots && n >= 36) this.joinInvSlots = slots.slice();
            if (process.env.NC_DEBUG) process.stderr.write(`[inv] window0 ${slots.length} 个非空槽 @${Date.now()}: ${slots.map((x) => `${x.slot}(id=${x.netId},n=${x.count},sid=${x.stackId},b=${x.blockRt},x=${x.extra.length})`).join(',')}\n`);
            if (slots.length && !this.autoSlot) this.autoSlot = { slot: slots[0].slot, stackId: slots[0].stackId };
          } else {
            const n = r.varint();
            const slots: Array<{ slot: number; count: number; stackId: number; netId: number; blockRt: number; extra: Uint8Array }> = [];
            for (let i = 0; i < n; i += 1) {
              if (r.remaining <= 0) break;
              if (r.buf[r.off] === 1 || r.buf[r.off] === 0) { r.u8(); continue; }
              const netRaw = r.varint();
              const netId = (netRaw >>> 1) ^ -(netRaw & 1);
              const count = r.u16le();
              r.varint();
              const hs = r.u8();
              let sid = 0;
              if (hs) sid = r.zigzag();
              const blockRt = r.zigzag();
              const el = r.varint();
              const extra = r.bytes(el);
              slots.push({ slot: i, count, stackId: sid, netId, blockRt, extra });
            }
            this.containerSlots = slots;
            if (process.env.NC_DEBUG) process.stderr.write(`[inv] window${win} ${slots.length} 个非空槽: ${slots.map((x) => `${x.slot}(${x.stackId})`).join(',')}\n`);
          }
        } catch { /* ignore */ }
      }
      if (process.env.NC_INV_DUMP === '1' && id === 0x31) {
        process.stderr.write(`[invraw] ${Buffer.from(packet).toString('hex')}\n`);
        try {
          const r = new Reader(packet);
          r.u8();
          const windowId = r.varint();
          const n = r.varint();
          const out: string[] = [];
          for (let i = 0; i < n; i += 1) {
            const netId = r.zigzag();
            if (netId === 0) { out.push(`${i}: empty`); continue; }
            const count = r.u16le();
            const meta = r.varint();
            const hasStack = r.u8();
            let stackId = 0;
            if (hasStack !== 0) stackId = r.zigzag();
            const blockRt = r.zigzag();
            const extraLen = r.varint();
            r.bytes(extraLen);
            out.push(`${i}: net=${netId} count=${count} meta=${meta} stack=${stackId} block=${blockRt} extra=${extraLen}`);
          }
          process.stderr.write(`[inv] window=${windowId} items=${n}\n`);
          for (const line of out) process.stderr.write(`   ${line}\n`);
        } catch (e) {
          process.stderr.write(`[inv] parse error ${String(e)}\n`);
          process.stderr.write(`[invhex] ${Buffer.from(packet).toString('hex')}\n`);
        }
      }
      if (process.env.NC_CREATIVE_DUMP === '1' && id === 145) {
        process.stderr.write(`[creative] ${Buffer.from(packet).toString('hex')}\n`);
      }
      if (id === 148) {
        try {
          const r = new Reader(packet);
          r.varint();                 // packet id
          const cnt = r.varint();
          const parts: string[] = [];
          for (let i = 0; i < cnt; i += 1) {
            const st = r.u8();
            const rid = r.zigzag();
            parts.push(`status=${st} rid=${rid}`);
            let containers: Array<{ container: number; slot: number; count: number; stackId: number; customName: string }> = [];
            if (st === 0) {
              const nc = r.varint();
              for (let c = 0; c < nc; c += 1) {
                const cid = r.u8();
                const dyn = r.u8(); if (dyn) r.u32le();
                const ns = r.varint();
                for (let si = 0; si < ns; si += 1) {
                  const sl = r.u8(); const hb = r.u8(); const cnt2 = r.u8(); const sid = r.zigzag();
                  const cn = r.str(); const fcn = r.str(); r.zigzag();
                  void hb; void fcn;
                  containers.push({ container: cid, slot: sl, count: cnt2, stackId: sid, customName: cn });
                }
              }
            }
            const w = this.stackWaiters.shift();
            if (w) w({ status: st, rid, containers });
          }
          process.stderr.write(`[stack] 148 ${parts.join(' | ')}\n`);
        } catch { /* ignore */ }
      }
      if (id === 148 || id === 156) {
        // ItemStackResponse：通道是否被服务端接受的直接证据。
        const hex = Array.from(packet.subarray(0, Math.min(240, packet.length))).map((b) => b.toString(16).padStart(2, '0')).join(' ');
        const txt = Array.from(packet.subarray(0, Math.min(220, packet.length))).map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
        process.stderr.write(`[stack] 收到 id=${id} len=${packet.length}\n  hex ${hex}\n  txt ${txt}\n`);
      }
      if (id === 0x32) {
        // S2CHeartBeat(0x32) → C2SHeartBeat(0x33)：照抄载荷、只改包 id。
        // 进服后不回这个就是 Disconnect(reason=180)（登录阶段是在 login.ts 里处理的，
        // 进服之后过去没人管）。
        if (process.env.NC_ECHO_HB === '1') {
          const echo = new Uint8Array(packet);
          echo[0] = 0x33;
          try {
            this.link?.send(echo);
            if (process.env.NC_DEBUG) process.stderr.write(`[netease] 回心跳 ${Buffer.from(packet).toString('hex')}\n`);
          } catch {
            /* 连接已关 */
          }
        }
        continue;
      }
      if (process.env.NC_DUMP_IDS) process.stderr.write(`[in] id=${id} len=${packet.length}\n`);
      if (id === 58 && process.env.NC_JOIN_BLOBS !== '0') {
        // LevelChunk 的 blob 缓存：有 hashes 就回 ClientCacheBlobStatus(135)，haves=全部
        // （抓包里的客户端绝大多数是 misses=0 + haves=全部）。
        try {
          const lr = new Reader(packet);
          lr.varint();                      // id
          lr.zigzag(); lr.zigzag(); lr.zigzag(); // x, z, dimension
          const sc = lr.varint() | 0;
          if (sc === -2) lr.u16le();
          const cacheEnabled = lr.u8();
          if (cacheEnabled) {
            const n = lr.varint();
            if (n > 0) {
              const hashes: Uint8Array[] = [];
              for (let i = 0; i < n; i += 1) hashes.push(lr.bytes(8));
              const bw = new Writer();
              bw.varint(135); bw.varint(0); bw.varint(n);
              for (const h of hashes) bw.bytes(h);
              this.link?.send(bw.end());
            }
          }
        } catch { /* ignore malformed */ }
      }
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
          this.pendingHandledTeleport = true;
        }
      }
      if (id === 187) {
        const abilities = parseUpdateAbilities(packet);
        if (abilities) {
          this.abilitySnapshot = abilities;
          if (process.env.NC_DEBUG) {
            process.stderr.write(`[abilities] flying=${abilities.flying} mayFly=${abilities.mayFly} layers=${abilities.layers.map((l) => `${l.layer}:${l.abilities.toString(16)}/${l.values.toString(16)}`).join(',')}\n`);
          }
        }
      }
      if (id === 21) {
        const u = parseUpdateBlock(packet);
        if (u) {
          this.blockRids.set(u.position.join(','), u.runtimeId);
          if (process.env.NC_DEBUG && process.env.NC_SHOW_UPDATE) {
            process.stderr.write(`[update ${Date.now()}] ${u.position.join(',')} rid=${u.runtimeId}\n`);
          }
        }
        continue;
      }
      if (id === 56) {
        try {
          const be = parseBlockActorData(packet);
          this.blockEntities.set(be.position.join(','), be.value);
          if (process.env.NC_NATIVE_NBT_PROBE === '1') {
            process.stderr.write(`[native-probe] inbound actor ${be.position.join(',')}=${JSON.stringify(be.value).slice(0, 2200)}\n`);
          }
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
      if (process.env.NC_SHOW_PYRPC) {
        try {
          process.stderr.write(`[pyrpc←] ${JSON.stringify(frame.value).slice(0, 300)}\n`);
        } catch {
          /* debug tracing must not break packet handling (e.g. a BigInt in the value) */
        }
      }
      const action = handleChallenge(frame.value, { uid: this.o.uid ?? uidFromChain(this.identity!) });
      if (action.kind === 'reply') this.link?.send(new Uint8Array([...packetWithId(200), ...encodeReply(action.value)]));
      if (action.kind === 'check-num') {
        if (process.env.NC_DEBUG) {
          process.stderr.write(
            `[mcp] GetMCPCheckNum first=${action.first.slice(0, 64)}… second=${String(action.second).slice(0, 64)}…\n`,
          );
        }
        this.answerCheckNum(action.first, action.second);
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


  /**
   * Answers `GetMCPCheckNum` locally: the challenge module and its salts are decoded by
   * `netease/mcp.ts`. The official script appends `client.extraClientApi.GetLocalPlayerId()`
   * to the hash input, which is the mod API's playerId — the StartGame `entityId`
   * (`entityUniqueId` here), not the packet-level runtime entity id.
   */
  private answerCheckNum(first: string, second: string): void {
    try {
      const playerId = process.env.NC_MCP_PLAYER_ID ?? (this.entityUniqueId || '-1');
      const answer = computeCheckNumAnswerFromChallenge(first, second, {
        ...OFFICIAL_WINDOWS_MCP_ENVIRONMENT,
        localPlayerId: playerId,
      });
      this.link?.send(new Uint8Array([...packetWithId(200), ...encodePyRpc(checkNumReply(answer))]));
      this.mcpPassed = true;
      if (process.env.NC_DEBUG) process.stderr.write(`[mcp] 已本地应答 SetMCPCheckNum（playerId=${playerId}）\n`);
    } catch (err) {
      if (process.env.NC_DEBUG) process.stderr.write(`[mcp] 本地应答失败：${(err as Error).message}\n`);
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

  /** 最近一次 OpenSignEditor(51)，用于判断“放置告示牌 → 编辑会话”是否真的成立。 */
  private signEditorOpen: { pos: [number, number, number] | null; isFront: boolean | null; at: number } | null = null;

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
   * 实验：手里拿着真正的 oak_sign 点支撑方块，把告示牌**放置**出来，再发 BlockActorData(56)。
   *
   * 实测放置成功但服务端不推 OpenSignEditor(51)；不等 51 直接发 56，服务端接受，
   * 随后回读一致，并在重连后仍能读到。关键是要用物品栈快照里的真实 oak_sign
   * （network id / extra 不能编）。只用于专项实验，不接 runner。
   */
  async trySignPlaceWrite(pos: [number, number, number], front: string, back: string): Promise<{ ok: boolean; detail: string }> {
    return this.placeAndWriteSignAt(pos, front, back);
  }

  /** 在指定位置垫一块支撑、放置告示牌并发送 56。平台留给调用方清理。 */
  private async placeAndWriteSignAt(pos: [number, number, number], front: string, back: string, opts?: { slot?: number; held?: InvSlot }): Promise<{ ok: boolean; detail: string }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    const who = this.identity?.displayName;
    if (!who) return { ok: false, detail: 'no display name' };
    const [x, y, z] = pos;
    const support: [number, number, number] = [x, y - 1, z];
    const standX = x + 1;
    const standZ = z;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const step = async (cmd: string, ms = 220) => {
      await this.sendBatch([cmd], { lingerMs: 0 }).catch(() => undefined);
      await wait(ms);
    };
    if (!opts?.held) for (let t = 0; t < 3000 && !this.invSlots.length; t += 100) await wait(100);
    const initialInv = this.invSlots.slice();
    const oakSignId = Number(process.env.NC_SIGN_ITEM_ID ?? 391);
    const forcedSlot = opts?.slot ?? Number(process.env.NC_SIGN_ITEM_SLOT);
    const existing = initialInv.find((v) => v.slot < 9 && v.netId === oakSignId);
    const signSlot = Number.isInteger(forcedSlot) && forcedSlot >= 0 && forcedSlot < 9
      ? forcedSlot
      : existing?.slot ?? Array.from({ length: 9 }, (_, s) => s).find((s) => !initialInv.some((v) => v.slot === s));
    if (signSlot === undefined) return { ok: false, detail: 'sign place: 没有空的热键栏槽' };

    // 先把区块带起来，再垫一个可站立的 2 格平台（支撑牌的那格 + 站的那格）。
    // 先清成空气再放石头：重复 setblock 同一方块会被服务端判为无变化，不推 UpdateBlock，
    // 那样就拿不到支撑方块的 runtime id。
    await this.moveTo([standX, y + 1, standZ]);
    await step(`setblock ${x} ${y} ${z} air`, 120);
    await step(`setblock ${standX} ${y} ${standZ} air`, 120);
    await step(`setblock ${support.join(' ')} air`, 120);
    await step(`setblock ${standX} ${y - 1} ${standZ} air`, 120);
    await step(`setblock ${support.join(' ')} ${CONSOLE_FLOOR_BLOCK}`, 180);
    await step(`setblock ${standX} ${y - 1} ${standZ} ${CONSOLE_FLOOR_BLOCK}`, 180);
    const arrived = await this.moveTo([standX, y, standZ]);
    if (!arrived) return { ok: false, detail: 'sign place: 没传送到牌子旁边' };
    const rid = await this.waitBlockRid(support, 2500) ?? 0;
    if (!rid) return { ok: false, detail: 'sign place: 拿不到支撑方块的 runtime id' };

    // 调用方传了固定槽位/手持快照（固定控制台批量写牌）时，直接用它的，
    // 不再读可能已经过期的 window0 快照，也就不会把真实热键栏物品当成空槽。
    let held: InvSlot | undefined = opts?.held;
    if (!held) {
      held = initialInv.find((v) => v.slot === signSlot && v.netId === oakSignId);
      if (!held) {
        await step(`replaceitem entity @s slot.hotbar ${signSlot} minecraft:oak_sign 1 0`, 250);
        held = this.invSlots.find((v) => v.slot === signSlot && v.netId === oakSignId);
        for (let t = 0; t < 1000 && !held; t += 100) {
          await wait(100);
          held = this.invSlots.find((v) => v.slot === signSlot && v.netId === oakSignId);
        }
      }
      if (!held && process.env.NC_SIGN_ITEM_SYNTH !== '0') {
        // 实测这个服的 plain oak_sign 快照固定是 network id 391、extra 10 个零字节；
        // replaceitem 不一定补发 window0，用相同形状兜底（可以用环境变量关掉）。
        held = { slot: signSlot, count: 1, stackId: 0, netId: oakSignId, blockRt: 0, extra: new Uint8Array(10) };
      }
    }
    if (!held) return { ok: false, detail: 'sign place: 拿不到 oak_sign 的物品快照' };
    if (process.env.NC_DEBUG) process.stderr.write(`[sign] place held net=${held.netId} extra=${held.extra.length} slot=${signSlot} rid=${rid}\n`);

    const eye = this.selfPos;
    const point: [number, number, number] = [x + 0.5, y, z + 0.5];
    const dx = point[0] - eye[0]; const dy = point[1] - eye[1]; const dz = point[2] - eye[2];
    this.selfYaw = Math.atan2(-dx, dz) * 180 / Math.PI;
    this.selfPitch = Math.atan2(-dy, Math.hypot(dx, dz)) * 180 / Math.PI;
    await wait(200);
    const ridBig = BigInt(this.runtimeEntityId ?? '0');
    {
      const mw = new Writer();
      mw.varint(0x1f); mw.varint64(ridBig);
      mw.zigzag(held.netId); mw.u16le(held.count); mw.varint(0); mw.u8(0); mw.zigzag(held.blockRt);
      mw.varint(held.extra.length); mw.bytes(held.extra);
      mw.u8(signSlot); mw.u8(signSlot); mw.u8(0);
      this.link.send(mw.end()); await this.link.flush();
      await wait(150);
    }
    this.signEditorOpen = null;
    this.link.send(buildClickBlock(support, rid, eye, 1, held.netId, [0.5, 1, 0.5], signSlot, held.count, held.blockRt, held.extra));
    await this.link.flush();
    if (process.env.NC_DEBUG) process.stderr.write(`[sign] place sent InventoryTransaction click on support ${support.join(',')} face=1\n`);
    for (let t = 0; t < 1800 && !this.signEditorOpen; t += 50) await wait(50);
    // 实测放置已经成功（服务端回 BlockActorData 56），但没有收到 51；即使如此，紧接着发 56
    // 仍被接受并把文字写进去了（随后回读一致）。所以默认不再等 51，直接发 56。
    const editor = this.signEditorOpen as unknown as { pos: [number, number, number] | null } | null;
    if (!editor && process.env.NC_SIGN_REQUIRE_EDITOR === '1') {
      return { ok: false, detail: `sign place: 点击后没有 OpenSignEditor (support=${support.join(',')})` };
    }
    const editorPos = editor?.pos ? editor.pos.join(',') : 'no-51';
    if (process.env.NC_DEBUG) process.stderr.write(`[sign] editor open at ${editorPos}; sending 56\n`);
    const owner = this.identity?.xuid ?? '';
    this.link.send(buildBlockEntityData(pos, buildSignNbtClientOrder(pos, front, back, this.signLock(), owner)));
    await this.link.flush();
    await wait(900);
    return { ok: true, detail: `sign placed; OpenSignEditor at ${editorPos}; sent 56 slot=${signSlot} net=${held.netId}` };
  }

  /**
   * Apply structure-block settings with the official client-to-server StructureBlockUpdate(90)
   * instead of BlockActorData(56). The official client only sends packet 90 when the structure
   * block screen closes. This rental server accepted packet 90 directly without the UI; it
   * acknowledged the applied settings with a server BlockActorData(56) update, which is read
   * back and compared below. Live-verified 2026-12-24 (save mode, size/offset/name/integrity).
   */
  async writeStructureBlocks(tasks: StructureBlockTask[]): Promise<{ ok: boolean; detail: string }[]> {
    if (!this.link || !this.joined) return tasks.map(() => ({ ok: false, detail: 'not joined' }));
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const out: { ok: boolean; detail: string }[] = [];
    for (const task of tasks) {
      const pos = task.pos;
      const key = pos.join(',');
      try {
        if (task.nbt.t !== 'compound') {
          out.push({ ok: false, detail: 'structure-block: actor NBT is not a compound' });
          continue;
        }
        const root = task.nbt.v;
        const n = (k: string, d = 0): number => {
          const v = root[k];
          if (!v) return d;
          if (v.t === 'byte' || v.t === 'short' || v.t === 'int' || v.t === 'long') return Number(v.v);
          if (v.t === 'float' || v.t === 'double') return Number(v.v);
          return d;
        };
        const s = (k: string, d = ''): string => {
          const v = root[k];
          return v?.t === 'string' ? String(v.v) : d;
        };
        const b = (k: string, d = false): boolean => {
          const v = root[k];
          if (!v) return d;
          if (v.t === 'byte') return Number(v.v) !== 0;
          return d;
        };
        const big = (k: string, d = 0n): bigint => {
          const v = root[k];
          if (!v) return d;
          try { return BigInt(v.v as bigint | number | string); } catch { return d; }
        };
        const integrity = n('integrity', 100);
        const packet = buildStructureBlockUpdate({
          position: pos,
          structureName: s('structureName'),
          filteredStructureName: s('filteredStructureName'),
          dataField: s('dataField'),
          includePlayers: b('includePlayers'),
          showBoundingBox: b('showBoundingBox'),
          structureBlockType: n('data', 1),
          settings: {
            paletteName: s('paletteName', 'default') || 'default',
            ignoreEntities: b('ignoreEntities'),
            ignoreBlocks: b('ignoreBlocks'),
            allowNonTickingChunks: b('allowNonTickingChunks'),
            size: [n('xStructureSize', 5), n('yStructureSize', 5), n('zStructureSize', 5)],
            offset: [n('xStructureOffset', 0), n('yStructureOffset', -1), n('zStructureOffset', 0)],
            lastEditingPlayerUniqueID: big('lastTouchedPlayerId', 0n),
            rotation: n('rotation', 0),
            mirror: n('mirror', 0),
            animationMode: n('animationMode', 0),
            animationDuration: n('animationSeconds', 0),
            integrity,
            seed: Number(BigInt.asUintN(32, big('seed', 0n))),
            pivot: [n('pivotX', 0), n('pivotY', 0), n('pivotZ', 0)],
          },
          redstoneSaveMode: n('redstoneSaveMode', 0),
          shouldTrigger: false,
          waterlogged: false,
        });
        if (process.env.NC_DEBUG) {
          process.stderr.write(`[structure-probe] packet ${key} name=${JSON.stringify(s('structureName'))} data=${n('data', 1)} size=${[n('xStructureSize', 5), n('yStructureSize', 5), n('zStructureSize', 5)].join(',')} offset=${[n('xStructureOffset', 0), n('yStructureOffset', -1), n('zStructureOffset', 0)].join(',')} integrity=${integrity} bytes=${packet.length}\n`);
        }
        // The target block was already placed by the normal plan phase. Stand on/near it so the
        // server accepts the UI interaction; the structure block is not a container.
        const stand = await this.findSignStand(pos, Math.min(318, pos[1] + 2));
        if (!stand) {
          out.push({ ok: false, detail: `structure-block: ${key} 找不到可站立的位置` });
          continue;
        }
        const eye = this.selfPos;
        const cx = pos[0] + 0.5, cy = pos[1] + 0.5, cz = pos[2] + 0.5;
        this.selfYaw = Math.atan2(-(cx - eye[0]), cz - eye[2]) * 180 / Math.PI;
        this.selfPitch = Math.atan2(-(cy - eye[1]), Math.hypot(cx - eye[0], cz - eye[2])) * 180 / Math.PI;
        await wait(180);
        // Clear the setblock's actor data, then send the official config packet. The server
        // broadcasts the updated StructureBlock actor to us; that update is the readback.
        this.blockEntities.delete(key);
        this.link.send(packet);
        await this.link.flush();
        const until = Date.now() + 2000;
        while (Date.now() < until && !this.blockEntities.has(key)) await wait(50);
        const actor = this.blockEntities.get(key);
        if (process.env.NC_DEBUG) {
          const actorText = actor ? JSON.stringify(actor, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).slice(0, 2200) : '(none)';
          process.stderr.write(`[structure-probe] after packet actor=${actorText}\n`);
        }
        await this.closeCurrentContainer(100).catch(() => undefined);
        if (!actor) {
          out.push({ ok: false, detail: `structure-block: ${key} 未收到 BlockActorData 回读` });
          continue;
        }
        const actual = (actor as { t?: string; v?: Record<string, { t: string; v: unknown }> }).v ?? {};
        const forLog = JSON.stringify(actor, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).slice(0, 2600);
        if (process.env.NC_DEBUG) process.stderr.write(`[structure-probe] readback ${key}=${forLog}\n`);
        const same = (k: string): boolean => {
          const a = actual[k], e = root[k];
          if (!e) return true;
          if (!a) return false;
          if (e.t === 'string' && a.t === 'string') return String(a.v) === String(e.v);
          if ((e.t === 'int' || e.t === 'byte' || e.t === 'long' || e.t === 'short') &&
              (a.t === 'int' || a.t === 'byte' || a.t === 'long' || a.t === 'short')) return Number(a.v) === Number(e.v);
          return JSON.stringify(a, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) === JSON.stringify(e, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
        };
        const core = ['structureName', 'data', 'xStructureSize', 'yStructureSize', 'zStructureSize',
          'xStructureOffset', 'yStructureOffset', 'zStructureOffset'];
        const mismatched = core.filter((k) => !same(k));
        if (mismatched.length) {
          out.push({ ok: false, detail: `structure-block: ${key} 回读字段不一致 ${mismatched.join(',')} (${forLog})` });
        } else {
          out.push({ ok: true, detail: `structure-block: ${key} 回读一致 (${forLog})` });
        }
      } catch (err) {
        out.push({ ok: false, detail: `structure-block: ${key} ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    return out;
  }

  /**
   * 导入器用的告示牌写入：在高空临时平台放一块牌 → 写 56 → clone 到目标 → 恢复原告示牌
   * 方块状态 → 回读目标。临时平台在结束后拆掉，不在目标旁边垫任何方块。
   */
  async writeSignPlaced(task: SignTask, options?: { tempY?: number }): Promise<SignResult> {
    if (!this.link || !this.joined) return { sent: false, status: 'disconnected', detail: 'not joined' };
    const [x, y, z] = task.pos;
    const tempY = options?.tempY ?? y + 8;
    if (tempY > 318 || tempY <= y) return { sent: false, status: 'error', detail: 'sign place: 临时工作台高度不合适' };
    const temp: [number, number, number] = [x, tempY, z];
    const support: [number, number, number] = [x, tempY - 1, z];
    const standSupport: [number, number, number] = [x + 1, tempY - 1, z];
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let sent = false;
    try {
      const placed = await this.placeAndWriteSignAt(temp, task.front, task.back);
      if (!placed.ok) return { sent: false, status: 'error', detail: placed.detail };
      sent = true;
      await this.sendBatch([`setblock ${task.pos.join(' ')} air`], { lingerMs: 100 }).catch(() => undefined);
      await wait(250);
      await this.sendBatch([cloneCommand(temp, task.pos)], { lingerMs: 150 }).catch(() => undefined);
      await wait(450);
      if (task.block) {
        await this.sendBatch([`setblock ${task.pos.join(' ')} ${task.block.id}${fmtStates(task.block.states)}`], { lingerMs: 100 }).catch(() => undefined);
        await wait(300);
      }
    } finally {
      await this.sendBatch([
        `setblock ${support.join(' ')} air`,
        `setblock ${standSupport.join(' ')} air`,
        `setblock ${temp.join(' ')} air`,
      ], { lingerMs: 100 }).catch(() => undefined);
    }
    const arrived = await this.moveTo([x, y + 1, z]);
    if (arrived) {
      const dx = x + 0.5 - this.selfPos[0];
      const dy = y + 0.5 - this.selfPos[1];
      const dz = z + 0.5 - this.selfPos[2];
      this.selfYaw = Math.atan2(-dx, dz) * 180 / Math.PI;
      this.selfPitch = Math.atan2(-dy, Math.hypot(dx, dz)) * 180 / Math.PI;
      await wait(200);
    }
    const verification = await this.syncSign(task, 'verify');
    return { sent, status: verification.status, detail: arrived ? verification.detail : `未能站到目标旁：${verification.detail}` };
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
    if (process.env.NC_SIGN_PLACE === '1') return this.trySignPlaceWrite(pos, front, back);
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

  async actionbar(text: string): Promise<void> {
    if (!this.link || !this.joined) return;
    const lines = String(text).replace(/\r/g, '').split('\n').map((line) => line.replace(/[\u0000-\u0008\u000B-\u001F]/g, ''));
    const rawtext: Array<{ text: string } | { translate: string }> = [];
    for (const [index, line] of lines.entries()) {
      if (index > 0) rawtext.push({ translate: '\n' });
      rawtext.push({ text: line });
    }
    const raw = JSON.stringify({ rawtext });
    const command = `titleraw @a actionbar ${raw}`;
    const results = await this.sendBatch([command], { lingerMs: 0 }).catch(() => undefined);
    if (process.env.NC_DEBUG) {
      const r = results?.[0];
      process.stderr.write(`[actionbar] ${r?.outcome ?? 'send-error'} len=${command.length}${r?.message ? ` ${r.message}` : ''}\n`);
    }
  }

  permissions(): PermissionState | null {
    return this.permission;
  }

  retryCount(): number {
    return this.containerOpenRetries;
  }

  /** Ask the server to set the flying ability (ability 9, bool). Throttled by the caller. */
  private requestFlyingAbility(): void {
    if (!this.link) return;
    this.lastFlightRequestAt = Date.now();
    this.link.send(buildRequestAbility(ABILITY_FLYING, true));
    void this.link.flush();
  }

  /** Ask the server for creative mode; the auth ticker then keeps StartFlying set on every frame. */
  async ensureCreativeFlight(): Promise<{ ok: boolean; detail: string }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    if (this.creativeFlightRequested && this.abilitySnapshot?.flying) return { ok: true, detail: 'creative flight active' };
    if (!this.creativeFlightRequested) {
      const results = await this.sendBatch(['gamemode creative @s'], { lingerMs: 0 }).catch(() => undefined);
      if (!results?.length || results[0].outcome !== 'ok') {
        return { ok: false, detail: `gamemode creative ${results?.[0]?.outcome ?? 'send-error'}` };
      }
      this.creativeFlightRequested = true;
    }
    // The ability id is a signed varint32: 9 must be ZigZag-encoded. A raw 9 decodes as -5
    // and the server silently ignores the request. Confirmed on the live server 2026-12-17.
    this.requestFlyingAbility();
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (this.abilitySnapshot?.flying) return { ok: true, detail: 'creative flight active' };
      await new Promise((r) => setTimeout(r, 50));
    }
    return { ok: false, detail: 'creative requested but UpdateAbilities did not confirm flying' };
  }

  /**
   * Select a hotbar slot before picking. BlockPickRequest.selected_slot is the **currently
   * selected** slot (not a destination): sending slot 2 while slot 0 is selected makes the
   * server ignore the pick. The empty-item MobEquipment is enough to change selection; the
   * server resolves the actual item from the selected slot.
   */
  private async selectHotbarSlot(slot: number): Promise<void> {
    if (!this.link || !this.runtimeEntityId) return;
    this.link.send(buildMobEquipment(this.runtimeEntityId, slot));
    await this.link.flush();
    await new Promise((r) => setTimeout(r, 120));
  }

  private async sendPickBlockRequest(pos: [number, number, number], hotbarSlot: number): Promise<{ ok: boolean; detail: string }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    if (!Number.isInteger(hotbarSlot) || hotbarSlot < 0 || hotbarSlot > 8) {
      return { ok: false, detail: 'hotbar slot must be 0..8' };
    }
    this.link.send(buildBlockPickRequest({ pos, withData: true, hotbarSlot }));
    await this.link.flush();
    if (process.env.NC_DEBUG) process.stderr.write(`[pick] BlockPickRequest pos=${pos.join(',')} withData=true slot=${hotbarSlot}\n`);
    return { ok: true, detail: `BlockPickRequest(34) withData hotbar=${hotbarSlot} sent` };
  }

  /** Send BlockPickRequest(34) for a block in reach; the server updates window 0 with the item. */
  async pickBlockWithData(pos: [number, number, number], hotbarSlot: number): Promise<{ ok: boolean; detail: string }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    await this.selectHotbarSlot(hotbarSlot);
    return this.sendPickBlockRequest(pos, hotbarSlot);
  }

  /**
   * Pick a block with +DATA and wait for its item stack (including the block-entity NBT) to
   * appear in the selected hotbar slot. The slot must be empty; the caller can then put the
   * returned item into a container with `insertHotbarItemIntoOpenContainer`.
   *
   * The returned `nbt` is the item's root NBT (the same bytes the server stores under the item
   * stack). For a container it contains `Items`, plus `display.Lore = ["(+DATA)"]` added by
   * the server. A block with no block-entity data still yields an item, but `nbt` is null.
   */
  async pickBlockItemWithData(pos: [number, number, number], hotbarSlot: number, timeoutMs = 3000): Promise<PickBlockWithDataResult> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    if (!Number.isInteger(hotbarSlot) || hotbarSlot < 0 || hotbarSlot > 8) {
      return { ok: false, detail: 'hotbar slot must be 0..8' };
    }
    await this.selectHotbarSlot(hotbarSlot);
    const seq = this.invSeq;
    const sent = await this.sendPickBlockRequest(pos, hotbarSlot);
    if (!sent.ok) return sent;
    const item = await this.waitInventorySlot(hotbarSlot, seq, timeoutMs);
    if (!item) return { ok: false, detail: `没有收到选中槽 ${hotbarSlot} 的 +DATA 物品更新` };
    const nbt = this.itemExtraNbt(item.extra);
    if (process.env.NC_DEBUG) {
      process.stderr.write(`[pick] item slot=${item.slot} id=${item.netId} count=${item.count} extra=${item.extra.length} nbt=${nbt ? 'yes' : 'no'}\n`);
    }
    return {
      ok: true,
      detail: `picked ${item.netId}x${item.count} with ${item.extra.length}B extra${nbt ? '' : ' (no NBT)'}`,
      item,
      nbt,
    };
  }

  /**
   * Put a selected-hotbar item into an already-open block container. This is the direct
   * ItemStackRequest path measured on the rental server: source container 29, destination id
   * from `stackContainerForBlock` (7 storage/hopper/dispenser/dropper, 59 barrel, 31 shulker).
   * The item keeps its whole NBT, so a +DATA block item becomes a nested container item.
   */
  async insertHotbarItemIntoOpenContainer(item: InvSlot, destContainer: number, destSlot: number): Promise<{ ok: boolean; detail: string }> {
    if (!this.link || !this.joined) return { ok: false, detail: 'not joined' };
    if (!this.containerOpen) return { ok: false, detail: 'no container is open' };
    // Opening a container can clear the client's window-0 snapshot; the item captured before
    // opening still has the valid stack id. Prefer a fresh snapshot only when it matches.
    const live = this.invSlots.find((v) => v.slot === item.slot && v.netId === item.netId && v.count === item.count) ?? item;
    const id = ++this.nestedStackRequestSeq;
    const req = new StackRequest(id)
      .place(live.count, { container: 29, slot: live.slot, stackId: live.stackId }, { container: destContainer, slot: destSlot, stackId: 0 })
      .withCause(-1);
    this.link.send(req.build());
    await this.link.flush();
    const res = await this.awaitStackResponse(2500);
    if (!res || res.status !== 0) {
      return { ok: false, detail: `容器放入失败：status=${res ? res.status : 'timeout'}` };
    }
    this.invSlots = this.invSlots.filter((v) => v.slot !== live.slot || v.netId !== live.netId);
    this.invSeq += 1;
    return { ok: true, detail: `已放入容器 ${destContainer} 槽 ${destSlot}` };
  }

  /**
   * One-call helper for nested-container import: pick `source` with +DATA into `hotbarSlot`,
   * open the target block, move the whole item stack (NBT included) into `targetSlot`, and
   * close the UI. The target block must already be placed and its UpdateBlock recorded; the
   * target slot must be empty. The picked item remains in the hotbar on failure.
   */
  async pickBlockWithDataIntoContainer(opts: PickBlockIntoContainerOptions): Promise<PickBlockWithDataResult> {
    const destContainer = stackContainerForBlock(opts.targetBlockId);
    if (destContainer === undefined) return { ok: false, detail: `没有测过栈容器 ${opts.targetBlockId} 的 StackRequest 容器号` };
    const picked = await this.pickBlockItemWithData(opts.source, opts.hotbarSlot, opts.timeoutMs);
    if (!picked.ok || !picked.item) return picked;
    const rid = this.blockRids.get(opts.target.join(',')) ?? await this.waitBlockRid(opts.target, 2500);
    if (!rid) return { ...picked, ok: false, detail: `目标容器 ${opts.target.join(',')} 没有可用的 runtime id（先 setblock 并等 UpdateBlock）` };
    const opened = await this.openAt(opts.target, picked.item, { keepHeld: true });
    if (!opened) return { ...picked, ok: false, detail: '没能打开目标容器' };
    await new Promise((r) => setTimeout(r, 200));
    const inserted = await this.insertHotbarItemIntoOpenContainer(picked.item, destContainer, opts.targetSlot ?? 0);
    await this.closeCurrentContainer();
    if (!inserted.ok) return { ...picked, ok: false, detail: inserted.detail };
    return { ...picked, ok: true, detail: `${picked.detail}；${inserted.detail}` };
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
    this.markDisconnected();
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

/** Numeric UID with a one-byte length, between the fixed client info fields. */
export function clientInfo236(uid: string): Uint8Array | undefined {
  if (!/^[0-9]{1,20}$/.test(uid)) return;
  return Buffer.concat([
    Buffer.from('ec0101010040000000000000f897474b0000008000', 'hex'),
    Buffer.from([uid.length]), Buffer.from(uid, 'ascii'),
    Buffer.from('00022d3100000000000000000000000000000000000000000000000000056e756c6c0a05302e302e30000000047769646502233000000000000000000000000000', 'hex'),
  ]);
}
