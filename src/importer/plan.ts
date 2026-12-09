/**
 * Structure -> Bedrock commands. This is the part that works on a rental server, where
 * structure templates are unavailable: the scene is rebuilt with `fill` and `setblock`.
 *
 * What cannot be expressed in a command is listed in `degraded` instead of being dropped
 * silently: block entity NBT (containers, command block settings, sign text) has no
 * command form in Bedrock, so those blocks are placed as plain blocks and reported.
 */
import type { BdxCell } from '../bdx/bdx.ts';
import type { BlockData } from '../engine/types.ts';
import { fmtStates } from '../engine/world.ts';
import type { SavedEntity } from '../engine/structure.ts';
import type { Vec3 } from '../language/types.ts';
import { formatSnbt } from '../nbt/snbt.ts';
import type { Nbt } from '../nbt/nbt.ts';

export interface PlanOptions {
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
}

export type PhaseKind = 'prepare' | 'place' | 'restore';

export interface PlanPhase {
  kind: PhaseKind;
  batches: string[][];
}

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
 * tiles are cut at 64 along x/z (y is never cut), blocks go out at 18000/s, and the flood
 * detector counts COMMANDS, capping them at 2400/s - a `fill` of 10000 blocks is one command,
 * so a per-block budget alone does not protect the session.
 */
export const DEFAULT_TILE = 64;
export const DEFAULT_BLOCK_RATE = 18000;
export const DEFAULT_COMMAND_RATE = 2400;
/** A gap between tiles: without it the server cuts the connection periodically (measured 400 ms). */
export const DEFAULT_TILE_GAP_MS = 400;

interface Box {
  from: Vec3;
  to: Vec3;
  block: BlockData;
}

const key3 = (p: Vec3) => `${p[0]},${p[1]},${p[2]}`;
const fmtBlock = (b: BlockData) => `${b.id}${fmtStates(b.states)}`;

/** Blocks with no command-expressible NBT: place the block, report the rest. */
const nbtOf = (b: BlockData): string | null => {
  if (b.entityNbt?.t !== 'compound') return null;
  const copy = { ...b.entityNbt.v };
  delete copy.x;
  delete copy.y;
  delete copy.z;
  return Object.keys(copy).length ? formatSnbt({ t: 'compound', v: copy }) : null;
};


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
        conditional: cb.conditional === true,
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
      conditional: bool('Conditional', false),
      tickDelay: num('TickDelay'),
      executeOnFirstTick: bool('ExecuteOnFirstTick', false),
      shouldTrackOutput: bool('TrackOutput', true),
      name: str('CustomName'),
    },
  };
}

export function planImport(cells: BdxCell[], entities: SavedEntity[], o: PlanOptions): ImportPlan {
  const at = o.at;
  const [ax, ay, az] = at;
  const batchSize = Math.max(1, o.batchSize ?? DEFAULT_BATCH);
  const fillLimit = o.fillLimit ?? DEFAULT_FILL_LIMIT;
  const degraded: Degraded[] = [];
  const warnings: string[] = [];
  const commandBlocks: CommandBlockPlan[] = [];
  const stats = { blocks: 0, fills: 0, setblocks: 0, commands: 0, skippedAir: 0, entities: 0 };

  const solid: BdxCell[] = [];
  for (const c of cells) {
    if (c.block.id === 'minecraft:air' || c.block.id === 'minecraft:structure_void') {
      stats.skippedAir++;
      continue;
    }
    solid.push({ pos: [c.pos[0] + ax, c.pos[1] + ay, c.pos[2] + az], block: c.block });
  }
  stats.blocks = solid.length;

  const prepare: string[] = [];
  if (o.clear === 'box' && solid.length) {
    const ext = extentOf(solid);
    prepare.push(`fill ${ext.from.join(' ')} ${ext.to.join(' ')} air`);
  }
  if (o.quietFeedback) prepare.push('gamerule sendcommandfeedback false');
  if (o.tickingArea) prepare.push(`tickingarea add circle ${ax} ${ay} ${az} 4 ${o.tickingArea}`);

  const place: string[] = [];
  // 命令方块要单独处理：它们不带 entityNbt（内容在 BDX 的 cb 字段里），既不能并进 fill，
  // 也不能走"带 NBT 就降级"那条路。
  const cbCells = solid.filter((c) => commandBlockOf(c) !== null);
  const cbKeys = new Set(cbCells.map((c) => key3(c.pos)));
  const plain = solid.filter((c) => !cbKeys.has(key3(c.pos)) && !nbtOf(c.block));
  const withNbt = solid.filter((c) => !cbKeys.has(key3(c.pos)) && nbtOf(c.block));
  for (const c of cbCells) {
    place.push(setblock(c.pos, c.block));
    stats.setblocks++;
    const cb = commandBlockOf(c)!;
    commandBlocks.push(cb);
  }
  // 64, not 16: ncbuilder's tiles are 64 wide and a fill inside a tile may cross chunk borders.
  const boxes = o.fills === false ? [] : mergeBoxes(plain, fillLimit, o.fillChunk === undefined ? DEFAULT_TILE : o.fillChunk);
  const boxCells = new Set<string>();
  for (const b of boxes) {
    if (b.from.every((v, i) => v === b.to[i])) {
      // A one-block box is a setblock; a fill for it just costs bytes.
      place.push(setblock(b.from, b.block));
      stats.setblocks++;
      boxCells.add(key3(b.from));
      continue;
    }
    place.push(`fill ${b.from.join(' ')} ${b.to.join(' ')} ${fmtBlock(b.block)}`);
    stats.fills++;
    for (let x = b.from[0]; x <= b.to[0]; x++)
      for (let y = b.from[1]; y <= b.to[1]; y++)
        for (let z = b.from[2]; z <= b.to[2]; z++) boxCells.add(`${x},${y},${z}`);
  }
  for (const c of plain) {
    if (boxes.length && boxCells.has(key3(c.pos))) continue;
    place.push(setblock(c.pos, c.block));
    stats.setblocks++;
  }
  for (const c of withNbt) {
    place.push(setblock(c.pos, c.block));
    stats.setblocks++;
    const nbt = nbtOf(c.block)!;
    degraded.push({
      pos: c.pos,
      block: c.block.id,
      reason: `block NBT cannot be written by a command (${truncate(nbt, 60)}); the block was placed empty`,
    });
  }
  if (o.entities !== false && entities.length) {
    for (const e of entities) {
      const pos: Vec3 = [e.pos[0] + ax, e.pos[1] + ay, e.pos[2] + az];
      place.push(`summon ${e.type} ${fmtNum(pos[0])} ${fmtNum(pos[1])} ${fmtNum(pos[2])} ${fmtNum(e.rot[0])}`);
      stats.entities++;
    }
  }

  const restore: string[] = [];
  if (o.quietFeedback) restore.push('gamerule sendcommandfeedback true');

  stats.commands = prepare.length + place.length + restore.length;
  if (!boxes.length && plain.length) warnings.push('fill merging is off: every block is a separate setblock');
  return {
    commandBlocks,
    phases: [
      { kind: 'prepare', batches: chunk(prepare, batchSize) },
      { kind: 'place', batches: chunk(place, batchSize) },
      { kind: 'restore', batches: chunk(restore, batchSize) },
    ].filter((p) => p.batches.length > 0) as PlanPhase[],
    stats,
    degraded,
    warnings,
  };
}

