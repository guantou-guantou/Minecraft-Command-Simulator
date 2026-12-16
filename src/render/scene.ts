import type { World } from '../engine/world.ts';
import type { Vec3 } from '../language/types.ts';
import type { FaceName } from '../resources/geometry.ts';
import type { PackData } from '../resources/pack.ts';
import { blockModelBatches } from './blockModels.ts';
import { batch, boxBatches, crossBatches, quadUv, type Batches } from './mesh.ts';
import { GRASS_TOP, orientFaces, orientFront, shapeOf, type Neighbour, type Shape } from './shapes.ts';

const NEIGHBOURS: [FaceName, Vec3][] = [['east', [1, 0, 0]], ['west', [-1, 0, 0]], ['up', [0, 1, 0]], ['down', [0, -1, 0]], ['south', [0, 0, 1]], ['north', [0, 0, -1]]];

export interface SceneStats {
  blocks: number;
  drawn: number;
  /** Block ids the pack has no texture for (drawn as the missing-texture checker), with how many blocks. */
  untextured: Map<string, number>;
}

export interface SceneOptions {
  /** Only blocks inside this box (inclusive cell coordinates). */
  min?: Vec3;
  max?: Vec3;
  /** Stop after this many blocks (the rest are not drawn). */
  limit?: number;
  /** Only these cells (keys like `x,y,z`) instead of every block of the world. */
  keys?: Iterable<string>;
}

/** The triangles of every block of a world, with faces hidden by opaque neighbours left out. */
export function sceneBatches(world: World, pack: PackData, opts: SceneOptions = {}, out: Batches = new Map()): SceneStats {
  const stats: SceneStats = { blocks: 0, drawn: 0, untextured: new Map() };
  const cellOf = (key: string) => key.split(',').map(Number) as Vec3;
  const get = (x: number, y: number, z: number) => world.blocks.get(`${x},${y},${z}`) ?? null;
  const shapes = new Map<string, Shape>();
  const limit = opts.limit ?? Infinity;
  const cells: Iterable<[string, import('../engine/types.ts').BlockData | undefined]> = opts.keys ? [...opts.keys].map((k) => [k, world.blocks.get(k)] as const) : world.blocks;
  for (const [key, block] of cells) {
    if (!block) continue;
    const [x, y, z] = cellOf(key);
    if (opts.min && (x < opts.min[0] || y < opts.min[1] || z < opts.min[2])) continue;
    if (opts.max && (x > opts.max[0] || y > opts.max[1] || z > opts.max[2])) continue;
    stats.blocks++;
    if (stats.drawn >= limit) continue;
    const near: Neighbour = (dx, dy, dz) => get(x + dx, y + dy, z + dz);
    const dynamic = /_fence$|^fence$|_pane$|iron_bars|_bars$|water|lava|_stairs$|_wall$/.test(block.id);
    const memo = `${block.id}|${JSON.stringify(block.states)}`;
    let shape = dynamic ? undefined : shapes.get(memo);
    if (!shape) {
      shape = shapeOf(block.id, block.states, near);
      if (!dynamic) shapes.set(memo, shape);
    }
    if (shape.kind === 'none') continue;
    const cellPos: Vec3 = [x, y, z];
    if (blockModelBatches(block, cellPos, pack, out)) {
      stats.drawn++;
      continue;
    }
    const lowerDoor = /(^|_)door$/.test(block.id) && !(block.states.upper_block_bit === true || block.states.upper_block_bit === 1);
    let faces = pack.blockFaces(block.id, lowerDoor);
    if (!faces) {
      stats.untextured.set(block.id, (stats.untextured.get(block.id) ?? 0) + 1);
      const missing = 'textures/blocks/__missing__';
      faces = { north: missing, south: missing, east: missing, west: missing, up: missing, down: missing };
    }
    if (/(^|_)chest$/.test(block.id) && !/minecart/.test(block.id)) faces = orientFront(faces, (['north', 'south', 'east', 'west'].includes(String(block.states['minecraft:cardinal_direction'])) ? block.states['minecraft:cardinal_direction'] : 'south') as FaceName);
    const cell: Vec3 = [x, y, z];
    stats.drawn++;
    if (shape.kind === 'cross') {
      crossBatches(cell, faces.north, out, shape.tint);
      continue;
    }
    if (shape.kind === 'cube') {
      const skip = new Set<FaceName>();
      for (const [f, d] of NEIGHBOURS) {
        const n = get(x + d[0], y + d[1], z + d[2]);
        if (n && shapeOpaque(n.id, n.states, near, shapes)) skip.add(f);
      }
      const facing = Number(block.states.facing_direction);
      if (/command_block$/.test(block.id)) {
        commandBlockBatches(cell, Number(block.states.facing_direction ?? 0), block.states.conditional_bit === true || block.states.conditional_bit === 1, faces, skip, out);
        continue;
      }
      if (/^(minecraft:)?barrel$/.test(block.id)) {
        // The lid is north in blocks.json. The side texture's top edge meets the lid.
        axialCube(cell, FACING[facing] ?? FACING[1], faces.north, faces.south, faces.east, skip, out);
        continue;
      }
      if (/^(minecraft:)?(dispenser|dropper)$/.test(block.id)) {
        // Bedrock stores two alternative mouths in south (horizontal) and east (vertical).
        const front = FACING_NAMES[facing] ?? 'north';
        const side = faces.north;
        const mouth = front === 'up' || front === 'down' ? faces.east : faces.south;
        faces = { up: faces.up, down: faces.down, north: side, east: side, west: side, south: side, [front]: mouth };
      }
      boxBatches(cell, [0, 0, 0], [1, 1, 1], faces, skip, out, shape.tint ?? (/^grass_block$|^minecraft:grass_block$/.test(block.id) ? GRASS_TOP : undefined), shape.alpha);
      continue;
    }
    let edge: string | undefined;
    if (shape.edge) {
      const wide = faces.north;
      edge = (['east', 'west', 'south', 'up'] as FaceName[]).map((f) => faces![f]).find((t) => t !== wide) ?? wide;
      faces = { north: wide, south: wide, east: wide, west: wide, up: edge, down: edge };
    }
    for (const b of shape.boxes) {
      const skip = new Set<FaceName>();
      for (const [f, d] of NEIGHBOURS) {
        const onEdge = d[0] > 0 ? b.hi[0] === 1 : d[0] < 0 ? b.lo[0] === 0 : d[1] > 0 ? b.hi[1] === 1 : d[1] < 0 ? b.lo[1] === 0 : d[2] > 0 ? b.hi[2] === 1 : b.lo[2] === 0;
        const covers = b.lo.every((v, i) => (i === (d[0] ? 0 : d[1] ? 1 : 2) ? true : v === 0)) && b.hi.every((v, i) => (i === (d[0] ? 0 : d[1] ? 1 : 2) ? true : v === 1));
        if (!onEdge || !covers) continue;
        const n = get(x + d[0], y + d[1], z + d[2]);
        if (n && shapeOpaque(n.id, n.states, near, shapes)) skip.add(f);
      }
      // Only the rim uses hopper_top. The pack stores the basin interior in down.
      const boxFaces = b.topTexture
        ? { ...faces, up: faces[b.topTexture], down: faces.north }
        : faces;
      boxBatches(cell, b.lo, b.hi, boxFaces, skip, out, shape.tint, shape.alpha, edge, shape.tintAll);
    }
  }
  return stats;
}

