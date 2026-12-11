import type { Entity } from '../engine/types.ts';
import { World } from '../engine/world.ts';
import type { Vec3 } from '../language/types.ts';
import { apply, mulAll, rotY, scale, translate, type Mat4 } from '../resources/mat4.ts';
import type { PackData } from '../resources/pack.ts';
import { batch, type Batches } from './mesh.ts';
import { sceneBatches } from './scene.ts';

/**
 * Parts of an entity the game draws in code rather than from the pack: the block inside a minecart, a primed TNT.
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
  // the game draws the block at 0.75 scale with its centre 6 pixels above the cart's own origin, which is 0.375 above the entity: the bottom is at 0.375 - 0.75 * 2 / 16
  return !!id && blockInEntity(pack, id, standing([e.pos[0], e.pos[1] + 0.28125, e.pos[2]], e.rot[0], 0.75), out);
}

/** Entities the pack has no client file for but the game draws. False for any other type. */
export function builtinEntityBatches(pack: PackData, e: Entity, out: Batches): boolean {
  if (e.type === 'minecraft:tnt') return blockInEntity(pack, 'minecraft:tnt', standing(e.pos, 0, 0.98), out);
  return false;
}
