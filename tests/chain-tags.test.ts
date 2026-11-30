import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const ring = (guard: (n: string) => string) => `chain p(pos=(-1, 0, 0), facing=east):
    /scoreboard players set n c 0
chain a(pos=(0, 0, 0), facing=east):
    cb(mode=cha, power=always_on)
    /${guard('say A')}
chain b(pos=(1, 0, 0), facing=south):
    cb(mode=cha, power=always_on)
    /${guard('scoreboard players add n c 1')}
chain c(pos=(1, 0, 1), facing=west):
    cb(mode=cha, power=always_on)
    /${guard('structure load spin_ring 0 0 0')}
chain d(pos=(0, 0, 1), facing=north):
    cb(mode=cha, power=always_on)
    /${guard('structure load spin_c 1 0 1')}
`;
const says = (s: Simulation) => s.events.flatMap((e) => (e.type === 'chat' && e.kind === 'say' ? [e.text] : []));
const errors = (s: Simulation) => s.events.flatMap((e) => (e.type === 'chat' && e.kind === 'error' ? [e.text] : []));
const score = (s: Simulation) => s.world.scores.get('c')?.get('n:n');

test('a ring of chain blocks runs each block once per tick unless something writes the blocks again', () => {
  const sim = new Simulation(parse(ring((c) => c.startsWith('structure') ? 'say r' : c)));
  assert.deepEqual(sim.program.diagnostics, []);
  sim.runCommand('/scoreboard objectives add c dummy', null, [0, 0, 0]);
  sim.activate('p');
  sim.advance(1);
  assert.deepEqual(says(sim), ['A', 'r', 'r']);
  assert.equal(score(sim), 1);
  assert.deepEqual(errors(sim), []);
  assert.ok(sim.events.some((e) => e.type === 'trace' && /already ran in this tick/.test(e.message)));
});

test('a block that is signalled from two sides in the same tick runs once', () => {
  const sim = new Simulation(parse('chain x(pos=(0, 0, 0), facing=east):\n    /say x\nchain y(pos=(2, 0, 0), facing=west):\n    /say y\nchain m(pos=(1, 0, 0), facing=up):\n    cb(mode=cha, power=always_on)\n    /say m\n'));
  assert.deepEqual(sim.program.diagnostics, []);
  sim.activate('x');
  sim.activate('y');
  sim.advance(1);
  assert.deepEqual(says(sim).sort(), ['m', 'x', 'y']);
});

test('a self-closing ring reloads itself and stops when the counter says so', () => {
  const sim = new Simulation(parse(ring((c) => `execute if score n c matches ..2 run ${c}`)));
  assert.deepEqual(sim.program.diagnostics, []);
  const run = (c: string) => assert.equal(sim.runCommand(c, null, [0, 0, 0]), true, c);
  run('/scoreboard objectives add c dummy');
  run('/structure save spin_c 1 0 1 1 0 1 false memory true');
  run('/setblock 1 0 1 structure_void');
  run('/structure save spin_ring 0 0 0 1 0 1 false memory true');
  run('/structure load spin_c 1 0 1');
  sim.activate('p');
  sim.advance(1);
  assert.deepEqual(says(sim), ['A', 'A', 'A']);
  assert.equal(score(sim), 3);
  assert.deepEqual(errors(sim), []);
  assert.equal(sim.world.getBlock([1, 0, 1]), 'minecraft:chain_command_block');
  sim.runCommand('/scoreboard players set n c 0', null, [0, 0, 0]);
  sim.activate('p');
  sim.advance(1);
  assert.deepEqual(says(sim), ['A', 'A', 'A', 'A', 'A', 'A']);
});

test('structure load leaves a cell alone when the template holds structure_void there', () => {
  const sim = new Simulation(parse(''));
  const run = (c: string) => assert.equal(sim.runCommand(c, null, [0, 0, 0]), true, c);
  run('/setblock 0 0 0 structure_void');
  run('/setblock 1 0 0 stone');
  run('/structure save sv 0 0 0 1 0 0 false memory true');
  run('/setblock 5 0 0 diamond_block');
  run('/setblock 6 0 0 diamond_block');
  run('/structure load sv 5 0 0');
  assert.deepEqual([sim.world.getBlock([5, 0, 0]), sim.world.getBlock([6, 0, 0])], ['minecraft:diamond_block', 'minecraft:stone']);
});