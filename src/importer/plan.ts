/**
 * Structure -> Bedrock commands. This is the part that works on a rental server, where
 * structure templates are unavailable: the scene is rebuilt with `fill` and `setblock`.
 *
 * Ordinary container slots are restored after placement. Unsupported metadata
 * is reported per block. Command block settings are scheduled separately.
 */
import type { BdxCell, CellList } from '../bdx/bdx.ts';
import { summonType } from '../bdx/summon-type.ts';
import type { BlockData } from '../engine/types.ts';
import { fmtStates } from '../engine/world.ts';
import type { SavedEntity } from '../engine/structure.ts';
import type { BlockStates, Vec3 } from '../language/types.ts';
import { containerProblem, CONTAINER_SIZE, maxStack } from '../language/items.ts';
import { containerItems } from '../nbt/items.ts';
import { statesOf } from '../language/block-states.ts';
import { ENCHANT_DATA, conflictWith, enchantById } from '../engine/enchant-data.ts';
import { trimMaterialItem, trimTemplateItem } from './trim-data.ts';
import { containerExtraNbtFields, isConsoleNbtContainer, nestedContainerProblem } from './container-support.ts';
import { signModeOf, signSource, type SignMode, type SignTask } from './nbt/sign.ts';
import { int, type Nbt } from '../nbt/nbt.ts';
import type { ConsoleContainerTask, ConsoleItemSpec, NestedContainerSpec } from './console-task.ts';

export interface PlanOptions {
  /** Sign text mode; structure imports default to `write`. `verify` checks existing signs without placing blocks. */
  signMode?: SignMode;
  /** Where the structure's relative (0,0,0) goes in the world. */
  at: Vec3;
  /** Commands per batch; the wire limit comes from the E4 measurement. */
  batchSize?: number;
  /** Merge boxes of identical blocks into `fill` (one command per box). */
  fills?: boolean;
  /** Largest single `fill` volume; the game rejects larger ones. */
  fillLimit?: number;
  /** A fill that crosses a chunk border is rejected by the server, so boxes are cut at chunk edges. */
  fillChunk?: number | null;
  /** `box` fills the whole footprint with air first (the caller decides; default off). */
  clear?: 'off' | 'box';
  /** Turns command feedback off during the import; it is turned back on at the end. */
  quietFeedback?: boolean;
  /** Adds a ticking area around the target so remote chunks keep running. */
  tickingArea?: string | null;
  /** Summon the structure's entities. */
  entities?: boolean;
  /** Rebuild chests that contain display-named items with the console workbench. */
  nbtItems?: boolean;
}

export type PhaseKind = 'prepare' | 'place' | 'items' | 'restore';

export interface PlanPhase {
  kind: PhaseKind;
  batches: string[][];
  /**
   * 每批覆盖区域的大致中心（与 batches 同下标）。大建筑必须用：服务端只加载玩家附近的区块，
   * 机器人站在结构中心时，离它几十格以外的 fill 会被判无效（实测大文件整片被拒）。
   */
  batchCenters?: (Vec3 | null)[];
}

/**
 * 从一条 plan 自己生成的命令里取它覆盖的中心。
 * 方块放置和容器写入都需要按目标位置计算批次中心。
 */
export function commandCenter(command: string): Vec3 | null {
  const m = /^(?:fill|setblock|replaceitem block)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)(?:\s+(-?\d+)\s+(-?\d+)\s+(-?\d+))?/.exec(command);
  if (!m) return null;
  const n = (v: string | undefined) => (v === undefined ? null : Number(v));
  const x1 = n(m[1]);
  const y1 = n(m[2]);
  const z1 = n(m[3]);
  if (x1 === null || y1 === null || z1 === null) return null;
  const x2 = n(m[4]);
  const y2 = n(m[5]);
  const z2 = n(m[6]);
  if (x2 === null || y2 === null || z2 === null) return [x1, y1, z1];
  return [Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2), Math.round((z1 + z2) / 2)];
}

/** 一批命令的中心（取平均后取整）；一条都算不出来就返回 null。 */
const batchCenter = (batch: string[]): Vec3 | null => {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let n = 0;
  for (const command of batch) {
    const c = commandCenter(command);
    if (!c) continue;
    sx += c[0];
    sy += c[1];
    sz += c[2];
    n += 1;
  }
  return n ? [Math.round(sx / n), Math.round(sy / n), Math.round(sz / n)] : null;
};

export interface Degraded {
  pos: Vec3;
  block: string;
  reason: string;
}

export interface CommandBlockPlan {
  pos: Vec3;
  /** 78 号包要发的全部字段（mode 从方块 id 推、其余从 NBT 读）。 */
  spec: {
    command: string;
    mode: 0 | 1 | 2;
    needsRedstone: boolean;
    conditional: boolean;
    tickDelay: number;
    executeOnFirstTick: boolean;
    shouldTrackOutput: boolean;
    name: string;
  };
}

export interface ImportPlan {
  signMode: SignMode;
  signs: SignTask[];
  /** 整个结构（非空气方块）的包围盒；导入器临时工作台放到它上方。 */
  bounds?: { from: Vec3; to: Vec3 };
  /** 需要控制台工作台重建的容器（含 display.Name 物品）；默认关闭，由真实导入路径开启。 */
  consoleContainers: ConsoleContainerTask[];
  /** Structure blocks found in the BDX whose settings must be sent with StructureBlockUpdate(90). */
  structureBlocks?: StructureBlockTask[];
  phases: PlanPhase[];
  /** 需要额外发 CommandBlockUpdate(78) 的命令方块（命令通道写不了它们的内容）。 */
  commandBlocks: CommandBlockPlan[];
  stats: { blocks: number; fills: number; setblocks: number; commands: number; skippedAir: number; entities: number };
  degraded: Degraded[];
  warnings: string[];
}

export const DEFAULT_BATCH = 64;
export const DEFAULT_FILL_LIMIT = 32768;

/**
 * Defaults measured on a real rental server by ncbuilder (`cmd/a/load1.go`, `cmdspeed.go`):
 * tiles are cut along x/z (y is never cut; 16 now, one game chunk, NC_TILE changes it; 64 lost blocks), blocks go out at 18000/s, and the flood
 * detector counts COMMANDS, capping them at 2400/s - a `fill` of 10000 blocks is one command,
 * so a per-block budget alone does not protect the session.
 */
