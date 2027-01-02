import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { World } from '../src/engine/world.ts';
import type { Orbit } from '../src/render/camera.ts';
import { ChunkedScene } from '../src/render/chunks.ts';
import { GlView } from '../src/render/gl.ts';
import { orderBlended, sortFarToNear, type Batch } from '../src/render/mesh.ts';
import { PackData, type PackReader } from '../src/resources/pack.ts';
import { GlView as OldView, sortFarToNear as oldSort } from './fixtures/gl-0.13.0.ts';

// What reaches the GPU, draw call by draw call, against the renderer of 0.13.0 (tests/fixtures/gl-0.13.0.ts), which knows nothing of the shared buffers.

type Loose = any;
interface Draw { mode: number; program: string; depthMask: boolean; depthTest: boolean; blend: boolean; func: string; tint: string; texture: string; vertices: string }

/** A WebGL that notes for every draw call the state around it and the numbers of its vertices as they lie in the buffers at that moment. */
function fakeGl() {
  const caps = new Set<number>();
  const buffers = new Map<object, Float32Array>();
  const textures = new Map<object, string>();
  const programs = new Map<object, string>();
  const attributes = new Map<number, { buffer: object; size: number }>();
  const s = { bound: null as object | null, program: null as object | null, mask: true, func: '', tint: '', texture: null as object | null };
  const draws: Draw[] = [];
  const count = { uploads: 0, bytes: 0, made: 0, deleted: 0 };
  const hash = (d: Float32Array) => `${d.length} ${createHash('sha1').update(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)).digest('hex')}`;
  const consts: Record<string, number> = { DEPTH_TEST: 1, BLEND: 2, CULL_FACE: 3, LINES: 1, TRIANGLES: 4, ARRAY_BUFFER: 9, VERTEX_SHADER: 20, FRAGMENT_SHADER: 21 };
  const real: Record<string, (...a: Loose[]) => unknown> = {
    enable: (c) => void caps.add(c), disable: (c) => void caps.delete(c), depthMask: (v) => { s.mask = v; }, blendFunc: (a, b) => { s.func = `${a} ${b}`; },
    createProgram: () => { const p = {}; programs.set(p, programs.size % 2 ? 'lines' : 'triangles'); return p; }, deleteProgram: (p) => assert.ok(programs.delete(p), 'a program is freed once'),
    useProgram: (p) => { s.program = p; },
    createTexture: () => { const t = {}; textures.set(t, ''); return t; }, bindTexture: (_, t) => { assert.ok(textures.has(t), 'a live texture'); s.texture = t; }, deleteTexture: (t) => assert.ok(textures.delete(t), 'a texture is freed once'),
    // The pictures of the tests are their own names.
    texImage2D: (...a) => { textures.set(s.texture!, String(a.length > 6 ? 'missing' : a[5].name)); },
    uniform4f: (_, ...v) => { s.tint = v.join(); },
    createBuffer: () => { const b = {}; count.made++; buffers.set(b, new Float32Array(0)); return b; },
    deleteBuffer: (b) => { count.deleted++; assert.ok(buffers.delete(b), 'a buffer is freed once'); },
    bindBuffer: (_, b) => { assert.ok(buffers.has(b), 'a live buffer'); s.bound = b; },
    bufferData: (_, d: Float32Array, __, from = 0, n = 0) => { const part = d.slice(from, n ? from + n : undefined); count.uploads++; count.bytes += part.byteLength; buffers.set(s.bound!, part); },
    getAttribLocation: (_, n) => (n === 'aPos' ? 0 : 1), vertexAttribPointer: (at, size) => { attributes.set(at, { buffer: s.bound!, size }); },
    getUniformLocation: (_, n) => n, getShaderParameter: () => true, getProgramParameter: () => true,
    drawArrays: (mode, first, n) => {
      const seen = [0, 1].map((i) => {
        const a = attributes.get(i)!;
        const d = buffers.get(a.buffer);
        assert.ok(d && d.length >= (first + n) * a.size, 'the vertices are there');
        return hash(d.slice(first * a.size, (first + n) * a.size));
      });
      draws.push({ mode, program: programs.get(s.program!)!, depthMask: s.mask, depthTest: caps.has(1), blend: caps.has(2), func: s.func, tint: mode === 1 ? '' : s.tint, texture: mode === 1 ? '' : textures.get(s.texture!)!, vertices: seen.join('|') });
    },
  };
  const gl = new Proxy({ canvas: { width: 960, height: 600 } } as Loose, { get: (t, k: string) => t[k] ?? real[k] ?? consts[k] ?? (/^[A-Z_0-9]+$/.test(k) ? k : () => ({})) });
  return { gl, draws, count, buffers, textures, programs, canvas: { getContext: () => gl } as unknown as HTMLCanvasElement };
}

