import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, parseAnimationMolang, parseMolang } from '../src/engine/molang.ts';
import { parseLenientJson } from '../src/resources/json.ts';
import { parseGeometryFile } from '../src/resources/geometry.ts';
import { parseAnimationFile, poseBones } from '../src/resources/animation.ts';
import { boneMatrices, cubeCorners, entityMatrix } from '../src/resources/skeleton.ts';
import { apply, invertAffine, mul, mulAll, rotY, scale, translate, IDENTITY } from '../src/resources/mat4.ts';

const near = (a: number[], b: number[], eps = 1e-9) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps);

test('resource-pack JSON may have comments and trailing commas; strings keep their slashes', () => {
  assert.deepEqual(parseLenientJson('\ufeff{\n // note\n "a": "x//y", /* b */ "b": [1, 2,],\n}'), { a: 'x//y', b: [1, 2] });
});

test('animation Molang accepts this and any query; command Molang stays strict', () => {
  const s = parseAnimationMolang('30.0 - this + q.body_y_rotation + math.cos(0)');
  assert.equal(evaluate(s, { vars: {}, temp: {}, query: (n) => (n === 'body_y_rotation' ? 10 : 0), this: 5 }).value, 36);
  assert.throws(() => parseMolang('this'));
  assert.throws(() => parseMolang('q.body_y_rotation'), /not simulated/);
});

test('geometry: new format, and the old format with a parent whose bones are replaced by name', () => {
  const g = parseGeometryFile({ format_version: '1.12.0', 'minecraft:geometry': [{ description: { identifier: 'geometry.a', texture_width: 32, texture_height: 16 }, bones: [{ name: 'body', pivot: [0, 8, 0], rotation: [90, 0, 0], cubes: [{ origin: [-1, 0, -1], size: [2, 3, 2], uv: [4, 4], inflate: 0.5 }], locators: { lead: [0, 1, 2] } }] }] });
  const a = g.get('geometry.a')!;
  assert.deepEqual([a.textureWidth, a.textureHeight, a.bones[0].rotation, a.bones[0].cubes[0].inflate, a.bones[0].locators.lead], [32, 16, [90, 0, 0], 0.5, [0, 1, 2]]);
  const old = parseGeometryFile({ format_version: '1.8.0', 'geometry.base': { texturewidth: 64, textureheight: 32, bones: [{ name: 'a', pivot: [1, 1, 1] }, { name: 'b' }] }, 'geometry.child:geometry.base': { bones: [{ name: 'b', pivot: [2, 2, 2], cubes: [{ origin: [0, 0, 0], size: [1, 1, 1], uv: { north: { uv: [0, 0], uv_size: [1, 1] } } }] }] } });
  const c = old.get('geometry.child')!;
  assert.deepEqual(c.bones.map((b) => [b.name, b.pivot]), [['a', [1, 1, 1]], ['b', [2, 2, 2]]]);
  assert.deepEqual(c.bones[1].cubes[0].uv, { north: { uv: [0, 0], size: [1, 1] } });
  assert.equal(c.textureHeight, 32);
});

test('animations: constants, expressions, scalar scale and the first keyframe', () => {
  const m = parseAnimationFile({ animations: { 'animation.t': { override_previous_animation: true, bones: { Body: { rotation: ['v.a', 0, '1+1'], scale: 2, position: { '0.5': [9, 9, 9], '0.0': { post: [1, 2, 3] } } } } } } });
  const a = m.get('animation.t')!;
  assert.equal(a.overridePrevious, true);
  const p = poseBones([a], { bind: new Map([['body', [0, 0, 0]]]), vars: { a: 7 }, query: () => 0 }).get('body')!;
  assert.deepEqual([p.rotation, p.position, p.scale], [[7, 0, 2], [1, 2, 3], [2, 2, 2]]);
});

