/**
 * `PlayerAuthInput`(144 / 0x90) —— 客户端的「位置 + 朝向 + 输入」上报包，协议 898。
 *
 * 为什么必须有它
 * ==============
 * 基岩版是服务端权威移动：服务端**只**根据这个包驱动玩家实体的位置、朝向和物理。
 * 客户端不发它，服务端就认为玩家没在动 —— 表现是：
 *
 *   - 机器人一直**飘着**（不落地、不受重力）
 *   - `tp <玩家> <坐标> facing <目标>` 的朝向**不生效**
 *   - 方块实体编辑（告示牌写字）被判「玩家不在旁边」而静默丢弃
 *
 * 这三条我们在 2026-12-13 全部实测到过，一度以为是三个独立的 bug。
 *
 * 包 ID 的坑
 * ==========
 * `PlayerAuthInput` 是 **144**，varint 编码 `90 01`。早期实现里用了单字节 `0xaf`
 * （= 175，根本不是这个包），服务端按别的结构解析，于是「看着发出去了、其实全错」。
 *
 * 字段布局（三份独立的公开协议表在 898 上互相印证）
 * ==================================================================================
 * ```
 * pitch            f32le
 * yaw              f32le
 * position         vec3  (3 × f32le)
 * move_vector      vec2  (2 × f32le)
 * head_yaw         f32le
 * input_data       LEB128 位域（65 位；值 0 时只写一个 0x00）
 * input_mode       varuint32
 * play_mode        varuint32
 * interaction_model varuint32
 * interact_pitch   f32le
 * interact_yaw     f32le
 * tick             varuint64
 * delta            vec3
 * [4 个分支：item interact / item stack request / block actions / predicted vehicle]
 * analogue_move    vec2
 * camera_orientation vec3
 * raw_move_vector  vec2
 * ```
 */
import { Writer } from '../net/bytes.ts';

export const PLAYER_AUTH_INPUT_ID = 144;

/** `input_mode`：真实客户端用鼠标/触屏时都报这个。 */
export const INPUT_MODE_MOUSE = 1;
/** `play_mode`：正常生存/创造都是 0（Normal）。 */
export const PLAY_MODE_NORMAL = 0;
/** `interaction_model`：准星模式。 */
export const INTERACTION_MODEL_CROSSHAIR = 0;

/**
 * `input_data` 的 `InputFlagStartFlying` 位（序号 42）。
 *
 * 真客户端**每一帧都带它**。实测不带时服务端会把玩家位置往下拽（表现为「飘着」）。
 * 不带的话服务端认为玩家没在飞，会按重力把位置往下拽 —— 表现就是机器人「飘着」、
 * 位置被反复拉回，方块实体编辑也被判「玩家不在旁边」。
 */
export const INPUT_FLAG_START_FLYING = 42n;
export const DEFAULT_INPUT_DATA = 1n << INPUT_FLAG_START_FLYING;

export interface AuthInputState {
  pitch: number;
  yaw: number;
  position: [number, number, number];
  moveVector?: [number, number];
  headYaw?: number;
  inputData?: bigint | number;
  inputMode?: number;
  playMode?: number;
  interactionModel?: number;
  tick: bigint | number;
  delta?: [number, number, number];
  analogueMove?: [number, number];
  cameraOrientation?: [number, number, number];
  rawMoveVector?: [number, number];
  /**
   * `delta` 之后的一个保留字节。
   *
   * 服务端在这个位置期望一个 bool（客户端上报时为 0）。它不在标准协议的字段表里，
   * 漏掉会让后面所有字段左移一个字节，服务端读到的就是垃圾值。
   */
  reservedFlag?: number;
  /**
   * `delta` 之后那个保留字节是**网易特有的**。标准 Bedrock（BDS / 公开服）没有它，
   * 发了会让后面所有字段整体错位。默认发（网易），原版传 `false`。
   */
  neteaseReserved?: boolean;
  /**
   * `input_data.item_interact` 为真时，`delta` 之后紧跟交互事务：
   * `legacy_request_id(zigzag)=0` + `actions 数量(varint)=0` + `TransactionUseItem`。
   * 新版把"点方块放方块"这类交互放在这里，而不是单独的 InventoryTransaction 包。
   */
  transaction?: Uint8Array;
  /**
   * `input_data.item_stack_request`（第 36 位）为真时，紧随 transaction 之后的一整个
   * `ItemStackRequest`（单条，不是带 `requests` 数组的 147 号包）。
   */
  itemStackRequest?: Uint8Array;
  /**
   * `input_data` 的编码：
   *  - `list`（默认，网易实测）：个数 + 每个 flag 的 zigzag id；
   *  - `varint`：1.21.93 协议定义里的 `InputFlag = bitflags(varint128, big)`，即 LEB128 位图。
   * 编码不对时服务端会把整包解析错位——表现就是"命令能执行、但位置/朝向一直不更新"。
   */
  bitsetStyle?: 'list' | 'varint';
}

