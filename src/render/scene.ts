import type { World } from '../engine/world.ts';
import type { Vec3 } from '../language/types.ts';
import type { FaceName } from '../resources/geometry.ts';
import type { PackData } from '../resources/pack.ts';
import { blockModelBatches } from './blockModels.ts';
import { boxBatches, crossBatches, type Batches } from './mesh.ts';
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
    if (/command_block$/.test(block.id)) faces = orientFaces(Number(block.states.facing_direction ?? 0), faces);
    else if (/(^|_)chest$/.test(block.id) && !/minecart/.test(block.id)) faces = orientFront(faces, (['north', 'south', 'east', 'west'].includes(String(block.states['minecraft:cardinal_direction'])) ? block.states['minecraft:cardinal_direction'] : 'south') as FaceName);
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
      boxBatches(cell, b.lo, b.hi, faces, skip, out, shape.tint, shape.alpha, edge);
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
