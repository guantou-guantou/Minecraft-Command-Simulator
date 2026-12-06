import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Vec3 } from '../src/language/types.ts';
import { blockBatches, cubeUvs, faceCorners, spriteBatches } from '../src/render/mesh.ts';
import { dragOrbit, eyeOf, panOrbit, perspective, viewMatrix, zoomOrbit } from '../src/render/camera.ts';
import { apply, mul, IDENTITY } from '../src/resources/mat4.ts';
import type { Cube } from '../src/resources/geometry.ts';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3) => a.map((v) => Math.sign(Math.round(v * 1e9)) + 0) as Vec3;

test('face corners run top-left, top-right, bottom-right, bottom-left seen from outside', () => {
  const out: Record<string, Vec3> = { north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
  const f = faceCorners([0, 0, 0], [1, 2, 3]);
  for (const [name, [tl, tr, , bl]] of Object.entries(f)) assert.deepEqual(unit(cross(sub(tr, tl), sub(tl, bl))), out[name], name);
  for (const name of ['north', 'south', 'east', 'west']) assert.ok(f[name as keyof typeof f][0][1] > f[name as keyof typeof f][3][1], `${name}: the texture top is up`);
});

test('box UV follows the Blockbench layout, and mirror swaps east and west and flips u', () => {
  const c: Cube = { origin: [0, 0, 0], size: [2, 3, 4], inflate: 0, mirror: false, uv: [10, 20], pivot: null, rotation: null };
  assert.deepEqual(cubeUvs(c), {
    east: [10, 24, 14, 27], north: [14, 24, 16, 27], west: [16, 24, 20, 27], south: [20, 24, 22, 27], up: [16, 24, 14, 20], down: [18, 20, 16, 24],
  });
  const m = cubeUvs({ ...c, mirror: true });
  assert.deepEqual([m.east, m.north], [[20, 24, 16, 27], [16, 24, 14, 27]]);
  assert.deepEqual(cubeUvs({ ...c, uv: { up: { uv: [1, 2], size: [3, 4] } } }), { up: [1, 2, 4, 6] });
});

test('a block has six faces, one texture each; a sprite is one quad', () => {
  const b = blockBatches(IDENTITY, { north: 'n', south: 's', east: 'e', west: 'w', up: 'u', down: 'd' });
  assert.deepEqual([...b.keys()].sort(), ['d', 'e', 'n', 's', 'u', 'w']);
  assert.ok([...b.values()].every((x) => x.positions.length === 18 && x.uvs.length === 12));
  assert.equal(spriteBatches(IDENTITY, 'i').get('i')!.positions.length, 18);
});

test('camera: the target projects to the centre of the screen, and drag and zoom stay in range', () => {
  const o = { target: [3, 4, 5] as Vec3, yaw: 0.7, pitch: 0.4, distance: 6 };
  const eye = eyeOf(o);
  assert.ok(Math.abs(Math.hypot(...sub(eye, o.target)) - 6) < 1e-9);
  const m = mul(perspective(Math.PI / 4, 4 / 3, 0.05, 500), viewMatrix(o));
  const clip = [0, 1, 2, 3].map((r) => m[r * 4] * 3 + m[r * 4 + 1] * 4 + m[r * 4 + 2] * 5 + m[r * 4 + 3]);
  assert.ok(Math.abs(clip[0] / clip[3]) < 1e-9 && Math.abs(clip[1] / clip[3]) < 1e-9 && clip[3] > 0);
  assert.ok(Math.abs(apply(viewMatrix(o), o.target)[2] + 6) < 1e-9, 'the target is 6 blocks in front (-z)');
  assert.equal(dragOrbit(o, 0, 10000).pitch, 1.55);
  assert.equal(zoomOrbit({ ...o, distance: 0.5 }, -1).distance, 0.5);
});

test('panning moves the target in the screen plane and keeps the distance', () => {
  const o = { target: [0, 0, 0] as Vec3, yaw: 0, pitch: 0, distance: 10 };
  const right = panOrbit(o, -100, 0, 400);
  assert.ok(right.target[0] > 0 && Math.abs(right.target[1]) < 1e-9 && Math.abs(right.target[2]) < 1e-9, 'dragging left moves the scene left, the target right (+x at yaw 0)');
  const up = panOrbit(o, 0, 100, 400);
  assert.ok(up.target[1] > 0 && Math.abs(up.target[0]) < 1e-9);
  assert.equal(right.distance, 10);
});
