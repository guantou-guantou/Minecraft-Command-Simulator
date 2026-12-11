import assert from 'node:assert/strict';
import test from 'node:test';
import { DIMENSIONS, coordinateScale, parseDimension } from '../src/language/dimension.ts';
import { World } from '../src/engine/world.ts';

test('dimensions: overworld, nether, the_end and NetEase dm3 to dm20, nothing else', () => {
  assert.equal(DIMENSIONS.length, 21);
  assert.equal(parseDimension('dm3'), 'dm3');
  assert.equal(parseDimension('dm20'), 'dm20');
  for (const bad of ['dm2', 'dm21', 'dm0', 'end', 'minecraft:nether', 'DM3', '']) assert.equal(parseDimension(bad), null, bad);
  assert.equal(coordinateScale('nether'), 8);
  assert.deepEqual(['overworld', 'the_end', 'dm3', 'dm20'].map((d) => coordinateScale(d as never)), [1, 1, 1, 1]);
});

test('world: each dimension has its own blocks, write counts and version; the old calls mean the overworld', () => {
  const w = new World(null);
  w.setBlock([1, 64, 1], 'minecraft:stone');
  w.setBlock([1, 64, 1], 'minecraft:gold_block', {}, 'nether');
  w.setBlock([2, 64, 2], 'minecraft:dirt', {}, 'dm5');
  assert.equal(w.getBlock([1, 64, 1]), 'minecraft:stone');
  assert.equal(w.getBlock([1, 64, 1], 'nether'), 'minecraft:gold_block');
  assert.equal(w.getBlock([1, 64, 1], 'the_end'), 'minecraft:air');
  assert.equal(w.getBlock([2, 64, 2]), 'minecraft:air');
  assert.equal(w.getBlock([2, 64, 2], 'dm5'), 'minecraft:dirt');
  assert.equal(w.blocks.size, 1, 'world.blocks is the overworld');
  assert.equal(w.generation([1, 64, 1]), 1);
  assert.equal(w.generation([1, 64, 1], 'nether'), 1);
  w.setBlock([1, 64, 1], 'minecraft:air', {}, 'nether');
  assert.equal(w.generation([1, 64, 1], 'nether'), 2);
  assert.equal(w.getBlock([1, 64, 1]), 'minecraft:stone', 'clearing the nether cell leaves the overworld alone');
  assert.equal(w.version, 4);
  assert.deepEqual(w.usedDimensions(), ['overworld', 'dm5']);
});

test('world: an entity is in the overworld unless it is put elsewhere', () => {
  const w = new World(null);
  assert.equal(w.addEntity('minecraft:pig', null, [0, 64, 0]).dim, 'overworld');
  assert.equal(w.addEntity('minecraft:pig', null, [0, 64, 0], [0, 0], { dim: 'nether' }).dim, 'nether');
  assert.deepEqual(w.usedDimensions(), ['overworld', 'nether']);
});

import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const run = (sim: Simulation, cmd: string, at: [number, number, number] = [0, 64, 0]) => sim.runCommand(cmd, null, at);

test('commands: setblock, fill, clone, testforblock, execute if block and structures use the dimension of `execute in`', () => {
  const sim = new Simulation(parse(''));
  assert.ok(run(sim, '/execute in dm4 run setblock 1 64 1 gold_block'));
  assert.ok(run(sim, '/execute in dm4 run fill 3 64 3 4 64 4 stone'));
  assert.equal(sim.world.getBlock([1, 64, 1]), 'minecraft:air');
  assert.equal(sim.world.getBlock([1, 64, 1], 'dm4'), 'minecraft:gold_block');
  assert.equal(sim.world.dimension('dm4').blocks.size, 5);
  assert.ok(run(sim, '/execute in dm4 run testforblock 1 64 1 gold_block'));
  assert.equal(run(sim, '/testforblock 1 64 1 gold_block'), false, 'the overworld cell is empty');
  assert.ok(run(sim, '/execute in dm4 if block 1 64 1 gold_block run setblock 9 64 9 dirt'));
  assert.equal(sim.world.getBlock([9, 64, 9], 'dm4'), 'minecraft:dirt');
  assert.ok(run(sim, '/execute in dm4 run clone 3 64 3 4 64 4 10 64 10'));
  assert.equal(sim.world.getBlock([10, 64, 10], 'dm4'), 'minecraft:stone');
  assert.equal(sim.world.getBlock([10, 64, 10]), 'minecraft:air');
  assert.ok(run(sim, '/execute in dm4 run structure save s1 1 64 1 1 64 1 memory'));
  assert.ok(run(sim, '/execute in nether run structure load s1 20 64 20'));
  assert.equal(sim.world.getBlock([20, 64, 20], 'nether'), 'minecraft:gold_block');
  assert.equal(sim.world.getBlock([20, 64, 20]), 'minecraft:air');
});