test('poses add up rotations and positions, multiply scales; this is the value before the animation', () => {
  const anims = parseAnimationFile({ animations: {
    'a.one': { bones: { head: { rotation: ['30 - this', 0, 0], scale: [2, 1, 1] } } },
    'a.two': { bones: { head: { rotation: ['v.x - this', 0, 0], scale: [3, 1, 1], position: [1, 0, 0] } } },
    'a.reset': { override_previous_animation: true, bones: { head: { position: [0, 5, 0] } } },
  } });
  const bind = new Map([['head', [10, 0, 0] as [number, number, number]]]);
  const p = poseBones([anims.get('a.one')!, anims.get('a.two')!], { bind, vars: { x: 4 }, query: () => 0 }).get('head')!;
  assert.deepEqual([p.rotation[0], p.scale[0], p.position[0]], [4, 6, 1]);
  const r = poseBones([anims.get('a.one')!, anims.get('a.reset')!], { bind, vars: {}, query: () => 0 }).get('head')!;
  assert.deepEqual([r.rotation[0], r.scale[0], r.position], [10, 1, [0, 5, 0]]);
});

test('bone matrices: x is mirrored, children follow their parent, rotation and scale are about the pivot', () => {
  const geo = parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'geometry.t' }, bones: [
    { name: 'root', pivot: [0, 0, 0] }, { name: 'arm', parent: 'root', pivot: [2, 4, 0] },
  ] }] }).get('geometry.t')!;
  const idle = boneMatrices(geo, new Map());
  assert.ok(near(apply(idle.get('arm')!, [-2, 4, 0]), [-2, 4, 0]));
  const pose = new Map([
    ['root', { rotation: [0, 0, 0] as [number, number, number], position: [3, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] }],
    ['arm', { rotation: [0, 0, 90] as [number, number, number], position: [0, 0, 0] as [number, number, number], scale: [2, 2, 2] as [number, number, number] }],
  ]);
  const m = boneMatrices(geo, pose);
  assert.ok(near(apply(m.get('arm')!, [-2, 4, 0]), [-5, 4, 0]), 'the pivot only moves with the parent (x mirrored: +3 is -3)');
  assert.ok(near(apply(m.get('arm')!, [-2, 5, 0]), [-7, 4, 0]), 'one pixel above the pivot, scaled by 2 and turned 90 degrees about z');
});

test('cube corners mirror x, add inflate and use the cube rotation', () => {
  const [c] = parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'g' }, bones: [{ name: 'b', cubes: [{ origin: [1, 0, 0], size: [2, 1, 1], inflate: 0.5 }] }] }] }).get('g')!.bones[0].cubes;
  const pts = cubeCorners(c);
  assert.deepEqual([Math.min(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [-3.5, -0.5, -0.5]);
  const [r] = parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'g' }, bones: [{ name: 'b', cubes: [{ origin: [0, 0, 0], size: [1, 1, 1], pivot: [0, 0, 0], rotation: [0, 0, 90] }] }] }] }).get('g')!.bones[0].cubes;
  assert.ok(cubeCorners(r).some((p) => near(p, [-1, 0, 0])), 'the corner (0, 1, 0) turns to (-1, 0, 0)');
  const [mid] = parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'g' }, bones: [{ name: 'b', cubes: [{ origin: [0, 2, 0], size: [2, 8, 4], rotation: [90, 0, 0] }] }] }] }).get('g')!.bones[0].cubes;
  const q = cubeCorners(mid);
  const range = (f: (...v: number[]) => number) => [0, 1, 2].map((i) => Math.round(f(...q.map((p) => p[i])) * 1e6) / 1e6);
  assert.deepEqual([range(Math.min), range(Math.max)], [[-2, 4, -2], [0, 8, 6]], 'turns about its centre when it has no pivot');
});

test('entity matrix: pixels to blocks, the model front (-z) faces the yaw direction', () => {
  assert.ok(near(apply(entityMatrix([0.5, 4, 0.5], 0), [0, 16, -16]), [0.5, 5, 1.5]), 'yaw 0 faces +z');
  assert.ok(near(apply(entityMatrix([0, 0, 0], 90), [0, 0, -16]), [-1, 0, 0]), 'yaw 90 faces -x');
});

test('affine inverse', () => {
  const m = mulAll(translate([1, 2, 3]), rotY(30), scale([2, 3, 4]));
  assert.ok(near(mul(m, invertAffine(m)!), IDENTITY));
  assert.equal(invertAffine(scale([1, 0, 1])), null);
});

