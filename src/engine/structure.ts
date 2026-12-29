import type { Dimension } from '../language/dimension.ts';
import type { Vec3, BlockStates } from '../language/types.ts';
import type { Inventory } from '../language/items.ts';
import type { Nbt } from '../nbt/nbt.ts';
import { HITBOX } from './entity-data.ts';
import { clampPitch, wrapYaw } from './geometry.ts';
import { AIR, cloneBlock, type World } from './world.ts';
import { CommandError, type BlockData } from './types.ts';

export interface SavedEntity {
  type: string;
  name: string | null;
  /** Position relative to the structure's lowest corner. */
  pos: Vec3;
  rot: [number, number];
  tags: string[];
  items: Inventory;
  /** The entity's original NBT when it came from a file, so unknown fields survive an export. */
  raw?: Nbt;
}

/** Everything a structure holds, shaped like a .mcstructure file so importing and exporting are lossless for what we model. */
export interface StructureTemplate {
  size: Vec3;
  /** Where the structure stood when it was saved. */
  origin: Vec3;
  /** Cells in file order: index = (x * sizeY + y) * sizeZ + z. Empty cells are air. */
  blocks: BlockData[];
  entities: SavedEntity[];
  /** Command block runs that were waiting when the structure was saved (`tick_queue_data` in a file): the cell index and the ticks left. */
  waiting?: { cell: number; delay: number }[];
}

const VOID = 'minecraft:structure_void';
/** The lowest and highest block of the world; they do not depend on the simulated region. */
export const WORLD_BOTTOM = -64;
export const WORLD_TOP = 319;
/** The largest structure (x, y, z) the game saves, with a structure block or `structure save` (probe pack 06, H07). Imported files may be larger. */
export const MAX_STRUCTURE: Vec3 = [64, 384, 64];

/** Structures live in a namespace; the game stores `house` as `mystructure:house` and accepts either spelling. */
export const DEFAULT_NAMESPACE = 'mystructure';
export const normalizeStructureName = (name: string) => (name.includes(':') ? name : `${DEFAULT_NAMESPACE}:${name}`);
/** The name the way a user would type it: the default namespace is left out. */
export const shortStructureName = (name: string) => (name.startsWith(`${DEFAULT_NAMESPACE}:`) ? name.slice(DEFAULT_NAMESPACE.length + 1) : name);

export const cellIndex = (size: Vec3, x: number, y: number, z: number) => (x * size[1] + y) * size[2] + z;

export type Rotation = 0 | 1 | 2 | 3;
/** The game's names: `x` swaps north and south, `z` swaps east and west (verified in game, probe pack 06). */
export type Mirror = 'none' | 'x' | 'z' | 'xz';

/**
 * Copies a box of the world. Cells above or below the world are air; without blocks the structure has empty cells, which leave the
 * destination as it is. An entity is saved when its hitbox reaches into the box (all probe pack 06). `waitingAt` gives the ticks left
 * of the runs that wait for a cell: a structure stores them.
 */
export function captureStructure(
  world: World, a: Vec3, b: Vec3, includeEntities: boolean, includeBlocks: boolean, dim: Dimension = 'overworld', waitingAt?: (pos: Vec3, dim: Dimension) => number[],
): StructureTemplate {
  const min = a.map((v, i) => Math.min(v, b[i])) as Vec3;
  const max = a.map((v, i) => Math.max(v, b[i])) as Vec3;
  const inWorld = (y: number) => Math.min(WORLD_TOP, Math.max(WORLD_BOTTOM, y));
  if (!world.inRegion([min[0], inWorld(min[1]), min[2]]) || !world.inRegion([max[0], inWorld(max[1]), max[2]])) throw new CommandError('failed', 'structure save: the area is outside the simulated region');
  const size = max.map((v, i) => v - min[i] + 1) as Vec3;
  const blocks: BlockData[] = [];
  const waiting: { cell: number; delay: number }[] = [];
  for (let x = 0; x < size[0]; x++)
    for (let y = 0; y < size[1]; y++)
      for (let z = 0; z < size[2]; z++) {
        const p: Vec3 = [min[0] + x, min[1] + y, min[2] + z];
        if (!includeBlocks) {
          blocks.push({ id: VOID, states: {} });
          continue;
        }
        const data = p[1] === inWorld(p[1]) ? cloneBlock(world.getBlockData(p, dim)) : { id: AIR, states: {} };
        if (data.cb) for (const delay of waitingAt?.(p, dim) ?? []) waiting.push({ cell: blocks.length, delay });
        blocks.push(data);
      }
  const entities: SavedEntity[] = [];
  if (includeEntities) {
    for (const e of world.entities) {
      if (e.type === 'minecraft:player' || e.dim !== dim) continue;
      const [w, h] = HITBOX[e.type] ?? [0, 0];
      const lo = [e.pos[0] - w / 2, e.pos[1], e.pos[2] - w / 2];
      const hi = [e.pos[0] + w / 2, e.pos[1] + h, e.pos[2] + w / 2];
      if (lo.every((v, i) => v < max[i] + 1 && (hi[i] > min[i] || v >= min[i]))) {
        entities.push({ type: e.type, name: e.name, pos: e.pos.map((v, i) => v - min[i]) as Vec3, rot: [...e.rot], tags: [...e.tags], items: structuredClone(e.items) });
      }
    }
  }
  return { size, origin: min, blocks, entities, ...(waiting.length ? { waiting } : {}) };
}

