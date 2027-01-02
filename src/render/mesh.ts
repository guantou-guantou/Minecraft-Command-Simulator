import type { Vec3 } from '../language/types.ts';
import type { Cube, FaceName, Geometry } from '../resources/geometry.ts';
import { bindMatrix, cubeCorners } from '../resources/skeleton.ts';
import { apply, mulAll, type Mat4 } from '../resources/mat4.ts';

/** Triangles that share one texture: positions (x, y, z) and texture coordinates (u, v in 0..1), three vertices each. */
export interface Batch {
  texture: string;
  positions: number[];
  uvs: number[];
  /** Colour the texture is multiplied by (grass, leaves, water). */
  tint?: [number, number, number];
  /** Below 1: drawn after the opaque batches, blended. */
  alpha?: number;
  /** Drawn last without a depth test (the selection outline). */
  overlay?: boolean;
}

export type Batches = Map<string, Batch>;

export const batch = (out: Batches, texture: string, tint?: [number, number, number], alpha?: number, overlay?: boolean): Batch => {
  const key = tint || alpha !== undefined || overlay ? `${texture}|${tint?.join(',') ?? ''}|${alpha ?? ''}|${overlay ? 'o' : ''}` : texture;
  let b = out.get(key);
  if (!b) out.set(key, (b = { texture, positions: [], uvs: [], tint, alpha, overlay }));
  return b;
};

/** A quad given as top-left, top-right, bottom-right, bottom-left (seen from outside) with the texture rectangle u1,v1 to u2,v2. */
export function quad(b: Batch, c: Vec3[], [u1, v1, u2, v2]: number[]): void {
  const uv = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]];
  for (const i of [0, 1, 2, 0, 2, 3]) {
    b.positions.push(...c[i]);
    b.uvs.push(...uv[i]);
  }
}

/** A quad with a texture coordinate (u, v in 0..1) for each corner, in the order of `c`. */
export function quadUv(b: Batch, c: Vec3[], uv: [number, number][]): void {
  for (const i of [0, 1, 2, 0, 2, 3]) {
    b.positions.push(...c[i]);
    b.uvs.push(...uv[i]);
  }
}

/**
 * The corners of each face of the box lo..hi, in the mirrored model space of skeleton.ts (x east, y up, z south),
 * as top-left, top-right, bottom-right, bottom-left seen from outside.
 */
export function faceCorners(lo: Vec3, hi: Vec3): Record<FaceName, Vec3[]> {
  const [x0, y0, z0] = lo;
  const [x1, y1, z1] = hi;
  return {
    north: [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]],
    south: [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]],
    east: [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]],
    west: [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]],
    up: [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
    down: [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]],
  };
}

/** Texture rectangles (pixels) of the faces of a cube, from box UV (the layout Blockbench uses) or per-face UV. */
export function cubeUvs(c: Cube): Partial<Record<FaceName, number[]>> {
  if (!Array.isArray(c.uv)) {
    const out: Partial<Record<FaceName, number[]>> = {};
    const [w, h, d] = c.size;
    const own: Record<FaceName, [number, number]> = { east: [d, h], west: [d, h], north: [w, h], south: [w, h], up: [w, d], down: [w, d] };
    for (const [f, e] of Object.entries(c.uv)) {
      const size = e!.size ?? own[f as FaceName];
      out[f as FaceName] = [e!.uv[0], e!.uv[1], e!.uv[0] + size[0], e!.uv[1] + size[1]];
    }
    return out;
  }
  const [u, v] = c.uv;
  const [w, h, d] = c.size.map((s) => Math.floor(s));
  const out: Record<FaceName, number[]> = {
    east: [u, v + d, u + d, v + d + h],
    north: [u + d, v + d, u + d + w, v + d + h],
    west: [u + d + w, v + d, u + d + w + d, v + d + h],
    south: [u + d + w + d, v + d, u + d + w + d + w, v + d + h],
    up: [u + d + w, v + d, u + d, v],
    down: [u + d + w + w, v, u + d + w, v + d],
  };
  if (!c.mirror) return out;
  const flipU = ([a, b, c2, e]: number[]) => [c2, b, a, e];
  return { east: flipU(out.west), west: flipU(out.east), north: flipU(out.north), south: flipU(out.south), up: flipU(out.up), down: flipU(out.down) };
}

