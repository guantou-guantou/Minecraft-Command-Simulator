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

export const BlockEntityPacket = {
  /** 方块实体 NBT（S2C 下发 / C2S 覆盖） */
  BlockEntityData: 56,
  /** 命令方块内容更新 */
  CommandBlockUpdate: 78,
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
}

/** `BlockEntityData(56)`：x/zigzag、y/**varuint**、z/zigzag，后面跟网络（小端）NBT。 */
export function buildBlockEntityData(position: [number, number, number], root: Nbt, name = ''): Uint8Array {
  const w = new Writer();
  w.varint(BlockEntityPacket.BlockEntityData);
  w.zigzag(position[0]);
  w.varint(position[1] >>> 0);
  w.zigzag(position[2]);
  w.bytes(writeNbt(root, name));
  return w.end();
}

export function parseBlockActorData(packet: Uint8Array): BlockEntityPayload {
  const r = new Reader(packet);
  const id = r.varint();
  if (id !== BlockEntityPacket.BlockEntityData) throw new Error(`不是 BlockEntityData：${id}`);
  const x = r.zigzag();
  const y = r.varint() | 0;
  const z = r.zigzag();
  const rest = r.bytes(r.remaining);
  const parsed = readNbt(rest);
  return { position: [x, y, z], name: parsed.name, value: parsed.value };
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
 * 真值：参考实现 `bedrock.py: build_click_block`（对照小果）——
 * BlockRuntimeID 必须是被点方块的真实值（从 UpdateBlock 抄），否则服务端直接无视。
 */
export function buildClickBlock(pos: [number, number, number], runtimeId: number, botPos?: [number, number, number], blockFace = 1): Uint8Array {
  const [x, y, z] = pos;
  const [px, py, pz] = botPos ?? [x + 0.5, y + 1.5, z + 0.5];
  const w = new Writer();
  w.varint(InventoryTransactionPacket);
  w.zigzag(0); // LegacyRequestID
  w.varint(2); // TransactionDataType = UseItem
  w.varint(0); // Actions 数量
  w.varint(0); // ActionType = ClickBlock
  w.varint(1); // TriggerType = PlayerInput
  w.zigzag(x);
  w.varint(y >>> 0);
  w.zigzag(z);
  w.zigzag(blockFace);
  w.zigzag(0); // HotBarSlot
  w.zigzag(0); // 手持空气：ItemInstance 只写 Stack.NetworkID = 0
  w.f32le(px);
  w.f32le(py);
  w.f32le(pz);
  w.f32le(0);
  w.f32le(0);
  w.f32le(0);
  w.varint(runtimeId);
  w.varint(1); // ClientPrediction = Success
  return w.end();
}

/**
 * 告示牌 NBT —— 结构来自 gdb 抓到 nc 的真实 pbsign 包（`/tmp/ncd/blobs/*2049*`）：
 *   isMovable:1, x/y/z:int, FrontText{...}, LockedForEditingBy:1, id:"Sign",
 *   BackText{...}, IsWaxed:0
 * FrontText/BackText 里是 HideGlowOutline/IgnoreLighting/PersistFormatting/SignTextColor(-1)/
 * TextOwner/Text/FilteredText —— 少一个字段服务端就静默忽略（我们之前只写了 4 个键，完全没反应）。
 */
export function buildSignNbt(pos: [number, number, number], front: string, back = ''): Nbt {
  const side = (text: string): Nbt => ({
    t: 'compound',
    v: {
      HideGlowOutline: { t: 'byte', v: 0 },
      IgnoreLighting: { t: 'byte', v: 0 },
      PersistFormatting: { t: 'byte', v: 1 },
      SignTextColor: { t: 'int', v: -1 },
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
      LockedForEditingBy: { t: 'byte', v: 1 },
      id: { t: 'string', v: 'Sign' },
      BackText: side(back),
      IsWaxed: { t: 'byte', v: 0 },
    },
  };
}
