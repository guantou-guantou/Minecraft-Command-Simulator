import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import lib from '../electron/lib.cjs';
import { PackData, type PackReader } from '../src/resources/pack.ts';
import { foxBatches, foxPose, foxRig, type FoxRig } from '../src/plugins/fmbe/forward.ts';
import { prerequisiteCommands } from '../src/plugins/fmbe/core.ts';
import { apply, mul } from '../src/resources/mat4.ts';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const MINI = path.join(import.meta.dirname, 'fixtures', 'mini-pack');
const reader = (root: string): PackReader => ({
  list: async (d) => (fs.existsSync(path.join(root, d)) ? fs.readdirSync(path.join(root, d)) : []),
  text: async (p) => (fs.existsSync(path.join(root, p)) ? fs.readFileSync(path.join(root, p), 'utf8') : null),
  base64: async (p) => (fs.existsSync(path.join(root, p)) ? fs.readFileSync(path.join(root, p)).toString('base64') : null),
});

test('validatePack accepts a resource pack and names what is missing otherwise', () => {
  assert.deepEqual(lib.validatePack(fs, MINI), { ok: true, name: 'Mini Pack', version: '1.0.0', minEngine: '1.26.60' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  try {
    assert.match((lib.validatePack(fs, tmp) as { error: string }).error, /missing manifest\.json, blocks\.json, textures\/terrain_texture\.json/);
    fs.mkdirSync(path.join(tmp, 'textures'));
    fs.writeFileSync(path.join(tmp, 'blocks.json'), '{}');
    fs.writeFileSync(path.join(tmp, 'textures', 'terrain_texture.json'), '{}');
    fs.writeFileSync(path.join(tmp, 'manifest.json'), '{"modules":[{"type":"data"}]}');
    assert.match((lib.validatePack(fs, tmp) as { error: string }).error, /no "resources" module/);
    fs.writeFileSync(path.join(tmp, 'manifest.json'), '{ nope');
    assert.match((lib.validatePack(fs, tmp) as { error: string }).error, /cannot be read/);
    assert.match((lib.validatePack(fs, path.join(tmp, 'blocks.json')) as { error: string }).error, /Not a folder/);
    assert.match((lib.validatePack(fs, path.join(tmp, 'gone')) as { error: string }).error, /does not exist/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('packPath keeps reads inside the pack', () => {
  const root = path.resolve('/packs/p');
  assert.equal(lib.packPath(root, 'textures/blocks/stone.png'), path.join(root, 'textures', 'blocks', 'stone.png'));
  for (const bad of ['../secret.txt', 'textures/../../x', path.resolve('/etc/passwd'), '', 'a\0b']) assert.equal(lib.packPath(root, bad), null, bad);
});

test('PackData indexes geometry, animations, entities, render controllers, block and item textures', async () => {
  const p = await PackData.load(reader(MINI));
  assert.deepEqual([p.geometries.has('geometry.fox'), p.animations.has('animation.test.lift'), p.entities.get('minecraft:fox')?.animate], [true, true, ['setup', 'move']]);
  assert.equal(p.blockFaces('minecraft:stone')?.north, 'textures/blocks/stone', 'the first variation');
  assert.deepEqual(p.blockFaces('grass_block'), { up: 'textures/blocks/grass_top', down: 'textures/blocks/dirt', north: 'textures/blocks/grass_side', south: 'textures/blocks/grass_side', east: 'textures/blocks/grass_side', west: 'textures/blocks/grass_side' }, 'the alias grass_block -> grass');
  assert.equal(p.blockFaces('diamond_ore'), null);
  assert.equal(p.blockFaces('hard_stone')?.north, 'textures/blocks/stone', 'the Education edition blocks use the textures of the plain ones');
  assert.deepEqual([p.itemTexture('apple'), p.itemTexture('minecraft:stick'), p.itemTexture('bow')], ['textures/items/apple', 'textures/items/stick', null]);
  const fox = p.entities.get('minecraft:fox')!;
  const geo = p.geometries.get('geometry.fox')!;
  assert.deepEqual([...p.hiddenBones(fox, geo, () => 0)], ['head_sleeping']);
  assert.deepEqual([...p.hiddenBones(fox, geo, (q) => (q === 'is_sleeping' ? 1 : 0))], ['head']);
});

const foxWith = (lines: string) => {
  const sim = new Simulation(parse(`f = ent(type=fox, pos=(0.5, 4, 0.5), tags=["wiki:fmbe"])\nitem(target=f, slot=slot.weapon.mainhand, type=stone)\n`));
  for (const l of lines.split('\n').filter(Boolean)) sim.runCommand(l, null, [0, 0, 0]);
  return sim.world.entities[0];
};

test('the FMBE forward pass poses the fox from the animations it plays and draws the held block on held_item', async () => {
  const p = await PackData.load(reader(MINI));
  const rig = foxRig(p) as FoxRig;
  assert.ok(!('error' in rig));
  assert.equal(rig.texture, 'textures/entity/fox/fox');
  assert.deepEqual(rig.base.map((a) => a.id), ['animation.fox.setup'], 'controllers in the animate list are left out');
  const still = foxWith('');
  const centre = (e: typeof still) => apply(mul(foxPose(rig, p, e).held, rig.itemOffset), [0, 0, 0]);
  assert.deepEqual(centre(still).map((v) => Math.round(v * 1e9) / 1e9), [0.5, 4.5, 0.5], 'seen in game: centred on the fox in x and z, resting on the fox\'s height');
  const lifted = foxWith('/playanimation @e[tag=wiki:fmbe] animation.test.lift none 0 "v.lift=2;" c.lift');
  assert.deepEqual(centre(lifted).map((v) => Math.round(v * 1e9) / 1e9), [0.5, 6.5, 0.5], '32 pixels up on the root bone = 2 blocks');
  const out = new Map();
  const r = foxBatches(rig, p, foxWith('/playanimation @e[tag=wiki:fmbe] animation.not.there none 0 "" c.x'), out);
  assert.deepEqual(r, { item: 'block', missing: ['animation.not.there'] });
  assert.equal(out.get('textures/entity/fox/fox').positions.length, 2 * 6 * 6 * 3, 'body and head, the hidden head_sleeping is left out');
  assert.equal(out.get('textures/blocks/stone').positions.length, 6 * 6 * 3);
  const blockOnly = new Map();
  foxBatches(rig, p, foxWith(''), blockOnly, false);
  assert.deepEqual([...blockOnly.keys()], ['textures/blocks/stone'], 'the fox model can be switched off');
});

test('the fox geometry without a held_item bone is reported', async () => {
  const p = await PackData.load(reader(MINI));
  p.geometries.get('geometry.fox')!.bones.pop();
  assert.deepEqual(foxRig(p), { error: 'The fox geometry has no held_item bone' });
  p.entities.delete('minecraft:fox');
  assert.deepEqual(foxRig(p), { error: 'The resource pack has no client entity for minecraft:fox' });
});

test('render controllers are layers: a bone is hidden only when every layer hides it; newer client entity files win', async () => {
  const p = await PackData.load(reader(MINI));
  const fox = p.entities.get('minecraft:fox')!;
  const geo = p.geometries.get('geometry.fox')!;
  p.renderControllers.set('controller.render.saddle', { partVisibility: [{ pattern: '*', expr: 'query.is_saddled' }] });
  fox.renderControllers = ['controller.render.saddle', 'controller.render.fox'];
  assert.deepEqual([...p.hiddenBones(fox, geo, () => 0)], ['head_sleeping'], 'the saddle layer hides everything, the model layer decides');
  const { compareVersions } = await import('../src/resources/pack.ts');
  assert.ok(compareVersions([1, 8, 0], []) > 0 && compareVersions([1, 2, 6], [1, 17, 10]) < 0 && compareVersions([1, 8], [1, 8, 0]) === 0);
});

test('with the Basic Edition prerequisite the block turns and shrinks about its own centre, as seen in game', async () => {
  const p = await PackData.load(reader(MINI));
  const rig = foxRig(p) as FoxRig;
  const fox = (expr: string) => {
    const sim = new Simulation(parse('f = ent(type=fox, pos=(0.0, 2.0, 0.0), tags=["wiki:fmbe"])\nitem(target=f, slot=slot.weapon.mainhand, type=stone)\n'));
    for (const c of prerequisiteCommands('wiki:fmbe')) sim.runCommand(`/${c}`, null, [0, 0, 0]);
    sim.runCommand(`/playanimation @e[tag=wiki:fmbe] animation.player.attack.positions none 0 "${expr}" wiki:setvariable`, null, [0, 0, 0]);
    sim.advance(3);
    const out = new Map();
    foxBatches(rig, p, sim.world.entities[0], out, false);
    const v = out.get('textures/blocks/stone').positions as number[];
    const range = (i: number) => [0, 1, 2].map((k) => v.filter((_, j) => j % 3 === k)).map((a) => [Math.min(...a), Math.max(...a)].map((x) => Math.round(x * 1e6) / 1e6))[i];
    return [range(0), range(1), range(2)];
  };
  assert.deepEqual(fox('v.xpos=8;v.zpos=8;'), [[0, 1], [2, 3], [0, 1]], 'one cell, resting on y = 2');
  assert.deepEqual(fox('v.xpos=8;v.zpos=8;v.xrot=90;'), [[0, 1], [2, 3], [0, 1]], 'a quarter turn about x leaves a full block in place');
  assert.deepEqual(fox('v.xpos=8;v.zpos=8;v.scale=0.5;'), [[0.25, 0.75], [2.25, 2.75], [0.25, 0.75]], 'half size about the centre: it floats a quarter block');
  assert.deepEqual(fox('v.xpos=8;v.zpos=8;v.xbasepos=8;'), [[0.5, 1.5], [2, 3], [0, 1]], 'half a block to the east');
});

test('flipbook textures: the first frame is the first of the frames list', async () => {
  const fs2 = await import('node:fs');
  const dir = fs2.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'fb-'));
  try {
    fs2.cpSync(MINI, dir, { recursive: true });
    fs2.writeFileSync(path.join(dir, 'textures', 'flipbook_textures.json'), '// c\n[{"flipbook_texture":"textures/blocks/fire_0","frames":[16,17,0]},{"flipbook_texture":"textures/blocks/lava"}]');
    const p = await PackData.load(reader(dir));
    assert.deepEqual([...p.flipbooks], [['textures/blocks/fire_0', 16], ['textures/blocks/lava', 0]]);
  } finally {
    fs2.rmSync(dir, { recursive: true, force: true });
  }
});
