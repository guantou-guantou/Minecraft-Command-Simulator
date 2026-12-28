import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const says = (sim: Simulation) => sim.events.flatMap((e) => (e.type === 'chat' && e.kind === 'say' ? [e.text] : []));

test('/list succeeds with no players declared', () => {
  const sim = new Simulation(parse('z = ent(type=zombie, pos=(3.5, 4.0, 0.5))\n'));
  assert.equal(sim.runCommand('/list', null, [0, 0, 0]), true);
  assert.ok(sim.events.some((e) => e.type === 'chat' && /There are 0\/4 players online/.test(e.text)));
});

test('/list succeeds with players declared', () => {
  const sim = new Simulation(parse('A = ent(type=player, pos=(0.5, 4.0, 0.5), name=A)\n'));
  assert.equal(sim.runCommand('/list', null, [0, 0, 0]), true);
  assert.ok(sim.events.some((e) => e.type === 'chat' && /There are 1\/4 players online:/.test(e.text)));
  assert.ok(sim.events.some((e) => e.type === 'chat' && e.text === 'A'));
});

test('a conditional block after /list runs even without players', () => {
  const sim = new Simulation(parse('chain u(pos=(0, 0, 0), facing=east):\n    /list\n    cb(conditional=true)\n    /say down\n'));
  sim.activate('u');
  sim.advance(1);
  assert.deepEqual(says(sim), ['down']);
});

test('a chain head whose check is /list lets run: execute', () => {
  const sim = new Simulation(parse('chain a at (0, 0, 0):\n    if:\n        /list\n    run:\n        /say up\n'));
  sim.activate('a');
  sim.advance(3);
  assert.deepEqual(says(sim), ['up', 'up', 'up']);
});
