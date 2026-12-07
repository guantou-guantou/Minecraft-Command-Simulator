import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PackData } from '../src/resources/pack.ts';
import { parseGeometryFile, positionBase } from '../src/resources/geometry.ts';
import { parseAnimationFile, poseBones } from '../src/resources/animation.ts';
import { cornerOf, opaque } from '../src/resources/tga.ts';
import { entityBatches, restAnimations } from '../src/render/entities.ts';
import { commandBlockBatches } from '../src/render/scene.ts';
import { batchBounds } from '../src/render/pick.ts';
import { World } from '../src/engine/world.ts';

const cat = () => {
  const p = new PackData();
  for (const [k, v] of parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'geometry.cat', texture_width: 64, texture_height: 32 }, bones: [
    { name: 'body', pivot: [0, 7, 1], cubes: [{ origin: [-2, -1, -2], size: [4, 16, 6], uv: [20, 0] }] },
    { name: 'backLegL', parent: 'body', pivot: [1, 6, 4], cubes: [{ origin: [0, 0, 3], size: [2, 6, 2], uv: [0, 0] }] },
    { name: 'backLegR', parent: 'body', pivot: [-1, 6, 4], cubes: [{ origin: [-2, 0, 3], size: [2, 6, 2], uv: [0, 0] }] },
    { name: 'frontLegL', parent: 'body', pivot: [1, 6, -3], cubes: [{ origin: [0, 0, -4], size: [2, 6, 2], uv: [0, 0] }] },
    { name: 'frontLegR', parent: 'body', pivot: [-1, 6, -3], cubes: [{ origin: [-2, 0, -4], size: [2, 6, 2], uv: [0, 0] }] },
  ] }] })) p.geometries.set(k, v);
  p.entities.set('minecraft:cat', { id: 'minecraft:cat', minEngine: [], textures: { default: 'textures/entity/cat/white' }, geometry: { default: 'geometry.cat' }, animations: { sit: 'animation.cat.sit', move: 'controller.animation.cat.move', walk: 'animation.cat.walk' }, animate: [], animateRefs: [], controllers: { move: 'controller.animation.cat.move' }, renderControllers: [], scale: null });
  for (const [k, v] of parseAnimationFile({ animations: { 'animation.cat.sit': { bones: { body: { rotation: [-45, 0, 0] } } }, 'animation.cat.walk': { bones: { backlegl: { rotation: ['math.cos(query.anim_time * 100) * 40', 0, 0] } } } } })) p.animations.set(k, v);
  p.animationControllers.set('controller.animation.cat.move', { initial: 'lie_down', states: { lie_down: [{ name: 'sit' }], walking: [{ name: 'walk', cond: 'query.modified_move_speed' }, { name: 'sit', cond: '!query.is_baby' }] } });
  return p;
};

test('rest animations: a controller starts in its resting state, entries whose condition is 0 are left out', () => {
  const p = cat();
  assert.deepEqual(restAnimations(p, p.entities.get('minecraft:cat')!).map((a) => a.id), ['animation.cat.sit']);
});

test('a quadruped whose body box is tall in the file is laid down about its pivot: the body gets longer along z, the legs stay', () => {
  const p = new PackData();
  const w = new World(null);
  const c = cat();
  c.animations.delete('animation.cat.sit');
  const e = w.addEntity('minecraft:cat', null, [0, 0, 0]);
  const out = new Map();
  assert.equal(entityBatches(c, e, out), 'drawn');
  void p;
  const b = batchBounds(out)!;
  assert.ok(b.hi[2] - b.lo[2] > 0.9 && b.hi[1] - b.lo[1] < 0.8, 'about a block long and under a block tall (it was 1 block tall and under half a block long)');
});

test('`this` in a position channel is the pivot relative to the parent pivot (a root bone counts from the top of a 24-pixel model)', () => {
  const geo = parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'g' }, bones: [
    { name: 'leg', pivot: [-2.5, 8, 7] },
    { name: 'body', pivot: [0, 38, 0] },
    { name: 'head', parent: 'body', pivot: [0, 24, 0] },
  ] }] }).get('g')!;
  const base = positionBase(geo);
  assert.deepEqual([base.get('leg'), base.get('head')], [[-2.5, -16, 7], [0, -14, 0]]);
  const anims = parseAnimationFile({ animations: { a: { bones: { leg: { position: ['-2.5 - this', '-16 - this', '7 - this'] }, head: { position: ['-this', '-this', '-this'] } } } } }).get('a')!;
  const bind = new Map([['leg', [0, 0, 0] as [number, number, number]], ['body', [0, 0, 0] as [number, number, number]], ['head', [0, 0, 0] as [number, number, number]]]);
  const pose = poseBones([anims], { bind, pivots: base, vars: {}, query: () => 0 });
  assert.deepEqual(pose.get('leg')!.position, [0, 0, 0], 'the bone stays where its pivot is');
  assert.deepEqual(pose.get('head')!.position, [0, 14, 0], 'a child that is meant to go to 0 moves up by the distance of its pivot below the parent pivot');
});