const FACING_CW: Record<number, number> = { 2: 5, 5: 3, 3: 4, 4: 2 };
const CARD_CW: Record<string, string> = { north: 'east', east: 'south', south: 'west', west: 'north' };
const DIRECTION_CW = [1, 2, 3, 0];
const WEIRDO_CW = [2, 3, 1, 0];
const FACING_MX: Record<number, number> = { 4: 5, 5: 4 };
const FACING_MZ: Record<number, number> = { 2: 3, 3: 2 };
const CARD_MX: Record<string, string> = { east: 'west', west: 'east' };
const CARD_MZ: Record<string, string> = { north: 'south', south: 'north' };
const DIRECTION_MX = [0, 3, 2, 1];
const DIRECTION_MZ = [2, 1, 0, 3];
const WEIRDO_MX = [1, 0, 2, 3];
const WEIRDO_MZ = [0, 1, 3, 2];
/** Rails: 0 north-south, 1 east-west, 2..5 rising to the east, west, north, south, 6..9 the curves SE, SW, NW, NE. */
const RAIL_CW = [1, 0, 5, 4, 2, 3, 7, 8, 9, 6];
const RAIL_MX = [0, 1, 3, 2, 4, 5, 7, 6, 9, 8];
const RAIL_MZ = [0, 1, 2, 3, 5, 4, 9, 8, 7, 6];

/**
 * Mirrors, then turns `rot` quarter turns clockwise, the direction-like block states that we know about (verified in game with the
 * blocks of probe packs 06 and 06b). A trapdoor numbers `direction` like stairs; the direction of a door is a quarter turn away from
 * the side it stands on, so the other pair of directions is swapped, and one mirror moves the hinge.
 */
export function turnStates(states: BlockStates, rot: Rotation, mirror: Mirror, id = ''): BlockStates {
  const out: BlockStates = { ...states };
  const door = /(^|:|_)door$/.test(id);
  const trapdoor = id.endsWith('trapdoor');
  const flipX = mirror === 'z' || mirror === 'xz';
  const flipZ = mirror === 'x' || mirror === 'xz';
  const [mx, mz] = door ? [flipZ, flipX] : [flipX, flipZ];
  for (const k of Object.keys(out)) {
    const base = k.replace(/^minecraft:/, '');
    const v = out[k];
    if (base === 'facing_direction' && typeof v === 'number') {
      let n = v;
      if (mx) n = FACING_MX[n] ?? n;
      if (mz) n = FACING_MZ[n] ?? n;
      for (let i = 0; i < rot; i++) n = FACING_CW[n] ?? n;
      out[k] = n;
    } else if (base === 'cardinal_direction' && typeof v === 'string') {
      let s = v;
      if (mx) s = CARD_MX[s] ?? s;
      if (mz) s = CARD_MZ[s] ?? s;
      for (let i = 0; i < rot; i++) s = CARD_CW[s] ?? s;
      out[k] = s;
    } else if ((base === 'direction' || base === 'weirdo_direction') && typeof v === 'number') {
      const d = base === 'direction' && !trapdoor;
      let n = v;
      if (mx) n = (d ? DIRECTION_MX : WEIRDO_MX)[n] ?? n;
      if (mz) n = (d ? DIRECTION_MZ : WEIRDO_MZ)[n] ?? n;
      for (let i = 0; i < rot; i++) n = (d ? DIRECTION_CW : WEIRDO_CW)[n] ?? n;
      out[k] = n;
    } else if (base === 'ground_sign_direction' && typeof v === 'number') {
      let n = v;
      if (mx) n = (16 - n) % 16;
      if (mz) n = (8 - n + 16) % 16;
      out[k] = (n + 4 * rot) % 16;
    } else if (base === 'rail_direction' && typeof v === 'number') {
      let n = v;
      if (mx) n = RAIL_MX[n] ?? n;
      if (mz) n = RAIL_MZ[n] ?? n;
      for (let i = 0; i < rot; i++) n = RAIL_CW[n] ?? n;
      out[k] = n;
    } else if (base === 'pillar_axis' && rot % 2) {
      out[k] = v === 'x' ? 'z' : v === 'z' ? 'x' : v;
    } else if (base === 'door_hinge_bit' && mx !== mz) {
      out[k] = v === true || v === 1 ? false : true;
    }
  }
  return out;
}

export interface PlaceOptions {
  rotation: Rotation;
  mirror: Mirror;
  includeEntities: boolean;
  includeBlocks: boolean;
  /** 0..100: the share of blocks that are placed. */
  integrity: number;
  seed: string | null;
  /** Without it everything is placed at once. */
  animation?: { mode: 'block_by_block' | 'layer_by_layer'; ticks: number };
}