export const DEFAULT_TILE = (() => {
  const n = Number(process.env.NC_TILE);
  return Number.isInteger(n) && n >= 1 ? n : 16;
})();
export const DEFAULT_BLOCK_RATE = 18000;
export const DEFAULT_COMMAND_RATE = 2400;
/** A gap between tiles: without it the server cuts the connection periodically (measured 400 ms). */
export const DEFAULT_TILE_GAP_MS = 400;

interface Box {
  from: Vec3;
  to: Vec3;
  block: BlockData;
}

const fmtBlock = (b: BlockData) => `${b.id}${fmtStates(b.states)}`;

const containerFields = new Set(['id', 'x', 'y', 'z', 'Items', 'Findable', 'IsIgnoreShuffle', 'IsOpened', 'isMovable']);
const hasContent = (b: BlockData) => !!b.items || (b.entityNbt?.t === 'compound' &&
  Object.keys(b.entityNbt.v).some(k => k !== 'x' && k !== 'y' && k !== 'z'));

export interface StructureBlockTask {
  pos: Vec3;
  /** The BDX structure block actor NBT, with x/y/z moved to the destination position. */
  nbt: Nbt;
}

interface NbtItemSpec {
  customName?: string;
  enchantments?: Record<string, number>;
  trim?: { material: string; pattern: string };
  banner?: { patterns: { pattern: string; color: number }[]; type: number };
  skullOwner?: Nbt;
}

/** Bedrock banner item NBT: Patterns is a list of { Pattern, Color }. Accept the
 * newer lowercase spelling too; the block-entity writer always produces the older one. */
function readBannerPatternList(list: Nbt): { pattern: string; color: number }[] | null {
  if (list.t !== 'list' || list.v.length > 6) return null;
  const out: { pattern: string; color: number }[] = [];
  for (const entry of list.v) {
    if (entry.t !== 'compound') return null;
    const keys = Object.keys(entry.v);
    if (keys.some((k) => !['Pattern', 'Color', 'pattern', 'color'].includes(k))) return null;
    const pattern = entry.v.Pattern ?? entry.v.pattern;
    const color = numberOf(entry.v.Color ?? entry.v.color);
    if (pattern?.t !== 'string' || !/^[a-z0-9_]+$/.test(pattern.v) || color === null || color < 0 || color > 15) return null;
    out.push({ pattern: pattern.v, color });
  }
  return out;
}

const numberOf = (n: Nbt | undefined): number | null => {
  if (!n) return null;
  if (n.t === 'byte' || n.t === 'short' || n.t === 'int') return n.v;
  return null;
};

function validEnchantMap(map: Record<string, number>): boolean {
  const names: string[] = [];
  for (const [name, level] of Object.entries(map)) {
    const info = ENCHANT_DATA[name];
    if (!info || !Number.isInteger(level) || level < 1 || level > info.max) return false;
    if (conflictWith(name, names)) return false;
    names.push(name);
  }
  return true;
}

function normalizeComponents(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, number> = {};
  for (const [name, level] of Object.entries(value as Record<string, unknown>)) {
    if (typeof level !== 'number') return null;
    out[name] = level;
  }
  return validEnchantMap(out) ? out : null;
}

function readEnchantList(list: Nbt): Record<string, number> | null {
  if (list.t !== 'list') return null;
  const out: Record<string, number> = {};
  for (const entry of list.v) {
    if (entry.t !== 'compound') return null;
    const keys = Object.keys(entry.v);
    if (keys.some((k) => !['id', 'lvl', 'modEnchant'].includes(k))) return null;
    const id = numberOf(entry.v.id);
    const lvl = numberOf(entry.v.lvl);
    if (id === null || lvl === null) return null;
    const name = enchantById(id);
    if (!name || name in out) return null;
    out[name] = lvl;
  }
  return validEnchantMap(out) ? out : null;
}

function sameEnchantMap(a: Record<string, number>, b: Record<string, number>): boolean {
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  return ak.length === bk.length && ak.every((k) => a[k] === b[k]);
}

/**
 * Default block-item metadata generated by the server for a plain block item. It adds no
 * orientation/state beyond what `replaceitem <id>` produces, so keeping the item is lossless.
 * Only known defaults (bell standing/direction 0, state-less blocks such as conduit) pass.
 */
function defaultBlockItemRecord(itemId: string, block: Nbt): boolean {
  if (block.t !== 'compound') return false;
  const name = block.v.name;
  if (name?.t !== 'string' || !sameBlockId(name.v, itemId)) return false;
  const states = blockStatesFromNbt(block.v.states);
  if (!states) return false;
  const id = itemId.includes(':') ? itemId : `minecraft:${itemId}`;
  if (id === 'minecraft:bell') {
    return states.attachment === 'standing'
      && Number(states.direction) === 0
      && (states.toggle_bit === false || states.toggle_bit === 0);
  }
  return statesOf(id).length === 0 && Object.keys(states).length === 0;
}

/**
 * 只认可由服务端正常机制重建的物品 NBT：display.Name、tag.ench、tag.Trim，
 * 且可以任意组合。值为 0 的 RepairCost/Damage、默认方块物品 Block 记录以及
 * 值为 0 的旗帜 Type 属于服务端元数据，可以安全忽略。其它 tag、组件或额外
 * 字段一律返回 null 由调用方降级，避免把不认识的物品静默变成普通物品。
 */
