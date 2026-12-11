import type { Vec3 } from '../language/types.ts';

export type FaceName = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';
export const FACE_NAMES: FaceName[] = ['north', 'south', 'east', 'west', 'up', 'down'];

export interface FaceUv {
  uv: [number, number];
  /** `uv_size`; when the file has none the face's own size in pixels is used (see `cubeUvs`). */
  size?: [number, number];
  /** Turns the texture rectangle a quarter: 1 puts its top-left on the face's bottom-left, 2 on the top-right (for faces whose texture runs the other way, like the sides of a bed). */
  rotate?: 1 | 2;
}

export interface Cube {
  origin: Vec3;
  size: Vec3;
  inflate: number;
  mirror: boolean;
  /** Box UV: the top-left corner of the unwrapped box. Per-face UV: one entry per face that is drawn. */
  uv: [number, number] | Partial<Record<FaceName, FaceUv>>;
  pivot: Vec3 | null;
  rotation: Vec3 | null;
}

export interface Bone {
  name: string;
  parent: string | null;
  pivot: Vec3;
  rotation: Vec3;
  /** Legacy `bind_pose_rotation`: turns this bone's own cubes about its pivot, but is not passed on to child bones. */
  bindRotation: Vec3;
  mirror: boolean;
  cubes: Cube[];
  locators: Record<string, Vec3>;
}

export interface Geometry {
  id: string;
  textureWidth: number;
  textureHeight: number;
  bones: Bone[];
}

const vec = (v: unknown, d: Vec3): Vec3 => (Array.isArray(v) && v.length >= 3 && v.every((x) => typeof x === 'number') ? [v[0], v[1], v[2]] : d);
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function faceUvs(uv: Obj): Partial<Record<FaceName, FaceUv>> {
  const out: Partial<Record<FaceName, FaceUv>> = {};
  for (const f of FACE_NAMES) {
    const e = uv[f];
    if (!isObj(e) || !Array.isArray(e.uv)) continue;
    out[f] = { uv: [Number(e.uv[0]), Number(e.uv[1])], ...(Array.isArray(e.uv_size) ? { size: [Number(e.uv_size[0]), Number(e.uv_size[1])] as [number, number] } : {}) };
  }
  return out;
}

function parseBone(b: Obj): Bone {
  const boneMirror = b.mirror === true;
  const boneInflate = typeof b.inflate === 'number' ? b.inflate : 0;
  const cubes = (Array.isArray(b.cubes) ? b.cubes : []).filter(isObj).map((c): Cube => ({
    origin: vec(c.origin, [0, 0, 0]),
    size: vec(c.size, [0, 0, 0]),
    inflate: typeof c.inflate === 'number' ? c.inflate : boneInflate,
    mirror: typeof c.mirror === 'boolean' ? c.mirror : boneMirror,
    uv: isObj(c.uv) ? faceUvs(c.uv) : Array.isArray(c.uv) ? [Number(c.uv[0]), Number(c.uv[1])] : [0, 0],
    pivot: Array.isArray(c.pivot) ? vec(c.pivot, [0, 0, 0]) : null,
    rotation: Array.isArray(c.rotation) ? vec(c.rotation, [0, 0, 0]) : null,
  }));
  const locators: Record<string, Vec3> = {};
  if (isObj(b.locators)) {
    for (const [k, v] of Object.entries(b.locators)) {
      const p = isObj(v) ? v.offset : v;
      if (Array.isArray(p)) locators[k] = vec(p, [0, 0, 0]);
    }
  }
  return {
    name: String(b.name),
    parent: typeof b.parent === 'string' ? b.parent : null,
    pivot: vec(b.pivot, [0, 0, 0]),
    rotation: vec(b.rotation, [0, 0, 0]),
    bindRotation: vec(b.bind_pose_rotation, [0, 0, 0]),
    mirror: boneMirror,
    cubes,
    locators,
  };
}

/**
 * Every geometry of one .geo.json file, by identifier. Reads the new format (`minecraft:geometry`, 1.12.0 and later) and the
 * old one (`"geometry.name"` or `"geometry.name:geometry.parent"` keys, 1.8.0 and 1.10.0); an old-format child copies its
 * parent's bones and replaces those with the same name.
 */
