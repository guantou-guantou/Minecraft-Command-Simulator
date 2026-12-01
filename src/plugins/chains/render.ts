import { visibleFaces, type BlockInfo, type DrawnFace, type Link, type Role } from './model.ts';
import { commandBlockTextures, KINDS, type Kind, type Tex } from './textures.ts';
import type { Vec3 } from '../../language/types.ts';
import { project, type View } from '../particles/project.ts';

const cache = new Map<string, HTMLCanvasElement>();

/** The texture as a 16 x 16 canvas (made once per kind, face and conditional flag). */
function textureCanvas(kind: Kind, conditional: boolean, role: Role): HTMLCanvasElement {
  const key = `${kind}:${conditional}:${role}`;
  let c = cache.get(key);
  if (!c) {
    const tex: Tex = commandBlockTextures(kind, conditional)[role];
    c = document.createElement('canvas');
    c.width = 16;
    c.height = 16;
    const g = c.getContext('2d')!;
    const img = g.createImageData(16, 16);
    tex.forEach((row, y) => row.forEach((p, x) => img.data.set([...p, 255], (y * 16 + x) * 4)));
    g.putImageData(img, 0, 0);
    cache.set(key, c);
  }
  return c;
}

type P = { x: number; y: number };

/**
 * Draws a part of a 16 x 16 image onto the quad `pts` (texture positions `uv`) with one affine map fixed by three corners, so the
 * quad is drawn as a parallelogram; only the texture rectangle `rect` is drawn, so no clipping is needed (a clip per face took
 * seconds for a thousand blocks).
 */
function textured(g: CanvasRenderingContext2D, img: HTMLCanvasElement, pts: P[], uv: [number, number][], rect: [number, number, number, number]): void {
  const [a, b, c] = [0, 1, 3];
  const dt1 = [uv[b][0] - uv[a][0], uv[b][1] - uv[a][1]];
  const dt2 = [uv[c][0] - uv[a][0], uv[c][1] - uv[a][1]];
  const dp1 = [pts[b].x - pts[a].x, pts[b].y - pts[a].y];
  const dp2 = [pts[c].x - pts[a].x, pts[c].y - pts[a].y];
  const det = dt1[0] * dt2[1] - dt1[1] * dt2[0];
  if (Math.abs(det) < 1e-9) return;
  const m11 = (dp1[0] * dt2[1] - dp2[0] * dt1[1]) / det;
  const m12 = (dp2[0] * dt1[0] - dp1[0] * dt2[0]) / det;
  const m21 = (dp1[1] * dt2[1] - dp2[1] * dt1[1]) / det;
  const m22 = (dp2[1] * dt1[0] - dp1[1] * dt2[0]) / det;
  g.setTransform(m11, m21, m12, m22, pts[a].x - m11 * uv[a][0] - m12 * uv[a][1], pts[a].y - m21 * uv[a][0] - m22 * uv[a][1]);
  g.drawImage(img, rect[0], rect[1], rect[2], rect[3], rect[0], rect[1], rect[2], rect[3]);
  g.setTransform(1, 0, 0, 1, 0, 0);
}

const poly = (g: CanvasRenderingContext2D, pts: P[]) => {
  g.beginPath();
  pts.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
  g.closePath();
};
const polyArea = (p: P[]) => Math.abs(p.reduce((s, a, i) => s + (a.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * a.y), 0) / 2);
const lerp3 = (a: Vec3, b: Vec3, c: Vec3, u: number, v: number): Vec3 => [a[0] + (b[0] - a[0]) * u + (c[0] - a[0]) * v, a[1] + (b[1] - a[1]) * u + (c[1] - a[1]) * v, a[2] + (b[2] - a[2]) * u + (c[2] - a[2]) * v];

const SHADE = (n: Vec3) => (n[1] > 0 ? 1 : n[1] < 0 ? 0.5 : n[0] !== 0 ? 0.8 : 0.65);
const rgb = (c: [number, number, number], k: number) => `rgb(${Math.round(c[0] * k)},${Math.round(c[1] * k)},${Math.round(c[2] * k)})`;

export interface SceneOptions {
  /** Outline the front face in green (it triggers a chain block) or orange (the next block is another kind of command block). */
  links: Link[] | null;
  ran: Set<string> | null;
  selected: string | null;
  /** The order the blocks ran in the last tick (cell -> 1, 2, 3, ...); drawn as numbers on the blocks. */
  order: Map<string, number> | null;
  /** The block the last step ran (outlined in blue). */
  step: string | null;
  /** How far the camera is, in radii of the view (see PERSPECTIVE). */
  cam: number;
}

/**
 * Draws the command blocks with their textures; returns the faces that were drawn (far to near) for picking. Outlines and numbers
 * are drawn right after the block they belong to, so a nearer block covers them; only the selected block is outlined on top.
 */
