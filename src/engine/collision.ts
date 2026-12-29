import type { Dimension } from '../language/dimension.ts';
import type { Vec3 } from '../language/types.ts';
import { shapeOf, type Box, type Neighbour } from '../render/shapes.ts';
import { HITBOX } from './entity-data.ts';
import { AIR, type World } from './world.ts';

/** Blocks an entity can stand in: no collision box at all. From general Bedrock knowledge; the torch is measured (probe pack 03, C07). */
const PASSABLE = /torch$|(^|_)sign$|button$|pressure_plate$|rail$|^redstone_wire$|^tripwire|^trip_wire$|^lever$|banner$|water$|lava$|^fire$|^soul_fire$|portal$|vine|^web$|coral_fan|coral$|seagrass|kelp|roots$|sprouts$|^wheat$|^carrots$|^potatoes$|^beetroot$|_stem$|^nether_wart$|^glow_lichen$|^sculk_vein$|^scaffolding$|^double_plant$|^sunflower$|^lilac$|^peony$|^rose_bush$/;

/** Not counted as ground by spreadplayers. Leaves and carpet are measured (probe pack 11b, B02 and B04), the passable blocks are assumed. */
export const isGround = (id: string): boolean => id !== AIR && !PASSABLE.test(id.replace(/^minecraft:/, '')) && !/leaves\d?$|carpet$/.test(id);

const FULL: Box = { lo: [0, 0, 0], hi: [1, 1, 1] };

function collisionBoxes(world: World, cell: Vec3, dim: Dimension): Box[] {
  const block = world.getBlockData(cell, dim);
  const name = block.id.replace(/^minecraft:/, '');
  if (block.id === AIR || PASSABLE.test(name)) return [];
  if (name === 'barrier') return [FULL];
  const near: Neighbour = (dx, dy, dz) => {
    const c: Vec3 = [cell[0] + dx, cell[1] + dy, cell[2] + dz];
    const b = world.inRegion(c) ? world.getBlockData(c, dim) : null;
    return b && b.id !== AIR ? b : null;
  };
  // Measured in the middle of the cell (probe pack 09, B16 and B17): a ladder and one layer of snow do not block. The thickness of the
  // ladder and that every further layer of snow adds an eighth are general knowledge.
  if (name === 'ladder') {
    const t = 3 / 16;
    const side: Record<string, Box> = { 3: { lo: [0, 0, 0], hi: [1, 1, t] }, 4: { lo: [1 - t, 0, 0], hi: [1, 1, 1] }, 5: { lo: [0, 0, 0], hi: [t, 1, 1] } };
    return [side[String(block.states.facing_direction)] ?? { lo: [0, 0, 1 - t], hi: [1, 1, 1] }];
  }
  if (name === 'snow_layer') {
    const layers = Number(block.states.height ?? 0);
    return layers ? [{ lo: [0, 0, 0], hi: [1, layers / 8, 1] }] : [];
  }
  const shape = shapeOf(block.id, block.states, near);
  if (shape.kind === 'none' || shape.kind === 'cross') return [];
  if (shape.kind === 'cube') return [FULL];
  // Fences and walls keep entities from jumping over them.
  return /_fence$|^fence$|_wall$/.test(name) ? shape.boxes.map((b) => ({ lo: [b.lo[0], 0, b.lo[2]], hi: [b.hi[0], 1.5, b.hi[2]] })) : shape.boxes;
}

/** The top of the highest collision box under pos, in the middle of its column, or null when there is none in the region. */
export function groundUnder(world: World, pos: Vec3, dim: Dimension): number | null {
  const [x, , z] = pos;
  for (let y = Math.floor(pos[1]); y >= world.region.min[1]; y--) {
    const cell: Vec3 = [Math.floor(x), y, Math.floor(z)];
    if (!world.inRegion(cell)) continue;
    const tops = collisionBoxes(world, cell, dim)
      .filter((b) => cell[0] + b.lo[0] <= x && x <= cell[0] + b.hi[0] && cell[2] + b.lo[2] <= z && z <= cell[2] + b.hi[2] && y + b.hi[1] <= pos[1])
      .map((b) => y + b.hi[1]);
    if (tops.length) return Math.max(...tops);
  }
  return null;
}

/**
 * Whether the collision box of an entity would overlap a block at pos (`tp ... true`; probe pack 03, C01-C12):
 * touching is fine, any overlap is not. Entity types without a known size count as a thin column of one block.
 */
export function isBlocked(world: World, type: string, pos: Vec3, dim: Dimension): boolean {
  const [w, h] = HITBOX[type] ?? [0, 1];
  const eps = 1e-4;
  const lo: Vec3 = [pos[0] - w / 2 + eps, pos[1] + eps, pos[2] - w / 2 + eps];
  const hi: Vec3 = [pos[0] + w / 2 - eps, pos[1] + h - eps, pos[2] + w / 2 - eps];
  if (!w) [lo[0], hi[0], lo[2], hi[2]] = [pos[0], pos[0], pos[2], pos[2]];
  // One cell further down: fences reach into the cell above them.
  for (let y = Math.floor(lo[1]) - 1; y <= Math.floor(hi[1]); y++) {
    for (let x = Math.floor(lo[0]); x <= Math.floor(hi[0]); x++) {
      for (let z = Math.floor(lo[2]); z <= Math.floor(hi[2]); z++) {
        const cell: Vec3 = [x, y, z];
        if (!world.inRegion(cell)) continue;
        if (collisionBoxes(world, cell, dim).some((b) => [0, 1, 2].every((k) => cell[k] + b.lo[k] < hi[k] && cell[k] + b.hi[k] > lo[k]))) return true;
      }
    }
  }
  return false;
}