test('commands: summon puts the entity in the execution dimension, tp moves it there, `at` takes its dimension back', () => {
  const sim = new Simulation(parse(''));
  assert.ok(run(sim, '/execute in nether run summon pig 1 64 1 0 0 "n"'.replace(' 0 0 "n"', '')));
  const pig = sim.world.entities[0];
  assert.equal(pig.dim, 'nether');
  assert.ok(run(sim, '/execute in dm9 run tp @e[type=pig] 2 70 2'));
  assert.equal(pig.dim, 'dm9');
  assert.ok(run(sim, '/execute as @e[type=pig] at @s run setblock ~ ~ ~ stone'));
  assert.equal(sim.world.getBlock([2, 70, 2], 'dm9'), 'minecraft:stone', '`at` takes the entity\'s dimension');
});

test('selectors: distance and volume arguments and @p/@n stay in the execution dimension, the others look everywhere', () => {
  const sim = new Simulation(parse(''));
  run(sim, '/summon pig 1 64 1');
  run(sim, '/execute in nether run summon pig 1 64 1');
  run(sim, '/execute in dm3 run summon cow 1 64 1');
  const count = (sel: string, at?: string) => {
    sim.world.entities.forEach((e) => e.tags.delete('hit'));
    run(sim, `/${at ?? ''}tag ${sel} add hit`.replace('/ ', '/'));
    return sim.world.entities.filter((e) => e.tags.has('hit')).length;
  };
  assert.equal(count('@e'), 3, 'no spatial argument: all dimensions');
  assert.equal(count('@e[type=pig]'), 2);
  assert.equal(count('@e[r=5]'), 1, 'r: this dimension only');
  assert.equal(count('@e[rm=0]'), 1, 'rm=0 is "everything in this dimension"');
  assert.equal(count('@e[dx=2,dy=2,dz=2,x=0,y=63,z=0]'), 1);
  assert.equal(count('@e[r=5]', 'execute in nether run '), 1);
  assert.equal(sim.world.entities.find((e) => e.tags.has('hit'))!.dim, 'nether');
  assert.equal(count('@e[c=2]'), 2, 'the count argument is not spatial');
});

test('execute in rejects unknown dimensions and says which exist', () => {
  const sim = new Simulation(parse(''));
  assert.equal(run(sim, '/execute in dm21 run say hi'), false);
  assert.equal(run(sim, '/execute in dm2 run say hi'), false);
  assert.ok(run(sim, '/execute in dm20 run say hi'));
});