export function drawScene(g: CanvasRenderingContext2D, w: number, h: number, blocks: BlockInfo[], center: Vec3, view: View, radius: number, o: SceneOptions): DrawnFace[] {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#141414';
  g.fillRect(0, 0, w, h);
  g.imageSmoothingEnabled = false;
  const drawn = visibleFaces(blocks, center, view, w, h, radius, o.cam);
  const linkOf = new Map<string, Link['kind']>();
  for (const l of o.links ?? []) linkOf.set(l.from.join(','), l.kind);
  /** Outlines a face a little inside its edge, so a face seen almost edge-on cannot grow spikes; faces that are too thin get a dot instead. */
  const stroke = (pts: P[], color: string, width: number) => {
    const cx = pts.reduce((s, p) => s + p.x / pts.length, 0);
    const cy = pts.reduce((s, p) => s + p.y / pts.length, 0);
    if (polyArea(pts) < 60) {
      if (polyArea(pts) >= 6) {
        g.beginPath();
        g.arc(cx, cy, 2.5, 0, Math.PI * 2);
        g.fillStyle = color;
        g.fill();
      }
      return;
    }
    poly(g, pts.map((p) => ({ x: cx + (p.x - cx) * 0.86, y: cy + (p.y - cy) * 0.86 })));
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  };
  const face = (d: DrawnFace) => {
    const b = blocks[d.face.block];
    const xs = d.pts.map((p) => p.x);
    const ys = d.pts.map((p) => p.y);
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const flat = size < 7 || polyArea(d.pts) < 10;
    if (flat) {
      poly(g, d.pts);
      g.fillStyle = rgb(KINDS[b.kind].base, SHADE(d.face.normal));
      g.fill();
      return;
    }
    const img = textureCanvas(b.kind, b.conditional && d.face.role === 'side', d.face.role);
    const n = size < 24 ? 1 : size < 60 ? 2 : size < 120 ? 4 : 8;
    const [c0, c1, , c3] = d.face.corners;
    const lattice: P[][] = [];
    for (let j = 0; j <= n; j++) {
      lattice.push([]);
      for (let i = 0; i <= n; i++) {
        const q = project(lerp3(c0, c1, c3, i / n, j / n), center, view, w, h, radius, o.cam);
        lattice[j].push({ x: q.x, y: q.y });
      }
    }
    const [u0, u1, , u3] = d.face.uv;
    const at = (i: number, j: number): [number, number] => [u0[0] + (u1[0] - u0[0]) * (i / n) + (u3[0] - u0[0]) * (j / n), u0[1] + (u1[1] - u0[1]) * (i / n) + (u3[1] - u0[1]) * (j / n)];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const uv = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)] as [number, number][];
        const x0 = Math.max(0, Math.min(...uv.map((p) => p[0])) - 0.12);
        const x1 = Math.min(16, Math.max(...uv.map((p) => p[0])) + 0.12);
        const y0 = Math.max(0, Math.min(...uv.map((p) => p[1])) - 0.12);
        const y1 = Math.min(16, Math.max(...uv.map((p) => p[1])) + 0.12);
        textured(g, img, [lattice[j][i], lattice[j][i + 1], lattice[j + 1][i + 1], lattice[j + 1][i]], uv, [x0, y0, x1 - x0, y1 - y0]);
      }
    }
    const dark = 1 - SHADE(d.face.normal);
    if (dark > 0) {
      poly(g, d.pts);
      g.fillStyle = `rgba(0,0,0,${dark * 0.55})`;
      g.fill();
    }
  };
  g.font = 'bold 12px Consolas, monospace';
  for (let from = 0; from < drawn.length; ) {
    let to = from;
    while (to < drawn.length && drawn[to].face.block === drawn[from].face.block) to++;
    const group = drawn.slice(from, to);
    const b = blocks[group[0].face.block];
    for (const d of group) face(d);
    for (const d of group) {
      const kind = d.face.role === 'front' ? linkOf.get(b.key) : undefined;
      if (kind) stroke(d.pts, kind === 'trigger' ? '#59e07a' : '#ff9a3c', 3);
      if (o.ran?.has(b.key)) stroke(d.pts, '#ffd34a', 2);
      if (o.step === b.key) stroke(d.pts, '#4aa3ff', 3);
    }
    const n = o.order?.get(b.key);
    const best = group.reduce((m, d) => (polyArea(d.pts) > polyArea(m.pts) ? d : m), group[0]);
    const xs = best.pts.map((p) => p.x);
    if (n !== undefined && Math.max(...xs) - Math.min(...xs) >= 16) {
      const cx = best.pts.reduce((s, p) => s + p.x / 4, 0);
      const cy = best.pts.reduce((s, p) => s + p.y / 4, 0);
      const tw = g.measureText(String(n)).width + 6;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = 'rgba(0,0,0,0.7)';
      g.fillRect(cx - tw / 2, cy - 8, tw, 16);
      g.fillStyle = '#ffd34a';
      g.fillText(String(n), cx, cy);
      g.textAlign = 'start';
      g.textBaseline = 'alphabetic';
    }
    from = to;
  }
  for (const d of drawn) if (o.selected === blocks[d.face.block].key) stroke(d.pts, '#ffffff', 2.5);
  return drawn;
}