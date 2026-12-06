import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PackData, type PackReader } from '../src/resources/pack.ts';
import { sceneBatches } from '../src/render/scene.ts';
import { orientFaces, shapeOf, type Shape } from '../src/render/shapes.ts';
import { World } from '../src/engine/world.ts';

const MINI = path.join(import.meta.dirname, 'fixtures', 'mini-pack');
const reader: PackReader = {
  list: async (d) => (fs.existsSync(path.join(MINI, d)) ? fs.readdirSync(path.join(MINI, d)) : []),
  text: async (p) => (fs.existsSync(path.join(MINI, p)) ? fs.readFileSync(path.join(MINI, p), 'utf8') : null),
  base64: async () => null,
};
const none = () => null;
const boxes = (s: Shape) => (s.kind === 'boxes' ? s.boxes.map((b) => [...b.lo, ...b.hi].map((v) => Math.round(v * 16))) : null);
const tris = (b: Map<string, { positions: number[] }>) => [...b.values()].reduce((n, x) => n + x.positions.length / 9, 0);
const world = (cells: [number, number, number, string, Record<string, string | number | boolean>?][]) => {
  const w = new World(null);
  for (const [x, y, z, id, states] of cells) w.blocks.set(`${x},${y},${z}`, { id: `minecraft:${id}`, states: states ?? {} });
  return w;
};

test('shared faces of opaque cubes are not drawn; see-through blocks do not hide their neighbours', async () => {
  const pack = await PackData.load(reader);
  const one = new Map();
  sceneBatches(world([[0, 0, 0, 'stone']]), pack, {}, one);
  assert.equal(tris(one), 12);
  const two = new Map();
  sceneBatches(world([[0, 0, 0, 'stone'], [1, 0, 0, 'stone']]), pack, {}, two);
  assert.equal(tris(two), 20, 'two cubes side by side: 10 faces');
  const glass = new Map();
  sceneBatches(world([[0, 0, 0, 'stone'], [1, 0, 0, 'glass']]), pack, {}, glass);
  assert.equal(tris(glass), 22, 'the stone shows all 6 faces, the glass loses only the face against the stone');
  const limited = new Map();
  const st = sceneBatches(world([[0, 0, 0, 'stone'], [5, 0, 0, 'stone']]), pack, { max: [2, 2, 2] }, limited);
  assert.deepEqual([st.blocks, tris(limited)], [1, 12]);
});

test('block textures: grass top is tinted, blocks without textures are counted and drawn with the missing texture', async () => {
  const pack = await PackData.load(reader);
  const out = new Map();
  const st = sceneBatches(world([[0, 0, 0, 'grass_block'], [3, 0, 0, 'oak_log']]), pack, {}, out);
  const tinted = [...out.values()].filter((b) => b.tint);
  assert.deepEqual(tinted.map((b) => b.texture), ['textures/blocks/grass_top']);
  assert.deepEqual([...st.untextured], [['minecraft:oak_log', 1]]);
  assert.ok([...out.values()].some((b) => b.texture === 'textures/blocks/__missing__'));
});

test('slabs, stairs, carpets and fences have their shapes', () => {
  assert.deepEqual(boxes(shapeOf('oak_slab', { 'minecraft:vertical_half': 'bottom' }, none)), [[0, 0, 0, 16, 8, 16]]);
  assert.deepEqual(boxes(shapeOf('oak_slab', { 'minecraft:vertical_half': 'top' }, none)), [[0, 8, 0, 16, 16, 16]]);
  assert.deepEqual(shapeOf('oak_double_slab', {}, none), { kind: 'cube', opaque: true });
  assert.deepEqual(boxes(shapeOf('oak_stairs', { weirdo_direction: 0, upside_down_bit: false }, none)), [[0, 0, 0, 16, 8, 16], [8, 8, 0, 16, 16, 16]]);
  assert.deepEqual(boxes(shapeOf('oak_stairs', { weirdo_direction: 3, upside_down_bit: true }, none)), [[0, 8, 0, 16, 16, 16], [0, 0, 0, 16, 8, 8]]);
  assert.deepEqual(boxes(shapeOf('white_carpet', {}, none)), [[0, 0, 0, 16, 1, 16]]);
  assert.deepEqual(boxes(shapeOf('snow_layer', { height: 3 }, none)), [[0, 0, 0, 16, 8, 16]]);
  const post = boxes(shapeOf('oak_fence', {}, none))!;
  assert.deepEqual(post, [[6, 0, 6, 10, 16, 10]]);
  const fence = (id: string) => ({ id, states: {} });
  const joined = boxes(shapeOf('oak_fence', {}, (dx, _dy, dz) => (dx === 1 ? fence('minecraft:oak_fence') : dz === -1 ? fence('minecraft:stone') : null)))!;
  assert.equal(joined.length, 1 + 2 + 2, 'post, two rails to the east fence and two to the solid block in the north');
  assert.deepEqual(shapeOf('short_grass', {}, none).kind, 'cross');
  assert.deepEqual(shapeOf('air', {}, none), { kind: 'none' });
});

test('a half-height slab shows the right part of its side texture and hides its bottom against a block below', async () => {
  const pack = await PackData.load(reader);
  const out = new Map();
  sceneBatches(world([[0, 0, 0, 'stone'], [0, 1, 0, 'oak_slab', { 'minecraft:vertical_half': 'bottom' }]]), pack, {}, out);
  const slabSide = [...out.values()].find((b) => b.texture.includes('__missing__'))!;
  const vs = slabSide.uvs.filter((_: number, i: number) => i % 2 === 1);
  assert.ok(vs.includes(0.5) && vs.includes(1), 'the side faces use the lower half of the texture (v from 0.5 to 1)');
  assert.equal(tris(out), 12 + 10, 'the slab loses its bottom against the stone; the stone keeps its top (a slab is not an opaque cube)');
});

test('water is blended, command blocks put their front on the facing side', async () => {
  const pack = await PackData.load(reader);
  const out = new Map();
  sceneBatches(world([[0, 0, 0, 'water', { liquid_depth: 0 }]]), pack, {}, out);
  assert.deepEqual([...out.values()].map((b) => b.alpha), [0.7, 0.7, 0.7, 0.7, 0.7, 0.7].slice(0, out.size));
  const f = { north: 'front', south: 'back', east: 'side', west: 'side', up: 'cond', down: 'cond' };
  assert.deepEqual(orientFaces(2, f), f);
  assert.deepEqual(orientFaces(5, f), { east: 'front', west: 'back', north: 'side', south: 'side', up: 'cond', down: 'cond' });
  assert.deepEqual(orientFaces(1, f), { up: 'front', down: 'back', north: 'side', south: 'side', east: 'side', west: 'side' });
});
