// Found in the review of PR 7: many victims, and victims outside the overworld.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const errors = (sim: Simulation) => sim.events.flatMap((e) => (e.type === 'chat' && e.kind === 'error' ? [e.text] : []));

test('600 entities that do not fit are refused with a message, not with a RangeError', () => {
  const sim = new Simulation(parse(Array.from({ length: 600 }, (_, i) => `e${i} = ent(type=cow, pos=(0.5, 4, 0.5))`).join('\n') + '\n'));
  assert.equal(sim.world.entities.length, 600);
  assert.equal(sim.runCommand('/spreadplayers 0 0 5 6 @e', null, [0, 0, 0]), false);
  const [text, ...more] = errors(sim);
  assert.deepEqual(more, []);
  const least = /^Could not spread 600 players around 0\.00,0\.00 \(too many players for space - try using spread of at most (\d+\.\d\d)\)$/.exec(text)?.[1];
  assert.ok(least !== undefined && Number(least) < 5, text);
  assert.ok(sim.world.entities.every((e) => e.pos[0] === 0.5 && e.pos[1] === 4 && e.pos[2] === 0.5), 'nobody moves');
});

/** Ground of the overworld at y=0; in the nether at y=5. */
const world = () => {
  const sim = new Simulation(parse('region(from=(-20, -4, -20), to=(20, 30, 20))\nfill(type=stone, from=(-20, 0, -20), to=(20, 0, 20))\ncow = ent(type=cow, pos=(0.5, 20, 0.5), name=n)\npig = ent(type=pig, pos=(0.5, 20, 0.5), name=o)\n'));
  sim.world.entities.find((e) => e.type.endsWith('cow'))!.dim = 'nether';
  return sim;
};
const fillNether = (sim: Simulation, y: number, id: string) => {
  for (let x = -20; x <= 20; x++) for (let z = -20; z <= 20; z++) sim.world.setBlock([x, y, z], id, {}, 'nether');
};
const heightOf = (sim: Simulation, type: string) => sim.world.entities.find((e) => e.type.endsWith(type))!.pos[1];

test('spreadplayers takes the ground of the dimension the entity is in', () => {
  const sim = world();
  fillNether(sim, 5, 'minecraft:netherrack');
  assert.equal(sim.runCommand('/execute in nether run spreadplayers 0 0 1 10 @e[type=cow]', null, [0, 0, 0]), true, errors(sim).join());
  assert.equal(heightOf(sim, 'cow'), 7);
  sim.advance(20);
  assert.equal(heightOf(sim, 'cow'), 6);
  assert.equal(sim.runCommand('/spreadplayers 0 0 1 10 @e[type=pig]', null, [0, 0, 0]), true);
  assert.equal(heightOf(sim, 'pig'), 2);
});

test('lava on top counts only in the dimension the entity is in', () => {
  const sim = world();
  fillNether(sim, 5, 'minecraft:netherrack');
  fillNether(sim, 6, 'minecraft:lava');
  assert.equal(sim.runCommand('/execute in nether run spreadplayers 0 0 1 10 @e[type=cow]', null, [0, 0, 0]), false);
  assert.equal(heightOf(sim, 'cow'), 20);
  assert.equal(sim.runCommand('/spreadplayers 0 0 1 10 @e[type=pig]', null, [0, 0, 0]), true);
  assert.equal(heightOf(sim, 'pig'), 2);
});
