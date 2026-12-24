/**
 * Block entities and command blocks: two write paths that fail silently.
 *
 * Layouts (the public Bedrock protocol; gophertunnel's `packet.CommandBlockUpdate` and `BlockActorData` describe them):
 * - `CommandBlockUpdate` (78): is_block(u8), BlockPos, mode(varuint), needs_redstone(u8), conditional(u8),
 *   command, last output, name, filtered name, should_track_output(u8), tick_delay(i32 little-endian, fixed),
 *   execute_on_first_tick(u8).
 * - `BlockEntityData` (56): BlockPos, then network (little-endian) NBT.
 * BlockPos is x zigzag, y varuint, z zigzag.
 *
 * Neither reports an error when it is wrong, so what was written has to be read back and checked
 * (`parseBlockActorData`); "no error" does not mean it worked.
 */
import { Reader, Writer } from '../net/bytes.ts';
import { writeNbt, readNbt, type Nbt } from '../../nbt/nbt.ts';
import { readNetworkNbt, writeNetworkNbt } from './nbt-network.ts';

export const BlockEntityPacket = {
  /** 方块实体 NBT（S2C 下发 / C2S 覆盖） */
  BlockEntityData: 56,
  /** 命令方块内容更新 */
  CommandBlockUpdate: 78,
  /** 结构方块界面关闭时的配置更新（C2S，协议 898） */
  StructureBlockUpdate: 90,
} as const;

/** 服务端对单条客户端包的经验上限；超过会被静默丢弃或回 "packet too large"。 */
export const CLIENT_PACKET_BUDGET = 512;
/** 命令字段本身的字符上限（服务端报错原文 "Command exceeds maximum size of 512 characters"）。 */
export const MAX_COMMAND_CHARS = 512;

/** BlockPos 的两种写法：z 走 zigzag；y 在 898 上是**无符号**（负值按 int32 补码写）。 */
export type PosStyle = 'zigzag3' | 'y_u32';

export interface CommandBlockSpec {
  position: [number, number, number];
  command: string;
  /** 0 = impulse, 1 = repeat, 2 = chain */
  mode: 0 | 1 | 2;
  /** true = 需要红石；false = 保持开启 */
  needsRedstone: boolean;
  conditional: boolean;
  lastOutput?: string;
  name?: string;
  filteredName?: string;
  shouldTrackOutput?: boolean;
  tickDelay?: number;
  executeOnFirstTick?: boolean;
}

// 默认 y_u32：y 按无符号写（负 y 用 int32 补码）。zigzag3 只在 |y| < 64 时才和它一样 —— 我们自己
// 第一次测 y=-40 用的是 zigzag3，命令方块毫无反应（testforblock 判据 false），所以默认改成 y_u32。
const posStyleOf = (v?: string): PosStyle => (v === 'zigzag3' ? 'zigzag3' : 'y_u32');

/** `maxPacket` replaces the default size limit (CLIENT_PACKET_BUDGET); the importer sends oversize ones last and on their own. */
export function buildCommandBlockUpdate(spec: CommandBlockSpec, o: { posStyle?: PosStyle; includeFilteredName?: boolean; maxPacket?: number } = {}): Uint8Array {
  const posStyle = posStyleOf(o.posStyle);
  const includeFiltered = o.includeFilteredName !== false;
  const w = new Writer();
  w.varint(BlockEntityPacket.CommandBlockUpdate);
  w.u8(1); // is_block
  const [x, y, z] = spec.position;
  w.zigzag(x);
  if (posStyle === 'y_u32') w.varint(y >>> 0);
  else w.zigzag(y);
  w.zigzag(z);
  w.varint(spec.mode);
  w.u8(spec.needsRedstone ? 1 : 0);
  w.u8(spec.conditional ? 1 : 0);
  w.str(spec.command);
  w.str(spec.lastOutput ?? '');
  w.str(spec.name ?? '');
  if (includeFiltered) w.str(spec.filteredName ?? '');
  w.u8(spec.shouldTrackOutput === false ? 0 : 1);
  w.u32le((spec.tickDelay ?? 0) >>> 0); // i32 小端定长，不是 varint
  w.u8(spec.executeOnFirstTick ? 1 : 0);
  const packet = w.end();
  const budget = o.maxPacket ?? CLIENT_PACKET_BUDGET;
  if (packet.length > budget) {
    throw new RangeError(
      `CommandBlockUpdate 整包 ${packet.length}B 超过客户端包预算 ${budget}B（command ${spec.command.length} 字符）。` +
        '真服对这种包是静默丢弃。',
    );
  }
  if (o.maxPacket === undefined && spec.command.length > MAX_COMMAND_CHARS) {
    throw new RangeError(`command ${spec.command.length} 字符超过 ${MAX_COMMAND_CHARS} 上限`);
  }
  return packet;
}

