import { maxHealthOf } from './entity-data.ts';
import { DEFAULT_REGION, DIR_ID, type BlockStates, type CbMode, type Program, type Region, type Vec3 } from '../language/types.ts';
import { CONTAINER_SIZE, entitySlotKey, slotKey } from '../language/items.ts';
import { containerItems } from '../nbt/items.ts';
import type { Dimension } from '../language/dimension.ts';
import { clampPitch, wrapYaw } from './geometry.ts';
import { GAMERULE_DEFAULTS, type GameRuleValue } from './gamerules.ts';
import { CommandError, type BlockData, type Difficulty, type Entity, type TickingArea, type Weather } from './types.ts';

export const AIR = 'minecraft:air';
export const COMMAND_BLOCK_ID: Record<CbMode, string> = {
  imp: 'minecraft:command_block',
  cha: 'minecraft:chain_command_block',
  rep: 'minecraft:repeating_command_block',
};
export const COMMAND_BLOCK_MODE: Record<string, CbMode> = Object.fromEntries(
  Object.entries(COMMAND_BLOCK_ID).map(([mode, id]) => [id, mode as CbMode]),
);

const key = (p: Vec3) => p.join(',');

/** The blocks of one dimension, and how many times each cell was written there. */
export class DimState {
  blocks = new Map<string, BlockData>();
  /** How many times each cell was written: a command block that was written again is a new block (it has not run yet). */
  writes = new Map<string, number>();
  /** Counts every block write, so a renderer can tell whether the blocks changed. */
  version = 0;
}

/** A copy that shares nothing with the block. Most blocks are only an id and states, and `structuredClone` is slow for them. */
export function cloneBlock(b: BlockData): BlockData {
  if (b.items || b.entityNbt) return structuredClone(b);
  const out: BlockData = { id: b.id, states: { ...b.states } };
  if (b.cb) out.cb = { ...b.cb, rotation: [...b.cb.rotation] };
  return out;
}

export function fmtStates(s: BlockStates): string {
  const keys = Object.keys(s).sort();
  return keys.length ? `[${keys.map((k) => `"${k}"=${typeof s[k] === 'string' ? `"${s[k]}"` : s[k]}`).join(',')}]` : '';
}

export const fmtBlock = (b: BlockData) => `${b.id}${fmtStates(b.states)}`;

export class World {
  entities: Entity[] = [];
  /** Molang temporary variables (`t.x`): one store shared by every expression and every entity, kept until the world is reset (as in game, user-confirmed 2026-12). */
  molangTemp: Record<string, string | number | null> = {};
  /** The blocks of every dimension that has been used; a dimension nobody wrote to has no entry yet. */
  readonly dimensions = new Map<Dimension, DimState>();
  /** The overworld's blocks (what every caller that does not name a dimension means). */
  get blocks(): Map<string, BlockData> {
    return this.dimension('overworld').blocks;
  }
  /** Counts the block writes of all dimensions together. */
  get version(): number {
    let n = 0;
    for (const d of this.dimensions.values()) n += d.version;
    return n;
  }

  private views = new Map<Dimension, World>();
  /**
   * The world as one dimension shows it: `blocks` and `version` are that dimension's, `entities` only its entities.
   * Read-only, for renderers that take a World (the same object every time, so caches keyed by world keep working).
   */
  viewOf(dim: Dimension): World {
    let v = this.views.get(dim);
    if (!v) {
      v = Object.create(this) as World;
      Object.defineProperties(v, {
        blocks: { get: () => this.dimension(dim).blocks },
        version: { get: () => this.dimension(dim).version },
        entities: { get: () => this.entities.filter((e) => e.dim === dim) },
      });
      this.views.set(dim, v);
    }
    return v;
  }

  dimension(dim: Dimension = 'overworld'): DimState {
    let d = this.dimensions.get(dim);
    if (!d) this.dimensions.set(dim, (d = new DimState()));
    return d;
  }

