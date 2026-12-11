import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PackData, type ClientEntity } from '../src/resources/pack.ts';
import { parseGeometryFile } from '../src/resources/geometry.ts';
import { parseAnimationFile } from '../src/resources/animation.ts';
import { entityBatches, entityLayers, mendDragon, pickName, restVars } from '../src/render/entities.ts';
import { cargoOf } from '../src/render/entityExtras.ts';
import { cubeUvs } from '../src/render/mesh.ts';
import { batchBounds } from '../src/render/pick.ts';
import { evaluate, parseAnimationMolang, parseMolang } from '../src/engine/molang.ts';
import { entityTga } from '../src/resources/tga.ts';
import { World } from '../src/engine/world.ts';

const client = (over: Partial<ClientEntity>): ClientEntity => ({
  id: 'minecraft:thing', minEngine: [], textures: { default: 'textures/entity/thing' }, geometry: { default: 'geometry.thing' }, animations: {}, animate: [],
  animateRefs: [], controllers: {}, renderControllers: [], scale: null, ...over,
});
const cubeGeo = (id: string, extra: Record<string, unknown> = {}) => parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: id, texture_width: 16, texture_height: 16 }, bones: [
  { name: 'body', pivot: [0, 0, 0], cubes: [{ origin: [-8, 0, -8], size: [16, 16, 16], uv: [0, 0] }], ...extra },
] }] }).get(id)!;
const draw = (p: PackData, type: string) => {
  const out = new Map();
  const status = entityBatches(p, new World(null).addEntity(type, null, [0, 0, 0]), out);
  return { status, out, bounds: batchBounds(out) };
};

test('pre_animation sets the variables the animations read: a creeper with unset swelling variables would shrink to nothing', () => {
  const p = new PackData();
  p.geometries.set('geometry.thing', cubeGeo('geometry.thing'));
  for (const [k, v] of parseAnimationFile({ animations: { 'animation.thing.swell': { bones: { body: { scale: ['variable.s', 'variable.s', 'variable.s'] } } } } })) p.animations.set(k, v);
  p.entities.set('minecraft:thing', client({
    animations: { swell: 'animation.thing.swell' }, animateRefs: [{ name: 'swell' }],
    preAnimation: ['variable.s = (Math.pow(Math.clamp(query.swell_amount, 0.0, 1.0), 4.0) * 0.4 + 1.0);'],
  }));
  const { bounds } = draw(p, 'minecraft:thing');
  assert.ok(bounds && bounds.hi[1] - bounds.lo[1] > 0.9, 'the cube keeps its size (variable.s is 1 at rest)');
  const vars = restVars(p.entities.get('minecraft:thing')!);
  assert.equal(vars.s, 1);
});

test('pre_animation reads the float suffix of resource pack Molang (3.975f)', () => {
  assert.equal(evaluate(parseAnimationMolang('3.975f / 4.0f'), { vars: {}, temp: {}, query: () => 0 }).value, 3.975 / 4);
  assert.equal(evaluate(parseAnimationMolang('variable.x1f + 1'), { vars: { x1f: 2 }, temp: {}, query: () => 0 }).value, 3);
});

test('render controllers are layers: each draws its own geometry and texture, a blending material is drawn blended', () => {
  const p = new PackData();
  p.geometries.set('geometry.thing', cubeGeo('geometry.thing'));
  p.geometries.set('geometry.outer', cubeGeo('geometry.outer'));
  p.renderControllers.set('controller.a', { partVisibility: [], geometry: 'Geometry.default', textures: ['Texture.default'], materials: ['Material.default'] });
  p.renderControllers.set('controller.b', { partVisibility: [], geometry: 'Geometry.outer', textures: ['Texture.default'], materials: ['Material.outer'] });
  p.renderControllers.set('controller.c', { partVisibility: [], geometry: 'Geometry.default', textures: ['Texture.default'], materials: ['Material.default'] });
  const c = client({
    geometry: { default: 'geometry.thing', outer: 'geometry.outer' }, materials: { default: 'thing', outer: 'thing_outer' },
    renderControllers: ['controller.a', 'controller.b', 'controller.c'],
    renderRefs: [{ name: 'controller.a' }, { name: 'controller.b' }, { name: 'controller.c', cond: 'query.is_powered' }],
  });
  p.entities.set('minecraft:thing', c);
  const layers = entityLayers(p, c);
  assert.deepEqual(layers.map((l) => [l.controller, l.blend]), [['controller.a', false], ['controller.b', true]], 'the powered layer is left out at rest');
  const { out } = draw(p, 'minecraft:thing');
  assert.deepEqual([...out.values()].map((b) => b.alpha), [undefined, 0.999]);
});