const cam = (yaw: number): Orbit => ({ target: [0, 0, 0], yaw, pitch: 0.3, distance: 40 });
const LINES = { positions: [0, 0, 0, 1, 1, 1], colors: [1, 0, 0, 0, 1, 0] };
/** The same numbers in every run. */
function dice(seed: number): () => number {
  let s = seed;
  return () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
}
const batch = (r: () => number, triangles: number, more: Partial<Batch> = {}): Batch => ({
  texture: `t${Math.floor(r() * 3)}`, positions: Array.from({ length: triangles * 9 }, () => r() * 20 - 10), uvs: Array.from({ length: triangles * 6 }, () => r()), ...more,
});
/** Solid, see-through and overlay batches with `blended` see-through triangles in all. */
function scene(seed: number, blended: number): Batch[] {
  const r = dice(seed);
  const part = Math.floor(blended / 3);
  const sizes = [part, part, blended - 2 * part].filter((n) => n);
  return [batch(r, 40), ...sizes.map((n, i) => batch(r, n, { alpha: 0.5 + i / 10, tint: [1, i / 4, 0.5] })), batch(r, 5, { tint: [0, 1, 0] }), batch(r, 3, { overlay: true, alpha: 0.4 }), batch(r, 2, { overlay: true }), { texture: 't0', positions: [], uvs: [], alpha: 0.5 }];
}

interface Step { uploads: number; bytes: number; made: number; deleted: number; live: number }
/** The same frames through 0.13.0 and the current renderer. Every draw call has to be the same; the counts of each frame come back. */
function both(frames: [Orbit, Batch[]][], shared = true): { old: Step[]; now: Step[]; gl: ReturnType<typeof fakeGl>; view: GlView; draws: number[] } {
  const gls = [fakeGl(), fakeGl()];
  const views = [new OldView(gls[0].canvas), shared ? new GlView(gls[1].canvas) : new GlView(gls[1].canvas, { sharedBlend: false })];
  // t2 stays without a picture.
  for (const v of views) for (const name of ['t0', 't1']) v.setTexture(name, { name, width: 1, height: 1 } as unknown as HTMLCanvasElement);
  const steps: Step[][] = [[], []];
  const draws: number[] = [];
  for (const [c, list] of frames) {
    const from = gls[0].draws.length;
    views.forEach((v, i) => {
      const was = { ...gls[i].count };
      v.draw(c, list, LINES);
      const n = gls[i].count;
      steps[i].push({ uploads: n.uploads - was.uploads, bytes: n.bytes - was.bytes, made: n.made - was.made, deleted: n.deleted - was.deleted, live: gls[i].buffers.size });
    });
    // The first difference alone: a diff of thousands of draw calls takes gigabytes.
    const wrong = gls[0].draws.findIndex((d, i) => i >= from && !isDeepStrictEqual(d, gls[1].draws[i]));
    if (wrong >= 0) assert.deepEqual(gls[1].draws[wrong], gls[0].draws[wrong], `draw call ${wrong - from}`);
    assert.equal(gls[1].draws.length, gls[0].draws.length);
    draws.push(gls[0].draws.length - from);
  }
  return { old: steps[0], now: steps[1], gl: gls[1], view: views[1] as GlView, draws };
}
const LINE_BYTES = (6 + 6) * 4;
const bytesOf = (list: Batch[]) => list.reduce((n, b) => n + (b.positions.length + b.uvs.length) * 4, 0);
const isBlended = (b: Batch) => b.alpha !== undefined && b.alpha < 1 && !b.overlay;