  /** The dimensions that have blocks or entities, the overworld first. */
  usedDimensions(): Dimension[] {
    const used = new Set<Dimension>(['overworld']);
    for (const [dim, d] of this.dimensions) if (d.blocks.size) used.add(dim);
    for (const e of this.entities) used.add(e.dim);
    return [...used];
  }
  scores = new Map<string, Map<string, number>>();
  gamerules: Record<string, GameRuleValue> = { ...GAMERULE_DEFAULTS };
  region: Region;
  tickingAreas: TickingArea[] = [];
  /** Functions waiting for schedule on_area_loaded. */
  scheduled: { tick: number; fn: string; pos: Vec3; line: number }[] = [];
  /** When each chest was placed: a new chest joins a single one next to it, and the older one holds the first half (probe pack 09). */
  private chestOrder = new Map<string, number>();
  private chestCount = 0;
  /** Parts of animated structures that are still to be placed. */
  builds: { tick: number; run: () => void }[] = [];
  /** Names that a failed `/structure load` left behind: deleting one succeeds once (verified in game, probe packs 06 and 06b). */
  missingStructures = new Set<string>();
  /** Which objective each scoreboard display slot shows. */
  scoreDisplay: Record<string, { objective: string; order: string } | undefined> = {};
  /** Display names of objectives (the optional last argument of `objectives add`). */
  objectiveNames = new Map<string, string>();
  /** Structures saved with `/structure save ... memory`; they vanish when the world is reset. */
  structures = new Map<string, import('./structure.ts').StructureTemplate>();
  /** Total ticks since the world started; always advances. */
  gameTime = 0;
  /** Time of day in ticks, counting whole days; only advances while dodaylightcycle is true. */
  time = 0;
  weather: Weather = 'clear';
  /** Ticks left of a timed weather, 0 when it lasts until changed. */
  weatherTicks = 0;
  difficulty: Difficulty = 'normal';
  spawn: Vec3 | null = null;
  private rngState = 0x2545f491;
  private nextId = 1;

