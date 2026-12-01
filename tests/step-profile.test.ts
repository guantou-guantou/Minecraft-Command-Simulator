import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const SRC = 'chain a(pos=(0, 0, 0)):\n    /say one\n    /scoreboard players add nope x 1\n    cb(conditional=true)\n    /say never\n    /say four\n';
const chatOf = (s: Simulation) => s.events.flatMap((e) => (e.type === 'chat' ? [`${e.kind}:${e.text}`] : []));

test('step() runs one command block at a time, then the end of the tick, and gives the same result as advance()', () => {
  const s = new Simulation(parse(SRC));
  s.activate('a');
  const steps = [];
  for (let i = 0; i < 5; i++) steps.push(s.step());
  assert.deepEqual(steps.map((x) => [x.kind, x.line, x.ok, x.skipped]), [
    ['block', 2, true, false],
    ['block', 3, false, false],
    ['block', 5, false, true],
    ['block', 6, true, false],
    ['tick', 0, null, false],
  ]);
  assert.equal(steps[0].chain, 'a');
  assert.equal(steps[0].index, 0);
  assert.equal(s.tick, 1);
  const adv = new Simulation(parse(SRC));
  adv.activate('a');
  adv.advance(1);
  assert.deepEqual(chatOf(s).filter((x) => x.startsWith('say')), chatOf(adv).filter((x) => x.startsWith('say')));
  assert.equal(s.midTick, false);
});

test('advance() finishes a tick that step() left half done', () => {
  const s = new Simulation(parse(SRC));
  s.activate('a');
  s.step();
  assert.equal(s.midTick, true);
  s.advance(1);
  assert.equal(s.tick, 1);
  assert.equal(s.midTick, false);
  assert.deepEqual(chatOf(s).filter((x) => x.startsWith('say')), ['say:one', 'say:four']);
});

test('the profile counts runs, failures, branches of execute and the blocks of every tick', () => {
  const s = new Simulation(parse('A = ent(type=player, pos=(0, 0, 0), name=A)\nB = ent(type=player, pos=(1, 0, 0), name=B)\nC = ent(type=player, pos=(2, 0, 0), name=C)\nchain a(pos=(0, 0, 0)):\n    cb(mode=rep, power=always_on)\n    /execute as @a run say hi\n    /scoreboard players add nope x 1\n'));
  s.advance(3);
  const line = (n: number) => s.profile.lines.get(n)!;
  assert.deepEqual([line(6).runs, line(6).fail, line(6).leaves], [3, 0, 9]);
  assert.deepEqual([line(7).runs, line(7).fail, line(7).leaves], [3, 3, 0]);
  assert.ok(line(6).ms >= 0);
  assert.deepEqual(s.profile.ticks.map((t) => t.jobs), [2, 2, 2]);
  s.resetProfile();
  assert.equal(s.profile.lines.size, 0);
  s.advance(1);
  assert.equal(s.profile.lines.size, 2);
  s.reset();
  assert.equal(s.profile.lines.size, 0);
});

test('the order the blocks ran in the last tick is kept', () => {
  const s = new Simulation(parse('chain a(pos=(0, 0, 0)):\n    /say one\n    /say two\n    /say three\n'));
  s.activate('a');
  s.advance(1);
  assert.deepEqual(s.ranOrderLastTick(), ['0,0,0', '1,0,0', '2,0,0']);
});