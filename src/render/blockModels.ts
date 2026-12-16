import type { BlockData } from '../engine/types.ts';
import type { Nbt } from '../nbt/nbt.ts';
import type { Vec3 } from '../language/types.ts';
import type { Cube, Bone, FaceName, Geometry } from '../resources/geometry.ts';
import { IDENTITY, mul, mulAll, rotX, rotZ, scale, translate } from '../resources/mat4.ts';
import type { PackData } from '../resources/pack.ts';
import { boneMatrices, entityMatrix } from '../resources/skeleton.ts';
import { geometryBatches, type Batches } from './mesh.ts';

/**
 * Blocks the game draws with a model that is in its code, not in the resource pack (chests, signs, beds): small geometries
 * written here with the texture layout of the pack's entity textures (the usual Java and Bedrock layouts). The sizes follow
 * the models of the game; they were checked by eye against the textures only.
 */
const bare = (id: string) => id.replace(/^minecraft:/, '');
const cube = (origin: Vec3, size: Vec3, uv: Cube['uv']): Cube => ({ origin, size, inflate: 0, mirror: false, uv, pivot: null, rotation: null });
const geo = (w: number, h: number, ...cubes: Cube[]): Geometry => {
  const bone: Bone = { name: 'm', parent: null, pivot: [0, 0, 0], rotation: [0, 0, 0], bindRotation: [0, 0, 0], mirror: false, cubes, locators: {} };
  return { id: 'block', textureWidth: w, textureHeight: h, bones: [bone] };
};
const face = (u: number, v: number, w: number, h: number): { uv: [number, number]; size: [number, number]; rotate?: 1 | 2 } => ({ uv: [u, v], size: [w, h] });

/** Minecraft yaw (0 south, 90 west, 180 north, 270 east) of the side a block faces. */
const YAW: Record<string, number> = { south: 0, west: 90, north: 180, east: 270 };
const FACING_YAW: Record<number, number> = { 2: 180, 3: 0, 4: 90, 5: 270 };

const CHEST = geo(64, 64, cube([-7, 0, -7], [14, 10, 14], [0, 19]), cube([-7, 9, -7], [14, 5, 14], [0, 0]), cube([-1, 8, -8], [2, 4, 1], [0, 0]));
const STANDING_SIGN = geo(64, 32, cube([-12, 12, -1], [24, 12, 2], [0, 0]), cube([-1, 0, -1], [2, 14, 2], [0, 14]));
const WALL_SIGN = geo(64, 32, cube([-12, 6, 10], [24, 12, 2], [0, 0]));

/**
 * A bed leg is a 3 x 3 x 3 box that the game builds lying along the bed, so the texture's top and bottom regions (the end caps)
 * go on the front and back of the leg and its front and back regions go on top and bottom: swapping them stands the grain up.
 */
function legUv(u: number, v: number): Cube['uv'] {
  return { up: face(u + 3, v + 3, 3, 3), down: face(u + 9, v + 3, 3, 3), north: face(u + 3, v, 3, 3), south: face(u + 6, v, 3, 3), west: face(u, v + 3, 3, 3), east: face(u + 6, v + 3, 3, 3) };
}

/**
 * One half of a bed: the full bed is one 16 x 32 x 6 box in the texture (top at 6,6, underside at 28,6, headboard at 6,0, foot
 * end at 22,0, the long sides at 0,6 and 22,6), so a half uses the first or the second 16 rows of it. Legs are 3 x 3 x 3 boxes
 * at (0,38), (12,38), (0,44) and (12,44).
 */
function bedHalf(head: boolean): Geometry {
  const v = head ? 6 : 22;
  const end = face(head ? 6 : 22, 6, 16, -6);
  const top: Partial<Record<FaceName, ReturnType<typeof face>>> = {
    up: face(6, v, 16, 16), down: face(28, v, 16, 16),
    east: { ...face(22, v, 6, 16), rotate: 1 }, west: { ...face(6, v, -6, 16), rotate: 2 },
    north: head ? end : face(6, 22, 16, 6), south: head ? face(6, 22, 16, 6) : end,
  };
  const z = head ? -8 : 5;
  return geo(64, 64, cube([-8, 3, -8], [16, 6, 16], top), cube([-8, 0, z], [3, 3, 3], legUv(0, head ? 38 : 44)), cube([5, 0, z], [3, 3, 3], legUv(12, head ? 38 : 44)));
}

const BED_COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'silver', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
const DYE_ALIASES: Record<string, string> = { silver: 'light_gray', light_gray: 'silver' };