function nbtItemSpecOf(item: { id: string; data: number; count: number; rawNbt?: Nbt; components: Record<string, unknown> }): NbtItemSpec | null {
  const componentKeys = Object.keys(item.components);
  if (componentKeys.some((k) => k !== 'minecraft:enchantments')) return null;
  let componentEnchantments: Record<string, number> | undefined;
  if ('minecraft:enchantments' in item.components) {
    const normalized = normalizeComponents(item.components['minecraft:enchantments']);
    if (!normalized) return null;
    componentEnchantments = normalized;
  }
  let customName: string | undefined;
  let rawEnchantments: Record<string, number> | undefined;
  let trim: { material: string; pattern: string } | undefined;
  let bannerPatterns: { pattern: string; color: number }[] | undefined;
  let bannerType: number | undefined;
  let skullOwner: Nbt | undefined;
  const isBanner = /^(?:minecraft:)?banner$/.test(item.id);
  const isPlayerHead = /^(?:minecraft:)?player_head$/.test(item.id)
    || (/^(?:minecraft:)?skull$/.test(item.id) && item.data === 3);
  if (item.rawNbt) {
    if (item.rawNbt.t !== 'compound') return null;
    const raw = item.rawNbt.v;
    const allowedRaw = new Set(['Slot', 'Name', 'Count', 'Damage', 'WasPickedUp', 'tag']);
    if (raw.Block && !defaultBlockItemRecord(item.id, raw.Block)) return null;
    if (Object.keys(raw).some((k) => !allowedRaw.has(k) && k !== 'Block')) return null;
    const picked = raw.WasPickedUp;
    if (picked && (picked.t !== 'byte' || picked.v !== 0)) return null;
    const tag = raw.tag;
    if (tag) {
      if (tag.t !== 'compound') return null;
      for (const [key, value] of Object.entries(tag.v)) {
        if (key === 'display') {
          if (value.t !== 'compound' || Object.keys(value.v).some((k) => k !== 'Name')) return null;
          const name = value.v.Name;
          if (!name || name.t !== 'string' || !name.v) return null;
          customName = name.v;
        } else if (key === 'ench') {
          const parsed = readEnchantList(value);
          if (!parsed) return null;
          rawEnchantments = parsed;
        } else if (key === 'Trim') {
          if (value.t !== 'compound' || Object.keys(value.v).some((k) => k !== 'Material' && k !== 'Pattern')) return null;
          const material = value.v.Material;
          const pattern = value.v.Pattern;
          if (!material || material.t !== 'string' || !pattern || pattern.t !== 'string') return null;
          if (!trimMaterialItem(material.v) || !trimTemplateItem(pattern.v)) return null;
          trim = { material: material.v, pattern: pattern.v };
        } else if (key === 'RepairCost' || key === 'Damage') {
          // The server writes these bookkeeping fields into ordinary item NBT. Zero values add
          // no user-visible data, so tolerate them; a non-zero value is still refused rather
          // than silently changing an anvil cost or a damaged stack.
          if (numberOf(value) !== 0) return null;
        } else if (key === 'Type') {
          const type = numberOf(value);
          if (!isBanner || (type !== 0 && type !== 1)) return null;
          bannerType = type;
        } else if (key === 'Patterns') {
          if (!isBanner) return null;
          const patterns = readBannerPatternList(value);
          if (!patterns) return null;
          bannerPatterns = patterns;
        } else if (key === 'SkullOwner') {
          if (!isPlayerHead) return null;
          if (value.t === 'string') {
            if (!value.v) return null;
            skullOwner = value;
          } else if (value.t === 'compound') {
            skullOwner = value;
          } else return null;
        } else return null;
      }
    }
  }
  if (rawEnchantments && componentEnchantments && !sameEnchantMap(rawEnchantments, componentEnchantments)) return null;
  const enchantments = rawEnchantments ?? componentEnchantments;
  const banner = isBanner && (bannerPatterns !== undefined || (bannerType !== undefined && bannerType !== 0))
    ? { patterns: bannerPatterns ?? [], type: bannerType ?? 0 }
    : undefined;
  if (banner && (item.data < 0 || item.data > 15)) return null;
  if ((banner || skullOwner) && trim) return null;
  // Parked after the 2026-12-24 live test: a placed banner/head accepted the +DATA pick but the
  // picked item contained no Patterns/SkullOwner (only Base/Type or the default skull fields), so
  // this path would silently lose NBT. Keep these items degraded until the block-actor write and
  // readback are proven; NC_NATIVE_NBT_PROBE is a debugging opt-in only.
  const nativeNbtProbe = typeof process !== 'undefined' && process.env?.NC_NATIVE_NBT_PROBE === '1';
  if ((banner || skullOwner) && !nativeNbtProbe) return null;
  if (!customName && !trim && !(enchantments && Object.keys(enchantments).length) && !banner && !skullOwner) return null;
  return {
    ...(customName !== undefined ? { customName } : {}),
    ...(enchantments && Object.keys(enchantments).length ? { enchantments } : {}),
    ...(trim ? { trim } : {}),
    ...(banner ? { banner } : {}),
    ...(skullOwner ? { skullOwner } : {}),
  };
}

/** The creative +DATA pick adds this lore marker to copied items; it is not user data. */
function markerOnlyDisplay(display: Nbt | undefined): boolean {
  if (!display) return true;
  if (display.t !== 'compound') return false;
  const keys = Object.keys(display.v);
  if (!keys.length) return true;
  if (keys.some((k) => k !== 'Lore')) return false;
  const lore = display.v.Lore;
  return lore?.t === 'list' && lore.v.length === 1 && lore.v[0].t === 'string' && lore.v[0].v === '(+DATA)';
}

function invalidItemShape(item: { id: string; count: number; data: number }): string | null {
  if (!/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(item.id) || /^(?:minecraft:)?air$/.test(item.id)
    || !Number.isInteger(item.count) || item.count < 1 || item.count > maxStack(item.id)
    || !Number.isInteger(item.data) || item.data < 0 || item.data > 65535) return 'invalid item';
  return null;
}

/** Bedrock block item `Block.states` uses string/byte/number NBT; commands want the same JS values. */
function blockStatesFromNbt(n: Nbt | undefined): BlockStates | null {
  if (!n) return {};
  if (n.t !== 'compound') return null;
  const out: BlockStates = {};
  for (const [key, value] of Object.entries(n.v)) {
    if (value.t === 'string') out[key] = value.v;
    else if (value.t === 'byte') out[key] = value.v !== 0;
    else if (value.t === 'short' || value.t === 'int' || value.t === 'float' || value.t === 'double') out[key] = value.v;
    else return null;
  }
  return out;
}