test('render controller expressions: ternaries and arrays name a geometry, a texture and a material', () => {
  const rc = { partVisibility: [], arrays: { skins: ['Texture.brown', 'Texture.white'], geos: ['Geometry.default', 'Geometry.sheared'] } };
  assert.equal(pickName('query.is_baby ? Texture.baby : Texture.default', 'Texture', rc), 'default');
  assert.equal(pickName('Array.skins[query.variant]', 'Texture', rc), 'brown');
  assert.equal(pickName('query.is_baby ? Geometry.baby : Array.geos[query.is_sheared]', 'Geometry', rc), 'default');
  assert.equal(pickName('Material.outer', 'Material', rc), 'outer');
});

test('a per-face UV without uv_size is as big as the face itself (an arrow\'s planes)', () => {
  const g = parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'a', texture_width: 32, texture_height: 32 }, bones: [
    { name: 'body', cubes: [{ origin: [0, -2.5, -3], size: [0, 5, 16], uv: { east: { uv: [0, 0] } } }] },
  ] }] }).get('a')!;
  assert.deepEqual(cubeUvs(g.bones[0].cubes[0]).east, [0, 0, 16, 5]);
});

test('an old-format child ADDS its cubes to a bone of the parent with the same name (sheep wool over the face, a witch\'s mole on the nose)', () => {
  const g = parseGeometryFile({
    'geometry.base': { texturewidth: 64, textureheight: 64, bones: [
      { name: 'head', pivot: [0, 18, -8], cubes: [{ origin: [-3, 16, -14], size: [6, 6, 8], uv: [0, 0] }] },
      { name: 'nose', pivot: [0, 26, 0], cubes: [{ origin: [-1, 23, -6], size: [2, 4, 2], uv: [24, 0] }] },
    ] },
    'geometry.child:geometry.base': { bones: [
      { name: 'head', cubes: [{ origin: [-3, 16, -12], size: [6, 6, 6], uv: [0, 32], inflate: 0.6 }] },
      { name: 'nose', cubes: [{ origin: [-1, 23, -6], size: [2, 4, 2], uv: [30, 0] }] },
    ] },
  }).get('geometry.child')!;
  const head = g.bones.find((b) => b.name === 'head')!;
  assert.equal(head.cubes.length, 2, 'face and wool');
  assert.deepEqual(head.pivot, [0, 18, -8], 'the pivot the child does not write stays');
  const nose = g.bones.find((b) => b.name === 'nose')!;
  assert.deepEqual(nose.cubes.map((c) => c.uv), [[30, 0]], 'the same box is not drawn twice: the child\'s texture coordinates win');
});

test('an old-format child written before its parent in the same file still finds it (models/mobs.json)', () => {
  const m = parseGeometryFile({ 'geometry.child:geometry.base': { bones: [{ name: 'b', cubes: [{ origin: [0, 0, 0], size: [1, 1, 1], uv: [0, 0] }] }] }, 'geometry.base': { bones: [{ name: 'a' }] } });
  assert.deepEqual(m.get('geometry.child')!.bones.map((b) => b.name).sort(), ['a', 'b']);
});

test('a boat has no geometry in the pack: the game builds it, so the model is built in', () => {
  const p = new PackData();
  p.entities.set('minecraft:boat', client({ id: 'minecraft:boat', geometry: { default: 'geometry.boat' } }));
  const { status, bounds } = draw(p, 'minecraft:boat');
  assert.equal(status, 'drawn');
  assert.ok(bounds && bounds.hi[2] - bounds.lo[2] > 1.8, 'about two blocks long');
});

test('what a minecart carries', () => {
  assert.equal(cargoOf('minecraft:tnt_minecart'), 'minecraft:tnt');
  assert.equal(cargoOf('minecraft:chest_minecart'), 'minecraft:chest');
  assert.equal(cargoOf('minecraft:minecart'), undefined);
});

test('.tga entity textures: black texels with alpha 0 are cut out, a coloured texel with a mask in its alpha is drawn', () => {
  const px = (r: number, g: number, b: number, a: number) => [r, g, b, a];
  const img = { width: 4, height: 1, data: new Uint8ClampedArray([...px(0, 0, 0, 0), ...px(120, 30, 200, 0), ...px(120, 30, 200, 6), ...px(10, 20, 30, 255)]) };
  assert.deepEqual([...entityTga(img).data].filter((_, k) => k % 4 === 3), [0, 255, 255, 255], 'the wing corner goes, an enderman\'s eyes and a blaze\'s mask stay');
});

test('an elder guardian is elder: its render controller picks the elder texture by it', () => {
  const p = new PackData();
  p.geometries.set('geometry.thing', cubeGeo('geometry.thing'));
  p.renderControllers.set('controller.g', { partVisibility: [], geometry: 'Geometry.default', textures: ['query.is_elder ? Texture.elder : Texture.default'], materials: ['Material.default'] });
  const c = client({ id: 'minecraft:elder_guardian', textures: { default: 'textures/entity/guardian', elder: 'textures/entity/guardian_elder' }, renderControllers: ['controller.g'], renderRefs: [{ name: 'controller.g' }] });
  assert.equal(entityLayers(p, c)[0].texture, 'textures/entity/guardian_elder');
  assert.equal(entityLayers(p, { ...c, id: 'minecraft:guardian' })[0].texture, 'textures/entity/guardian');
});

