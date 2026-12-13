/**
 * A Transport that speaks Bedrock over RakNet to a real server.
 *
 * Layout facts that differ between game versions are options here (`commandEncoding`,
 * `loginLayout`, `checksum`, ids) rather than constants, because the NetEase build's exact
 * shapes have to come from one real capture - see `docs/导入器-登录层.md`.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { Reader, Writer } from '../net/bytes.ts';
import { buildBlockEntityData, buildClickBlock, buildSignClick, buildSignNbt, buildSignNbtMinimal, parseBlockActorData, parseUpdateBlock, replaceBytesEqualLength } from '../netease/block-entity.ts';
import type { Nbt } from '../../nbt/nbt.ts';
import { compareSignText, setSignText, signSides, signTextSnapshot } from '../netease/nbt-network.ts';
import type { SignResult, SignTask } from '../nbt/sign.ts';
import { buildPlayerAuthInput, readMovePlayer, readStartGameSpawn, readStartGameSpawnBlock } from '../proto/player-auth-input.ts';
import { readRuntimeEntityId } from './netease.ts';
import { BedrockLink, type LinkOptions, type RawChannel } from '../net/link.ts';
import { LoginClient, PacketId, type LoginLayout } from '../net/login.ts';
import { RaknetSession, type SessionState } from '../net/session.ts';
import type { AuthProvider, Identity } from '../auth/types.ts';
import type { SendResult, Transport, TransportStats } from '../transport.ts';

export type CommandEncoding = 'command-request' | 'text';

export interface BedrockTransportOptions {
  address: string;
  protocolVersion: number;
  /**
   * RakNet 自己的协议号，和 Bedrock 的 `protocolVersion` 无关：原版服是 11，网易租赁服是 8。
   * 传错会收到 `0x19 IncompatibleProtocolVersion`，表现为握手一直超时。
   */
  raknetProtocol?: number;
  auth: AuthProvider;
  layout?: LoginLayout;
  commandEncoding?: CommandEncoding;
  checksum?: boolean;
  /** Commands per second; 0 means "as fast as the socket takes it" (only for E4 measurements). */
  ratePerSecond?: number;
  /** How long to wait before a command counts as sent without confirmation. */
  settleMs?: number;
  connectTimeoutMs?: number;
  /** `hex` dumps every datagram to `sink`; the first real run then becomes the capture we need. */
  trace?: (dir: 'in' | 'out', bytes: Uint8Array, note: string) => void;
}

export class BedrockTransport implements Transport {
  readonly kind = 'bedrock';
  readonly stats: TransportStats = { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 };
  private session: RaknetSession | null = null;
  private link: BedrockLink | null = null;
  private identity: Identity | null = null;
  private startGame: Uint8Array | null = null;
  private state: SessionState = 'idle';
  private queue: Promise<unknown> = Promise.resolve();
  private lastAt = 0;

  private readonly o: BedrockTransportOptions;

  constructor(options: BedrockTransportOptions) {
    this.o = options;
  }

  get stateName() {
    return this.state;
  }

