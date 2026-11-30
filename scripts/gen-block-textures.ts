/**
 * Draws the command block textures of the chain view (our own pixel art, 16 x 16) and a preview sheet.
 * Each of the three kinds has a FRONT face (where the signal leaves), a BACK face (where it enters) and a SIDE face with an
 * arrow that points to the front; the four faces around the front all use the side texture turned so that the arrow points forward.
 * Run: node scripts/gen-block-textures.ts   (writes design/textures/*.png)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

type Rgb = [number, number, number];
type Tex = Rgb[][];
const KINDS: Record<string, { base: Rgb; light: Rgb; dark: Rgb }> = {
  impulse: { base: [214, 126, 44], light: [240, 170, 92], dark: [138, 74, 22] },
  chain: { base: [78, 160, 98], light: [120, 204, 140], dark: [38, 98, 56] },
  repeat: { base: [128, 92, 190], light: [172, 138, 230], dark: [78, 52, 134] },
};
const WHITE: Rgb = [250, 250, 250];

const blank = (c: Rgb): Tex => Array.from({ length: 16 }, () => Array.from({ length: 16 }, () => [...c] as Rgb));
const hash = (x: number, y: number) => ((x * 73856093) ^ (y * 19349663)) >>> 0;
function speckle(t: Tex, base: Rgb, light: Rgb, dark: Rgb): void {
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const h = hash(x, y) % 11;
      t[y][x] = h === 0 ? light : h === 1 ? dark : base;
    }
  }
}
function border(t: Tex, c: Rgb): void {
  for (let i = 0; i < 16; i++) t[0][i] = t[15][i] = t[i][0] = t[i][15] = c;
}

/** Arrow pointing up (toward the front), white with a dark outline. */
function side(k: (typeof KINDS)[string]): Tex {
  const t = blank(k.base);
  speckle(t, k.base, k.light, k.dark);
  const arrow = new Set<string>();
  for (let y = 2; y <= 7; y++) for (let x = 8 - (y - 1); x <= 7 + (y - 1); x++) arrow.add(`${x},${y}`);
  for (let y = 8; y <= 13; y++) for (let x = 6; x <= 9; x++) arrow.add(`${x},${y}`);
  const edge = new Set<string>();
  for (const key of arrow) {
    const [x, y] = key.split(',').map(Number);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) if (!arrow.has(`${x + dx},${y + dy}`)) edge.add(`${x + dx},${y + dy}`);
  }
  for (const key of edge) { const [x, y] = key.split(',').map(Number); if (x >= 1 && x <= 14 && y >= 1 && y <= 14) t[y][x] = k.dark; }
  for (const key of arrow) { const [x, y] = key.split(',').map(Number); t[y][x] = WHITE; }
  border(t, k.dark);
  return t;
}

/** The face the signal leaves: a bright face with a framed, glowing opening. */
function front(k: (typeof KINDS)[string]): Tex {
  const t = blank(k.light);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (hash(x, y) % 9 === 0) t[y][x] = k.base;
  for (let y = 2; y <= 13; y++) for (let x = 2; x <= 13; x++) t[y][x] = WHITE;
  for (let y = 3; y <= 12; y++) for (let x = 3; x <= 12; x++) t[y][x] = k.dark;
  for (let y = 5; y <= 10; y++) for (let x = 5; x <= 10; x++) t[y][x] = k.light;
  for (let y = 6; y <= 9; y++) for (let x = 6; x <= 9; x++) t[y][x] = WHITE;
  border(t, k.dark);
  return t;
}

/** The face the signal enters: dark and plain, with a small inlet. */
function back(k: (typeof KINDS)[string]): Tex {
  const t = blank(k.dark);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (hash(x, y) % 7 === 0) t[y][x] = k.base;
  for (let y = 6; y <= 9; y++) for (let x = 6; x <= 9; x++) t[y][x] = k.light;
  for (let y = 7; y <= 8; y++) for (let x = 7; x <= 8; x++) t[y][x] = k.dark;
  border(t, [20, 20, 24]);
  return t;
}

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
for (const [name, k] of Object.entries(KINDS)) {
  const tex = { front: front(k), back: back(k), side: side(k) };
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