export function parseCommandBlockUpdate(packet: Uint8Array, o: { posStyle?: PosStyle } = {}): CommandBlockSpec {
  const posStyle = posStyleOf(o.posStyle);
  const r = new Reader(packet);
  const id = r.varint();
  if (id !== BlockEntityPacket.CommandBlockUpdate) throw new Error(`不是 CommandBlockUpdate：${id}`);
  const isBlock = r.u8() !== 0;
  if (!isBlock) throw new Error('矿车命令方块分支未实现');
  const x = r.zigzag();
  const y = posStyle === 'y_u32' ? r.varint() | 0 : r.zigzag();
  const z = r.zigzag();
  const mode = r.varint() as 0 | 1 | 2;
  const needsRedstone = r.u8() !== 0;
  const conditional = r.u8() !== 0;
  const command = r.str();
  const lastOutput = r.str();
  const name = r.str();
  const filteredName = r.str();
  const shouldTrackOutput = r.u8() !== 0;
  const tickDelay = r.u32le();
  const executeOnFirstTick = r.u8() !== 0;
  return { position: [x, y, z], command, mode, needsRedstone, conditional, lastOutput, name, filteredName, shouldTrackOutput, tickDelay, executeOnFirstTick };
}

export interface BlockEntityPayload {
  position: [number, number, number];
  name: string;
  value: Nbt;
  /** NBT 部分的原始字节（写回时当基底用，避免重新编码丢掉服务端字段）。 */
  raw: Uint8Array;
}

/** `BlockEntityData(56)`：x/zigzag、y/**varuint**、z/zigzag，后面跟网络（小端）NBT。 */
export function buildBlockEntityData(position: [number, number, number], root: Nbt, name = ''): Uint8Array {
  const w = new Writer();
  w.varint(BlockEntityPacket.BlockEntityData);
  w.zigzag(position[0]);
  w.varint(position[1] >>> 0);
  w.zigzag(position[2]);
  // 发给服务端的 NBT 也必须是网络格式（varint 长度），否则服务端解析失败后静默丢弃。
  w.bytes(writeNetworkNbt(root, name));
  return w.end();
}

/**
 * 原样发一段网络 NBT：位置头是我们自己的，NBT 字节一个字都不改。
 * 用来做判别实验——如果连"服务端自己下发的包、只换等长文字"都被丢掉，说明问题在通道而不在编码。
 */
export function buildBlockEntityDataRaw(position: [number, number, number], nbtBytes: Uint8Array): Uint8Array {
  const w = new Writer();
  w.varint(BlockEntityPacket.BlockEntityData);
  w.zigzag(position[0]);
  w.varint(position[1] >>> 0);
  w.zigzag(position[2]);
  w.bytes(nbtBytes);
  return w.end();
}

/** 等长字节替换；返回替换次数。长度不等就直接报错，绝不做重编码。 */
export function replaceBytesEqualLength(buf: Uint8Array, from: Uint8Array, to: Uint8Array): { out: Uint8Array; count: number } {
  if (from.length !== to.length) throw new Error(`字节长度不等：${from.length} vs ${to.length}`);
  const out = buf.slice();
  let count = 0;
  for (let i = 0; i + from.length <= out.length; i += 1) {
    let hit = true;
    for (let j = 0; j < from.length; j += 1) {
      if (out[i + j] !== from[j]) { hit = false; break; }
    }
    if (hit) {
      out.set(to, i);
      count += 1;
      i += from.length - 1;
    }
  }
  return { out, count };
}

export function parseBlockActorData(packet: Uint8Array): BlockEntityPayload {
  const r = new Reader(packet);
  const id = r.varint();
  if (id !== BlockEntityPacket.BlockEntityData) throw new Error(`不是 BlockEntityData：${id}`);
  const x = r.zigzag();
  const y = r.varint() | 0;
  const z = r.zigzag();
  const rest = r.bytes(r.remaining);
  // 网络 NBT（字符串长度是 varint）。用 mcstructure 那套 u16 读法会在服务端下发的包上直接报错，
  // 也就永远拿不到编辑态里的 TextOwner。
  const parsed = readNetworkNbt(rest);
  if (parsed.length !== rest.length) throw new Error('方块实体 NBT 有多余数据');
  return { position: [x, y, z], name: parsed.name, value: parsed.value, raw: rest };
}