  /** Opens the RakNet session, runs the login and stops at StartGame. */
  async connect(): Promise<{ identity: Identity; encrypted: boolean }> {
    const identity = await this.o.auth.login();
    this.identity = identity;
    const session = new RaknetSession({
      address: this.o.address,
      protocol: this.o.raknetProtocol ?? 11,
      onPayload: () => {},
      onState: (s) => {
        this.state = s;
      },
      onDatagram: this.o.trace ? (dir, bytes) => this.o.trace!(dir, bytes, 'raknet') : undefined,
    });
    this.session = session;
    await session.connect(this.o.connectTimeoutMs ?? 8000);
    const raw: RawChannel = {
      send: (payload) => session.send(payload),
      onPayload: (cb) => {
        session.onPayload = cb;
      },
      close: () => session.close(),
    };
    // 标准 Bedrock 的批次形态（协商前不压缩、也没有压缩字节）。
    const linkOptions: LinkOptions = { checksum: this.o.checksum ?? true, batchStyle: 'vanilla', compression: 0xff, rawDeflate: process.env.NC_RAW_DEFLATE === '1' };
    const link = new BedrockLink(raw, linkOptions);
    this.link = link;
    const login = new LoginClient({
      protocolVersion: this.o.protocolVersion,
      identity: { chain: identity.chain, clientData: identity.clientData, displayName: identity.displayName, uuid: identity.uuid },
      key: keyFor(this.o.auth),
      link,
      layout: this.o.layout ?? 'modern',
      // 有的服直接发 Login（不收 RequestNetworkSettings）；用 NC_SKIP_NET_SETTINGS=1 二分。
      skipNetworkSettings: process.env.NC_SKIP_NET_SETTINGS === '1',
      timeoutMs: 20000,
      onPacket: (dir, id, packet) => {
        if (dir === 'in' && id === 58 && process.env.NC_DUMP_CHUNKS) {
          try {
            appendFileSync(process.env.NC_DUMP_CHUNKS, Buffer.from(packet));
          } catch {
            /* 调试用 */
          }
        }
        if (this.o.trace) this.o.trace(dir, packet, `packet 0x${id.toString(16)}`);
      },
    });
    const result = await login.run();
    this.startGame = result.startGame;
    this.watchPackets();
    // 原版服在收到 SetLocalPlayerAsInitialized 之前**不推区块**：没有区块就没有方块实体，
    // 告示牌的 NBT 永远等不到。网易服由 NeteaseTransport 发这包，这里要自己发。
    const runtimeId = readRuntimeEntityId(result.startGame);
    if (runtimeId) {
      this.runtimeIdBig = BigInt(runtimeId);
      const w = new Writer().u8(0x71).varint(Number(runtimeId));
      link.send(w.end());
      if (process.env.NC_DEBUG) process.stderr.write(`[init] SetLocalPlayerAsInitialized runtimeId=${runtimeId}\n`);
    }
    const spawn = readStartGameSpawn(result.startGame);
    // `player_position` 在 BDS 上是 (0.5, 32769.6, 0.5) 这种"位置未定"哨兵；换成世界出生点。
    const bogus = !spawn || Math.abs(spawn.position[1]) > 30000;
    const block = readStartGameSpawnBlock(result.startGame);
    if (bogus && block) this.selfPos = [block[0] + 0.5, block[1], block[2] + 0.5];
    else if (spawn) this.selfPos = spawn.position;
    process.stderr.write(`[spawn] ${this.selfPos.map((n) => n.toFixed(2)).join(',')}\n`);
    if (process.env.NC_DUMP_SG) {
      try { writeFileSync(process.env.NC_DUMP_SG, Buffer.from(result.startGame)); } catch { /* 调试 */ }
    }
    // 先报几帧位置，再要区块：服务端可能要到知道玩家在哪之后才推真实区块。
    for (let i = 0; i < Number(process.env.NC_INIT_AUTH ?? 4); i += 1) this.authInput();
    link.send(new Uint8Array([0x45, 0x08, 0x40])); // RequestChunkRadius(8)
    this.state = 'connected';
    // 持续上报（真实客户端 20Hz）。只在初始化/点击时发几帧时，服务端会逐渐不把这个玩家
    // 当成"在世界里"：命令还能跑，但朝向/交互被忽略。
    const hz = Number(process.env.NC_AUTH_HZ ?? 20);
    if (hz > 0) {
      this.authTimer = setInterval(() => this.authInput(), Math.max(20, Math.round(1000 / hz)));
    }
    await new Promise((r) => setTimeout(r, Number(process.env.NC_INIT_MS ?? 1200)));
    return { identity, encrypted: result.encrypted };
  }

  // ---- 方块实体 / 交互 ----
  //
  // 标准 Bedrock 服（BDS）上没有任何服务端策略，所以这里是"我们自己的序列对不对"的对照组：
  // 同样的 ClickBlock + BlockActorData(56)，能写说明序列没问题，写不进去说明问题在我们。

  private readonly blockRids = new Map<string, number>();
  /** 服务端认为我们站在哪儿；`PlayerAuthInput` 必须报这个。 */
  private selfPos: [number, number, number] = [0, 64, 0];
  private selfPitch = 0;
  private selfYaw = 0;
  private authTick = 0n;
  private authTimer: ReturnType<typeof setInterval> | null = null;
  /** StartGame 里的 runtimeEntityId（PlayerAction 要带它）。 */
  private runtimeIdBig = 0n;
  /** 最近一次服务端下发的背包内容（放置事务要从中取物品 network id）。 */
  private inventoryRaw: Uint8Array | null = null;
  /** 进服时服务端会把附近方块实体的 NBT 推下来——原版服读告示牌只能靠这个（点击不会回 56）。 */
  private readonly rawByPos = new Map<string, Uint8Array>();
  /** 命令请求 id → 回执回调。原版服会把 CommandOutput(79) 的原 origin 里带上这个 id。 */
  private readonly pendingCommands = new Map<string, (ok: boolean, message?: string) => void>();
  private commandSeq = 0;
  private signWait: { key: string; resolve: (raw?: Uint8Array) => void } | null = null;