function sameBlockId(a: string, b: string): boolean {
  const norm = (v: string) => v.includes(':') ? v : `minecraft:${v}`;
  return norm(a) === norm(b);
}

/**
 * Recognize a container block item carrying block-entity NBT (the Bedrock +DATA layout:
 * `tag.Items` plus primitive block-entity fields). The result is recursive, so a shulker box
 * inside a chest can itself contain another shulker box. Anything outside the known container
 * field set is rejected rather than silently dropped.
 *
 * Return null when this is not a nested-container item at all (so normal item NBT handling can
 * try display.Name/ench/Trim). Return {problem} when it *is* one but cannot be rebuilt faithfully.
 */
function nestedContainerSpecOf(
  item: { id: string; count: number; data: number; rawNbt?: Nbt; components: Record<string, unknown> },
  depth: number,
): { nested?: NestedContainerSpec; problem?: string } | null {
  if (!isConsoleNbtContainer(item.id)) return null;
  if (!item.rawNbt || item.rawNbt.t !== 'compound') return null;
  const raw = item.rawNbt.v;
  const tag = raw.tag;
  if (tag?.t !== 'compound') return null;
  let be = tag;
  if (tag.v.Items?.t !== 'list') {
    const wrapped = tag.v.BlockEntityTag ?? tag.v.block_entity_data;
    if (wrapped?.t !== 'compound' || wrapped.v.Items?.t !== 'list') return null;
    be = wrapped;
  }
  if (depth > 8) return { problem: 'nested containers exceed depth 8' };
  const problems: string[] = [];
  if (Object.keys(item.components).length) problems.push('nested container item has components');
  if (Object.keys(raw).some((k) => !['Slot', 'Name', 'Count', 'Damage', 'WasPickedUp', 'tag', 'Block'].includes(k))) {
    problems.push('nested container item has extra NBT fields');
  }
  if (item.count !== 1 || item.data !== 0) problems.push('nested container item must have count 1 and data 0');
  let blockStates: BlockStates = {};
  const block = raw.Block;
  if (block) {
    if (block.t !== 'compound') {
      problems.push('nested container has invalid Block record');
    } else {
      const blockName = block.v.name;
      if (blockName?.t !== 'string' || !sameBlockId(blockName.v, item.id)) problems.push('nested container Block name mismatch');
      const parsedStates = blockStatesFromNbt(block.v.states);
      if (!parsedStates) problems.push('nested container has unsupported Block states');
      else blockStates = parsedStates;
    }
  }
  const entries = be.v.Items;
  if (entries?.t !== 'list') {
    problems.push('nested container lacks Items');
  } else {
    const extra = containerExtraNbtFields(item.id);
    for (const key of Object.keys(be.v)) {
      if (key === 'Items') continue;
      if (key === 'display') {
        if (!markerOnlyDisplay(be.v.display)) problems.push('nested container has display data');
        continue;
      }
      if (containerFields.has(key) || extra.has(key)) continue;
      problems.push(`nested container has unsupported NBT field ${key}`);
    }
    const inventory = containerItems(entries);
    if (entries.v.length > Object.keys(inventory).length) problems.push('nested container has unmapped entries');
    const items: ConsoleItemSpec[] = [];
    for (const [key, inner] of Object.entries(inventory)) {
      const match = /^slot\.container:(\d+)$/.exec(key);
      const slot = match ? Number(match[1]) : -1;
      const shape = invalidItemShape(inner);
      if (containerProblem(item.id, slot) || shape) {
        problems.push(`invalid nested item or slot ${slot}`);
        continue;
      }
      if (inner.rawNbt || Object.keys(inner.components).length) {
        const nested = nestedContainerSpecOf(inner, depth + 1);
        if (nested) {
          const nestProblem = nestedContainerProblem(item.id, inner.id);
          if (nested.problem || !nested.nested) {
            problems.push(`unsupported nested item NBT in slot ${slot}${nested.problem ? ': ' + nested.problem : ''}`);
          } else if (nestProblem) {
            problems.push(`unsupported nested item in slot ${slot}: ${nestProblem}`);
          } else if (inner.count !== 1 || inner.data !== 0) {
            problems.push(`nested stack in slot ${slot} must have count 1 and data 0`);
          } else {
            items.push({ slot, id: inner.id, count: inner.count, data: inner.data, nested: nested.nested });
          }
          continue;
        }
        const spec = nbtItemSpecOf(inner);
        if (!spec) {
          problems.push(`unsupported item NBT in slot ${slot}`);
        } else if ((spec.enchantments || spec.trim || spec.banner || spec.skullOwner) && inner.count !== 1) {
          problems.push(`enchanted/trimmed stack in slot ${slot} must have count 1`);
        } else {
          items.push({ slot, id: inner.id, count: inner.count, data: inner.data, ...spec });
        }
      } else {
        items.push({ slot, id: inner.id, count: inner.count, data: inner.data });
      }
    }
    if (problems.length) return { problem: problems.join(', ') };
    return { nested: { block: { id: item.id, states: blockStates }, items } };
  }
  return { problem: problems.join(', ') || 'invalid nested container' };
}

