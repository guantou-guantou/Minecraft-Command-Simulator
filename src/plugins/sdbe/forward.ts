import type { Entity } from '../../engine/types.ts';
import { mul, translate, type Mat4 } from '../../resources/mat4.ts';
import type { PackData } from '../../resources/pack.ts';
import { entityBatches } from '../../render/entities.ts';
import type { FaceName } from '../../resources/geometry.ts';
import { blockBatches, spriteBatches, type Batches } from '../../render/mesh.ts';
import { translucentAlpha } from '../../render/shapes.ts';
import { mulMat, rotX, rotY, rotZ, scaleM, trans, type Mat } from '../fmbe/render.ts';
import { ARMOR_STAND, MAIN_SLOT, OFF_SLOT, SDBE_VARIABLES } from './core.ts';

export type Hand = 'L' | 'R';
/** The main hand's item hangs on the right arm and the off hand's on the left, as on a player (the thin plate and the oblique one in game fit only this way round). */
export const MAIN_HAND: Hand = 'R';
export const OFF_HAND: Hand = 'L';
export type Shown = 'block' | 'sprite' | 'none' | 'empty';

const DEG = Math.PI / 180;
const DEFAULTS = Object.fromEntries(SDBE_VARIABLES.map((v) => [v.name.toLowerCase(), v.default]));

/** Whether the EX prerequisite of SDBE has run on the entity (it fills `l_ex`, the left hand's turn, every time). */
export const sdbeActive = (e: Pick<Entity, 'molang'>): boolean => typeof e.molang.l_ex === 'number';

/**
 * The rotation the prerequisite builds for a hand, D = Rz * Ry * Rx of the hand's angles plus the shared extra angles (the
 * `D11..D33` of the prerequisite: the arm turns about its own pivot, and the compensation `L_dx..` it adds keeps the block
 * turning about its centre).
 */
function handRotation(v: (k: string) => number, hand: Hand): Mat {
  const a = (axis: string) => (v(`${hand}${axis}rot`) + v(`ex_${axis}rot`)) * DEG;
  const [x, y, z] = ['x', 'y', 'z'].map(a);
  const [sx, cx, sy, cy, sz, cz] = [Math.sin(x), Math.cos(x), Math.sin(y), Math.cos(y), Math.sin(z), Math.cos(z)];
  return [cy * cz, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, 0, cy * sz, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, 0, -sy, cy * sx, cy * cx, 0, 0, 0, 0, 1];
}

/**
 * Where the block of a hand is when the EX prerequisite of SDBE runs, in blocks relative to the entity: the variables of the
 * EX FMBE (positions in 1/16 block, rotations in degrees) in the order of the armor stand's bones: the hand's own turn about the
 * block's centre (the arm, a child of the body), its base position plus the shared offset `T*basepos` (added for the left hand,
 * times sign(rt) for the right: "one positive, one negative"), then the body's scale (so a block the hand has turned relative to
 * the body is squashed along the body's axes, not its own: a skewed block), then the body's X, Z, Y rotation, then the position.
 * Seen in game (user, 2026-12): with everything at its default each block fills the cell the stand stands in; with the right
 * hand turned against the body and yscale 0.01 the main hand's block is squashed obliquely (a hexagonal outline) and the off
 * hand's block is a square thin plate. Everything else is the formula of the prerequisite and is NOT checked yet.
 */
export function handMatrix(e: Pick<Entity, 'pos' | 'molang'>, hand: Hand): Mat4 {
  const v = (k: string) => (typeof e.molang[k.toLowerCase()] === 'number' ? (e.molang[k.toLowerCase()] as number) : DEFAULTS[k.toLowerCase()] ?? 0);
  const sign = Math.sign(v('rt')) || -1;
  const t = hand === 'L' ? 1 : sign;
  const b = ['x', 'y', 'z'].map((a) => (v(`${hand}${a}basepos`) + t * v(`t${a}basepos`)) / 16);
  const xz = v('scale') * v('xzscale');
  const y = v('scale') * v('yscale');
  let m = mulMat(trans(b[0], b[1], b[2]), handRotation(v, hand));
  m = mulMat(scaleM(xz, y, xz), m);
  m = mulMat(rotX(v('xrot')), m);
  m = mulMat(rotZ(v('zrot')), m);
  m = mulMat(rotY(v('yrot')), m);
  m = mulMat(trans(v('xpos') / 16, v('ypos') / 16, v('zpos') / 16), m);
  return mul(translate([e.pos[0], e.pos[1] + 0.5, e.pos[2]]), m);
}

/** The faces the main hand's block keeps when both blocks sit in the same place (seen in game: it shows down, +x and -z). */
export const MAIN_FACES: ReadonlySet<FaceName> = new Set<FaceName>(['down', 'east', 'north']);
export const OFF_FACES: ReadonlySet<FaceName> = new Set<FaceName>(['up', 'west', 'south']);

const same = (a: Mat4, b: Mat4) => a.every((x, i) => Math.abs(x - b[i]) < 1e-6);

function drawItem(pack: PackData, id: string | undefined, m: Mat4, out: Batches, only?: ReadonlySet<FaceName>): Shown {
  if (!id) return 'empty';
  const faces = pack.blockFaces(id);
  if (faces) {
    blockBatches(m, faces, out, only, translucentAlpha(id));
    return 'block';
  }
  const icon = pack.itemTexture(id);
  if (icon) {
    spriteBatches(m, icon, out);
    return 'sprite';
  }
  return 'none';
}

/** The triangles of an armor stand's two held items (main hand = right-hand matrix, off hand = left-hand matrix) and, when asked, the stand itself. */
export function sdbeBatches(pack: PackData, e: Entity, out: Batches = new Map(), showStand = false): { main: Shown; off: Shown } {
  if (showStand && e.type === ARMOR_STAND) entityBatches(pack, e, out);
  const mainId = e.items[MAIN_SLOT]?.id;
  const offId = e.items[OFF_SLOT]?.id;
  const ml = handMatrix(e, MAIN_HAND);
  const mr = handMatrix(e, OFF_HAND);
  const split = !!mainId && !!offId && same(ml, mr);
  return { main: drawItem(pack, mainId, ml, out, split ? MAIN_FACES : undefined), off: drawItem(pack, offId, mr, out, split ? OFF_FACES : undefined) };
}
