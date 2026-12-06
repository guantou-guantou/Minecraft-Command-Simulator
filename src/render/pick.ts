import type { World } from '../engine/world.ts';
import type { BlockData } from '../engine/types.ts';
import type { Vec3 } from '../language/types.ts';
import { rayBox } from './camera.ts';
import type { Batches } from './mesh.ts';
import { shapeOf } from './shapes.ts';

export interface BlockHit {
  pos: Vec3;
  block: BlockData;
  /** Distance along the ray. */
  t: number;
  /** The box that was hit (world coordinates), for the outline. */
  lo: Vec3;
  hi: Vec3;
}

/**
 * The first block along a ray: walks the cells the ray passes (Amanatides and Woo) and tests the boxes of each block's shape,
 * so a slab can be clicked through above its top. Blocks without a shape (air, barrier, ...) are skipped.
 */
export function pickBlockRay(world: World, origin: Vec3, dir: Vec3, maxDist = 400): BlockHit | null {
  const cell = origin.map(Math.floor) as Vec3;
  const step = dir.map((d) => (d > 0 ? 1 : d < 0 ? -1 : 0));
  const next = [0, 1, 2].map((i) => (step[i] === 0 ? Infinity : ((step[i] > 0 ? cell[i] + 1 : cell[i]) - origin[i]) / dir[i]));
  const delta = [0, 1, 2].map((i) => (step[i] === 0 ? Infinity : Math.abs(1 / dir[i])));
  let t = 0;
  for (let n = 0; n < 4096 && t <= maxDist; n++) {
    const b = world.blocks.get(cell.join(','));
    if (b) {
      const near = (dx: number, dy: number, dz: number) => world.blocks.get(`${cell[0] + dx},${cell[1] + dy},${cell[2] + dz}`) ?? null;
      const shape = shapeOf(b.id, b.states, near);
      const boxes = shape.kind === 'boxes' ? shape.boxes : shape.kind === 'none' ? [] : [{ lo: [0, 0, 0] as Vec3, hi: [1, 1, 1] as Vec3 }];
      let best: BlockHit | null = null;
      for (const box of boxes) {
        const lo = box.lo.map((v, i) => v + cell[i]) as Vec3;
        const hi = box.hi.map((v, i) => v + cell[i]) as Vec3;
        const d = rayBox(origin, dir, lo, hi);
        if (d !== null && (!best || d < best.t)) best = { pos: [...cell] as Vec3, block: b, t: d, lo, hi };
      }
      if (best) return best;
    }
    const axis = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : next[1] < next[2] ? 1 : 2;
    t = next[axis];
    cell[axis] += step[axis];
    next[axis] += delta[axis];
  }
  return null;
}

/** The smallest box around the triangles of some batches, or null when there are none. */
export function batchBounds(batches: Batches): { lo: Vec3; hi: Vec3 } | null {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of batches.values()) {
    for (let i = 0; i < b.positions.length; i++) {
      const k = i % 3;
      lo[k] = Math.min(lo[k], b.positions[i]);
      hi[k] = Math.max(hi[k], b.positions[i]);
    }
  }
  return Number.isFinite(lo[0]) ? { lo, hi } : null;
}
