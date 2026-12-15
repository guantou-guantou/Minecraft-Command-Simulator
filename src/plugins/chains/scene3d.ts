import type { Vec3 } from '../../language/types.ts';
import { cameraAxes, eyeOf, rayBox, rayThrough, toScreen, type Orbit } from '../../render/camera.ts';
import { batch, boxFrame, quad, quadUv, type Batches } from '../../render/mesh.ts';
import { blockFaces, type BlockInfo, type Link } from './model.ts';
import { KINDS, type Kind } from './textures.ts';

export const cbTexture = (kind: Kind, conditional: boolean, role: string) => `cb:${kind}:${conditional ? 1 : 0}:${role}`;
export const solidTexture = (hex: string) => `solid:${hex}`;
export const numberTexture = (n: number) => `num:${n}`;

export interface ChainSceneOptions {
  links: Link[] | null;
  ran: Set<string> | null;
  selected: {key: string; eye: Vec3} | null;
  step: string | null;
  /** False to draw only the outlines (on top of blocks that something else draws). */
  cubes?: boolean;
}

const LINK = { trigger: '#59e07a', blocked: '#ff9a3c' } as const;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const mid = (c: Vec3[]): Vec3 => [0, 1, 2].map((i) => c.reduce((s, p) => s + p[i], 0) / c.length) as Vec3;

/** A frame (four strips) lying just above a face, `width` blocks wide and inset by `inset` from its edge. */
/** An outline ring on a face: `edge` is how far out it starts (1 = the face edge), `width` its thickness; rings of different kinds use different `edge` so they sit side by side. */
function frame(out: Batches, corners: Vec3[], normal: Vec3, color: string, width: number, edge: number): void {
  const b = batch(out, solidTexture(color));
  const c = mid(corners);
  const lift = 0.006;
  const shrink = (p: Vec3, k: number): Vec3 => add(add(c, sub(p, c), k), normal, lift);
  const outer = corners.map((p) => shrink(p, edge));
  const inner = corners.map((p) => shrink(p, edge - width));
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    quad(b, [outer[i], outer[j], inner[j], inner[i]], [0, 0, 1, 1]);
  }
}

/** The command blocks as textured cubes, with the outlines of links, blocks that ran, the step and the selection. */
export function chainBatches(blocks: BlockInfo[], o: ChainSceneOptions): Batches {
  const out: Batches = new Map();
  const linkOf = new Map<string, Link['kind']>();
  for (const l of o.links ?? []) linkOf.set(l.from.join(','), l.kind);
  blocks.forEach((blk, i) => {
    for (const f of blockFaces(blk, i)) {
      if (o.cubes !== false) {
        const b = batch(out, cbTexture(blk.kind, blk.conditional && f.role === 'side', f.role));
        quadUv(b, f.corners, f.uv.map(([u, v]) => [u / 16, v / 16] as [number, number]));
      }
      const kind = f.role === 'front' ? linkOf.get(blk.key) : undefined;
      if (kind) frame(out, f.corners, f.normal, LINK[kind], 0.06, 0.96);
      if (o.ran?.has(blk.key)) frame(out, f.corners, f.normal, '#ffd34a', 0.06, 0.89);
      if (o.step === blk.key) frame(out, f.corners, f.normal, '#4aa3ff', 0.06, 0.82);
    }
    if (o.selected?.key === blk.key) {
      // Leave room for the link, execution and step rings inside the selection.
      boxFrame(out, blk.pos, add(blk.pos,[1,1,1]), solidTexture('#ffffff'), o.selected.eye, 0.02);
    }
  });
  return out;
}

/**
 * Number labels floating in front of the blocks (towards the camera), as camera-facing rectangles drawn on top of the scene:
 * a block that another block hides from the camera, or that is too small on screen, gets none.
 */
export function numberBatches(blocks: BlockInfo[], order: Map<string, number>, cam: Orbit, tanHalf: number, w: number, h: number, out: Batches = new Map(), badges?:ReadonlyMap<string,string>): Batches {
  const { right, up } = cameraAxes(cam);
  const eye = eyeOf(cam);
  blocks.forEach((blk, index) => {
    const n = order.get(blk.key);
    const badge=badges?.get(blk.key);
    if (n === undefined && !badge) return;
    const c: Vec3 = [blk.pos[0] + 0.5, blk.pos[1] + 0.5, blk.pos[2] + 0.5];
    const s = toScreen(cam, tanHalf, w, h, c);
    if (s.depth <= 0 || h / (2 * s.depth * tanHalf) < 16) return;
    const toEye = sub(eye, c);
    const len = Math.hypot(...toEye) || 1;
    const dir = toEye.map((v) => -v / len) as Vec3;
    if (blocks.some((o, j) => j !== index && (rayBox(eye, dir, o.pos, [o.pos[0] + 1, o.pos[1] + 1, o.pos[2] + 1]) ?? Infinity) < len - 0.8)) return;
    const centre = add(c, toEye, 0.8 / len);
    const half = 0.14;
    const corner = (x: number, y: number): Vec3 => add(add(centre, right, x * half), up, y * half);
    const q: Vec3[] = [corner(-1.6, 1), corner(1.6, 1), corner(1.6, -1), corner(-1.6, -1)];
    if (badge) {
      const scale=Math.max(1,Math.min(2.5, 48 * 2 * s.depth * tanHalf / h));
      const x=2.2*scale, y=1.2+2.9*scale;
      const corners=[corner(-x,y),corner(x,y),corner(x,1.2),corner(-x,1.2)];
      quadUv(batch(out,badge,undefined,undefined,true),corners,[[0,0],[1,0],[1,1],[0,1]]);
    }
    if(n!==undefined) quadUv(batch(out, numberTexture(n), undefined, undefined, true), q, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  });
  return out;
}

/** The index of the block under pixel (px, py), or null: the nearest block the ray from the camera hits. */
export function pickBlockAt(blocks: BlockInfo[], cam: Orbit, tanHalf: number, w: number, h: number, px: number, py: number): number | null {
  const { origin, dir } = rayThrough(cam, tanHalf, w, h, px, py);
  let best: number | null = null;
  let bestT = Infinity;
  blocks.forEach((b, i) => {
    const t = rayBox(origin, dir, b.pos, [b.pos[0] + 1, b.pos[1] + 1, b.pos[2] + 1]);
    if (t !== null && t < bestT) {
      bestT = t;
      best = i;
    }
  });
  return best;
}

/** The base colour of a kind (for the flat colour of tiny faces and the legend). */
export const kindColor = (k: Kind) => KINDS[k].base;