/** UpdateBlock(21)：服务端广播的方块更新，用来拿"真实 block runtime id"（ClickBlock 需要）。 */
export const UpdateBlockPacket = 21;
export const InventoryTransactionPacket = 30;

export function parseUpdateBlock(packet: Uint8Array): { position: [number, number, number]; runtimeId: number } | null {
  try {
    const r = new Reader(packet);
    if (r.varint() !== UpdateBlockPacket) return null;
    const x = r.zigzag();
    const y = r.varint() | 0;
    const z = r.zigzag();
    const runtimeId = r.varint();
    return { position: [x, y, z], runtimeId };
  } catch {
    return null;
  }
}

/**
 * clickBlock：InventoryTransaction(30) 里的 UseItem/ClickBlock。
 *
 * `BlockRuntimeID` 必须是被点方块的**真实**运行时 id（从 UpdateBlock 里读），
 * 传 0 或猜的值服务端都会直接无视这次点击。
 */
function clickUseItemData(
  pos: [number, number, number],
  runtimeId: number,
  botPos?: [number, number, number],
  blockFace = 1,
  heldItemId = 0,
  clickAt: [number, number, number] = [0.588, 0.872, 0.75],
  hotbarSlot = 0,
  heldCount = 1,
  heldBlockRt = 0,
  heldExtra?: Uint8Array,
): Uint8Array {
  const [x, y, z] = pos;
  const [px, py, pz] = botPos ?? [x + 0.5, y + 1.5, z + 0.5];
  const w = new Writer();
  w.varint(0); // ActionType = ClickBlock
  w.varint(1); // TriggerType = PlayerInput
  w.zigzag(x);
  w.varint(y >>> 0);
  w.zigzag(z);
  w.zigzag(blockFace);
  w.zigzag(hotbarSlot); // HotBarSlot
  if (heldItemId !== 0) {
    w.zigzag(heldItemId);
    w.u16le(heldCount);
    w.varint(0);
    w.u8(0);
    w.zigzag(heldBlockRt);
    const extra = heldExtra ?? new Writer().u16le(0).u32le(0).u32le(0).end();
    w.varint(extra.length);
    w.bytes(extra);
  } else {
    w.zigzag(0);
  }
  w.f32le(px);
  w.f32le(py);
  w.f32le(pz);
  w.f32le(clickAt[0]);
  w.f32le(clickAt[1]);
  w.f32le(clickAt[2]);
  w.varint(runtimeId);
  w.varint(1); // ClientPrediction = Success
  return w.end();
}

/** PlayerAuthInput.transaction（item_interact bit）用的 payload：legacy + actions + TransactionUseItem。 */
export function buildClickTransactionPayload(
  pos: [number, number, number],
  runtimeId: number,
  botPos?: [number, number, number],
  blockFace = 1,
  heldItemId = 0,
  clickAt: [number, number, number] = [0.588, 0.872, 0.75],
  hotbarSlot = 0,
  heldCount = 1,
  heldBlockRt = 0,
  heldExtra?: Uint8Array,
): Uint8Array {
  const w = new Writer();
  w.zigzag(0); // LegacyRequestID
  w.varint(0); // Actions 数量
  w.bytes(clickUseItemData(pos, runtimeId, botPos, blockFace, heldItemId, clickAt, hotbarSlot, heldCount, heldBlockRt, heldExtra));
  return w.end();
}

export function buildClickBlock(
  pos: [number, number, number],
  runtimeId: number,
  botPos?: [number, number, number],
  blockFace = 1,
  heldItemId = 0,
  clickAt: [number, number, number] = [0.588, 0.872, 0.75],
  hotbarSlot = 0,
  heldCount = 1,
  heldBlockRt = 0,
  heldExtra?: Uint8Array,
): Uint8Array {
  const w = new Writer();
  w.varint(InventoryTransactionPacket);
  w.zigzag(0); // LegacyRequestID
  w.varint(2); // TransactionDataType = UseItem
  w.varint(0); // Actions 数量
  w.bytes(clickUseItemData(pos, runtimeId, botPos, blockFace, heldItemId, clickAt, hotbarSlot, heldCount, heldBlockRt, heldExtra));
  return w.end();
}

/**
 * 点击告示牌用的 `InventoryTransaction`，字段取自真人抓包（另一份实现 `buildSignClickReplay`）：
 * - `HotBarSlot` 是 8，不是 0；
 * - `Position` 是玩家相对方块的实测偏移；
 * - `ClickedPosition` 是**方块内部**的落点 `(0.588, 0.872, 0.75)`——我们原来发 0,0,0（方块角上），
 *   服务端很可能因此判这次点击无效，于是"点击从未生效、告示牌一直没字"。
 */
