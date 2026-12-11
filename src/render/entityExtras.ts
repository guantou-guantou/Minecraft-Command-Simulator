import type { Entity } from '../engine/types.ts';
import { World } from '../engine/world.ts';
import type { Vec3 } from '../language/types.ts';
import { apply, mulAll, rotY, scale, translate, type Mat4 } from '../resources/mat4.ts';
import type { PackData } from '../resources/pack.ts';
import { batch, type Batches } from './mesh.ts';
import { sceneBatches } from './scene.ts';

/**
 * Parts of an entity the game draws in code rather than from the pack: the block inside a minecart, a primed TNT, a lightning bolt.
 */

/** The block a minecart carries. */
const CARGO: Record<string, string> = {
  'minecraft:chest_minecart': 'minecraft:chest',
  'minecraft:command_block_minecart': 'minecraft:command_block',
  'minecraft:hopper_minecart': 'minecraft:hopper',
  'minecraft:tnt_minecart': 'minecraft:tnt',
  'minecraft:furnace_minecart': 'minecraft:furnace',
};

export const cargoOf = (type: string): string | undefined => CARGO[type];

/** The block `id` (drawn the way the scene draws it) in the cell 0..1 moved by `m`, added to `out`. False when the pack cannot draw it. */
export function blockInEntity(pack: PackData, id: string, m: Mat4, out: Batches): boolean {
  const world = new World(null);
  world.setBlock([0, 0, 0], id, id === 'minecraft:chest' ? { 'minecraft:cardinal_direction': 'south' } : {});
  const cell = new Map<string, import('./mesh.ts').Batch>();
  const stats = sceneBatches(world, pack, {}, cell);
  if (!stats.drawn) return false;
  for (const b of cell.values()) {
    const into = batch(out, b.texture, b.tint, b.alpha, b.overlay);
    for (let i = 0; i < b.positions.length; i += 3) into.positions.push(...apply(m, [b.positions[i], b.positions[i + 1], b.positions[i + 2]]));
    into.uvs.push(...b.uvs);
  }
  return true;
}

/** A block of `size` blocks standing on `pos`, turned with the entity. */
const standing = (pos: Vec3, yaw: number, size: number): Mat4 => mulAll(translate(pos), rotY(-yaw), scale([size, size, size]), translate([-0.5, 0, -0.5]));

/** The cargo of a minecart, 0.75 blocks big in the middle of the cart. */
export function minecartCargo(pack: PackData, e: Entity, out: Batches): boolean {
  const id = CARGO[e.type];
  return !!id && blockInEntity(pack, id, standing(e.pos, e.rot[0], 0.75), out);
}

const SOLID = (hex: string) => `solid:${hex}`;

/** A bolt: a jagged column of thin boxes, white inside and blue around it. Deterministic from the entity's id. */
function lightning(e: Entity, out: Batches): void {
  const core = batch(out, SOLID('#ffffff'));
  const glow = batch(out, SOLID('#9db6ff'), undefined, 0.999);
  let x = 0;
  let z = 0;
  let seed = e.id * 2654435761;
  const next = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296 - 0.5);
  const box = (b: ReturnType<typeof batch>, lo: Vec3, hi: Vec3) => {
    const [x0, y0, z0] = lo;
    const [x1, y1, z1] = hi;
    const quads: Vec3[][] = [
      [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
      [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
      [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    ];
    for (const q of quads) for (const i of [0, 1, 2, 0, 2, 3]) b.positions.push(...q[i]), b.uvs.push(...([[0, 0], [1, 0], [1, 1], [0, 1]][i]));
  };
  for (let y = 0; y < 16; y++) {
    const nx = x + next() * 1.2;
    const nz = z + next() * 1.2;
    for (const [b, w] of [[glow, 0.22], [core, 0.1]] as const) {
      box(b, [Math.min(x, nx) + e.pos[0] - w, e.pos[1] + y, Math.min(z, nz) + e.pos[2] - w], [Math.max(x, nx) + e.pos[0] + w, e.pos[1] + y + 1, Math.max(z, nz) + e.pos[2] + w]);
    }
    x = nx;
    z = nz;
  }
}

/** Entities the pack has no client file for but the game draws. False for any other type. */
export function builtinEntityBatches(pack: PackData, e: Entity, out: Batches): boolean {
  if (e.type === 'minecraft:tnt') return blockInEntity(pack, 'minecraft:tnt', standing(e.pos, 0, 0.98), out);
  if (e.type === 'minecraft:lightning_bolt') {
    lightning(e, out);
    return true;
  }
  return false;
}
