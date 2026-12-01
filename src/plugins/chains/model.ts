import type { Dir, Vec3 } from '../../language/types.ts';
import { DIRS, DIR_ID, DIR_VEC } from '../../language/types.ts';
import { COMMAND_BLOCK_MODE } from '../../engine/world.ts';
import type { Simulation } from '../../engine/simulation.ts';
import { project, type View } from '../particles/project.ts';
import { KIND_OF_MODE, type Kind } from './textures.ts';

export interface BlockInfo {
  key: string;
  pos: Vec3;
  kind: Kind;
  facing: Dir;
  conditional: boolean;
  command: string;
  delay: number;
  power: string;
  line: number;
  /** The chain (and the position in it) that declared this block; null for a block that something else placed. */
  chain: string | null;
  index: number;
}

/** The camera the view starts with: from above, turned a little (a positive pitch looks from below). */
export const HOME_VIEW: View = { yaw: 0.6, pitch: -0.5, zoom: 1 };

export const keyOf = (p: Vec3) => p.join(',');
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Every command block in the world, with the chain that declared it. */
export function collectBlocks(sim: Simulation): BlockInfo[] {
  const declared = new Map<string, { chain: string; index: number }>();
  for (const c of sim.program.chains) c.nodes.forEach((n, index) => n.pos && declared.set(keyOf(n.pos), { chain: c.name, index }));
  const out: BlockInfo[] = [];
  for (const [key, data] of sim.world.blocks) {
    const mode = COMMAND_BLOCK_MODE[data.id];
    if (!mode) continue;
    const pos = key.split(',').map(Number) as Vec3;
    const facing = DIRS.find((d) => DIR_ID[d] === data.states.facing_direction) ?? 'east';
    const d = declared.get(key);
    out.push({
      key, pos, kind: KIND_OF_MODE[mode], facing, conditional: data.states.conditional_bit === true,
      command: data.cb?.command ?? '', delay: data.cb?.delay ?? 0, power: data.cb?.power ?? 'needs_redstone', line: data.cb?.line ?? 0,
      chain: d?.chain ?? null, index: d?.index ?? -1,
    });
  }
  return out.sort((a, b) => a.pos[1] - b.pos[1] || a.pos[2] - b.pos[2] || a.pos[0] - b.pos[0]);
}

export interface Link {
  from: Vec3;
  to: Vec3;
  /** trigger: the block in front is a chain command block, so it will run after this one; blocked: it is another kind of command block, which a chain cannot trigger. */
  kind: 'trigger' | 'blocked';
}

/** The arrows between command blocks: what each block triggers when it has run. Cells that are not command blocks give no link. */
export function linksOf(blocks: BlockInfo[]): Link[] {
  const at = new Map(blocks.map((b) => [b.key, b]));
  const out: Link[] = [];
  for (const b of blocks) {
    const to = add(b.pos, DIR_VEC[b.facing]);
    const target = at.get(keyOf(to));
    if (target) out.push({ from: b.pos, to, kind: target.kind === 'chain' ? 'trigger' : 'blocked' });
  }
  return out;
}

export type Role = 'front' | 'back' | 'side';

export interface Face {
  block: number;
  normal: Vec3;
  role: Role;
  /** The four corners in the world, counter-clockwise seen from outside, and the texture position (0..16) of each. */
  corners: Vec3[];
  uv: [number, number][];
}

const NORMALS: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** The six faces of a block. The arrow of a side face points along the facing of the block; the front and back are symmetric. */
export function blockFaces(b: BlockInfo, block: number): Face[] {
  const f = DIR_VEC[b.facing];
  const center: Vec3 = [b.pos[0] + 0.5, b.pos[1] + 0.5, b.pos[2] + 0.5];
  return NORMALS.map((n) => {
    const role: Role = dot(n, f) > 0.5 ? 'front' : dot(n, f) < -0.5 ? 'back' : 'side';
    const axis = n.findIndex((v) => v !== 0);
    const t1: Vec3 = [0, 0, 0];
    const t2: Vec3 = [0, 0, 0];
    t1[(axis + 1) % 3] = 1;
    t2[(axis + 2) % 3] = 1;
    const sign = dot(cross(t1, t2), n) > 0 ? 1 : -1;
    if (sign < 0) t1[(axis + 1) % 3] = -1;
    const e2: Vec3 = role === 'side' ? f : t2;
    const e1 = cross(e2, n);
    const corners: Vec3[] = [];
    const uv: [number, number][] = [];
    for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const rel: Vec3 = [n[0] * 0.5 + t1[0] * a * 0.5 + t2[0] * c * 0.5, n[1] * 0.5 + t1[1] * a * 0.5 + t2[1] * c * 0.5, n[2] * 0.5 + t1[2] * a * 0.5 + t2[2] * c * 0.5];
      corners.push(add(center, rel));
      uv.push([(dot(rel, e1) + 0.5) * 16, (0.5 - dot(rel, e2)) * 16]);
    }
    return { block, normal: n, role, corners, uv };
  });
}

export interface DrawnFace {
  face: Face;
  /** Screen position of the four corners. */
  pts: { x: number; y: number }[];
  depth: number;
}

const area = (p: { x: number; y: number }[]) => p.reduce((s, a, i) => s + (a.x * p[(i + 1) % p.length].y - p.at(i + 1 - p.length)!.x * a.y), 0) / 2;

/** The faces that can be seen from the camera, far to near (painter's order). */
export function visibleFaces(blocks: BlockInfo[], center: Vec3, view: View, w: number, h: number, radius: number, cam = 4): DrawnFace[] {
  const out: (DrawnFace & { order: number })[] = [];
  blocks.forEach((b, i) => {
    const mid = project([b.pos[0] + 0.5, b.pos[1] + 0.5, b.pos[2] + 0.5], center, view, w, h, radius, cam);
    for (const face of blockFaces(b, i)) {
      const q = face.corners.map((c) => project(c, center, view, w, h, radius, cam));
      const pts = q.map((p) => ({ x: p.x, y: p.y }));
      if (area(pts) <= 0) continue;
      out.push({ face, pts, depth: mid.depth, order: i });
    }
  });
  return out.sort((a, b) => b.depth - a.depth || a.order - b.order);
}

const inside = (p: { x: number; y: number }, poly: { x: number; y: number }[]) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};

/** The block under a screen position: the nearest visible face that contains it (`drawn` is in far-to-near order). */
export function pickBlock(drawn: DrawnFace[], x: number, y: number): number | null {
  for (let i = drawn.length - 1; i >= 0; i--) if (inside({ x, y }, drawn[i].pts)) return drawn[i].face.block;
  return null;
}

/** How far the camera is, in radii of the view, for the three perspective strengths (the default is the middle one). */
export const PERSPECTIVE = { strong: 4, mid: 8, weak: 16 } as const;
export type Perspective = keyof typeof PERSPECTIVE;

/**
 * The size of the drawing for the width the panel has. It follows the panel in steps of 16 pixels and only changes when the new
 * width differs by 24 or more, so a scroll bar that comes and goes cannot make it flip between two sizes.
 */
export function canvasSize(prev: { w: number; h: number }, avail: number): { w: number; h: number } {
  const w = Math.max(304, Math.floor(avail / 16) * 16);
  return Math.abs(w - prev.w) < 24 ? prev : { w, h: Math.round(w * 0.75) };
}