/** What placing a structure needs from the simulation. */
export interface PlaceHooks {
  tick: number;
  /** A command block was written; `waiting` holds the ticks left of the runs the structure stored for it. */
  wrote?: (pos: Vec3, old: BlockData, dim: Dimension, waiting: number[]) => void;
}

export interface PlaceResult {
  blocks: number;
  entities: number;
  size: Vec3;
}

function hash(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    let t = (s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The footprint of a structure after turning it. */
export function turnedSize(size: Vec3, rot: Rotation): Vec3 {
  return rot % 2 ? [size[2], size[1], size[0]] : [...size];
}

export function placeStructure(world: World, tpl: StructureTemplate, at: Vec3, o: PlaceOptions, line = 0, dim: Dimension = 'overworld', hooks: PlaceHooks = { tick: 0 }): PlaceResult {
  const [sx, sy, sz] = tpl.size;
  const out = turnedSize(tpl.size, o.rotation);
  const far: Vec3 = [at[0] + out[0] - 1, at[1] + out[1] - 1, at[2] + out[2] - 1];
  if (!world.inRegion(at) || !world.inRegion(far)) throw new CommandError('failed', 'structure load: the destination is outside the simulated region');
  const rnd = o.integrity < 100 ? (o.seed !== null ? seeded(hash(o.seed)) : () => world.random()) : null;
  const flipX = o.mirror === 'z' || o.mirror === 'xz';
  const flipZ = o.mirror === 'x' || o.mirror === 'xz';
  // The animation goes from west to east within the rows of a layer (north first within a column), layer by layer from the bottom.
  // Air, empty cells and cells dropped by the integrity take their time too, and the entities come at the end (probe pack 06b).
  // Measured without a rotation; here a turned structure appears in the order of its saved cells.
  const anim = o.animation?.ticks ? o.animation : null;
  const later = new Map<number, (() => void)[]>();
  const place = (after: number, run: () => void) => {
    if (!after) return run();
    const list = later.get(after);
    if (list) list.push(run);
    else later.set(after, [run]);
  };
  const turnOf = (x: number, y: number, z: number) => {
    if (!anim) return 0;
    const [k, n] = anim.mode === 'layer_by_layer' ? [y + 1, sy] : [(y * sx + x) * sz + z + 1, sx * sy * sz];
    return Math.ceil((k * anim.ticks) / n - 1e-9);
  };
  const waiting = new Map<number, number[]>();
  for (const w of tpl.waiting ?? []) waiting.set(w.cell, [...(waiting.get(w.cell) ?? []), w.delay]);
  let blocks = 0;
  if (o.includeBlocks) {
    for (let x = 0; x < sx; x++)
      for (let y = 0; y < sy; y++)
        for (let z = 0; z < sz; z++) {
          if (rnd && rnd() * 100 >= o.integrity) continue;
          let nx = flipX ? sx - 1 - x : x;
          let nz = flipZ ? sz - 1 - z : z;
          let w = sx;
          let d = sz;
          for (let i = 0; i < o.rotation; i++) {
            [nx, nz] = [d - 1 - nz, nx];
            [w, d] = [d, w];
          }
          const index = cellIndex(tpl.size, x, y, z);
          const cell = cloneBlock(tpl.blocks[index]);
          if (cell.id === VOID) continue;
          cell.states = turnStates(cell.states, o.rotation, o.mirror, cell.id);
          if (cell.cb && !cell.cb.line) cell.cb.line = line;
          const to: Vec3 = [at[0] + nx, at[1] + y, at[2] + nz];
          place(turnOf(x, y, z), () => {
            const old = world.getBlockData(to, dim);
            world.setBlockData(to, cell, dim);
            if (cell.id.endsWith('command_block')) hooks.wrote?.(to, old, dim, waiting.get(index) ?? []);
          });
          blocks++;
        }
  }
  let entities = 0;
  if (o.includeEntities) {
    for (const se of tpl.entities) {
      let [px, py, pz] = se.pos;
      let yaw = se.rot[0];
      // The game turns the yaw as if the axes were the other way round (measured with yaws of 30 and 90, probe packs 06 and 06b).
      if (flipZ) {
        pz = sz - pz;
        yaw = -yaw;
      }
      if (flipX) {
        px = sx - px;
        yaw = 180 - yaw;
      }
      let w = sx;
      let d = sz;
      for (let i = 0; i < o.rotation; i++) {
        [px, pz] = [d - pz, px];
        [w, d] = [d, w];
        yaw += 90;
      }
      place(anim?.ticks ?? 0, () => {
        const e = world.addEntity(se.type, se.name, [at[0] + px, at[1] + py, at[2] + pz], [wrapYaw(yaw), clampPitch(se.rot[1])], { tags: se.tags, dim });
        e.items = structuredClone(se.items);
      });
      entities++;
    }
  }
  for (const [after, runs] of later) world.builds.push({ tick: hooks.tick + after, run: () => runs.forEach((f) => f()) });
  return { blocks, entities, size: out };
}