export function buildSignClick(pos: [number, number, number], runtimeId: number, face = 0): Uint8Array {
  const [x, y, z] = pos;
  const w = new Writer();
  w.varint(InventoryTransactionPacket);
  w.zigzag(0);             // LegacyRequestID
  w.varint(2);             // UseItem
  w.varint(0);             // Actions
  w.varint(0);             // ActionType = ClickBlock
  w.varint(1);             // TriggerType = PlayerInput
  w.zigzag(x); w.varint(y >>> 0); w.zigzag(z);
  w.zigzag(face);
  w.zigzag(8);             // HotBarSlot = 8（抓包实测）
  w.zigzag(0);             // 手持空气：ItemInstance 只写 Stack.NetworkID = 0
  w.f32le(x + 0.66); w.f32le(y + 1.62); w.f32le(z + 3.42);
  w.f32le(0.588); w.f32le(0.872); w.f32le(0.75);   // ClickedPosition：方块内部
  w.varint(runtimeId);
  w.varint(1);             // ClientPrediction = Success
  return w.end();
}

/**
 * Full sign template for offline round trips. Keep numeric tags consistent with the sample.
 */
/**
 * 只有两个面、每面四个字段的写法（`TextIgnoreDeletion` 是完整模板里没有的那一个）。
 * 这是另一份能写成功的实现用的形状：root 上没有 `id`、没有 `IsWaxed`。
 */

/**
 * 与 `buildSignNbt` 内容相同，但**字段顺序**按官方客户端抓到的明文包排：
 * `BackText → FrontText → IsWaxed → LockedForEditingBy → id → isMovable → x → y → z`。
 *
 * NBT 语义上顺序无关，留着这个函数是为了做"逐字节等同"的对照实验。
 */
export function buildSignNbtClientOrder(
  pos: [number, number, number], front: string, back = '', lock: bigint = -1n, owner = '',
): Nbt {
  const side = (text: string): Nbt => ({
    t: 'compound',
    v: {
      FilteredText: { t: 'string', v: '' },
      HideGlowOutline: { t: 'byte', v: 0 },
      IgnoreLighting: { t: 'byte', v: 0 },
      PersistFormatting: { t: 'byte', v: 1 },
      SignTextColor: { t: 'int', v: -16777216 },
      Text: { t: 'string', v: text },
      TextOwner: { t: 'string', v: owner },
    },
  });
  return {
    t: 'compound',
    v: {
      BackText: side(back),
      FrontText: side(front),
      IsWaxed: { t: 'byte', v: 0 },
      LockedForEditingBy: { t: 'long', v: lock },
      id: { t: 'string', v: 'Sign' },
      isMovable: { t: 'byte', v: 1 },
      x: { t: 'int', v: pos[0] },
      y: { t: 'int', v: pos[1] },
      z: { t: 'int', v: pos[2] },
    },
  };
}

export function buildSignNbtMinimal(pos: [number, number, number], front: string, back = ''): Nbt {
  const side = (text: string): Nbt => ({
    t: 'compound',
    v: {
      IgnoreLighting: { t: 'byte', v: 0 },
      SignTextColor: { t: 'int', v: -16777216 },
      Text: { t: 'string', v: text },
      TextIgnoreDeletion: { t: 'byte', v: 1 },
    },
  });
  return { t: 'compound', v: { FrontText: side(front), BackText: side(back) } };
}

/**
 * @param lock `LockedForEditingBy`：实测客户端**发出去**时写的是自己的 runtime entity id
 *   （抓到的是 `ed ff ff ff 1f` = -4294967287），而服务端存下来之后才变成 -1。
 *   一直写 -1 等于告诉服务端"没人在编辑"，整包会被静默丢弃。
 */
export function buildSignNbt(pos: [number, number, number], front: string, back = '', lock: bigint = -1n): Nbt {
  const side = (text: string): Nbt => ({
    t: 'compound',
    v: {
      HideGlowOutline: { t: 'byte', v: 0 },
      IgnoreLighting: { t: 'byte', v: 0 },
      PersistFormatting: { t: 'byte', v: 1 },
      SignTextColor: { t: 'int', v: -16777216 },
      TextOwner: { t: 'string', v: '' },
      Text: { t: 'string', v: text },
      FilteredText: { t: 'string', v: '' },
    },
  });
  return {
    t: 'compound',
    v: {
      isMovable: { t: 'byte', v: 1 },
      x: { t: 'int', v: pos[0] },
      y: { t: 'int', v: pos[1] },
      z: { t: 'int', v: pos[2] },
      FrontText: side(front),
      LockedForEditingBy: { t: 'long', v: lock },
      id: { t: 'string', v: 'Sign' },
      BackText: side(back),
      IsWaxed: { t: 'byte', v: 0 },
    },
  };
}