  private watchPackets() {
    this.link?.onPackets((packets) => {
      for (const packet of packets) {
        let id = -1;
        try {
          id = new Reader(packet).varint();
        } catch {
          continue;
        }
        if (process.env.NC_DUMP_IDS) process.stderr.write(`[in] id=${id} len=${packet.length}\n`);
        if (id === 79) {
          try {
            const r = new Reader(packet);
            r.varint();                       // packet id
            r.varint();                       // origin type
            r.bytes(16);                      // origin uuid
            const requestId = r.str();        // 原样带回的 request id
            r.u8();                           // output_type
            const successCount = r.varint();
            const outputs = r.varint();
            let anySuccess = successCount > 0;
            const messages: string[] = [];
            for (let i = 0; i < outputs; i += 1) {
              const ok = r.u8() !== 0;
              const messageId = r.str();
              const params = r.varint();
              for (let j = 0; j < params; j += 1) r.str();
              if (ok) anySuccess = true;
              messages.push(messageId);
            }
            const waiter = this.pendingCommands.get(requestId);
            if (waiter) {
              this.pendingCommands.delete(requestId);
              waiter(anySuccess, messages.join(',') || undefined);
            }
          } catch {
            /* 回执结构不认识就当作没收到 */
          }
          continue;
        }
        if (id === 49 || id === 50) {
          this.inventoryRaw = new Uint8Array(packet);
          if (process.env.NC_DUMP_INV) {
            try { appendFileSync(process.env.NC_DUMP_INV, Buffer.concat([Buffer.from([id]), Buffer.from(packet)])); } catch { /* 调试 */ }
          }
        }
        if (id === 51 && process.env.NC_DEBUG) process.stderr.write(`[sign] OpenSignEditor @${packet.length}B\n`);
        if (id === 58 && process.env.NC_CHUNK_STATS) {
          process.stderr.write(`[chunk] len=${packet.length}\n`);
        }
        if (id === 58 && process.env.NC_DUMP_CHUNKS) {
          // 原版把方块实体塞在区块包里，文字是明文 UTF-8：整包落盘后直接搜字符串就能判定写没写进去。
          try {
            appendFileSync(process.env.NC_DUMP_CHUNKS, Buffer.from(packet));
          } catch {
            /* 调试用 */
          }
        }
        if (id === 19) {
          const mv = readMovePlayer(packet);
          if (mv) {
            if (process.env.NC_DEBUG) process.stderr.write(`[mv] ${mv.position.map((n) => n.toFixed(2)).join(',')}\n`);
            this.selfPos = mv.position;
            this.selfPitch = mv.pitch;
            this.selfYaw = mv.yaw;
          }
        }
        if (id === 21) {
          const u = parseUpdateBlock(packet);
          if (u) this.blockRids.set(u.position.join(','), u.runtimeId);
        } else if (id === 56) {
          // 实测：BDS 1.21.94 的 56 里是**网络 NBT**（varint 长度），和网易一样。
          // 早先按小端解析，抛错后被静默吞掉，才会一直"等不到方块实体"。
          try {
            const be = parseBlockActorData(packet);
            const [x, y, z] = be.position;
            const raw = be.raw;
            if (process.env.NC_DUMP_IDS) process.stderr.write(`[be] ${x},${y},${z} len=${raw.length}\n`);
            if (process.env.NC_DUMP_BE) {
              try {
                const head = Buffer.alloc(8);
                head.writeInt32LE(x, 0); head.writeInt16LE(y, 4); head.writeInt16LE(z, 6);
                const len = Buffer.alloc(4); len.writeUInt32LE(raw.length, 0);
                appendFileSync(process.env.NC_DUMP_BE, Buffer.concat([head, len, Buffer.from(raw)]));
              } catch { /* 调试用 */ }
            }
            this.rawByPos.set([x, y, z].join(','), raw);
            if (this.signWait && [x, y, z].join(',') === this.signWait.key) {
              const resolve = this.signWait.resolve;
              this.signWait = null;
              resolve(raw);
            }
          } catch {
            /* 不是方块实体 NBT */
          }
        }
      }
    });
  }

  /** `BlockActorData(56)`：两个场景都是网络 NBT（BDS 实测如此，网易也一样）。 */
  private blockActorData(pos: [number, number, number], nbt: Nbt): Uint8Array {
    // 网络 NBT（varint 长度）：BDS 自己发的 56 就是这个格式。
    return buildBlockEntityData(pos, nbt);
  }