/** The triangles of every visible cube of `geo`, posed by `bones` (model space) and moved by `world`. */
export function geometryBatches(geo: Geometry, bones: Map<string, Mat4>, world: Mat4, texture: string, hidden: Set<string> = new Set(), out: Batches = new Map(), alpha?: number): Batches {
  const b = batch(out, texture, undefined, alpha);
  const byName = new Map(geo.bones.map((x) => [x.name.toLowerCase(), x]));
  const isHidden = (name: string, depth = 0): boolean => {
    if (hidden.has(name)) return true;
    const parent = byName.get(name)?.parent?.toLowerCase();
    return !!parent && depth < 64 && isHidden(parent, depth + 1);
  };
  for (const bone of geo.bones) {
    const key = bone.name.toLowerCase();
    if (isHidden(key)) continue;
    const m = mulAll(world, bones.get(key)!, bindMatrix(bone));
    for (const c of bone.cubes) {
      const pts = cubeCorners(c).map((p) => apply(m, p));
      const lo = [0, 1, 2].map((i) => (i === 0 ? -(c.origin[0] + c.size[0]) : c.origin[i]) - c.inflate) as Vec3;
      const hi = [0, 1, 2].map((i) => (i === 0 ? -c.origin[0] : c.origin[i] + c.size[i]) + c.inflate) as Vec3;
      const at = (p: Vec3) => pts[(p[0] === lo[0] ? 0 : 4) + (p[1] === lo[1] ? 0 : 2) + (p[2] === lo[2] ? 0 : 1)];
      const faces = faceCorners(lo, hi);
      const uvs = cubeUvs(c);
      const own = Array.isArray(c.uv) ? null : c.uv;
      for (const f of Object.keys(faces) as FaceName[]) {
        const r = uvs[f];
        if (!r) continue;
        const [u1, v1, u2, v2] = [r[0] / geo.textureWidth, r[1] / geo.textureHeight, r[2] / geo.textureWidth, r[3] / geo.textureHeight];
        const turn = own?.[f]?.rotate;
        if (turn === 1) quadUv(b, faces[f].map(at), [[u1, v2], [u1, v1], [u2, v1], [u2, v2]]);
        else if (turn === 2) quadUv(b, faces[f].map(at), [[u1, v1], [u1, v2], [u2, v2], [u2, v1]]);
        else quad(b, faces[f].map(at), [u1, v1, u2, v2]);
      }
    }
  }
  return out;
}

/** A unit block (-0.5..0.5) moved by `m`, one texture per face (north is -z). */
export function blockBatches(m: Mat4, faces: Record<FaceName, string>, out: Batches = new Map(), only?: ReadonlySet<FaceName>, alpha?: number): Batches {
  const corners = faceCorners([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]);
  for (const f of Object.keys(corners) as FaceName[]) if (!only || only.has(f)) quad(batch(out, faces[f], undefined, alpha), corners[f].map((p) => apply(m, p)), [0, 0, 1, 1]);
  return out;
}

/** A flat item icon in the x-y plane of `m`, seen from both sides. */
export function spriteBatches(m: Mat4, texture: string, out: Batches = new Map()): Batches {
  quad(batch(out, texture), ([[-0.5, 0.5, 0], [0.5, 0.5, 0], [0.5, -0.5, 0], [-0.5, -0.5, 0]] as Vec3[]).map((p) => apply(m, p)), [0, 0, 1, 1]);
  return out;
}

const UV_OF: Record<FaceName, (p: Vec3) => [number, number]> = {
  north: (p) => [1 - p[0], 1 - p[1]], south: (p) => [p[0], 1 - p[1]], east: (p) => [1 - p[2], 1 - p[1]], west: (p) => [p[2], 1 - p[1]],
  up: (p) => [p[0], p[2]], down: (p) => [p[0], 1 - p[2]],
};

/**
 * A box (cell coordinates 0..1) of the block at `cell`, with the texture of each face cut out the way the game does it: the
 * face shows the part of the texture its position inside the cell covers. `skip` leaves faces out.
 */
export function boxBatches(cell: Vec3, lo: Vec3, hi: Vec3, faces: Record<FaceName, string>, skip: Set<FaceName>, out: Batches, tint?: [number, number, number], alpha?: number, edge?: string, tintAll = false): void {
  const corners = faceCorners(lo, hi);
  for (const f of Object.keys(corners) as FaceName[]) {
    if (skip.has(f)) continue;
    const thin = f === 'up' || f === 'down' || (f === 'north' || f === 'south' ? hi[0] - lo[0] : hi[2] - lo[2]) <= 3 / 16 + 1e-9;
    const b = batch(out, edge && thin ? edge : faces[f], tintAll || f === 'up' ? tint : undefined, alpha);
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const p = corners[f][i];
      b.positions.push(p[0] + cell[0], p[1] + cell[1], p[2] + cell[2]);
      b.uvs.push(...UV_OF[f](p));
    }
  }
}