const setblock = (pos: Vec3, block: BlockData) => `setblock ${pos.join(' ')} ${fmtBlock(block)}`;

const extentOf = (cells: BdxCell[]) => {
  const from: Vec3 = [Infinity, Infinity, Infinity];
  const to: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const c of cells)
    for (let i = 0; i < 3; i++) {
      from[i] = Math.min(from[i], c.pos[i]);
      to[i] = Math.max(to[i], c.pos[i]);
    }
  return { from, to };
};

/**
 * Greedy box merging: runs along x, then grows along z while the x span stays filled,
 * then along y. Deterministic order, which the plan tests rely on.
 */
function mergeBoxes(cells: BdxCell[], fillLimit: number, fillChunk: number | null): Box[] {
  const groups = new Map<string, { block: BlockData; set: Set<string>; pos: Vec3[] }>();
  for (const c of cells) {
    const k = fmtBlock(c.block);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { block: c.block, set: new Set(), pos: [] }));
    g.set.add(key3(c.pos));
    g.pos.push(c.pos);
  }
  const out: Box[] = [];
  for (const g of groups.values()) {
    const used = new Set<string>();
    const free = (x: number, y: number, z: number) => g.set.has(`${x},${y},${z}`) && !used.has(`${x},${y},${z}`);
    for (const [x, y, z] of g.pos.slice().sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0] - b[0])) {
      if (!free(x, y, z)) continue;
      let x2 = x;
      while (free(x2 + 1, y, z)) x2++;
      const rowWidth = x2 - x + 1;
      let z2 = z;
      while (Array.from({ length: rowWidth }, (_, i) => x + i).every((xx) => free(xx, y, z2 + 1))) z2++;
      let y2 = y;
      const layerFree = (yy: number) =>
        Array.from({ length: z2 - z + 1 }, (_, j) => z + j).every((zz) =>
          Array.from({ length: rowWidth }, (_, i) => x + i).every((xx) => free(xx, yy, zz)),
        );
      while (layerFree(y2 + 1)) y2++;
      for (let a = x; a <= x2; a++)
        for (let b = y; b <= y2; b++)
          for (let c = z; c <= z2; c++) used.add(`${a},${b},${c}`);
      out.push({ from: [x, y, z], to: [x2, y2, z2], block: g.block });
    }
  }
  // The game rejects a fill larger than its volume limit; the shape is already merged there,
  // so splitting is only needed for very large slabs.
  return out
    .flatMap((b) => splitAtChunks(b, fillChunk))
    .flatMap((b) => splitBox(b, fillLimit))
    .sort((a, b) => a.from[1] - b.from[1] || a.from[2] - b.from[2] || a.from[0] - b.from[0]);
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

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000));