test('0, 1, 30000 and 30001 see-through triangles: the same draw calls, in order, with the same bytes as 0.13.0', () => {
  for (const n of [0, 1, 30000, 30001]) {
    const list = scene(n + 1, n);
    const kept = list.filter((b) => b.positions.length && !isBlended(b)).length;
    const blended = list.filter((b) => b.positions.length && isBlended(b));
    const { old, now, draws } = both([[cam(0), list], [cam(0.7), list]]);
    const sorted = n <= 30000;
    // The first frame uploads the lines, all that is kept, and the see-through faces once.
    assert.deepEqual(now[0], { uploads: 2 + 2 * kept + (sorted ? (n ? 2 : 0) : 2 * blended.length), bytes: LINE_BYTES + bytesOf(list), made: 2 * kept + (sorted ? (n ? 2 : 0) : 2 * blended.length), deleted: 0, live: 2 + 2 * kept + (sorted ? (n ? 2 : 0) : 2 * blended.length) });
    // The second, turned: only what was sorted goes again, and no buffer is made or freed.
    assert.deepEqual(now[1], { uploads: 2 + (sorted && n ? 2 : 0), bytes: LINE_BYTES + (sorted ? bytesOf(blended) : 0), made: 0, deleted: 0, live: now[0].live });
    assert.deepEqual([now[0].bytes, now[1].bytes], [old[0].bytes, old[1].bytes]);
    if (n === 30000) assert.ok(old[1].made > 1000 && draws[1] > 500, 'many runs, each with its own buffers in 0.13.0');
  }
});

test('which way the faces go is said by the order, not by which array comes back', () => {
  const r = dice(3);
  const list = [batch(r, 4, { alpha: 0.5 })];
  assert.deepEqual([orderBlended(list, [0, 0, 0], 4).sorted, orderBlended(list, [0, 0, 0], 3).sorted], [true, false]);
  assert.equal(orderBlended(list, [0, 0, 0], 3).batches[0], list[0], 'not sorted: the batch itself, which the scene keeps');
  assert.deepEqual(orderBlended([], [0, 0, 0]), { sorted: true, batches: [] });
  const many = scene(4, 500).filter(isBlended);
  assert.deepEqual(sortFarToNear(many, [1, 2, 3]), oldSort(many, [1, 2, 3]));
});

test('across the limit and back, with edits in between: nothing old is drawn, uploaded again or left over', () => {
  const [few, many] = [scene(5, 90), scene(6, 30600)];
  const edited = many.map((b, i) => (i === 2 ? { ...b, positions: b.positions.slice(9), uvs: b.uvs.slice(6) } : b));
  const swapped = few.map((b, i) => (i === 1 ? { ...b, positions: b.positions.map((v) => v + 1) } : b));
  const { old, now } = both([[cam(0), few], [cam(0), many], [cam(1), many], [cam(1), edited], [cam(1), few], [cam(1), swapped], [cam(2), few], [cam(2), []], [cam(2), many]]);
  // Kept batches: 4 besides the 3 see-through ones. Two buffers are for the lines, two for the sorted faces.
  assert.deepEqual(now.map((s) => s.uploads), [2 + 8 + 2, 2 + 14, 2, 2 + 2, 2 + 8 + 2, 2 + 2, 2 + 2, 2, 2 + 14]);
  assert.deepEqual(now.map((s) => s.live), [12, 18, 18, 18, 12, 12, 12, 4, 18]);
  assert.deepEqual(now.map((s) => s.bytes), old.map((s) => s.bytes));
});

test('the way back to 0.13.0: the same buffers as well, and the switch may turn between two frames', () => {
  const frames: [Orbit, Batch[]][] = [[cam(0), scene(7, 60)], [cam(1), scene(7, 60)], [cam(1), scene(8, 30500)]];
  const { old, now } = both(frames, false);
  assert.deepEqual(now, old);
  const [a, b] = [fakeGl(), fakeGl()];
  const [was, is] = [new OldView(a.canvas), new GlView(b.canvas)];
  const list = scene(9, 40);
  for (const shared of [true, false, true, false]) {
    is.sharedBlend = shared;
    was.draw(cam(2), list, LINES);
    is.draw(cam(2), list, LINES);
  }
  assert.deepEqual(b.draws.map((d) => d.vertices), a.draws.map((d) => d.vertices));
});

test('a view without see-through faces makes no buffer for them; a small frame after a large one sends only its own faces', () => {
  const solid = scene(10, 0);
  assert.equal(both([[cam(0), solid]]).now[0].live, 2 + 2 * solid.filter((b) => b.positions.length).length);
  const { now } = both([[cam(0), scene(11, 3000)], [cam(0), scene(11, 1)], [cam(0), scene(11, 3000)]]);
  assert.deepEqual(now.map((s) => s.made).slice(1).every((n) => n <= 8), true);
  assert.ok(now[1].bytes < now[0].bytes / 20);
});