/** Two crossed vertical planes through the cell's diagonals, seen from both sides. */
export function crossBatches(cell: Vec3, texture: string, out: Batches, tint?: [number, number, number]): void {
  const b = batch(out, texture, tint);
  const planes: Vec3[][] = [[[0, 1, 0], [1, 1, 1], [1, 0, 1], [0, 0, 0]], [[1, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 0]]];
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (const q of planes) {
    for (const order of [[0, 1, 2, 0, 2, 3], [0, 2, 1, 0, 3, 2]]) {
      for (const i of order) {
        b.positions.push(q[i][0] + cell[0], q[i][1] + cell[1], q[i][2] + cell[2]);
        b.uvs.push(...uv[i]);
      }
    }
  }
}

// Draw only camera-facing strips, even for hollow models and translucent blocks.
// Lift each face along its normal to avoid z-fighting without widening the box
// into adjacent cells. The ordinary depth test handles foreground occluders.
export function boxFrame(out: Batches, lo: Vec3, hi: Vec3, texture: string, eye: Vec3, width = 0.04): void {
  const b = batch(out, texture);
  const w = Math.min(width, (hi[0]-lo[0])/3, (hi[1]-lo[1])/3, (hi[2]-lo[2])/3);
  const corners = faceCorners(lo, hi);
  const faces: [FaceName, number, number][] = [
    ['west',0,-1], ['east',0,1], ['down',1,-1], ['up',1,1], ['north',2,-1], ['south',2,1],
  ];
  for (const [f, axis, sign] of faces) {
    const c = corners[f];
    if ((eye[axis] - c[0][axis]) * sign <= 0) continue;
    for (const p of c) p[axis] += sign * 0.004;
    const mid: Vec3 = [0, 1, 2].map((i) => (c[0][i] + c[1][i] + c[2][i] + c[3][i]) / 4) as Vec3;
    const inner = c.map((p) => [0, 1, 2].map((i) => p[i] + Math.sign(mid[i] - p[i]) * (Math.abs(mid[i] - p[i]) > 1e-9 ? w : 0)) as Vec3);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      quad(b, [c[i], c[j], inner[j], inner[i]], [0, 0, 1, 1]);
    }
  }
}

/** Blended batches in the order in which to draw them. */
export interface BlendOrder {
  /**
   * true: `batches` are runs cut out of the given ones, new objects in every call, so nothing can be kept for them between frames.
   * false: too many triangles to sort; `batches` are the given ones, which the scene keeps between frames.
   */
  sorted: boolean;
  batches: Batch[];
}

/**
 * The blended triangles of several batches in one list ordered far to near from `eye`, cut into runs that share a texture and
 * tint, so blending looks right where translucent faces overlap. With more than `max` triangles the order is left as it is.
 */
export function orderBlended(batches: Batch[], eye: Vec3, max = 30000): BlendOrder {
  const total = batches.reduce((n, b) => n + b.positions.length / 9, 0);
  if (total > max) return { sorted: false, batches };
  const tris: { b: Batch; i: number; d: number }[] = [];
  for (const b of batches) {
    for (let i = 0; i < b.positions.length / 9; i++) {
      const o = i * 9;
      const cx = (b.positions[o] + b.positions[o + 3] + b.positions[o + 6]) / 3 - eye[0];
      const cy = (b.positions[o + 1] + b.positions[o + 4] + b.positions[o + 7]) / 3 - eye[1];
      const cz = (b.positions[o + 2] + b.positions[o + 5] + b.positions[o + 8]) / 3 - eye[2];
      tris.push({ b, i, d: cx * cx + cy * cy + cz * cz });
    }
  }
  tris.sort((p, q) => q.d - p.d);
  const out: Batch[] = [];
  let src: Batch | null = null;
  let cur: Batch | null = null;
  for (const t of tris) {
    if (!cur || src !== t.b) {
      cur = { texture: t.b.texture, positions: [], uvs: [], tint: t.b.tint, alpha: t.b.alpha, overlay: t.b.overlay };
      src = t.b;
      out.push(cur);
    }
    cur.positions.push(...t.b.positions.slice(t.i * 9, t.i * 9 + 9));
    cur.uvs.push(...t.b.uvs.slice(t.i * 6, t.i * 6 + 6));
  }
  return { sorted: true, batches: out };
}

/** The batches of `orderBlended` alone. */
export const sortFarToNear = (batches: Batch[], eye: Vec3, max?: number): Batch[] => orderBlended(batches, eye, max).batches;