  /** 等这个坐标的方块实体 NBT 被服务端推下来（重连后的区块同步），返回两面文字。 */
  async readSign(pos: [number, number, number], timeoutMs = 8000): Promise<{ front: string; back: string } | null> {
    const key = pos.join(',');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const raw = this.rawByPos.get(key);
      if (raw) {
        const sign = this.signText(raw);
        return { front: sign.front.text, back: sign.back.text };
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }

  /**
   * 直接「放置」一块告示牌，然后写文字：
   *   replaceitem 拿牌 → 放置事务 → 等 OpenSignEditor(51) → 发 56。
   */
  async placeSignWrite(pos: [number, number, number], front: string, back: string, basePos?: [number, number, number]) {
    if (!this.link) return { ok: false, detail: 'not connected' };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const base = basePos ?? [pos[0], pos[1] - 1, pos[2]];
    // 手持告示牌
    await this.sendBatch([`replaceitem entity @s slot.weapon.mainhand 0 minecraft:oak_sign 1 0`]).catch(() => undefined);
    await wait(600);
    // 1.21.93 的物品表里 minecraft:oak_sign = 383（minecraft-data，MIT）
    const itemId = this.findItemId(0) ?? Number(process.env.NC_SIGN_ITEM ?? 383);
    const rid = this.blockRids.get(base.join(',')) ?? 0;
    if (process.env.NC_DEBUG) process.stderr.write(`[sign] place itemId=${itemId} baseRid=${rid}\n`);
    const useItem = this.buildItemUseTransaction(base, 1, 0, itemId, rid);
    if (process.env.NC_PLACE_IN_AUTH === '1') {
      // 走新版位置：交互塞进 PlayerAuthInput 的 item_interact 分支（同时保留 flying 位）。
      this.authTick += 1n;
      this.link.send(buildPlayerAuthInput({
        pitch: this.selfPitch,
        yaw: this.selfYaw,
        position: this.selfPos,
        tick: this.authTick,
        neteaseReserved: false,
      bitsetStyle: 'varint',
        inputData: (1n << 42n) | (1n << 34n),   // start_flying + item_interact
        transaction: useItem,
      }));
    } else {
      const w = new Writer().varint(30).zigzag(0).varint(2).bytes(useItem);
      this.link.send(w.end());
    }
    await wait(Number(process.env.NC_PLACE_WAIT_MS ?? 900));
    const root: Nbt = { t: 'compound', v: {} };
    if (front) root.v.FrontText = { t: 'compound', v: { Text: { t: 'string', v: front } } };
    if (back) root.v.BackText = { t: 'compound', v: { Text: { t: 'string', v: back } } };
    this.link.send(this.blockActorData(pos, root));
    await wait(500);
    return { ok: true, detail: `place itemId=${itemId} rid=${rid}` };
  }

  /**
   * 把"点击方块"塞进 `PlayerAuthInput` 的 `item_interact` 分支（新版客户端的交互通道），
   * 而不是单独的 `InventoryTransaction(30)`。手上可以是空气。
   */
  private authInputClick(pos: [number, number, number], face: number, itemId = 0, runtimeId = 0) {
    if (!this.link) return;
    const w = new Writer();
    w.zigzag(0);                       // legacy_request_id
    w.varint(0);                       // actions
    w.varint(0);                       // action_type = click_block
    w.varint(1);                       // trigger_type = player_input
    w.zigzag(pos[0]); w.varint(pos[1] >>> 0); w.zigzag(pos[2]);
    w.zigzag(face);
    w.zigzag(0);                       // hotbar slot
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
    w.varint(1);                       // client_prediction = success
    this.authTick += 1n;
    this.link.send(buildPlayerAuthInput({
      pitch: this.selfPitch,
      yaw: this.selfYaw,
      position: this.selfPos,
      tick: this.authTick,
      neteaseReserved: false,
      bitsetStyle: 'varint',
      inputData: (1n << 42n) | (1n << 34n),
      transaction: w.end(),
    }));
  }

  /** 原版服的 `PlayerAuthInput`：没有网易那个保留字节。 */
  private authInput() {
    if (!this.link) return;
    this.authTick += 1n;
    this.link.send(buildPlayerAuthInput({
      pitch: this.selfPitch,
      yaw: this.selfYaw,
      position: this.selfPos,
      tick: this.authTick,
      neteaseReserved: false,
      bitsetStyle: 'varint',
    }));
  }

  /**
   * 「字节级三连点击」：`PlayerAction(0x38 按下) → InventoryTransaction(点击) → PlayerAction(0x3a 抬起)`。
   *
   * 这是另一份实现从**真人抓包**里还原出来的序列（`seq=10627/10629/10630`）。两个容易漏的细节：
   * - 按下/抬起带的是**面方向换算后的结果坐标**（面 2 北 → z-1，3 南 → z+1，4 西 → x-1，5 东 → x+1）；
   * - 抬起包尾部还有 4 个 0 字节。
   */
  private signTripleClick(pos: [number, number, number], runtimeId: number, face: number) {
    if (!this.link) return;
    const eid = this.runtimeIdBig || 0n;
    let [rx, ry, rz] = pos;
    if (face === 2) rz = pos[2] - 1;
    else if (face === 3) rz = pos[2] + 1;
    else if (face === 4) rx = pos[0] - 1;
    else if (face === 5) rx = pos[0] + 1;

    const press = new Writer();
    press.varint(36);            // PlayerAction
    press.varint64(eid);
    press.u8(0x38);              // 按下
    press.zigzag(pos[0]); press.varint(pos[1] >>> 0); press.zigzag(pos[2]);
    press.zigzag(rx); press.varint(ry >>> 0); press.zigzag(rz);
    press.zigzag(face);
    this.link.send(press.end());

    const release = new Writer();
    release.varint(36);
    release.varint64(eid);
    release.u8(0x3a);            // 抬起
    release.zigzag(rx); release.varint(ry >>> 0); release.zigzag(rz);
    release.u8(0); release.u8(0); release.u8(0); release.u8(0);

    const clickAt: [number, number, number] = [pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5];
    return { press: press.end(), click: buildClickBlock(pos, runtimeId, clickAt, face), release: release.end() };
  }

  /**
   * 照着「官方等价流程」写一块告示牌（另一份实现 2026-10-06 在真服上验过的顺序）：
   *   清空手持 → 目标设空气 → 目标设**辅助墙牌** `cherry_wall_sign` → tp 到 y+2 面向 →
   *   **结构化点击**（不发 PlayerAuthInput）→ `BlockActorData` **极简 NBT（只写 Text）**。
   * 关键差异：辅助块是墙牌、站位高两格、NBT 只有 `FrontText/BackText.Text`。
   */
  async helperSignWrite(pos: [number, number, number], front: string, back: string, face = 0) {
    if (!this.link) return { ok: false, detail: 'not connected' };
    const who = this.identity?.displayName ?? 'Bot';
    const [x, y, z] = pos;
    const cmds = [
      `replaceitem entity @s slot.hotbar 0 minecraft:air 1 0`,
      `setblock ${x} ${y} ${z} air`,
      `setblock ${x} ${y} ${z} minecraft:cherry_wall_sign ["facing_direction"=4]`,
      `tp @s ${x} ${y + 2} ${z} facing ${x} ${y} ${z}`,
    ];
    for (const cmd of cmds) {
      await this.sendBatch([cmd]).catch(() => undefined);
      await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_GAP_MS ?? 250)));
    }
    // 等 UpdateBlock 学到辅助块的 runtime id
    let rid = this.blockRids.get(pos.join(','));
    for (let i = 0; i < 20 && rid === undefined; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      rid = this.blockRids.get(pos.join(','));
    }
    if (process.env.NC_DEBUG) process.stderr.write(`[sign] helper rid=${rid ?? 'none'} who=${who}\n`);
    const runtimeId = rid ?? 0;
    this.link.send(process.env.NC_SIGN_CAPTURE_CLICK === '1' ? buildSignClick(pos, runtimeId, face) : buildClickBlock(pos, runtimeId, [x + 0.5, y + 0.5, z + 0.5], face));
    await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_CLICK_MS ?? 400)));
    const nbt: Nbt = { t: 'compound', v: {} };
    if (front) nbt.v.FrontText = { t: 'compound', v: { Text: { t: 'string', v: front } } };
    if (back) nbt.v.BackText = { t: 'compound', v: { Text: { t: 'string', v: back } } };
    this.link.send(this.blockActorData(pos, nbt));
    await new Promise((r) => setTimeout(r, 400));
    return { ok: true, detail: `helper rid=${runtimeId} face=${face}` };
  }

  /**
   * 「放置」事务：`UseItem` + `ActionType=Place`。玩家手持告示牌右键放下时发的就是它，
   * 服务端收到后才会给这块牌子**开编辑会话**（回 `OpenSignEditor(51)`），之后 56 才生效。
   * 用 /setblock 放的牌子不会有这个会话，这就是我们一直写不进去的原因。
   */
  /**
   * 「手持物品点方块」事务 —— 这就是玩家**放置方块**时发的包（协议里没有单独的 "place"：
   * `action_type` 只有 click_block / click_air / break_block，放置就是 click_block + 手里拿着物品）。
   *
   * 物品字段按 minecraft-data 1.21.93 的 `Item` 定义写：
   *   network_id(zigzag) | count(lu16) | metadata(varint) | has_stack_id(u8) | block_runtime_id(zigzag)
   *   | extra(varint 长度 + { has_nbt(lu16) can_place_on(li32 数组) can_destroy(li32 数组) })
   */
  private buildItemUseTransaction(
    pos: [number, number, number], face: number, hotbar: number, itemId: number, runtimeId: number,
  ): Uint8Array {
    const w = new Writer();
    // 直接产出 `TransactionUseItem` 本体（不含 InventoryTransaction 包头）：
    // 它既可以在 30 号包里用，也可以塞进 PlayerAuthInput 的交互分支。
    w.zigzag(0);             // legacy_request_id
    w.varint(0);             // actions 数量
    w.varint(0);             // action_type = click_block
    w.varint(1);             // trigger_type = player_input
    w.zigzag(pos[0]); w.varint(pos[1] >>> 0); w.zigzag(pos[2]);
    w.zigzag(face);
    w.zigzag(hotbar);
    // held_item
    if (itemId > 0) {
      w.zigzag(itemId);
      w.u16le(1);            // count
      w.varint(0);           // metadata
      w.u8(0);               // has_stack_id
      w.zigzag(0);           // block_runtime_id
      const extra = new Writer().u16le(0).u32le(0).u32le(0);   // has_nbt=false, 两个空列表
      const body = extra.end();
      w.varint(body.length);
      w.bytes(body);
    } else {
      w.zigzag(0);           // 空手：一个 0 就结束
    }
    w.f32le(this.selfPos[0]); w.f32le(this.selfPos[1]); w.f32le(this.selfPos[2]);
    w.f32le(pos[0] + 0.5); w.f32le(pos[1] + 1); w.f32le(pos[2] + 0.5);
    w.varint(runtimeId);
    w.varint(1);             // client_prediction = success
    return w.end();
  }

  /** 从服务端下发的背包包里挖出某个物品的 network id（放置事务需要它）。 */
  private findItemId(slot: number): number | null {
    const raw = this.inventoryRaw;
    if (!raw) return null;
    try {
      const r = new Reader(raw);
      r.varint();
      r.varint(); // window id
      const count = r.varint();
      for (let i = 0; i < count; i += 1) {
        r.varint(); // stack count
        const item = r.varint();
        if (i === slot && item > 0) return item;
        r.varint(); // aux
        // 有 NBT 时跳过：这里只处理无 NBT 的简单物品
        if (r.remaining > 0) r.varint();
      }
    } catch {
      /* 背包结构不认识就算了 */
    }
    return null;
  }

  /** 点一下方块：`ClickBlock` 打开编辑态，之后服务端才收这个方块的 NBT。 */
  async clickBlock(pos: [number, number, number], face = 0, botPos?: [number, number, number], rid?: number) {
    if (!this.link) return { ok: false, detail: 'not connected' };
    const runtimeId = rid ?? this.blockRids.get(pos.join(',')) ?? 0;
    const frames = Number(process.env.NC_SIGN_AUTH_FRAMES ?? 2);
    for (let i = 0; i < frames; i += 1) this.authInput();
    this.link.send(buildClickBlock(pos, runtimeId, botPos, face));
    for (let i = 0; i < frames; i += 1) this.authInput();
    return { ok: true, detail: `rid=${runtimeId} face=${face}` };
  }

  /** 先点再等：等到这个坐标的 56，返回它的网络 NBT 原文。 */
  private requestSign(pos: [number, number, number], timeoutMs = 3000): Promise<Uint8Array | undefined> {
    if (this.signWait) return Promise.resolve(undefined);
    const key = pos.join(',');
    return new Promise((resolve) => {
      this.signWait = { key, resolve };
      const timer = setTimeout(() => {
        if (this.signWait?.key === key) {
          this.signWait = null;
          resolve(undefined);
        }
      }, timeoutMs);
      const done = this.signWait.resolve;
      this.signWait.resolve = (raw) => {
        clearTimeout(timer);
        done(raw);
      };
      const runtimeId = this.blockRids.get(key) ?? 0;
      void this.clickBlock(pos, 0, undefined, runtimeId);
    });
  }

  /** 站到牌子前一格低一格并面向它。 */
  private async standAt(pos: [number, number, number]) {
    await this.sendBatch([
      `tp @s ${pos[0]} ${pos[1] - 1} ${pos[2] + 1} facing ${pos[0]} ${pos[1]} ${pos[2]}`,
    ]).catch(() => undefined);
    await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_TP_MS ?? 400)));
  }

  async writeSign(pos: [number, number, number], front: string, back = '', faceOverride?: number) {
    if (!this.link) return { ok: false, detail: 'not connected' };
    // vanilla 会在 setblock 之后推 UpdateBlock(21)；等它一下，别用 0 去点
    let rid = this.blockRids.get(pos.join(','));
    for (let i = 0; i < 20 && rid === undefined; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      rid = this.blockRids.get(pos.join(','));
    }
    if (process.env.NC_DEBUG) process.stderr.write(`[sign] rid=${rid ?? 'none'}\n`);
    const runtimeId = rid ?? 0;
    const face = faceOverride ?? 0;
    if (process.env.NC_SIGN_PLACE === '1') return this.placeSignWrite(pos, front, back);
    if (process.env.NC_SIGN_AUTHCLICK === '1') {
      const rid0 = this.blockRids.get(pos.join(',')) ?? 0;
      await this.standAt(pos);
      this.authInputClick(pos, face, 0, rid0);
      await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_CLICK_MS ?? 500)));
      const root: Nbt = { t: 'compound', v: {} };
      if (front) root.v.FrontText = { t: 'compound', v: { Text: { t: 'string', v: front } } };
      if (back) root.v.BackText = { t: 'compound', v: { Text: { t: 'string', v: back } } };
      this.link.send(this.blockActorData(pos, root));
      await new Promise((r) => setTimeout(r, 500));
      return { ok: true, detail: `authclick rid=${rid0} face=${face}` };
    }
    if (process.env.NC_SIGN_HELPER === '1') return this.helperSignWrite(pos, front, back, face);
    await this.standAt(pos);
    const clickAt: [number, number, number] = [pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5];
    if (process.env.NC_SIGN_TRIPLE === '1') {
      const packets = this.signTripleClick(pos, runtimeId, face);
      if (packets) {
        this.link.send(packets.press);
        await new Promise((r) => setTimeout(r, 30));
        this.link.send(packets.click);
        await new Promise((r) => setTimeout(r, 30));
        this.link.send(packets.release);
      }
      await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_CLICK_MS ?? 500)));
    } else {
      this.link.send(process.env.NC_SIGN_CAPTURE_CLICK === '1' ? buildSignClick(pos, runtimeId, face) : buildClickBlock(pos, runtimeId, clickAt, face));
      await new Promise((r) => setTimeout(r, Number(process.env.NC_SIGN_CLICK_MS ?? 500)));
    }
    // 发两次（间隔 600ms）：56 是静默失败的常客
    for (let i = 0; i < Number(process.env.NC_SIGN_SEND ?? 2); i += 1) {
      if (process.env.NC_SIGN_RESER === '1') {
        // 判别试验：把服务端自己下发的这段 NBT 解析出来、只改文字、**用我们的序列化器**重新编码发回。
        // 生效 → 序列化没错，问题在 buildSignNbt 的形状；不生效 → 序列化器本身有问题。
        let raw = this.rawByPos.get(pos.join(','));
        for (let i = 0; i < 50 && !raw; i += 1) {
          await new Promise((r) => setTimeout(r, 100));
          raw = this.rawByPos.get(pos.join(','));
        }
        if (!raw) return { ok: false, detail: '没有该坐标的 56 原文' };
        const sides = signSides(raw);
        this.setFaceText(sides.front, front);
        this.setFaceText(sides.back, back);
        this.link.send(buildBlockEntityData(pos, sides.value));
        process.stderr.write('[sign] 重新编码回发（基于服务端原文）\n');
        await new Promise((r) => setTimeout(r, 600));
        return { ok: true, detail: `re-encode rid=${rid}` };
      }
      if (process.env.NC_DEBUG) process.stderr.write(`[sign] lock=${this.runtimeIdBig} rid=${runtimeId}\n`);
      if (process.env.NC_SIGN_SPLICE === '1') {
        let raw = this.rawByPos.get(pos.join(','));
        for (let i = 0; i < 50 && !raw; i += 1) {
          await new Promise((r) => setTimeout(r, 100));
          raw = this.rawByPos.get(pos.join(','));
        }
        if (!raw) return { ok: false, detail: '没有该坐标的 56 原文' };
        const enc = new TextEncoder();
        const cur = this.signText(raw);
        let out = raw;
        for (const [from, to] of [[cur.front.text, front], [cur.back.text, back]] as [string, string][]) {
          if (!from || from === to) continue;
          if (enc.encode(from).length !== enc.encode(to).length) return { ok: false, detail: `等长替换失败：${from} → ${to}` };
          out = replaceBytesEqualLength(out, enc.encode(from), enc.encode(to)).out;
        }
        const w = new Writer().varint(56).zigzag(pos[0]).varint(pos[1] >>> 0).zigzag(pos[2]).bytes(out);
        this.link.send(w.end());
      } else {
        const nbt = process.env.NC_SIGN_NBT === 'minimal'
          ? buildSignNbtMinimal(pos, front, back)
          : buildSignNbt(pos, front, back, this.runtimeIdBig || -1n);
        this.link.send(this.blockActorData(pos, nbt));
      }
      await new Promise((r) => setTimeout(r, 600));
    }
    return { ok: true, detail: `rid=${runtimeId} face=${face}` };
  }

  /** 读一块告示牌的两面文字（网络 NBT）。 */
  private signText(raw: Uint8Array) {
    const sides = signSides(raw);
    const text = (face: Record<string, Nbt>) => (face.Text?.t === 'string' ? face.Text.v : '');
    return {
      value: sides.value,
      front: { text: text(sides.front), face: sides.front },
      back: { text: text(sides.back), face: sides.back },
    };
  }

  private setFaceText(face: Record<string, Nbt> | undefined, text: string) {
    if (!face) return;
    face.Text = { t: 'string', v: text };
    if (face.FilteredText?.t === 'string') face.FilteredText = { t: 'string', v: text };
  }

  async syncSign({ pos, front, back }: SignTask, mode: 'write' | 'verify'): Promise<SignResult> {
    let sent = false;
    const result = (status: SignResult['status'], detail: string): SignResult => ({ sent, status, detail });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await this.standAt(pos);
      const raw = await this.requestSign(pos);
      if (!raw) return result('timeout', sent ? '写入后回读超时' : '未收到告示牌数据');
      let sign;
      try {
        sign = this.signText(raw);
      } catch (e) {
        return result('invalid', `回读不是小端 NBT：${(e as Error).message}`);
      }
      if (sign.front.text === front && sign.back.text === back) {
        return result('match', `正反面一致（${front.length}/${back.length} 字符）`);
      }
      if (mode === 'verify' || sent) {
        return result('mismatch', `回读正面=${JSON.stringify(sign.front.text)} 背面=${JSON.stringify(sign.back.text)}`);
      }
      this.setFaceText(sign.front.face, front);
      this.setFaceText(sign.back.face, back);
      this.link?.send(this.blockActorData(pos, sign.value));
      sent = true;
      await new Promise((r) => setTimeout(r, 800));
    }
    return result('timeout', '回读没有收敛');
  }

  async probe() {
    if (!this.link) return { ok: false, detail: 'not connected' };
    return { ok: true, detail: `raknet ${this.state}, encryption ${this.link.encrypted ? 'on' : 'off'}` };
  }

  send(command: string): Promise<SendResult> {
    return this.sendBatch([command]).then((r) => r[0]);
  }

  async sendBatch(commands: string[], _options: { lingerMs?: number } = {}): Promise<SendResult[]> {
    const results: SendResult[] = [];
    for (const command of commands) {
      const started = Date.now();
      try {
        await this.pace();
        this.commandSeq += 1;
        const id = `mcsim-${this.commandSeq}`;
        const answered = new Promise<{ ok: boolean; message?: string }>((resolve) => {
          this.pendingCommands.set(id, (ok, message) => resolve({ ok, message }));
          setTimeout(() => {
            if (this.pendingCommands.delete(id)) resolve({ ok: false, message: 'no CommandOutput' });
          }, Number(process.env.NC_CMD_TIMEOUT_MS ?? 4000));
        });
        const packet = this.encodeCommand(command, id);
        this.link?.send(packet);
        this.stats.sent++;
        const answer = await answered;
        if (answer.ok) {
          results.push({ outcome: 'ok', command, at: started, ms: Date.now() - started });
        } else {
          this.stats.rejected++;
          results.push({ outcome: 'rejected', command, message: answer.message, at: started, ms: Date.now() - started });
        }
      } catch (err) {
        this.stats.disconnected++;
        results.push({ outcome: 'disconnected', command, message: (err as Error).message, at: started, ms: Date.now() - started });
      }
    }
    if (this.o.settleMs) await delay(this.o.settleMs);
    return results;
  }

  async close(): Promise<void> {
    if (this.authTimer) {
      clearInterval(this.authTimer);
      this.authTimer = null;
    }
    this.link?.close();
    this.link = null;
    this.session = null;
    this.state = 'closed';
  }

  /** The two encodings, kept side by side because which one a NetEase server accepts is an open question (E4). */
  encodeCommand(command: string, requestId = ''): Uint8Array {
    const text = command.startsWith('/') ? command : `/${command}`;
    if ((this.o.commandEncoding ?? 'command-request') === 'text') {
      return new Writer().u8(PacketId.Text).varint(1).str(this.identity?.displayName ?? '').str(text).end();
    }
    // CommandRequest: command, origin (player), request id, internal flag, then the version field.
    const w = new Writer().u8(PacketId.CommandRequest).str(text);
    w.varint(0); // origin type: player
    w.uuid(this.identity?.uuid || zeroUuid);
    w.str(requestId); // request id：回执里会原样带回来，用来配对
    w.bool(false); // internal
    w.varint(this.o.protocolVersion >= 419 ? 52 : 1); // origin version; the number is a guess until E4
    return w.end();
  }

  private async pace() {
    const rate = this.o.ratePerSecond ?? 0;
    if (!rate) return;
    const interval = 1000 / rate;
    const wait = this.lastAt + interval - Date.now();
    if (wait > 0) await delay(wait);
    this.lastAt = Date.now();
  }
}

const zeroUuid = '00000000-0000-0000-0000-000000000000';
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The private key that signs our chain, when the provider exposes one (offline only). */
const keyFor = (auth: AuthProvider): ReturnType<typeof import('../net/crypto.ts').generateIdentityKey> => {
  const k = (auth as unknown as { publicKey?: ReturnType<typeof import('../net/crypto.ts').generateIdentityKey> }).publicKey;
  if (!k) throw new Error(`${auth.kind} auth does not expose a local key; the NetEase chain must be signed by the SDK, not by us`);
  return k;
};

export { LoginClient, PacketId };