/** Never synthesize an untagged copy of an item with unsupported data. */
function planContents(
  { pos, block }: BdxCell,
  writes: string[],
  degraded: Degraded[],
  containers: ConsoleContainerTask[],
  allowConsole: boolean,
) {
  const raw = block.entityNbt?.t === 'compound' ? block.entityNbt.v : undefined;
  const entries = raw?.Items;
  const inventory = block.items ?? (entries?.t === 'list' ? containerItems(entries) : undefined);
  const problems: string[] = [];
  if (!CONTAINER_SIZE[block.id] || !inventory) {
    problems.push('unsupported block NBT');
  } else {
    let containerOk = true;
    const extraContainerFields = containerExtraNbtFields(block.id);
    if (raw && Object.keys(raw).some(k => !containerFields.has(k) && !extraContainerFields.has(k))) {
      problems.push('additional block NBT');
      containerOk = false;
    }
    if (entries && (entries.t !== 'list' || entries.v.length > Object.keys(inventory).length)) {
      problems.push('unmapped container entries');
      containerOk = false;
    }
    type ValidItem = { slot: number; item: (typeof inventory)[string] } & NbtItemSpec & { nested?: NestedContainerSpec };
    const valid: ValidItem[] = [];
    for (const [key, item] of Object.entries(inventory)) {
      const match = /^slot\.container:(\d+)$/.exec(key);
      const slot = match ? Number(match[1]) : -1;
      if (containerProblem(block.id, slot) || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(item.id)
        || /^(?:minecraft:)?air$/.test(item.id) || !Number.isInteger(item.count) || item.count < 1
        || item.count > maxStack(item.id) || !Number.isInteger(item.data) || item.data < 0 || item.data > 65535) {
        problems.push(`invalid item or slot ${slot}`);
      } else if (item.rawNbt || Object.keys(item.components).length) {
        if (allowConsole && containerOk && isConsoleNbtContainer(block.id)) {
          const nested = nestedContainerSpecOf(item, 0);
          if (nested) {
            const nestProblem = nestedContainerProblem(block.id, item.id);
            if (nested.problem || !nested.nested) {
              problems.push(`unsupported item NBT in slot ${slot}${nested.problem ? ': ' + nested.problem : ''}`);
            } else if (nestProblem) {
              problems.push(`unsupported nested item in slot ${slot}: ${nestProblem}`);
            } else if (item.count !== 1 || item.data !== 0) {
              problems.push(`nested container stack in slot ${slot} must have count 1 and data 0`);
            } else {
              valid.push({ slot, item, nested: nested.nested });
            }
          } else {
            const spec = nbtItemSpecOf(item);
            if (!spec) problems.push(`unsupported item NBT in slot ${slot}`);
            else if ((spec.enchantments || spec.trim || spec.banner || spec.skullOwner) && item.count !== 1) problems.push(`NBT item stack in slot ${slot} must have count 1`);
            else valid.push({ slot, item, ...spec });
          }
        } else problems.push(`unsupported item NBT in slot ${slot}`);
      } else {
        valid.push({ slot, item });
      }
    }
    const needsConsole = valid.some((v) => v.customName !== undefined || v.enchantments !== undefined || v.trim !== undefined || v.nested !== undefined || v.banner !== undefined || v.skullOwner !== undefined);
    if (allowConsole && containerOk && isConsoleNbtContainer(block.id) && needsConsole) {
      const items: ConsoleItemSpec[] = valid.map((v) => ({
        slot: v.slot,
        id: v.item.id,
        count: v.item.count,
        data: v.item.data,
        ...(v.customName !== undefined ? { customName: v.customName } : {}),
        ...(v.enchantments !== undefined ? { enchantments: v.enchantments } : {}),
        ...(v.trim !== undefined ? { trim: v.trim } : {}),
        ...(v.banner !== undefined ? { banner: v.banner } : {}),
        ...(v.skullOwner !== undefined ? { skullOwner: v.skullOwner } : {}),
        ...(v.nested !== undefined ? { nested: v.nested } : {}),
      }));
      containers.push({ pos, block: { id: block.id, states: block.states }, items });
    } else {
      for (const v of valid) {
        writes.push(`replaceitem block ${pos.join(' ')} slot.container ${v.slot} ${v.item.id} ${v.item.count} ${v.item.data}`);
      }
    }
  }
  if (problems.length) degraded.push({ pos, block: block.id, reason: problems.join(', ') });
}

/**
 * 命令方块：方块本身用 setblock 放（带朝向/条件），**内容**只能用 78 号包写。
 * 之前所有带 NBT 的方块都被降级成"放了但内容为空"——命令方块因此永远是空的。
 */
const COMMAND_BLOCK_IDS: Record<string, 0 | 1 | 2> = {
  'minecraft:command_block': 0,
  'minecraft:repeating_command_block': 1,
  'minecraft:chain_command_block': 2,
};

const nbtValue = (root: Record<string, Nbt>, key: string): Nbt | undefined => root[key];

function commandBlockOf(c: BdxCell): CommandBlockPlan | null {
  const mode = COMMAND_BLOCK_IDS[c.block.id];
  if (mode === undefined) return null;
  // BDX 把命令方块的内容存在**独立字段** `cb` 里（不是 entityNbt）：
  // {mode:'imp'|'rep'|'cha', command, name, delay, firstTick, track, conditional, power}
  const cb = (c.block as unknown as { cb?: Record<string, unknown> }).cb;
  const state = c.block.states.conditional_bit;
  const nbtFields = c.block.entityNbt?.t === 'compound' ? c.block.entityNbt.v : undefined;
  const flag = nbtFields?.conditionalMode ?? nbtFields?.Conditional;
  const conditional = typeof state === 'boolean' ? state : typeof state === 'number' ? state !== 0 :
    flag?.t === 'byte' ? flag.v !== 0 : undefined;
  if (cb) {
    // `bdxToCells` 会先把 cb.mode 摘出来编码进方块 id（command_block / repeating_ / chain_），
    // 所以 mode 以 id 为准；只有 entityNbt 那条路才需要看 cb.mode。
    const rawMode = cb.mode === undefined ? null : String(cb.mode);
    const outMode = (rawMode === null ? mode : rawMode === 'cha' ? 2 : rawMode === 'rep' ? 1 : 0) as 0 | 1 | 2;
    return {
      pos: c.pos,
      spec: {
        command: String(cb.command ?? ''),
        mode: outMode,
        needsRedstone: cb.power !== 'always_on',
        conditional: conditional ?? (cb.conditional === true),
        tickDelay: Number(cb.delay ?? 0),
        // 实测（§33 A 组）：always_on + firstTick=false 同样会执行，所以这里**照抄 BDX 的值**，
        // 不做"补偿"——改字段反而可能偏离原建筑的行为。
        executeOnFirstTick: cb.firstTick === true,
        shouldTrackOutput: cb.track !== false,
        name: String(cb.name ?? ''),
      },
    };
  }
  const nbt = c.block.entityNbt;
  if (!nbt || nbt.t !== 'compound') return null;
  const root = nbt.v as Record<string, Nbt>;
  const str = (k: string): string => {
    const v = nbtValue(root, k);
    return v && v.t === 'string' ? v.v : '';
  };
  const num = (k: string): number => {
    const v = nbtValue(root, k);
    if (!v) return 0;
    if (v.t === 'int' || v.t === 'short' || v.t === 'byte') return Number(v.v);
    if (v.t === 'long') return Number(v.v);
    if (v.t === 'float' || v.t === 'double') return Number(v.v);
    return 0;
  };
  const bool = (k: string, dflt: boolean): boolean => {
    const v = nbtValue(root, k);
    if (!v) return dflt;
    if (v.t === 'byte') return Number(v.v) !== 0;
    return dflt;
  };
  return {
    pos: c.pos,
    spec: {
      command: str('Command'),
      mode,
      // NBT 里 `auto=1` 表示"保持开启"（不需要红石）
      needsRedstone: !bool('auto', false),
      conditional: conditional ?? false,
      tickDelay: num('TickDelay'),
      executeOnFirstTick: bool('ExecuteOnFirstTick', false),
      shouldTrackOutput: bool('TrackOutput', true),
      name: str('CustomName'),
    },
  };
}