/**
 * `MobEquipment(31)`：告诉服务端"我选中哪个槽、手上拿的是什么"。
 *
 * 我们从进服起**一次都没发过它**，服务端对"这个玩家手持什么"的认知始终是默认值，
 * 于是：其他玩家看到机器人手里一直有东西；`ClickBlock` 也可能被判成"用物品碰方块"
 * 而不是"打开方块编辑"，编辑会话就无效了。
 *
 * ```
 * EntityRuntimeID  varuint64
 * NewItem          ItemInstance（NetworkID = 0 表示空手）
 * InventorySlot    uint8
 * HotBarSlot       uint8
 * WindowID         uint8
 * ```
 */
export function buildMobEquipment(runtimeId: string, hotbarSlot = 0): Uint8Array {
  const w = new Writer();
  w.varint(31);
  w.varint64(BigInt(runtimeId));
  w.zigzag(0); // ItemInstance.NetworkID = 0 → 空手
  w.u8(hotbarSlot); // InventorySlot
  w.u8(hotbarSlot); // HotBarSlot
  w.u8(0); // WindowID
  return w.end();
}

export interface StructureBlockUpdateSettings {
  paletteName: string;
  ignoreEntities: boolean;
  ignoreBlocks: boolean;
  allowNonTickingChunks: boolean;
  size: [number, number, number];
  offset: [number, number, number];
  lastEditingPlayerUniqueID: bigint;
  rotation: number;
  mirror: number;
  animationMode: number;
  animationDuration: number;
  integrity: number;
  seed: number;
  pivot: [number, number, number];
}

export interface StructureBlockUpdateSpec {
  position: [number, number, number];
  structureName: string;
  /** Protocol 898 keeps the unfiltered name and the filtered display name as two strings. */
  filteredStructureName: string;
  dataField: string;
  includePlayers: boolean;
  showBoundingBox: boolean;
  structureBlockType: number;
  settings: StructureBlockUpdateSettings;
  redstoneSaveMode: number;
  shouldTrigger: boolean;
  waterlogged: boolean;
}

const writeUBlockPos = (w: Writer, pos: [number, number, number]): void => {
  w.zigzag(pos[0]);          // signed varint32 x
  w.varint(pos[1] >>> 0);    // unsigned varuint32 y
  w.zigzag(pos[2]);          // signed varint32 z
};

/**
 * `StructureBlockUpdate(90)` for protocol 898 (1.21.130). The official client sends it when the
 * structure block screen closes. In 898 the structure name is two strings (unfiltered, filtered);
 * the later redactable-string encoding is not used here.
 */
export function buildStructureBlockUpdate(spec: StructureBlockUpdateSpec): Uint8Array {
  const w = new Writer();
  w.varint(BlockEntityPacket.StructureBlockUpdate);
  writeUBlockPos(w, spec.position);
  w.str(spec.structureName);
  w.str(spec.filteredStructureName);
  w.str(spec.dataField);
  w.bool(spec.includePlayers);
  w.bool(spec.showBoundingBox);
  w.zigzag(spec.structureBlockType); // signed varint32 (gophertunnel Varint32)
  const s = spec.settings;
  w.str(s.paletteName);
  w.bool(s.ignoreEntities);
  w.bool(s.ignoreBlocks);
  w.bool(s.allowNonTickingChunks);
  writeUBlockPos(w, s.size);
  writeUBlockPos(w, s.offset);
  w.zigzag64(s.lastEditingPlayerUniqueID);
  w.u8(s.rotation & 0xff);
  w.u8(s.mirror & 0xff);
  w.u8(s.animationMode & 0xff);
  w.f32le(s.animationDuration);
  w.f32le(s.integrity);
  w.u32le(s.seed >>> 0);
  w.f32le(s.pivot[0]);
  w.f32le(s.pivot[1]);
  w.f32le(s.pivot[2]);
  w.zigzag(spec.redstoneSaveMode); // signed varint32
  w.bool(spec.shouldTrigger);
  w.bool(spec.waterlogged);
  return w.end();
}