test('language: dm= puts blocks, fills, entities, items and chains in a dimension', () => {
  const src = [
    'block(type=gold_block, pos=(1, 64, 1), dm=nether)',
    'fill(type=stone, from=(5, 64, 5), to=(6, 64, 5), dm=dm7)',
    'p = ent(type=pig, pos=(0.5, 64, 0.5), dm=the_end)',
    'block(type=chest, pos=(8, 64, 8), dm=dm3)',
    'item(target=(8, 64, 8), slot=slot.container, index=0, type=apple, dm=dm3)',
    'chain n(position=(20, 64, 20), dm=nether):',
    '    cb(mode=imp, power=always_on)',
    '    /say hi',
    '',
  ].join('\n');
  const prog = parse(src);
  assert.deepEqual(prog.diagnostics ?? [], []);
  const sim = new Simulation(prog);
  assert.equal(sim.world.getBlock([1, 64, 1], 'nether'), 'minecraft:gold_block');
  assert.equal(sim.world.getBlock([1, 64, 1]), 'minecraft:air');
  assert.equal(sim.world.getBlock([6, 64, 5], 'dm7'), 'minecraft:stone');
  assert.equal(sim.world.entityByHandle('p')!.dim, 'the_end');
  assert.equal(sim.world.getBlockData([8, 64, 8], 'dm3').items?.['slot.container:0']?.id, 'minecraft:apple');
  assert.equal(sim.world.getBlock([20, 64, 20], 'nether'), 'minecraft:command_block');
  assert.equal(sim.world.getBlock([20, 64, 20]), 'minecraft:air');
});

test('language: a wrong dm= is an error that names the dimensions', () => {
  const prog = parse('block(type=stone, pos=(1, 64, 1), dm=moon)\n');
  assert.match(JSON.stringify(prog.diagnostics ?? []), /dm must be overworld, nether, the_end or dm3 to dm20/);
});

test('command blocks run in their own dimension (chain dm=, structure-loaded blocks), cell by cell', () => {
  const src = [
    'chain n(position=(20, 64, 20), dm=nether):',
    '    cb(mode=imp, power=always_on)',
    '    /setblock ~ ~1 ~ gold_block',
    '    cb(mode=cha)',
    '    /setblock ~ ~2 ~ iron_block',
    '',
  ].join('\n');
  const sim = new Simulation(parse(src));
  sim.advance(3);
  assert.equal(sim.world.getBlock([20, 65, 20], 'nether'), 'minecraft:gold_block', 'the command ran in the nether');
  assert.equal(sim.world.getBlock([21, 66, 20], 'nether'), 'minecraft:iron_block', 'and so did the chained block');
  assert.equal(sim.world.getBlock([20, 65, 20]), 'minecraft:air');
  assert.equal(sim.world.blocks.size, 0);
});

import { cellsIn } from '../src/plugins/chains/model.ts';
import { exportScene, exportSceneBlocks } from '../src/engine/scene-export.ts';
import { snapshot } from '../src/engine/snapshot.ts';

test('viewOf: a world as one dimension shows it, the same object each time', () => {
  const w = new World(null);
  w.setBlock([1, 64, 1], 'minecraft:stone');
  w.setBlock([2, 64, 2], 'minecraft:dirt', {}, 'nether');
  w.addEntity('minecraft:pig', null, [0, 64, 0]);
  w.addEntity('minecraft:cow', null, [0, 64, 0], [0, 0], { dim: 'nether' });
  const nether = w.viewOf('nether');
  assert.equal(nether, w.viewOf('nether'));
  assert.deepEqual([...nether.blocks.keys()], ['2,64,2']);
  assert.deepEqual(nether.entities.map((e) => e.type), ['minecraft:cow']);
  assert.deepEqual(w.viewOf('overworld').entities.map((e) => e.type), ['minecraft:pig']);
  const v = nether.version;
  w.setBlock([3, 64, 3], 'minecraft:dirt', {}, 'nether');
  assert.equal(nether.version, v + 1);
  w.setBlock([4, 64, 4], 'minecraft:dirt');
  assert.equal(nether.version, v + 1, 'an overworld write does not change the nether version');
});

test('cellsIn: the run keys of one dimension as plain cell keys', () => {
  const keys = ['1,64,1', 'nether|2,64,2', 'dm5|3,64,3'];
  assert.deepEqual(cellsIn(keys, 'overworld'), ['1,64,1']);
  assert.deepEqual(cellsIn(keys, 'nether'), ['2,64,2']);
  assert.deepEqual(cellsIn(keys, 'dm5'), ['3,64,3']);
});

