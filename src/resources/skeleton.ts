import type { Vec3 } from '../language/types.ts';
import type { BonePose } from './animation.ts';
import type { Bone, Cube, Geometry } from './geometry.ts';
import { IDENTITY, apply, mulAll, rotX, rotY, rotZ, scale, translate, type Mat4 } from './mat4.ts';

/**
 * Bedrock geometry is written with x pointing to the model's left; the conversion used by Blockbench mirrors x (and so
 * negates the x and y rotations) to get an ordinary right-handed space. Rotations apply X first, then Y, then Z.
 */
const flip = ([x, y, z]: Vec3): Vec3 => [-x, y, z];
const euler = ([x, y, z]: Vec3): Mat4 => mulAll(rotZ(z), rotY(-y), rotX(-x));

/** The model-space matrix of every bone (units are pixels, x mirrored as described above). */
export function boneMatrices(geo: Geometry, pose: Map<string, BonePose>): Map<string, Mat4> {
  const byName = new Map(geo.bones.map((b) => [b.name.toLowerCase(), b]));
  const out = new Map<string, Mat4>();
  const visit = (b: Bone, depth: number): Mat4 => {
    const key = b.name.toLowerCase();
    const done = out.get(key);
    if (done) return done;
    const parent = b.parent && depth < 64 ? byName.get(b.parent.toLowerCase()) : undefined;
    const p = pose.get(key) ?? { rotation: b.rotation, position: [0, 0, 0] as Vec3, scale: [1, 1, 1] as Vec3 };
    const pivot = flip(b.pivot);
    const local = mulAll(translate(flip(p.position)), translate(pivot), euler(p.rotation), scale(p.scale), translate(pivot.map((c) => -c) as Vec3));
    const m = parent ? mulAll(visit(parent, depth + 1), local) : local;
    out.set(key, m);
    return m;
  };
  for (const b of geo.bones) visit(b, 0);
  return out;
}

/** The extra matrix of a bone's own cubes: its legacy bind pose rotation about the pivot (identity when there is none). */
export function bindMatrix(b: Bone): Mat4 {
  if (b.bindRotation.every((v) => v === 0)) return IDENTITY;
  const pivot = flip(b.pivot);
  return mulAll(translate(pivot), euler(b.bindRotation), translate(pivot.map((c) => -c) as Vec3));
}

/** The eight corners of a cube in its bone's space (before the bone matrix), with inflate and the cube's own rotation (about `pivot`, by default the cube's centre: the pig body of the pack needs that, not checked against the game). */
export function cubeCorners(c: Cube): Vec3[] {
  const lo: Vec3 = [-(c.origin[0] + c.size[0]) - c.inflate, c.origin[1] - c.inflate, c.origin[2] - c.inflate];
  const hi: Vec3 = [-c.origin[0] + c.inflate, c.origin[1] + c.size[1] + c.inflate, c.origin[2] + c.size[2] + c.inflate];
  const pts: Vec3[] = [];
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) pts.push([x, y, z]);
  if (!c.rotation) return pts;
  const pivot = flip(c.pivot ?? [c.origin[0] + c.size[0] / 2, c.origin[1] + c.size[1] / 2, c.origin[2] + c.size[2] / 2]);
  const m = mulAll(translate(pivot), euler(c.rotation), translate(pivot.map((v) => -v) as Vec3));
  return pts.map((p) => apply(m, p));
}

/**
 * Model space to world space for an entity at `pos` whose body faces `yaw` (Minecraft yaw: 0 is +z, 90 is -x): pixels become
 * blocks and the model's front (-z) turns to the facing direction.
 */
export const entityMatrix = (pos: Vec3, yaw: number): Mat4 => mulAll(translate(pos), rotY(-yaw), rotY(180), scale([1 / 16, 1 / 16, 1 / 16]));
