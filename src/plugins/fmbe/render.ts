import type { Vec3 } from '../../language/types.ts';
import type { View } from '../particles/project.ts';

export type Mat = number[];

const DEG = Math.PI / 180;

/** Row-major 4x4 matrix product `l * r`. */
export function mulMat(l: Mat, r: Mat): Mat {
  const out: number[] = new Array(16).fill(0);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      for (let k = 0; k < 4; k++) out[i * 4 + j] += l[i * 4 + k] * r[k * 4 + j];
    }
  }
  return out;
}

export const trans = (x: number, y: number, z: number): Mat => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
export const scaleM = (x: number, y: number, z: number): Mat => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
export const rotX = (a: number): Mat => { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1]; };
export const rotY = (a: number): Mat => { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
export const rotZ = (a: number): Mat => { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };

type Vars = Record<string, number | string | null>;

/** Whether an Advanced (EX) prerequisite runs on the entity: it leaves its matrix in v.F.p0 to p8. */
export const isAdvanced = (vars: Vars): boolean => typeof vars['f.p5'] === 'number' || typeof vars.extend_scale === 'number';

/** The 2D block and item versions of the Advanced FMBE turn the item by 25 degrees and keep that angle in v.F.co and v.F.si; the 3D block version does not. */
export const isAdvancedFlat = (vars: Vars): boolean => typeof vars['f.co'] === 'number';

/**
 * How far the centre of the untransformed block is above the entity: the Basic Edition rests the block on the entity's y, the
 * Advanced one (3D blocks, seen in game, pack 14) puts the centre of the block there. The 2D block and item versions are taken to do the same.
 */
export const centerHeight = (vars: Vars): number => (isAdvanced(vars) ? 0 : 0.5);

/**
 * The stretch of the Advanced FMBE, applied before the rotations. v.extend_scale works twice (v.swelling_scale2 scales two bones):
 * first along the block's own y axis, then along the direction a player with the rotation (extend_yrot, extend_xrot) looks in,
 * the third column v.F.e2, e5, e8 of the prerequisite. So at the default -90 (straight up) extend_scale=2 makes a 3D block 4 blocks
 * high, and at 0 it is 2 high and 2 long along z. Seen in game with 3D blocks (pack 14, extend_yrot only at extend_xrot=-90);
 * the 2D block and item versions have v.F.co and stretch their own z axis instead, which follows from their formulas only.
 */
export function extensionMatrix(vars: Vars): Mat {
  const g = (k: string, d: number) => (typeof vars[k] === 'number' ? (vars[k] as number) : d);
  const ext = g('extend_scale', 1);
  const xr = g('extend_xrot', -90) * DEG;
  const yr = g('extend_yrot', 0) * DEG;
  const d = [-Math.cos(xr) * Math.sin(yr), -Math.sin(xr), Math.cos(xr) * Math.cos(yr)];
  const k = ext - 1;
  const along = [1 + k * d[0] * d[0], k * d[0] * d[1], k * d[0] * d[2], 0, k * d[1] * d[0], 1 + k * d[1] * d[1], k * d[1] * d[2], 0, k * d[2] * d[0], k * d[2] * d[1], 1 + k * d[2] * d[2], 0, 0, 0, 0, 1];
  return mulMat(along, isAdvancedFlat(vars) ? scaleM(1, 1, ext) : scaleM(1, ext, 1));
}

export const FMBE_DEFAULTS: Record<string, number> = {
  xpos: 0, ypos: 0, zpos: 0, xrot: 0, yrot: 0, zrot: 0, scale: 1, xzscale: 1, yscale: 1, xbasepos: 0, ybasepos: 0, zbasepos: 0,
};

/**
 * Model matrix of the Basic Edition FMBE, in the order the prerequisite applies its variables: base position, then scale,
 * then X, Z and Y rotation, then position. Positions are in 1/16 block; the unit cube is centred on the entity's x and z and sits on its y (the caller adds centerHeight to y; seen in game) when
 * everything is zero.
 */
export function modelMatrix(vars: Record<string, number | string | null>): Mat {
  const v = (k: string) => (typeof vars[k] === 'number' ? (vars[k] as number) : FMBE_DEFAULTS[k]);
  let m = trans(v('xbasepos') / 16, v('ybasepos') / 16, v('zbasepos') / 16);
  m = mulMat(scaleM(v('scale') * v('xzscale'), v('scale') * v('yscale'), v('scale') * v('xzscale')), m);
  m = mulMat(extensionMatrix(vars), m);
  // The Advanced prerequisite multiplies its rotations in the order Z, X, Y (v.F.r0 to r8), the Basic one X, Z, Y.
  const [first, second] = isAdvanced(vars) ? [rotZ(v('zrot')), rotX(v('xrot'))] : [rotX(v('xrot')), rotZ(v('zrot'))];
  m = mulMat(first, m);
  m = mulMat(second, m);
  m = mulMat(rotY(v('yrot')), m);
  return mulMat(trans(v('xpos') / 16, v('ypos') / 16, v('zpos') / 16), m);
}

export const transformPoint = (m: Mat, p: Vec3): Vec3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
  m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
  m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
];