/**
 * `input_data` 位域。
 *
 * 两种口径，可用 `NC_AUTH_BITSET` 切换：
 * 两种口径，可用 `NC_AUTH_BITSET` 切换：
 *  - `list`（默认，实测可用）：先写标志个数（varuint），再写每个标志的 id（zigzag varint32）；
 *  - `bytes`：定长位图，每个 bit 占一个字节（65 个）。
 */
/** LEB128 位图（协议里的 varint128 bitflags）。 */
function writeBitsetVarint(w: Writer, value: bigint): void {
  let v = value < 0n ? 0n : value;
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    w.u8(b);
  } while (v > 0n);
}

function writeBitset(w: Writer, value: bigint): void {
  if (value < 0n) throw new Error('input_data 不能为负');
  if (value >> 65n) throw new Error('input_data 超出 65 位');
  // 默认走「个数 + id 列表」；NC_AUTH_BITSET=bytes 用定长位图做对照。
  const flagEnv = process.env.NC_AUTH_FLAGS;
  if (flagEnv !== undefined) {
    const ids = flagEnv.split(',').map((v) => v.trim()).filter(Boolean).map(Number);
    w.varint(ids.length);
    for (const id of ids) w.zigzag(id);   // 每个标志的 id 用 zigzag varint32
    return;
  }
  if (process.env.NC_AUTH_BITSET !== 'bytes') {
    if (value === 0n) {
      w.u8(0);
      return;
    }
    let v = value;
    while (v >= 0x80n) {
      w.u8(Number(v & 0x7fn) | 0x80);
      v >>= 7n;
    }
    w.u8(Number(v));
    return;
  }
  for (let i = 0n; i < 65n; i += 1n) w.u8(Number((value >> i) & 1n));
}

const vec2 = (w: Writer, v: [number, number]) => {
  w.f32le(v[0]);
  w.f32le(v[1]);
};

const vec3 = (w: Writer, v: [number, number, number]) => {
  w.f32le(v[0]);
  w.f32le(v[1]);
  w.f32le(v[2]);
};

/**
 * 构造一个只上报「位置 + 朝向 + tick」的 `PlayerAuthInput`。
 *
 * 不置任何 input_data 位，因此四个可选分支全部不出现 —— 这是最省事也最安全的形态：
 * 位和实际数据必须一致，否则服务端会按另一种结构读，后面整段错位。
 */
export function buildPlayerAuthInput(state: AuthInputState, idOverride?: number): Uint8Array {
  const w = new Writer();
  // 网易可能把 id 表整体偏移：标准是 144（90 01），旧实现用过 0xaf（175）。
  // 用 NC_AUTH_ID 可以在不重新编译的情况下试。
  w.varint(idOverride ?? Number(process.env.NC_AUTH_ID ?? PLAYER_AUTH_INPUT_ID));
  w.f32le(state.pitch);
  w.f32le(state.yaw);
  vec3(w, state.position);
  vec2(w, state.moveVector ?? [0, 0]);
  w.f32le(state.headYaw ?? state.yaw);
  const bits = BigInt(state.inputData ?? DEFAULT_INPUT_DATA);
  if (state.bitsetStyle === 'varint') writeBitsetVarint(w, bits);
  else writeBitset(w, bits);
  w.varint(state.inputMode ?? Number(process.env.NC_AUTH_INPUT_MODE ?? INPUT_MODE_MOUSE));
  w.varint(state.playMode ?? Number(process.env.NC_AUTH_PLAY_MODE ?? PLAY_MODE_NORMAL));
  w.varint(state.interactionModel ?? Number(process.env.NC_AUTH_MODEL ?? INTERACTION_MODEL_CROSSHAIR));
  w.f32le(state.pitch); // interact_pitch：没有交互时跟视线一致
  w.f32le(state.yaw); // interact_yaw
  w.varint64(BigInt(state.tick));
  vec3(w, state.delta ?? [0, 0, 0]);
  // 服务端在 `delta` 之后期望一个额外的保留字节（bool），公开协议表里没有这一条。
  //
  // 2026-12-13 实测：不含这个字节时服务端一秒内 Disconnect(180)，补上后连接稳定。
  if (state.neteaseReserved !== false) w.u8(state.reservedFlag ?? 0);
  // 四个可选分支由 input_data 的**位**控制，位为 0 时一个字节都不写
  // （不是「每个字段先写一个 present 标志」那种形式）。
  if (state.transaction) w.bytes(state.transaction);
  if (state.itemStackRequest) w.bytes(state.itemStackRequest);
  vec2(w, state.analogueMove ?? [0, 0]);
  vec3(w, state.cameraOrientation ?? [0, 0, 1]);
  vec2(w, state.rawMoveVector ?? [0, 0]);
  return w.end();
}