const isEmpty = (b: BlockData) => b.id === 'minecraft:air' || b.id === 'minecraft:structure_void';

/** `command` and `content` blocks need more than a placement; the others are merged into boxes. */
function routeOf(b: BlockData): 'command' | 'content' | 'plain' {
  if (COMMAND_BLOCK_IDS[b.id] !== undefined && ((b as unknown as { cb?: unknown }).cb || b.entityNbt?.t === 'compound')) return 'command';
  if (b.id === 'minecraft:structure_block' && b.entityNbt?.t === 'compound') return 'plain';
  return hasContent(b) ? 'content' : 'plain';
}

export function planImport(cells: CellList, entities: SavedEntity[], o: PlanOptions): ImportPlan {
  const at = o.at;
  const [ax, ay, az] = at;
  const batchSize = Math.max(1, o.batchSize ?? DEFAULT_BATCH);
  const phaseOf = (kind: PhaseKind, commands: string[]): PlanPhase => {
    const batches = chunk(commands, batchSize);
    return { kind, batches, batchCenters: batches.map(batchCenter) };
  };
  const fillLimit = o.fillLimit ?? DEFAULT_FILL_LIMIT;
  const degraded: Degraded[] = [];
  const warnings: string[] = [];
  const commandBlocks: CommandBlockPlan[] = [];
  const consoleContainers: ConsoleContainerTask[] = [];
  const structureBlocks: StructureBlockTask[] = [];
  const stats = { blocks: 0, fills: 0, setblocks: 0, commands: 0, skippedAir: 0, entities: 0 };

  /** The cells at their place in the world, without the empty ones. Made again on every walk: a large file has millions, and they do not all fit in memory. */
  const solid: Iterable<BdxCell> = {
    *[Symbol.iterator]() {
      for (const c of cells) if (!isEmpty(c.block)) yield { pos: [c.pos[0] + ax, c.pos[1] + ay, c.pos[2] + az], block: c.block };
    },
  };
  for (const c of cells) {
    if (isEmpty(c.block)) stats.skippedAir++;
    else stats.blocks++;
  }
  const bounds = stats.blocks ? extentOf(solid) : undefined;

  const signMode = signModeOf(o.signMode);
  const signs: SignTask[] = [];
  const scheduleSign = (cell: BdxCell) => {
    const source = signSource(cell);
    if (!source) return false;
    if (source.task) {
      if (!cell.pos.every(v => Number.isInteger(v) && (v | 0) === v)) throw new Error('告示牌目标坐标必须是 32 位整数');
      signs.push(source.task);
    }
    if (source.problem && !(signMode === 'verify' && source.task)) degraded.push({ pos: cell.pos, block: cell.block.id, reason: source.problem });
    return true;
  };
  // Verification is a separate visit. Never clear, set blocks, summon entities or restore slots here.
  if (signMode === 'verify') {
    for (const cell of solid) scheduleSign(cell);
    if (!signs.length) throw new Error('文件中没有可核对文字的普通告示牌');
    return { signMode, signs, bounds, consoleContainers: [], structureBlocks: [], phases: [], commandBlocks, stats, degraded, warnings };
  }

  const prepare: string[] = [];
  if (o.clear === 'box' && bounds) {
    prepare.push(`fill ${bounds.from.join(' ')} ${bounds.to.join(' ')} air`);
  }
  if (o.quietFeedback) prepare.push('gamerule sendcommandfeedback false');
  if (o.tickingArea) prepare.push(`tickingarea add circle ${ax} ${ay} ${az} 4 ${o.tickingArea}`);

  const place: string[] = [];
  // 命令方块要单独处理：它们不带 entityNbt（内容在 BDX 的 cb 字段里），既不能并进 fill，
  // 也不能走"带 NBT 就降级"那条路。
  const items: string[] = [];
  let plainCount = 0;
  const withNbt: BdxCell[] = [];
  for (const c of solid) {
    const route = routeOf(c.block);
    if (route === 'command') {
      commandBlocks.push(commandBlockOf(c)!);
      place.push(setblock(c.pos, c.block));
      stats.setblocks++;
    } else if (c.block.id === 'minecraft:structure_block' && c.block.entityNbt?.t === 'compound') {
      const src = c.block.entityNbt;
      const stateMode = String(c.block.states.structure_block_type ?? '');
      const mode = stateMode === 'load' ? 2 : stateMode === 'corner' ? 3 : stateMode === 'data' ? 0
        : stateMode === 'export' ? 5 : 1;
      structureBlocks.push({
        pos: c.pos,
        nbt: {
          t: 'compound',
          v: {
            ...src.v,
            x: int(c.pos[0]), y: int(c.pos[1]), z: int(c.pos[2]),
            ...(src.v.data ? {} : { data: int(mode) }),
          },
        },
      });
      plainCount++;
    } else if (route === 'content') withNbt.push(c);
    else plainCount++;
  }
  const plain: CellList = {
    length: plainCount,
    *[Symbol.iterator]() {
      for (const c of solid) if (routeOf(c.block) === 'plain') yield c;
    },
  };
  const boxes = o.fills === false ? [] : mergeBoxes(plain, fillLimit, o.fillChunk === undefined ? DEFAULT_TILE : o.fillChunk);
  for (const b of boxes) {
    if (b.from.every((v, i) => v === b.to[i])) {
      // A one-block box is a setblock; a fill for it just costs bytes.
      place.push(setblock(b.from, b.block));
      stats.setblocks++;
      continue;
    }
    place.push(`fill ${b.from.join(' ')} ${b.to.join(' ')} ${fmtBlock(b.block)}`);
    stats.fills++;
  }
  // The boxes hold every plain block; without merging each one is placed on its own.
  if (!boxes.length) for (const c of plain) {
    place.push(setblock(c.pos, c.block));
    stats.setblocks++;
  }
  for (const c of withNbt) {
    place.push(setblock(c.pos, c.block));
    stats.setblocks++;
    if (signMode === 'write' && scheduleSign(c)) continue;
    planContents(c, items, degraded, consoleContainers, Boolean(o.nbtItems));
  }
  if (o.entities !== false && entities.length) {
    for (const e of entities) {
      const pos: Vec3 = [e.pos[0] + ax, e.pos[1] + ay, e.pos[2] + az];
      place.push(`summon ${summonType(e.type)} ${fmtNum(pos[0])} ${fmtNum(pos[1])} ${fmtNum(pos[2])} ${fmtNum(e.rot[0])}`);
      stats.entities++;
    }
  }

  if (consoleContainers.length) warnings.push(`${consoleContainers.length} 个容器里的嵌套/命名/附魔/纹饰/旗帜图案/头颅 NBT 物品将用控制台工作台导入`);

  const restore: string[] = [];
  if (o.quietFeedback) restore.push('gamerule sendcommandfeedback true');

  stats.commands = prepare.length + place.length + items.length + restore.length;
  if (!boxes.length && plain.length) warnings.push('fill merging is off: every block is a separate setblock');
  return {
    signMode, signs, bounds, consoleContainers, structureBlocks, commandBlocks,
    phases: [phaseOf('prepare', prepare), phaseOf('place', place), phaseOf('items', items), phaseOf('restore', restore)].filter(
      (p) => p.batches.length > 0,
    ),
    stats,
    degraded,
    warnings,
  };
}