export function parseGeometryFile(json: unknown, known: Map<string, Geometry> = new Map()): Map<string, Geometry> {
  const out = new Map<string, Geometry>();
  if (!isObj(json)) return out;
  const list = json['minecraft:geometry'];
  if (Array.isArray(list)) {
    for (const g of list.filter(isObj)) {
      const d = isObj(g.description) ? g.description : {};
      const id = String(d.identifier ?? '');
      if (!id) continue;
      out.set(id, { id, textureWidth: Number(d.texture_width ?? 64), textureHeight: Number(d.texture_height ?? 64), bones: (Array.isArray(g.bones) ? g.bones : []).filter(isObj).map(parseBone) });
    }
    return out;
  }
  // A child may be written before its parent (models/mobs.json): wait for the parent while some other entry can still make progress.
  const pending = Object.entries(json).filter(([key, g]) => key.startsWith('geometry.') && isObj(g)) as [string, Obj][];
  const ready = (key: string) => {
    const parentId = key.split(':')[1];
    return !parentId || out.has(parentId) || known.has(parentId) || !pending.some(([k]) => k.split(':')[0] === parentId);
  };
  for (let guard = pending.length * pending.length + 1; pending.length && guard > 0; guard--) {
    const at = pending.findIndex(([key]) => ready(key));
    const [key, g] = pending.splice(at < 0 ? 0 : at, 1)[0];
    const [id, parentId] = key.split(':');
    const parent = parentId ? out.get(parentId) ?? known.get(parentId) : undefined;
    const raw = (Array.isArray(g.bones) ? g.bones : []).filter(isObj);
    const own = raw.map(parseBone);
    const bones = parent ? mergeBones(parent.bones, own, raw) : own;
    out.set(id, {
      id,
      textureWidth: Number(g.texturewidth ?? parent?.textureWidth ?? 64),
      textureHeight: Number(g.textureheight ?? parent?.textureHeight ?? 64),
      bones,
    });
  }
  return out;
}

const sameBox = (a: Cube, b: Cube) => a.origin.every((v, i) => v === b.origin[i]) && a.size.every((v, i) => v === b.size[i]) && a.inflate === b.inflate && JSON.stringify(a.rotation) === JSON.stringify(b.rotation);

/**
 * An old-format child on top of its parent's bones. A bone with the same name keeps what the child does not write (pivot,
 * rotation, ...) and gets the child's cubes ADDED to the parent's: a sheep's wool is the child, its face and skin the parent
 * (the game shows both), a witch's mole is the child and her nose the parent, an evoker's nose bone has no cubes of its own.
 * A child cube with the same box as a parent cube replaces it (the child's texture coordinates win), so nothing is drawn twice.
 */
function mergeBones(parent: Bone[], own: Bone[], raw: Obj[]): Bone[] {
  const merged = parent.map((pb) => {
    const i = own.findIndex((o) => o.name === pb.name);
    if (i < 0) return pb;
    const ob = own[i];
    const r = raw[i];
    return {
      ...pb,
      parent: 'parent' in r ? ob.parent : pb.parent,
      pivot: 'pivot' in r ? ob.pivot : pb.pivot,
      rotation: 'rotation' in r ? ob.rotation : pb.rotation,
      bindRotation: 'bind_pose_rotation' in r ? ob.bindRotation : pb.bindRotation,
      mirror: 'mirror' in r ? ob.mirror : pb.mirror,
      cubes: [...pb.cubes.filter((c) => !ob.cubes.some((k) => sameBox(c, k))), ...ob.cubes],
      locators: { ...pb.locators, ...ob.locators },
    };
  });
  return [...merged, ...own.filter((o) => !parent.some((pb) => pb.name === o.name))];
}

/**
 * What `this` is in a position channel of each bone (lower-case names): the pivot relative to the parent's pivot, a root bone
 * counting from (0, 24, 0), the top of a 24-pixel model. The game's own animations use it ("x - this" puts the bone at x).
 */
export function positionBase(geo: Geometry): Map<string, Vec3> {
  const byName = new Map(geo.bones.map((b) => [b.name.toLowerCase(), b]));
  return new Map(geo.bones.map((b) => {
    const parent = b.parent ? byName.get(b.parent.toLowerCase()) : undefined;
    const origin: Vec3 = parent ? parent.pivot : [0, 24, 0];
    return [b.name.toLowerCase(), [b.pivot[0] - origin[0], b.pivot[1] - origin[1], b.pivot[2] - origin[2]] as Vec3];
  }));
}
