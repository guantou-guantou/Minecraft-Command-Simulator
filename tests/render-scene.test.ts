import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PackData, type PackReader } from '../src/resources/pack.ts';
import { sceneBatches } from '../src/render/scene.ts';
import { orientFaces, orientFront, shapeOf, type Shape } from '../src/render/shapes.ts';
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

test('stairs join their neighbours like the Java edition: straight, outer and inner corners, only with the same half', () => {
  const stair = (dir: number, up = false) => ({ id: 'minecraft:oak_stairs', states: { weirdo_direction: dir, upside_down_bit: up } });
  const near = (cells: Record<string, ReturnType<typeof stair>>) => (dx: number, dy: number, dz: number) => cells[`${dx},${dy},${dz}`] ?? null;
  const shape = (n: ReturnType<typeof near>, dir = 0, up = false) => boxes(shapeOf('oak_stairs', stair(dir, up).states, n));
  const slab = [0, 0, 0, 16, 8, 16];
  assert.deepEqual(shape(near({})), [slab, [8, 8, 0, 16, 16, 16]], 'straight, facing east: the tall part is on the east');
  assert.deepEqual(shape(near({ '1,0,0': stair(2) })), [slab, [8, 8, 8, 16, 16, 16]], 'a stair to the east facing south: outer corner on the right (south)');
  assert.deepEqual(shape(near({ '1,0,0': stair(3) })), [slab, [8, 8, 0, 16, 16, 8]], 'facing north: outer corner on the left (north)');
  assert.deepEqual(shape(near({ '-1,0,0': stair(2) })), [slab, [8, 8, 0, 16, 16, 16], [0, 8, 8, 8, 16, 16]], 'a stair behind facing south: inner corner on the right');
  assert.deepEqual(shape(near({ '-1,0,0': stair(3) })), [slab, [8, 8, 0, 16, 16, 16], [0, 8, 0, 8, 16, 8]], 'facing north: inner corner on the left');
  assert.deepEqual(shape(near({ '1,0,0': stair(2, true) })), [slab, [8, 8, 0, 16, 16, 16]], 'an upside-down neighbour is ignored');
  assert.deepEqual(shape(near({ '1,0,0': stair(0) })), [slab, [8, 8, 0, 16, 16, 16]], 'a neighbour on the same axis does not join');
  assert.deepEqual(shape(near({}), 2, true), [[0, 8, 0, 16, 16, 16], [0, 0, 8, 16, 8, 16]], 'upside down, facing south: the tall part hangs from the top, south side');
});

test('chests, beds and signs have boxes; a chest shows its front on the side it faces', () => {
  assert.deepEqual(boxes(shapeOf('chest', { 'minecraft:cardinal_direction': 'north' }, none)), [[1, 0, 1, 15, 14, 15]]);
  assert.deepEqual(boxes(shapeOf('minecraft:ender_chest', {}, none)), [[1, 0, 1, 15, 14, 15]]);
  assert.equal(boxes(shapeOf('minecart_chest', {}, none)), null, 'not a chest block');
  assert.equal(boxes(shapeOf('bed', {}, none))!.length, 3);
  assert.deepEqual(boxes(shapeOf('oak_standing_sign', { ground_sign_direction: 0 }, none)), [[0, 8, 7, 16, 16, 9], [7, 0, 7, 9, 8, 9]]);
  assert.deepEqual(boxes(shapeOf('oak_standing_sign', { ground_sign_direction: 4 }, none))![0], [7, 8, 0, 9, 16, 16]);
  assert.deepEqual(boxes(shapeOf('oak_wall_sign', { facing_direction: 2 }, none)), [[0, 4, 14, 16, 12, 16]], 'facing north: the board is on the south side of the cell');
  const f = { north: 'back', south: 'front', east: 'side', west: 'side', up: 'top', down: 'bottom' };
  assert.deepEqual(orientFront(f, 'south'), f);
  assert.deepEqual(orientFront(f, 'east'), { north: 'side', south: 'side', east: 'front', west: 'back', up: 'top', down: 'bottom' });
});