test('scene export takes one dimension and says which it left out', () => {
  const prog = parse('block(type=stone, pos=(1, 64, 1))\nblock(type=gold_block, pos=(5, 64, 5), dm=nether)\n');
  const a = exportScene(prog);
  assert.deepEqual(a.otherDimensions, ['nether']);
  assert.equal(a.template.blocks.filter((b) => b.id !== 'minecraft:air').length, 1);
  assert.equal(a.template.blocks.find((b) => b.id !== 'minecraft:air')!.id, 'minecraft:stone');
  const n = exportSceneBlocks(prog, 'nether');
  assert.deepEqual(n.otherDimensions, ['overworld']);
  assert.deepEqual(n.cells.map((c) => c.block.id), ['minecraft:gold_block']);
  assert.deepEqual(n.origin, [5, 64, 5]);
});

test('snapshot lists the blocks and entities of every dimension, naming the dimension when it is not the overworld', () => {
  const sim = new Simulation(parse('block(type=stone, pos=(1, 64, 1))\nblock(type=gold_block, pos=(5, 64, 5), dm=dm9)\np = ent(type=pig, pos=(0.5, 64, 0.5), dm=nether)\n'));
  const s = snapshot(sim);
  assert.deepEqual(s.blocks.map((b) => [b.dim ?? 'overworld', b.id]).sort(), [['dm9', 'minecraft:gold_block'], ['overworld', 'minecraft:stone']]);
  assert.equal(s.entities[0].dim, 'nether');
});


import { complete, sceneFrom } from '../src/language/complete.ts';

test('completion offers dm= and the dimension names', () => {
  const at = (text: string) => complete(text, text.length, sceneFrom(text, parse(text))).items.map((i) => i.label);
  assert.ok(at('block(type=stone, pos=(0, 0, 0), ').includes('dm='));
  assert.ok(at('chain a(position=(0, 64, 0), ').includes('dm='));
  assert.ok(at('block(type=stone, pos=(0, 0, 0), dm=ne').includes('nether'));
  assert.ok(at('block(type=stone, pos=(0, 0, 0), dm=dm2').includes('dm20'));
  assert.ok(at('block(type=stone, pos=(0, 0, 0), dm=the').includes('the_end'));
});

import { diagnose } from '../src/diagnose.ts';

test('the command check accepts execute in for every dimension and rejects others', () => {
  const bad = (d: string) => diagnose(`chain a:\n    cb(mode=imp)\n    /execute in ${d} run say hi\n`).all.map((x) => x.message).join('|');
  for (const d of ['overworld', 'nether', 'the_end', 'dm3', 'dm20']) assert.equal(bad(d), '', d);
  assert.notEqual(bad('dm21'), '');
});

test('tp across dimensions says so in the log', () => {
  const sim = new Simulation(parse(''));
  run(sim, '/summon pig 1 64 1');
  run(sim, '/execute in dm9 run tp @e[type=pig] 2 70 2');
  const text = sim.events.map((e) => (e.type === 'change' ? e.what : '')).join('\n');
  assert.match(text, /dimension overworld -> dm9/);
  run(sim, '/execute in dm9 run tp @e[type=pig] 3 70 3');
  assert.equal(sim.events.filter((e) => e.type === 'change' && /dimension/.test(e.what)).length, 1, 'no note when the dimension stays');
});

import { sceneToBdx } from '../src/plugins/importer/sceneBdx.ts';
import { parseBdx, bdxToCells } from '../src/bdx/bdx.ts';

test('save and import: the scene of one dimension becomes BDX content with its origin', () => {
  const prog = parse('block(type=stone, pos=(3, 64, 4))\nblock(type=gold_block, pos=(7, 65, 9), dm=nether)\nblock(type=dirt, pos=(9, 65, 9), dm=nether)\n');
  const a = sceneToBdx(prog, 'overworld');
  assert.deepEqual(a.origin, [3, 64, 4]);
  assert.equal(a.blocks, 1);
  const n = sceneToBdx(prog, 'nether');
  assert.deepEqual(n.origin, [7, 65, 9]);
  assert.equal(n.blocks, 2);
  assert.deepEqual(bdxToCells(parseBdx(n.content)).cells.map((c) => c.block.id).sort(), ['minecraft:dirt', 'minecraft:gold_block']);
});