// Closed shell on the 64x64 Bedrock atlas. The lid and base interlock
// through their alpha cutouts. The mob's head is absent from a box.
const SHULKER = geo(64, 64, cube([-8, 4, -8], [16, 12, 16], [0, 0]), cube([-8, 0, -8], [16, 8, 16], [0, 28]));
const SHELL_ROTATIONS = [rotX(180), IDENTITY, rotX(-90), rotX(90), rotZ(90), rotZ(-90)];

export function shulkerFacing(block: BlockData): number {
  const tag = block.entityNbt?.t === 'compound' ? block.entityNbt.v.facing : undefined;
  const facing = tag?.t === 'byte' || tag?.t === 'int' || tag?.t === 'short' ? tag.v : Number(block.states.facing_direction);
  return Number.isInteger(facing) && facing >= 0 && facing <= 5 ? facing : 1;
}

const COPPER: Record<string, string> = { exposed: 'copper_exposed', weathered: 'copper_weathered', oxidized: 'copper_oxidized' };

const colorOf = (nbt: Nbt | undefined): number => {
  const c = nbt && nbt.t === 'compound' ? nbt.v.color : undefined;
  return c && (c.t === 'byte' || c.t === 'int' || c.t === 'short') ? Number(c.v) : 14;
};

function draw(g: Geometry, texture: string, pos: Vec3, yaw: number, out: Batches, size = 1): void {
  const m = mul(entityMatrix(pos, yaw), scale([size, size, size]));
  geometryBatches(g, boneMatrices(g, new Map()), m, texture, new Set(), out);
}

/** Draws the block with its built-in model and returns true; false when this kind of block has none (or the pack lacks the texture). */
export function blockModelBatches(block: BlockData, cell: Vec3, pack: PackData, out: Batches): boolean {
  const name = bare(block.id);
  const pos: Vec3 = [cell[0] + 0.5, cell[1], cell[2] + 0.5];
  const s = block.states;
  if (/(^|_)shulker_box$/.test(name)) {
    const color = name === 'shulker_box' ? String(s.color ?? 'white') : name.slice(0, -'_shulker_box'.length);
    const file = [color, DYE_ALIASES[color]].find((c) => c && pack.shulkerFiles.has('shulker_' + c));
    if (!file) return false;
    const center: Vec3 = [pos[0], pos[1] + 0.5, pos[2]];
    const matrix = mulAll(translate(center), SHELL_ROTATIONS[shulkerFacing(block)], entityMatrix([0, -0.5, 0], 180));
    geometryBatches(SHULKER, boneMatrices(SHULKER, new Map()), matrix, `textures/entity/shulker/shulker_${file}`, new Set(), out);
    return true;
  }
  if (/(^|_)chest$/.test(name) && !/minecart/.test(name)) {
    const copper = /copper_chest$/.test(name);
    const kind = name.includes('ender') ? 'ender' : name.includes('trapped') ? 'trapped' : copper ? COPPER[name.replace(/^waxed_/, '').split('_')[0]] ?? 'copper_default' : 'normal';
    if (!pack.chestFiles.has(kind)) return false;
    draw(CHEST, `textures/entity/chest/${kind}`, pos, YAW[String(s['minecraft:cardinal_direction'])] ?? 0, out);
    return true;
  }
  if (/(^|_)standing_sign$/.test(name) || /(^|_)wall_sign$/.test(name)) {
    const wall = /wall_sign$/.test(name);
    const wood = name.replace(/_?(standing|wall)_sign$/, '');
    const file = [`sign_${wood}`, `${wood}_sign`, 'sign'].find((f) => (wood || f === 'sign') && pack.entityFiles.has(f)) ?? (pack.entityFiles.has('sign') ? 'sign' : '');
    if (!file) return false;
    const yaw = wall ? FACING_YAW[Number(s.facing_direction ?? 2)] ?? 180 : Number(s.ground_sign_direction ?? 0) * 22.5;
    draw(wall ? WALL_SIGN : STANDING_SIGN, `textures/entity/${file}`, pos, yaw, out, 2 / 3);
    return true;
  }
  if (name === 'bed') {
    const color = BED_COLORS[colorOf(block.entityNbt)] ?? 'red';
    const file = [color, DYE_ALIASES[color], 'red'].find((f) => f && pack.bedFiles.has(f));
    if (!file) return false;
    draw(bedHalf(s.head_piece_bit === true || s.head_piece_bit === 1), `textures/entity/bed/${file}`, pos, (Number(s.direction ?? 0) & 3) * 90, out);
    return true;
  }
  return false;
}