  /** Deterministic random numbers in [0, 1): the same script and seed always give the same sequence. */
  random(): number {
    let t = (this.rngState += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  setSeed(seed: number): void {
    this.rngState = seed | 0;
  }

  constructor(region: Region | null) {
    this.region = region ?? DEFAULT_REGION;
  }

  addEntity(
    type: string, name: string | null, pos: Vec3, rot: [number, number] = [0, 0],
    opts: { handle?: string | null; tags?: string[]; selected?: number; born?: number; dim?: Dimension } = {},
  ): Entity {
    const e: Entity = {
      id: this.nextId++, handle: opts.handle ?? null, type, name, dim: opts.dim ?? 'overworld',
      pos: [...pos], rot: [...rot], tags: new Set(opts.tags ?? []), items: {}, selected: opts.selected ?? 0, effects: {},
      health: maxHealthOf(type), maxHealth: maxHealthOf(type), born: opts.born ?? 0, gamemode: 'survival', spawn: null, xpLevel: 0, xpPoints: 0, inputs: {}, molang: {}, anims: {},
    };
    this.entities.push(e);
    return e;
  }

  removeEntity(e: Entity): void {
    this.entities = this.entities.filter((x) => x !== e);
  }

  entityByHandle(handle: string): Entity | undefined {
    return this.entities.find((e) => e.handle === handle);
  }

  inRegion(p: Vec3): boolean {
    const { min, max } = this.region;
    return p[0] >= min[0] && p[0] <= max[0] && p[1] >= min[1] && p[1] <= max[1] && p[2] >= min[2] && p[2] <= max[2];
  }

  private check(p: Vec3): void {
    if (!this.inRegion(p)) throw new CommandError('failed', `(${p.join(', ')}) is outside the simulated region`);
  }

  getBlockData(p: Vec3, dim: Dimension = 'overworld'): BlockData {
    this.check(p);
    return this.dimensions.get(dim)?.blocks.get(key(p)) ?? { id: AIR, states: {} };
  }

  getBlock(p: Vec3, dim: Dimension = 'overworld'): string {
    return this.getBlockData(p, dim).id;
  }

  setBlock(p: Vec3, id: string, states: BlockStates = {}, dim: Dimension = 'overworld'): void {
    this.setBlockData(p, { id, states }, dim);
  }

  /** Counts the writes to a cell (setblock, fill, clone, structure load, ...). */
  generation(p: Vec3, dim: Dimension = 'overworld'): number {
    return this.dimensions.get(dim)?.writes.get(key(p)) ?? 0;
  }

  /** Grows with every chest placed; undefined where no chest stands. */
  chestAge(p: Vec3, dim: Dimension = 'overworld'): number | undefined {
    return this.chestOrder.get(`${dim}|${key(p)}`);
  }

  setBlockData(p: Vec3, data: BlockData, dim: Dimension = 'overworld'): void {
    this.check(p);
    const d = this.dimension(dim);
    const cell = key(p);
    const chest = data.id === 'minecraft:chest' || data.id === 'minecraft:trapped_chest';
    if (chest || this.chestOrder.size) {
      const at = `${dim}|${cell}`;
      if (!chest) this.chestOrder.delete(at);
      else if (!this.chestOrder.has(at) || d.blocks.get(cell)?.id !== data.id) this.chestOrder.set(at, ++this.chestCount);
    }
    d.writes.set(cell, (d.writes.get(cell) ?? 0) + 1);
    d.version++;
    if (data.id === AIR) d.blocks.delete(cell);
    else d.blocks.set(cell, cloneBlock(data));
  }
}

export function buildWorld(program: Program): World {
  const world = new World(program.region);
  if (program.world) {
    const w = program.world;
    if (w.time !== undefined) world.time = w.time;
    if (w.weather) world.weather = w.weather;
    if (w.difficulty) world.difficulty = w.difficulty;
    if (w.spawn) world.spawn = [...w.spawn];
    if (w.seed !== undefined) world.setSeed(w.seed);
  }
  const put = (p: Vec3, data: BlockData, dim?: Dimension) => {
    if (world.inRegion(p)) world.setBlockData(p, data, dim);
  };
  for (const f of program.fills) {
    const lo = f.from.map((v, i) => Math.max(v, world.region.min[i])) as Vec3;
    const hi = f.to.map((v, i) => Math.min(v, world.region.max[i])) as Vec3;
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) world.setBlockData([x, y, z], { id: f.type, states: f.states }, f.dm);
  }
  for (const b of program.blocks) {
    const data: BlockData = { id: b.type, states: b.states, ...(b.entityNbt ? { entityNbt: b.entityNbt } : {}) };
    if (CONTAINER_SIZE[b.type] && b.entityNbt?.t === 'compound' && b.entityNbt.v.Items?.t === 'list') {
      data.items = containerItems(b.entityNbt.v.Items);
    }
    put(b.position, data, b.dm);
  }
  for (const c of program.chains) {
    for (const n of c.nodes) {
      if (!n.pos) continue;
      put(n.pos, {
        id: COMMAND_BLOCK_ID[n.cb.mode],
        states: { facing_direction: DIR_ID[n.facing], conditional_bit: n.cb.conditional },
        cb: { command: n.command, delay: n.cb.delay, power: n.cb.power, line: n.line, rotation: [...c.rotation], ...(n.cb.firstTick !== undefined ? { firstTick: n.cb.firstTick } : {}) },
      }, c.dm);
    }
  }
  for (const e of program.entities) {
    world.addEntity(e.type, e.name, e.position, [wrapYaw(e.rotation[0]), clampPitch(e.rotation[1])], { handle: e.handle, tags: e.tags, selected: e.selected, ...(e.dm ? { dim: e.dm } : {}) });
  }
  for (const it of program.items) {
    if ('handle' in it.target) {
      const ent = world.entityByHandle(it.target.handle);
      if (ent) ent.items[entitySlotKey(ent.type === 'minecraft:player', ent.selected, it.slot, it.index)] = structuredClone(it.item);
    } else if (world.inRegion(it.target.pos)) {
      const b = world.getBlockData(it.target.pos, it.target.dm);
      if (b.id !== AIR) world.setBlockData(it.target.pos, { ...b, items: { ...b.items, [slotKey(it.slot, it.index)]: structuredClone(it.item) } }, it.target.dm);
    }
  }
  return world;
}