test('the dragon: a neck and a tail made of the neck box, and a second wing that is the first one mirrored', () => {
  const p = new PackData();
  for (const [k, v] of parseGeometryFile({ 'minecraft:geometry': [{ description: { identifier: 'geometry.dragon', texture_width: 256, texture_height: 256 }, bones: [
    { name: 'neck', pivot: [0, 24, 0], cubes: [{ origin: [-5, 19, -5], size: [10, 10, 10], uv: [192, 104] }] },
    { name: 'wing', pivot: [-12, 19, 2], cubes: [{ origin: [-68, 15, -2], size: [56, 8, 8], uv: [112, 88] }] },
    { name: 'wingtip', pivot: [-56, 24, 0], cubes: [{ origin: [-112, 22, -2], size: [56, 4, 4], uv: [112, 136] }] },
    { name: 'wing1', pivot: [12, 19, 2], cubes: [{ origin: [-44, 15, -2], size: [56, 8, 8], uv: [112, 88] }] },
    { name: 'wingtip1', pivot: [-56, 24, 0], cubes: [{ origin: [-112, 22, -2], size: [56, 4, 4], uv: [112, 136] }] },
    { name: 'rearleg', pivot: [-16, 8, 42], cubes: [{ origin: [-24, -20, 34], size: [16, 32, 16], uv: [0, 0] }] },
    { name: 'rearlegtip', pivot: [0, -8, -4], cubes: [{ origin: [-6, -38, -4], size: [12, 32, 12], uv: [0, 0] }] },
    { name: 'rearfoot', pivot: [0, -7, 4], cubes: [{ origin: [-9, -13, -16], size: [18, 6, 24], uv: [0, 0] }] },
  ] }] })) p.geometries.set(k, v);
  const g = mendDragon(p.geometries.get('geometry.dragon')!);
  const names = g.bones.map((b) => b.name);
  assert.ok(!names.includes('neck'));
  assert.deepEqual(['neck1', 'neck5', 'tail1', 'tail12'].map((n) => names.includes(n)), [true, true, true, true]);
  assert.equal(names.filter((n) => /^(neck|tail)\d+$/.test(n)).length, 17);
  const wing1 = g.bones.find((b) => b.name === 'wing1')!;
  assert.deepEqual([wing1.pivot[0], wing1.cubes[0].origin[0]], [12, 12], 'the second wing reaches out to the left, from x = 12 to 68');
  assert.deepEqual(g.bones.find((b) => b.name === 'wingtip1')!.pivot, [56, 24, 0]);
  const leg = (n: string) => g.bones.find((x) => x.name === n)!;
  assert.deepEqual([leg('rearlegtip').parent, leg('rearfoot').parent], ['rearleg', 'rearlegtip']);
  assert.deepEqual(leg('rearlegtip').pivot, [-16, -24, 38], 'the game puts the lower leg 32 pixels below the thigh joint, a foot 31 below that');
  assert.deepEqual(leg('rearfoot').pivot, [-16, -55, 42]);
  assert.deepEqual(leg('rearlegtip').cubes[0].origin, [-22, -54, 38], 'and its box hangs from there');
});

test('a goat has its horns, a rabbit its own size', () => {
  const p = new PackData();
  assert.deepEqual([restVars(client({ id: 'minecraft:goat' })).goat_has_left_horn, restVars(client({ id: 'minecraft:goat' })).goat_has_right_horn], [1, 1]);
  p.geometries.set('geometry.thing', cubeGeo('geometry.thing'));
  p.entities.set('minecraft:rabbit', client({ id: 'minecraft:rabbit', scale: 'query.is_baby ? (1 / 0.4) : (1 / 0.6)' }));
  const { bounds } = draw(p, 'minecraft:rabbit');
  assert.ok(bounds && Math.abs(bounds.hi[1] - bounds.lo[1] - 1) < 0.01, 'the 1 / 0.6 of the client script cancels the rabbit\'s own 0.6');
});

test('a guardian lying still in the water has its spikes out: the speed variable moves toward 1 on every evaluation, so it is run until it settles; resource pack Molang may call math.random', () => {
  const c = client({
    id: 'minecraft:guardian',
    initialize: ['variable.speed = 0.0;'],
    preAnimation: ['variable.speed = query.life_time < 0.1 ? 0.0 : (!query.is_in_water ? math.random(0.0, 1.0) : (query.is_moving ? variable.speed * 0.94 : variable.speed + (1.0 - variable.speed) * 0.06));', 'variable.extension = (1.0 - variable.speed) * 0.55;'],
  });
  const vars = restVars(c);
  assert.ok(Number(vars.speed) > 0.99 && Number(vars.extension) < 0.01);
  assert.throws(() => parseMolang('math.random(0, 1)'), /not simulated/, 'a command still refuses it');
});