const setblock = (pos: Vec3, block: BlockData) => `setblock ${pos.join(' ')} ${fmtBlock(block)}`;

const extentOf = (cells: Iterable<BdxCell>) => {
  const from: Vec3 = [Infinity, Infinity, Infinity];
  const to: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const c of cells)
    for (let i = 0; i < 3; i++) {
      from[i] = Math.min(from[i], c.pos[i]);
      to[i] = Math.max(to[i], c.pos[i]);
    }
  return { from, to };
};

const GRID = 16;
/** From this many blocks on a chunk is one array of 16 KB; before that it is a small map, so that scattered blocks stay cheap. */
const DENSE_FROM = 64;

/** Which kind of block (from 1 on; 0 is free) stands in each cell of a box, in chunks of 16 so that far apart parts cost nothing. */
class KindGrid {
  private chunks = new Map<number | string, Uint32Array | Map<number, number>>();
  private last: number | string = -1;
  private data: Uint32Array | Map<number, number> | undefined;
  private from: Vec3;
  private to: Vec3;
  private nx: number;
  private nz: number;
  /** Whether every chunk has an exact number of its own. In a box too large for that, chunks go by text. */
  private numbered: boolean;
  constructor(bounds: { from: Vec3; to: Vec3 }) {
    this.from = bounds.from;
    this.to = bounds.to;
    const [nx, ny, nz] = bounds.from.map((v, i) => Math.floor((bounds.to[i] - v) / GRID) + 1);
    this.nx = nx;
    this.nz = nz;
    this.numbered = Number.isSafeInteger(nx * ny * nz);
  }
  /** Finds the chunk of a cell (relative to the lowest corner) and returns the index in it. */
  private seek(x: number, y: number, z: number): number {
    const cx = Math.floor(x / GRID), cy = Math.floor(y / GRID), cz = Math.floor(z / GRID);
    const at = this.numbered ? (cy * this.nz + cz) * this.nx + cx : `${cx},${cy},${cz}`;
    if (at !== this.last) {
      this.last = at;
      this.data = this.chunks.get(at);
    }
    return ((y % GRID) * GRID + (z % GRID)) * GRID + (x % GRID);
  }
  get(x: number, y: number, z: number): number {
    if (x < this.from[0] || y < this.from[1] || z < this.from[2] || x > this.to[0] || y > this.to[1] || z > this.to[2]) return 0;
    const i = this.seek(x - this.from[0], y - this.from[1], z - this.from[2]);
    if (!this.data) return 0;
    return this.data instanceof Uint32Array ? this.data[i] : this.data.get(i) ?? 0;
  }
  set(x: number, y: number, z: number, kind: number): void {
    const i = this.seek(x - this.from[0], y - this.from[1], z - this.from[2]);
    if (!this.data) this.chunks.set(this.last, (this.data = new Map()));
    if (this.data instanceof Uint32Array) {
      this.data[i] = kind;
      return;
    }
    this.data.set(i, kind);
    if (this.data.size < DENSE_FROM) return;
    const dense = new Uint32Array(GRID ** 3);
    for (const [at, k] of this.data) dense[at] = k;
    this.chunks.set(this.last, (this.data = dense));
  }
}

/**
 * Greedy box merging: runs along x, then grows along z while the x span stays filled,
 * then along y. Deterministic order, which the plan tests rely on.
 */
