/**
 * Draws the command block textures of the chain view (our own pixel art, 16 x 16) and a preview sheet.
 * Each of the three kinds has a FRONT face (where the signal leaves: a small round dot), a BACK face (where it enters: a big square) and a SIDE face with an
 * arrow that points to the front; the four faces around the front all use the side texture turned so that the arrow points forward.
 * Run: node scripts/gen-block-textures.ts   (writes design/textures/*.png)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

import { KINDS, commandBlockTextures, type Rgb, type Tex } from '../src/plugins/chains/textures.ts';

// ---- PNG output
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(w: number, h: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const toRgba = (t: Tex): Uint8Array => { const a = new Uint8Array(16 * 16 * 4); t.forEach((row, y) => row.forEach((c, x) => a.set([...c, 255], (y * 16 + x) * 4))); return a; };

// ---- preview: flat faces and orthographic cubes
type V3 = [number, number, number];
const SHEET_W = 1000;
const ROW_H = 190;
const canvas = new Uint8Array(SHEET_W * ROW_H * 3 * 4).fill(0);
for (let i = 0; i < canvas.length; i += 4) canvas.set([34, 36, 42, 255], i);
const put = (x: number, y: number, c: Rgb) => { if (x >= 0 && y >= 0 && x < SHEET_W && y < ROW_H * 3) canvas.set([...c, 255], (y * SHEET_W + x) * 4); };

function flat(t: Tex, ox: number, oy: number): void {
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) for (let dy = 0; dy < 8; dy++) for (let dx = 0; dx < 8; dx++) put(ox + x * 8 + dx, oy + y * 8 + dy, t[y][x]);
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function cube(tex: { front: Tex; back: Tex; side: Tex }, facing: V3, ox: number, oy: number, size: number): void {
  const view: V3 = [-1, -1.15, -1]; // looking from above, from +x +z
  const len = Math.hypot(...view);
  const d = view.map((v) => v / len) as V3;
  const right = [1, 0, -1].map((v) => v / Math.SQRT2) as V3;
  const up = cross(right, d);
  for (let py = -size; py <= size; py++) {
    for (let px = -size; px <= size; px++) {
      const sx = (px / size) * 1.0;
      const sy = (-py / size) * 1.0;
      const o: V3 = [0.5 + right[0] * sx + up[0] * sy - d[0] * 4, 0.5 + right[1] * sx + up[1] * sy - d[1] * 4, 0.5 + right[2] * sx + up[2] * sy - d[2] * 4];
      let t0 = -Infinity;
      let t1 = Infinity;
      let axis = 0;
      for (let a = 0; a < 3; a++) {
        const lo = (0 - o[a]) / d[a];
        const hi = (1 - o[a]) / d[a];
        const near = Math.min(lo, hi);
        const far = Math.max(lo, hi);
        if (near > t0) { t0 = near; axis = a; }
        t1 = Math.min(t1, far);
      }
      if (t0 > t1) continue;
      const hit = o.map((v, i) => v + d[i] * t0) as V3;
      const n: V3 = [0, 0, 0];
      n[axis] = d[axis] > 0 ? -1 : 1;
      let c: Rgb;
      const cell = (v: number) => Math.min(15, Math.max(0, Math.floor(v * 16)));
      if (dot(n, facing) > 0.5) c = tex.front[cell(1 - hit[(axis + 2) % 3])][cell(hit[(axis + 1) % 3])];
      else if (dot(n, facing) < -0.5) c = tex.back[cell(1 - hit[(axis + 2) % 3])][cell(hit[(axis + 1) % 3])];
      else {
        const e2 = facing; // the arrow points along the facing direction on this face
        const e1 = cross(e2, n);
        const rel = hit.map((v) => v - 0.5) as V3;
        const u = dot(rel, e1) + 0.5;
        const v = dot(rel, e2) + 0.5;
        c = tex.side[cell(1 - v)][cell(u)];
      }
      const shade = n[1] > 0 ? 1 : n[0] !== 0 ? 0.78 : 0.62;
      put(ox + px, oy + py, c.map((x) => Math.round(x * shade)) as Rgb);
    }
  }
}

mkdirSync('design/textures', { recursive: true });
let row = 0;
for (const name of Object.keys(KINDS) as (keyof typeof KINDS)[]) {
  const tex = commandBlockTextures(name);
  for (const [face, t] of Object.entries(tex)) writeFileSync(`design/textures/${name}_command_block_${face}.png`, png(16, 16, toRgba(t)));
  const y = row * ROW_H;
  flat(tex.front, 16, y + 30);
  flat(tex.back, 160, y + 30);
  flat(tex.side, 304, y + 30);
  cube(tex, [1, 0, 0], 520, y + 95, 70);
  cube(tex, [0, 0, 1], 700, y + 95, 70);
  cube(tex, [0, 1, 0], 880, y + 95, 70);
  row++;
}
writeFileSync('design/textures/preview.png', png(SHEET_W, ROW_H * 3, canvas));
console.log('wrote design/textures (3 kinds x front, back, side) and preview.png');