function shapeOpaque(id: string, states: Record<string, unknown>, near: Neighbour, cache: Map<string, Shape>): boolean {
  const memo = `${id}|${JSON.stringify(states)}`;
  let s = cache.get(memo);
  if (!s) {
    s = shapeOf(id, states as never, near);
    cache.set(memo, s);
  }
  return s.kind === 'cube' && s.opaque;
}

const NORMAL: Record<FaceName, Vec3> = { east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0], south: [0, 0, 1], north: [0, 0, -1] };
/** facing_direction of a command block: 0 down, 1 up, 2 north, 3 south, 4 west, 5 east. */
const FACING_NAMES: FaceName[] = ['down', 'up', 'north', 'south', 'west', 'east'];
const FACING = FACING_NAMES.map((face) => NORMAL[face]);
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * A command block: the pack's front texture on the face it faces, the back texture opposite, and on the four other faces the
 * side texture (the notched one when conditional) turned so that its arrow points to the front.
 * `faces` is the blocks.json entry: north = front, south = back, east = side, up = conditional side.
 */
export function commandBlockBatches(cell: Vec3, facing: number, conditional: boolean, faces: Record<FaceName, string>, skip: Set<FaceName>, out: Batches): void {
  axialCube(cell, FACING[facing] ?? FACING[2], faces.north, faces.south, conditional ? faces.up : faces.east, skip, out);
}

function axialCube(cell: Vec3, f: Vec3, front: string, back: string, side: string, skip: Set<FaceName>, out: Batches): void {
  const c: Vec3 = [cell[0] + 0.5, cell[1] + 0.5, cell[2] + 0.5];
  for (const name of Object.keys(NORMAL) as FaceName[]) {
    if (skip.has(name)) continue;
    const n = NORMAL[name];
    const along = n[0] * f[0] + n[1] * f[1] + n[2] * f[2];
    const texture = along > 0 ? front : along < 0 ? back : side;
    const up: Vec3 = along !== 0 ? (Math.abs(f[1]) === 1 ? [0, 0, -1] : [0, 1, 0]) : f;
    const right = cross3(up, n);
    const at = (r: number, u: number): Vec3 => [0, 1, 2].map((i) => c[i] + n[i] * 0.5 + right[i] * r * 0.5 + up[i] * u * 0.5) as Vec3;
    quadUv(batch(out, texture), [at(-1, 1), at(1, 1), at(1, -1), at(-1, -1)], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
}
