import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

/** The block a command placed with `setblock ~ ~ ~` after the given execute modifiers, run from `at`. */
const placed = (mods: string, at: [number, number, number] = [40, 64, -48]): string | null => {
  const sim = new Simulation(parse('p = ent(type=pig, pos=(1.5, 70, 1.5), name="p")\n'));
  assert.ok(sim.runCommand(`/execute ${mods} run setblock ~ ~ ~ stone`, null, at), mods);
  const found = [...sim.world.dimensions].flatMap(([dim, d]) => [...d.blocks.keys()].map((k) => ({ dim, k })));
  assert.equal(found.length, 1);
  lastDim = found[0].dim;
  return found[0].k;
};
let lastDim = '';

test('execute in scales x and z by the ratio of the dimensions\' coordinate scales (overworld 1, nether 8, the end 1), y stays', () => {
  assert.equal(placed('in nether'), '5,64,-6', 'overworld to nether: divided by 8');
  assert.equal(placed('in the_end'), '40,64,-48', 'overworld to the end: unchanged');
  assert.equal(placed('in overworld'), '40,64,-48');
  assert.equal(placed('in nether in overworld'), '40,64,-48', 'nether to overworld: times 8');
  assert.equal(placed('in nether in the_end'), '40,64,-48', 'nether to the end: times 8');
  assert.equal(placed('in the_end in nether'), '5,64,-6', 'the end to nether: divided by 8');
  assert.equal(placed('in nether in nether'), '5,64,-6', 'the same dimension twice does not scale again');
  assert.equal(lastDim, 'nether', 'and the block goes into the nether, not the overworld');
  placed('in dm5');
  assert.equal(lastDim, 'dm5');
  assert.equal(placed('in dm5 in nether'), '5,64,-6');
  assert.equal(placed('in nether in dm3'), '40,64,-48', 'the NetEase dm dimensions scale like the overworld');
});

test('the scaled position is the one the following sub-commands start from; at an entity takes its own position back', () => {
  assert.equal(placed('in nether positioned ~8 ~ ~16'), '13,64,10');
  assert.equal(placed('in nether align xyz'), '5,64,-6');
  assert.equal(placed('in nether at @e[name=p]'), '1,70,1', 'at sets the position (and the dimension) from the entity');
  assert.equal(placed('in nether at @e[name=p] in nether'), '0,70,0', 'a later in scales the entity position again');
});

test('positions with decimals are scaled exactly, and the trace says what happened', () => {
  const sim = new Simulation(parse(''));
  sim.runCommand('/execute in nether run setblock ~ ~ ~ stone', null, [4.4, 10, 12.8]);
  assert.deepEqual([...sim.world.dimension('nether').blocks.keys()], ['0,10,1']);
  assert.equal(sim.world.blocks.size, 0);
  const trace = sim.events.find((e) => e.type === 'trace' && /execute in nether/.test(e.message));
  assert.ok(trace && trace.type === 'trace' && /becomes \(0\.55, 10, 1\.6\)/.test(trace.message), trace && trace.type === 'trace' ? trace.message : 'no trace');
  assert.equal(sim.runCommand('/execute in moon run say hi', null, [0, 0, 0]), false, 'an unknown dimension is an error');
});