function mergeBoxes(cells: CellList, fillLimit: number, fillChunk: number | null): Box[] {
  if (!cells.length) return [];
  // The grid below counts in whole blocks. A place with decimals (from `--at 0.1 64 0`), or one past exact numbers, is not merged.
  for (const c of cells) if (!c.pos.every(Number.isSafeInteger)) return [];
  const bounds = extentOf(cells);
  const kinds = new Map<string, number>();
  /** The kinds of the block objects seen so far. Cells of a .mcstructure share them; a BDX has one per cell, so the list is kept short. */
  const kindOf = new Map<BlockData, number>();
  const blocks: BlockData[] = [];
  const kind = (b: BlockData): number => {
    let k = kindOf.get(b);
    if (k === undefined) {
      const name = fmtBlock(b);
      k = kinds.get(name);
      if (k === undefined) {
        k = blocks.push(b);
        kinds.set(name, k);
      }
      if (kindOf.size < 10000) kindOf.set(b, k);
    }
    return k;
  };
  const width = bounds.to[0] - bounds.from[0] + 1;
  const depth = bounds.to[2] - bounds.from[2] + 1;
  /** Whether every cell of the box has an exact number of its own; blocks far apart on all axes can make the box too large for that. */
  const numbered = Number.isSafeInteger(width * depth * (bounds.to[1] - bounds.from[1] + 1));
  const out: Box[] = [];
  /** Merges cells that are at different places, or of one kind. Returns false (and adds nothing) when two kinds claim a cell. */
  const merge = (list: CellList): boolean => {
    const grid = new KindGrid(bounds);
    // Numbers sort much faster than positions, and give the same order: y, then z, then x.
    const order = new Float64Array(numbered ? list.length : 0);
    const places: Vec3[] = [];
    let n = 0;
    for (const { pos: [x, y, z], block } of list) {
      const k = kind(block);
      const other = grid.get(x, y, z);
      if (other && other !== k) return false;
      grid.set(x, y, z, k);
      if (!numbered) places.push([x, y, z]);
      else order[n++] = ((y - bounds.from[1]) * depth + (z - bounds.from[2])) * width + (x - bounds.from[0]);
    }
    /** Adds the box that starts at a cell, unless an earlier box holds the cell. */
    const grow = (x: number, y: number, z: number): void => {
      const k = grid.get(x, y, z);
      if (!k) return;
      let x2 = x;
      while (grid.get(x2 + 1, y, z) === k) x2++;
      const rowFree = (yy: number, zz: number) => {
        for (let xx = x; xx <= x2; xx++) if (grid.get(xx, yy, zz) !== k) return false;
        return true;
      };
      let z2 = z;
      while (rowFree(y, z2 + 1)) z2++;
      const layerFree = (yy: number) => {
        for (let zz = z; zz <= z2; zz++) if (!rowFree(yy, zz)) return false;
        return true;
      };
      let y2 = y;
      while (layerFree(y2 + 1)) y2++;
      for (let b = y; b <= y2; b++)
        for (let c = z; c <= z2; c++)
          for (let a = x; a <= x2; a++) grid.set(a, b, c, 0);
      out.push({ from: [x, y, z], to: [x2, y2, z2], block: blocks[k - 1] });
    };
    order.sort();
    for (const at of order) {
      const row = Math.floor(at / width);
      grow(bounds.from[0] + (at % width), bounds.from[1] + Math.floor(row / depth), bounds.from[2] + (row % depth));
    }
    places.sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0]);
    for (const [x, y, z] of places) grow(x, y, z);
    return true;
  };
  // A BDX can place several blocks at one spot; then every kind is merged on its own, in the order the kinds appear.
  if (!merge(cells)) {
    const groups = new Map<number, BdxCell[]>();
    for (const c of cells) {
      const k = kind(c.block);
      const g = groups.get(k);
      if (g) g.push(c);
      else groups.set(k, [c]);
    }
    for (const g of groups.values()) merge(g);
  }
  // The game rejects a fill larger than its volume limit; the shape is already merged there,
  // so splitting is only needed for very large slabs.
  return out
    .flatMap((b) => splitAtChunks(b, fillChunk))
    .flatMap((b) => splitBox(b, fillLimit))
    .sort((a, b) => tileOrder(a.from, b.from, fillChunk));
}

/** Tile by tile (z then x), then y, z, x: a batch of commands stays near one spot, so the bot's chunks are loaded for all of it. */
function tileOrder(a: Vec3, b: Vec3, tile: number | null): number {
  const t = tile && tile > 0 ? tile : 16;
  return (
    Math.floor(a[2] / t) - Math.floor(b[2] / t) ||
    Math.floor(a[0] / t) - Math.floor(b[0] / t) ||
    a[1] - b[1] || a[2] - b[2] || a[0] - b[0]
  );
}

/** Cuts a box along x and z chunk borders; the server rejects fills that cross one. */
function splitAtChunks(b: Box, chunk: number | null): Box[] {
  if (!chunk || chunk <= 0) return [b];
  const xEdges = edges(b.from[0], b.to[0], chunk);
  const zEdges = edges(b.from[2], b.to[2], chunk);
  const out: Box[] = [];
  for (const [x0, x1] of xEdges)
    for (const [z0, z1] of zEdges) out.push({ from: [x0, b.from[1], z0], to: [x1, b.to[1], z1], block: b.block });
  return out;
}

const edges = (from: number, to: number, chunk: number): [number, number][] => {
  const out: [number, number][] = [];
  let at = from;
  while (at <= to) {
    const end = Math.min(to, Math.floor(at / chunk) * chunk + chunk - 1);
    out.push([at, end]);
    at = end + 1;
  }
  return out;
};

function splitBox(b: Box, fillLimit: number): Box[] {
  const volume = (b.to[0] - b.from[0] + 1) * (b.to[1] - b.from[1] + 1) * (b.to[2] - b.from[2] + 1);
  if (volume <= fillLimit) return [b];
  const sizeX = b.to[0] - b.from[0] + 1;
  const sizeY = b.to[1] - b.from[1] + 1;
  const sizeZ = b.to[2] - b.from[2] + 1;
  const parts = Math.ceil(volume / fillLimit);
  const perX = Math.ceil(sizeX / parts);
  const out: Box[] = [];
  for (let x = b.from[0]; x <= b.to[0]; x += perX) {
    out.push({ from: [x, b.from[1], b.from[2]], to: [Math.min(x + perX - 1, b.to[0]), b.to[1], b.to[2]], block: b.block });
  }
  void sizeY;
  void sizeZ;
  return out;
}

function chunk(commands: string[], size: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < commands.length; i += size) out.push(commands.slice(i, i + size));
  return out;
}


const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000));