test('a batch with too few UVs spoils only its own run', () => {
  const r = dice(12);
  const good = batch(r, 6, { alpha: 0.5, texture: 't0' });
  const bad = batch(r, 6, { alpha: 0.6, texture: 't1' });
  bad.uvs.length = 30;
  const draw = (list: Batch[]) => {
    const f = fakeGl();
    const v = new GlView(f.canvas);
    for (const name of ['t0', 't1']) v.setTexture(name, { name, width: 1, height: 1 } as unknown as HTMLCanvasElement);
    v.draw(cam(1), list, { positions: [], colors: [] });
    return f.draws;
  };
  const whole = draw([good, { ...bad, uvs: [...bad.uvs, 0, 0, 0, 0, 0, 0] }]);
  const mixed = draw([good, bad]);
  assert.equal(mixed.length, whole.length);
  for (const [i, d] of whole.entries()) if (d.texture === 't0') assert.deepEqual(mixed[i], d);
});

test('disposing frees every buffer, texture and program once, in every state; a new view on the same canvas starts clean', () => {
  const f = fakeGl();
  const left = () => [f.buffers.size, f.textures.size, f.programs.size];
  for (const lists of [[], [scene(13, 0)], [scene(13, 50)], [scene(13, 30300)], [scene(13, 50), scene(14, 30300)], [scene(14, 30300), scene(13, 50)]]) {
    const from = f.draws.length;
    const v = new GlView(f.canvas);
    v.setTexture('t0', { name: 't0', width: 1, height: 1 } as unknown as HTMLCanvasElement);
    for (const list of lists) v.draw(cam(0), list, LINES);
    v.dispose();
    assert.deepEqual(left(), [0, 0, 0]);
    // Nothing of an earlier view: the same as the old renderer on a canvas of its own.
    const g = fakeGl();
    const w = new OldView(g.canvas);
    w.setTexture('t0', { name: 't0', width: 1, height: 1 } as unknown as HTMLCanvasElement);
    for (const list of lists) w.draw(cam(0), list, LINES);
    assert.deepEqual(f.draws.slice(from).map((d) => d.vertices + d.tint), g.draws.map((d) => d.vertices + d.tint));
  }
});

test('a real scene with glass and water, turned and edited, is drawn as in 0.13.0', async () => {
  const MINI = path.join(import.meta.dirname, 'fixtures', 'mini-pack');
  const reader: PackReader = {
    list: async (d) => (fs.existsSync(path.join(MINI, d)) ? fs.readdirSync(path.join(MINI, d)) : []),
    text: async (p) => (fs.existsSync(path.join(MINI, p)) ? fs.readFileSync(path.join(MINI, p), 'utf8') : null),
    base64: async () => null,
  };
  const pack = await PackData.load(reader);
  const world = new World(null);
  for (let x = -18; x < 18; x++) for (let z = -18; z < 18; z++) world.setBlock([x, 0, z], (x + z) % 3 === 0 ? 'minecraft:water' : x % 4 === 0 ? 'minecraft:glass' : 'minecraft:stone');
  const chunks = new ChunkedScene();
  const at = () => { chunks.update(world, pack, 400000); return [...chunks.batches]; };
  const frames: [Orbit, Batch[]][] = [[cam(0), at()], [cam(1), at()]];
  world.setBlock([0, 0, 0], 'minecraft:air');
  frames.push([cam(1), at()], [cam(2), at()]);
  assert.ok(frames[0][1].some(isBlended), 'there is something see-through');
  const { old, now } = both(frames);
  assert.ok(now[1].uploads === 4 && old[1].uploads > 10);
  assert.ok(now[2].bytes < now[0].bytes, 'the edit sends one chunk, not all');
});

test('a short UV array cannot reuse values from a previous frame', () => {
  const f = fakeGl();
  const v = new GlView(f.canvas);
  const b = batch(dice(37), 1, { alpha: 0.5, texture: 't0' });
  const draw = (uvs: number[]) => {
    v.draw(cam(1), [{ ...b, uvs }], { positions: [], colors: [] });
    return f.draws.at(-1)!.vertices;
  };
  draw([1, 1, 1, 1, 1, 1]);
  const afterOnes = draw([0, 0, 1, 0]);
  draw([0, 0, 0, 0, 0, 0]);
  assert.equal(draw([0, 0, 1, 0]), afterOnes);
  v.dispose();
});