test('.tga entity textures are opaque (their alpha is a material mask); a flowing liquid uses a quarter of its frame', () => {
  const img = { width: 2, height: 2, data: new Uint8ClampedArray([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0, 10, 11, 12, 0]) };
  assert.deepEqual([...opaque(img).data.filter((_, i) => i % 4 === 3)], [255, 255, 255, 255]);
  const c = cornerOf(img, 1);
  assert.deepEqual([c.width, c.height, ...c.data], [1, 1, 1, 2, 3, 0]);
  assert.equal(cornerOf(img, 2), img);
});

test('a command block turns its side arrows to the front, the notched texture when conditional', () => {
  const faces = { north: 'front', south: 'back', east: 'side', west: 'side', up: 'cond', down: 'cond' };
  const out = new Map();
  commandBlockBatches([0, 0, 0], 5, false, faces, new Set(), out);
  assert.deepEqual([...out.keys()].sort(), ['back', 'front', 'side']);
  assert.equal(out.get('front').positions.length, 18);
  assert.equal(out.get('side').positions.length, 4 * 18);
  const cond = new Map();
  commandBlockBatches([0, 0, 0], 5, true, faces, new Set(['north', 'south']), cond);
  assert.deepEqual([...cond.keys()].sort(), ['back', 'cond', 'front'], 'faces next to other blocks are skipped; the conditional sides use the notched texture');
  const north = new Map();
  commandBlockBatches([0, 0, 0], 5, false, faces, new Set(['east', 'west', 'up', 'down', 'south']), north);
  const side = north.get('side');
  const top = side.positions.slice(0, 3);
  assert.equal(top[0], 1, 'north face of an east-facing block: the first corner (texture top left) is on the east edge, where the arrow points');
});

test('a wolf rests with its tail at 36 degrees, so it hangs back and down instead of inside the body', () => {
  const p = new PackData();
  for (const [k, v] of parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'geometry.wolf', texture_width: 64, texture_height: 32 }, bones: [
    { name: 'body', pivot: [0, 10, 2], cubes: [{ origin: [-3, 3, -1], size: [6, 9, 6], uv: [18, 14] }] },
    { name: 'tail', pivot: [-1, 12, 8], cubes: [{ origin: [-1, 4, 7], size: [2, 8, 2], uv: [9, 18] }] },
    { name: 'leg0', pivot: [-2.5, 8, 7], cubes: [{ origin: [-2.5, 0, 6], size: [2, 8, 2], uv: [0, 18] }] },
  ] }] })) p.geometries.set(k, v);
  p.entities.set('minecraft:wolf', { id: 'minecraft:wolf', minEngine: [], textures: { default: 'textures/entity/wolf/wolf' }, geometry: { default: 'geometry.wolf' }, animations: { tail: 'animation.wolf.tail_default' }, animate: [], animateRefs: [{ name: 'tail' }], controllers: {}, renderControllers: [], scale: null });
  for (const [k, v] of parseAnimationFile({ animations: { 'animation.wolf.tail_default': { bones: { tail: { rotation: ['query.tail_angle * 57.3 - this', 0, 0] } } } } })) p.animations.set(k, v);
  const out = new Map();
  const e = new World(null).addEntity('minecraft:wolf', null, [0, 0, 0]);
  assert.equal(entityBatches(p, e, out), 'drawn');
  const z = [...out.values()][0].positions.filter((_: number, i: number) => i % 3 === 2);
  assert.ok(Math.min(...z) < -0.62, 'the tail reaches back (an entity at yaw 0 faces +z, so back is -z) beyond the end of the body, 9 pixels = 0.56');
});

test('an animation expression the Molang evaluator rejects leaves that channel alone instead of throwing', () => {
  const anims = parseAnimationFile({ animations: { a: { bones: { b: { rotation: ["'x' + 1", 20, 0] } } } } }).get('a')!;
  const pose = poseBones([anims], { bind: new Map([['b', [0, 0, 0] as [number, number, number]]]), pivots: new Map(), vars: {}, query: () => 0 });
  assert.deepEqual(pose.get('b')!.rotation, [0, 20, 0]);
});

test('rest animations: a controller that starts in a first-person state is drawn in its third-person state (the player)', () => {
  const p = cat();
  p.animations.set('animation.fp', { bones: { body: { rotation: [95, 0, 0] } } } as never);
  p.animationControllers.set('controller.animation.cat.move', { initial: 'first_person', states: { first_person: [{ name: 'fp' }], third_person: [{ name: 'sit' }] } });
  assert.deepEqual(restAnimations(p, p.entities.get('minecraft:cat')!).map((a) => a.id), ['animation.cat.sit']);
});