test('TGA: plain and run-length true-colour, bottom-up and top-down rows, grey; tint mask', async () => {
  const { decodeTga, tintByMask } = await import('../src/resources/tga.ts');
  const head = (type: number, w: number, h: number, bpp: number, desc: number) => [0, 0, type, 0, 0, 0, 0, 0, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, bpp, desc];
  const plain = decodeTga(new Uint8Array([...head(2, 2, 2, 32, 0), 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]))!;
  assert.deepEqual([...plain.data], [11, 10, 9, 12, 15, 14, 13, 16, 3, 2, 1, 4, 7, 6, 5, 8], 'bottom-up: the file starts with the last row; BGRA becomes RGBA');
  const top = decodeTga(new Uint8Array([...head(2, 1, 2, 24, 0x20), 1, 2, 3, 4, 5, 6]))!;
  assert.deepEqual([...top.data], [3, 2, 1, 255, 6, 5, 4, 255]);
  const rle = decodeTga(new Uint8Array([...head(10, 3, 1, 24, 0x20), 0x82, 10, 20, 30]))!;
  assert.deepEqual([...rle.data], [30, 20, 10, 255, 30, 20, 10, 255, 30, 20, 10, 255]);
  const rawRun = decodeTga(new Uint8Array([...head(10, 2, 1, 24, 0x20), 0x01, 1, 2, 3, 4, 5, 6]))!;
  assert.deepEqual([...rawRun.data], [3, 2, 1, 255, 6, 5, 4, 255]);
  assert.deepEqual([...decodeTga(new Uint8Array([...head(3, 1, 1, 8, 0x20), 77]))!.data], [77, 77, 77, 255]);
  assert.equal(decodeTga(new Uint8Array([...head(2, 2, 2, 24, 0), 1, 2])), null, 'truncated');
  assert.equal(decodeTga(new Uint8Array([...head(1, 1, 1, 8, 0), 0])), null, 'colour-mapped is not supported');
  const t = tintByMask({ width: 2, height: 1, data: new Uint8ClampedArray([100, 100, 100, 255, 50, 60, 70, 0]) }, [0.5, 1, 0]);
  assert.deepEqual([...t.data], [50, 100, 0, 255, 50, 60, 70, 255]);
});

test('legacy bind_pose_rotation turns only the bone\'s own cubes, not its children', async () => {
  const { geometryBatches } = await import('../src/render/mesh.ts');
  const geo = parseGeometryFile({ 'geometry.t': { bones: [
    { name: 'body', pivot: [0, 0, 0], bind_pose_rotation: [0, 0, 90], cubes: [{ origin: [0, 0, 0], size: [1, 2, 1], uv: [0, 0] }] },
    { name: 'head', parent: 'body', pivot: [0, 0, 0], cubes: [{ origin: [0, 0, 0], size: [1, 2, 1], uv: [0, 0] }] },
  ] } }).get('geometry.t')!;
  assert.deepEqual([geo.bones[0].bindRotation, geo.bones[0].rotation], [[0, 0, 90], [0, 0, 0]]);
  const bones = boneMatrices(geo, new Map());
  assert.ok(near(apply(bones.get('head')!, [0, 2, 0]), [0, 2, 0]), 'the child is not turned');
  const out = geometryBatches(geo, bones, IDENTITY, 'tex');
  const ys = (n: number) => out.get('tex')!.positions.filter((_, i) => i % 3 === 1).slice(n * 6 * 6, (n + 1) * 6 * 6);
  const xs = (n: number) => out.get('tex')!.positions.filter((_, i) => i % 3 === 0).slice(n * 6 * 6, (n + 1) * 6 * 6);
  assert.ok(Math.max(...ys(1)) === 2 && Math.max(...ys(0)) <= 1 + 1e-9, 'the body lies on its side, the head stands');
  assert.ok(Math.max(...xs(0).map(Math.abs)) > 1.9, 'the body now extends along x');
});

test('animated textures show their first frame: a column of square frames is cut', async () => {
  const { frameOf } = await import('../src/resources/tga.ts');
  const col = { width: 2, height: 6, data: new Uint8ClampedArray(Array.from({ length: 2 * 6 * 4 }, (_, i) => Math.floor(i / 8))) };
  assert.deepEqual([...frameOf(col, 0).data.slice(0, 4)], [0, 0, 0, 0]);
  const third = frameOf(col, 2);
  assert.deepEqual([third.width, third.height, third.data[0]], [2, 2, 4]);
  assert.equal(frameOf(col, 5), col, 'no such frame: unchanged');
  const square = { width: 2, height: 2, data: new Uint8ClampedArray(16) };
  assert.equal(frameOf(square, 0), square);
});