export const transformDir = (m: Mat, d: Vec3): Vec3 => [
  m[0] * d[0] + m[1] * d[1] + m[2] * d[2],
  m[4] * d[0] + m[5] * d[1] + m[6] * d[2],
  m[8] * d[0] + m[9] * d[1] + m[10] * d[2],
];

const FACES: { n: Vec3; v: Vec3[] }[] = [
  { n: [1, 0, 0], v: [[0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [0.5, -0.5, 0.5]] },
  { n: [-1, 0, 0], v: [[-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5], [-0.5, -0.5, -0.5]] },
  { n: [0, 1, 0], v: [[-0.5, 0.5, -0.5], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5]] },
  { n: [0, -1, 0], v: [[-0.5, -0.5, 0.5], [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5]] },
  { n: [0, 0, 1], v: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
  { n: [0, 0, -1], v: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
];

export interface WorldFace {
  corners: Vec3[];
  normal: Vec3;
}

/** The six faces of the unit cube after the model matrix, moved to `origin` in world space. */
export function cubeFaces(m: Mat, origin: Vec3): WorldFace[] {
  return FACES.map((f) => {
    const normal = transformDir(m, f.n);
    const len = Math.hypot(...normal) || 1;
    return {
      corners: f.v.map((p) => transformPoint(m, p).map((c, i) => c + origin[i]) as Vec3),
      normal: normal.map((c) => c / len) as Vec3,
    };
  });
}

/** Rotates a direction into the camera frame used by the particle viewer: larger z is farther away. */
export function viewDir(d: Vec3, view: View): Vec3 {
  const x1 = d[0] * Math.cos(view.yaw) - d[2] * Math.sin(view.yaw);
  const z1 = d[0] * Math.sin(view.yaw) + d[2] * Math.cos(view.yaw);
  return [x1, d[1] * Math.cos(view.pitch) - z1 * Math.sin(view.pitch), d[1] * Math.sin(view.pitch) + z1 * Math.cos(view.pitch)];
}

export const isFrontFacing = (normal: Vec3, view: View) => viewDir(normal, view)[2] < 0;

const LIGHT: Vec3 = (() => {
  const l: Vec3 = [0.3, 0.8, 0.5];
  const n = Math.hypot(...l);
  return l.map((c) => c / n) as Vec3;
})();

export const shade = (normal: Vec3) => 0.4 + 0.6 * Math.max(0, normal[0] * LIGHT[0] + normal[1] * LIGHT[1] + normal[2] * LIGHT[2]);

export function itemHue(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

/** The variables the game's own animations read; the prerequisites compute them from the custom ones, so they never change their names. */
export const GAME_OUTPUTS = ['body_x_rot', 'body_z_rot', 'attack_body_rot_y', 'swelling_scale1', 'swelling_scale2', 'head_position_x', 'head_position_y', 'head_position_z', 'wing_flap', 'rail_offset.y', 'dance.x'];

/**
 * The model variables the preview should use. When the game-side outputs of the Basic Edition prerequisite are there, the
 * custom inputs are worked out backwards from them (the prerequisite's own relations: body rotations are the rotations plus 90,
 * the head position is the base position times the scale, and so on), so renaming v.xrot or v.scale in a prerequisite does not matter.
 * Otherwise the custom variables are used as they are.
 */
/** Whether the game-side outputs of the Basic Edition prerequisite are all there, so the formula model below describes the entity. */
export function hasStandardOutputs(vars: Record<string, number | string | null>): boolean {
  const g = (k: string) => (typeof vars[k] === 'number' ? (vars[k] as number) : null);
  const v = GAME_OUTPUTS.map(g);
  return v.every((x) => x !== null) && !!v[3] && !!v[4];
}

export function effectiveVars(vars: Record<string, number | string | null>): Record<string, number | string | null> {
  const g = (k: string) => (typeof vars[k] === 'number' ? (vars[k] as number) : null);
  const [bx, bz, ay, s1, s2, hx, hy, hz, wf, ry, dx] = GAME_OUTPUTS.map(g);
  if ([bx, bz, ay, s1, s2, hx, hy, hz, wf, ry, dx].some((v) => v === null) || !s1 || !s2) return vars;
  const q1 = s1! / 2.1385;
  const q2 = s2! / 2.1385;
  return {
    ...vars,
    xrot: bx! - 90, yrot: bz! - 90, zrot: -ay!, xpos: 16 - wf! / 3.3333333, ypos: (ry! - 1.6485) * 16, zpos: -dx!,
    scale: 1, xzscale: q1 * q1, yscale: q2 * q2,
    xbasepos: hx! / (0.433875 * q1), ybasepos: (hy! / q2 - 10.05185375) / 0.467625, zbasepos: (17.108 - hz! / q1) / 0.433875,
  };
}