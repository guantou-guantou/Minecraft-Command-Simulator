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