/**
 * 从 `MovePlayer(19)` 里取自己的位置。
 *
 * ```
 * runtime_entity_id varuint64
 * position          vec3
 * pitch             f32le
 * yaw               f32le
 * head_yaw          f32le
 * mode              varint
 * on_ground         bool
 * …
 * ```
 */
export function readMovePlayer(packet: Uint8Array): { runtimeId: string; position: [number, number, number]; pitch: number; yaw: number } | null {
  try {
    const r = new Reader2(packet);
    r.u8();
    const runtimeId = r.varint64().toString();
    const position: [number, number, number] = [r.f32le(), r.f32le(), r.f32le()];
    const pitch = r.f32le();
    const yaw = r.f32le();
    return { runtimeId, position, pitch, yaw };
  } catch {
    return null;
  }
}

/** 最小读取器：只解析 `MovePlayer` 的前 25 字节，避免依赖完整 Reader 的实现细节。 */
class Reader2 {
  private o = 0;
  private readonly b: Uint8Array;
  constructor(b: Uint8Array) {
    this.b = b;
  }
  u8(): number {
    return this.b[this.o++];
  }
  zigzag64(): bigint {
    const v = this.varint64();
    return (v >> 1n) ^ -(v & 1n);
  }
  varint64(): bigint {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = this.b[this.o++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
    }
  }
  f32le(): number {
    const v = new DataView(this.b.buffer, this.b.byteOffset + this.o, 4).getFloat32(0, true);
    this.o += 4;
    return v;
  }
  varint(): number {
    return Number(this.varint64());
  }
  zigzag(): number {
    const v = this.varint64();
    return Number((v >> 1n) ^ -(v & 1n));
  }
  bytes(n: number): Uint8Array {
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  skip(n: number): void {
    this.o += n;
  }
}

/**
 * 从 `StartGame` 里取出生点位置与朝向。
 *
 * ```
 * entityId         zigzag64
 * runtimeEntityId  varuint64
 * playerGameMode   varint
 * playerPosition   vec3
 * pitch            f32le
 * yaw              f32le
 * …
 * ```
 *
 * 真客户端收到 StartGame 后立刻用这个位置发第一个 `PlayerAuthInput`。我们以前报 `0,0,0`，
 * 服务端判「位置异常」直接 Disconnect(180) —— 这是 2 Hz 也被踢的真正原因。
 */
/**
 * `StartGame` 里的 `spawn_position`（世界出生点，真实坐标）。
 *
 * 实测 BDS 1.21.94 的 `player_position` 是 `(0.5, 32769.62, 0.5)`——**32768 是"位置未定"的哨兵**，
 * 不是真坐标。把哨兵当自身位置一直上报，服务端会认为这个玩家没真正进入世界：
 * 命令照常执行，但朝向/位置更新被忽略，方块实体写入也被丢弃（和"没进全"的症状一致）。
 */
export function readStartGameSpawnBlock(packet: Uint8Array): [number, number, number] | null {
  try {
    const r = new Reader2(packet);
    r.u8();          // packet id
    r.zigzag64();    // entity_id
    r.varint64();    // runtime_entity_id
    r.zigzag();      // player_gamemode
    for (let i = 0; i < 3; i += 1) r.f32le();   // player_position
    for (let i = 0; i < 2; i += 1) r.f32le();   // rotation
    r.skip(8);       // seed（lu64）
    r.skip(2);       // biome_type（li16）
    const nameLen = r.varint();
    r.skip(nameLen);           // biome_name
    r.zigzag();      // dimension
    r.zigzag();      // generator
    r.zigzag();      // world_gamemode
    r.u8();          // hardcore
    r.zigzag();      // difficulty
    const x = r.zigzag();
    const y = r.zigzag();
    const z = r.zigzag();
    if (![x, y, z].every(Number.isFinite)) return null;
    return [x, y, z];
  } catch {
    return null;
  }
}

export function readStartGameSpawn(packet: Uint8Array): { position: [number, number, number]; pitch: number; yaw: number } | null {
  try {
    const r = new Reader2(packet);
    r.u8();                        // packet id
    r.zigzag64();                  // entityId
    r.varint64();                  // runtimeEntityId
    r.varint64();                  // playerGameMode
    const position: [number, number, number] = [r.f32le(), r.f32le(), r.f32le()];
    const pitch = r.f32le();
    const yaw = r.f32le();
    if (!Number.isFinite(position[0]) || !Number.isFinite(position[1]) || !Number.isFinite(position[2])) return null;
    return { position, pitch, yaw };
  } catch {
    return null;
  }
}
