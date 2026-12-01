import { visibleFaces, type BlockInfo, type DrawnFace, type Link, type Role } from './model.ts';
import { commandBlockTextures, KINDS, type Kind, type Tex } from './textures.ts';
import type { Vec3 } from '../../language/types.ts';
import type { View } from '../particles/project.ts';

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
 * Draws a 16 x 16 image onto the quad `pts` (texture positions `uv`) with one affine map fixed by three corners: the quad is drawn as
 * a parallelogram. That is exact for a straight view and close for the perspective of small cubes, and it needs no clipping, which
 * is what makes the view fast (a clip per face took seconds for a thousand blocks).
 */
function textured(g: CanvasRenderingContext2D, img: HTMLCanvasElement, pts: P[], uv: [number, number][]): void {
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
  g.drawImage(img, 0, 0);
  g.setTransform(1, 0, 0, 1, 0, 0);
}
const poly = (g: CanvasRenderingContext2D, pts: P[]) => {
  g.beginPath();
  pts.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
  g.closePath();
};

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
}

/** Draws the command blocks with their textures; returns the faces that were drawn (far to near) for picking. */
export function drawScene(g: CanvasRenderingContext2D, w: number, h: number, blocks: BlockInfo[], center: Vec3, view: View, radius: number, o: SceneOptions): DrawnFace[] {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#141414';
  g.fillRect(0, 0, w, h);
  g.imageSmoothingEnabled = false;
  const drawn = visibleFaces(blocks, center, view, w, h, radius);
  const linkOf = new Map<string, Link['kind']>();
  for (const l of o.links ?? []) linkOf.set(l.from.join(','), l.kind);
  for (const d of drawn) {
    const b = blocks[d.face.block];
    const xs = d.pts.map((p) => p.x);
    const size = Math.max(Math.max(...xs) - Math.min(...xs), 1);
    if (size < 7) {
      poly(g, d.pts);
      g.fillStyle = rgb(KINDS[b.kind].base, SHADE(d.face.normal));
      g.fill();
    } else {
      textured(g, textureCanvas(b.kind, b.conditional && d.face.role === 'side', d.face.role), d.pts, d.face.uv);
      const dark = 1 - SHADE(d.face.normal);
      if (dark > 0) {
        poly(g, d.pts);
        g.fillStyle = `rgba(0,0,0,${dark * 0.55})`;
        g.fill();
      }
    }
  }
  const stroke = (d: DrawnFace, color: string, width: number) => {
    poly(g, d.pts);
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  };
  for (const d of drawn) {
    const b = blocks[d.face.block];
    const kind = d.face.role === 'front' ? linkOf.get(b.key) : undefined;
    if (kind) stroke(d, kind === 'trigger' ? '#59e07a' : '#ff9a3c', 3);
    if (o.ran?.has(b.key)) stroke(d, '#ffd34a', 2);
    if (o.step === b.key) stroke(d, '#4aa3ff', 3);
    if (o.selected === b.key) stroke(d, '#ffffff', 2.5);
  }
  if (o.order) {
    const nearest = new Map<number, DrawnFace>();
    for (const d of drawn) nearest.set(d.face.block, d);
    g.font = 'bold 12px Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const [i, d] of nearest) {
      const n = o.order.get(blocks[i].key);
      const xs = d.pts.map((p) => p.x);
      if (n === undefined || Math.max(...xs) - Math.min(...xs) < 16) continue;
      const cx = d.pts.reduce((s, p) => s + p.x / 4, 0);
      const cy = d.pts.reduce((s, p) => s + p.y / 4, 0);
      const text = String(n);
      const tw = g.measureText(text).width + 6;
      g.fillStyle = 'rgba(0,0,0,0.7)';
      g.fillRect(cx - tw / 2, cy - 8, tw, 16);
      g.fillStyle = '#ffd34a';
      g.fillText(text, cx, cy);
    }
    g.textAlign = 'start';
    g.textBaseline = 'alphabetic';
  }
  return drawn;
}