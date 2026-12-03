import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';

const SRC = 'chain a at (0, 0, 0):\n    /say one\n    /say two\n    /say three\n';
const says = (s: Simulation) => s.events.flatMap((e) => (e.type === 'chat' && e.kind === 'say' ? [e.text] : []));

test('nextStep names the block that step() will run, without running it', () => {
  const s = new Simulation(parse(SRC));
  s.activate('a');
  const first = s.nextStep()!;
  assert.deepEqual([first.chain, first.index, first.command, first.line], ['a', 0, 'say one', 2]);
  assert.deepEqual(says(s), []);
  assert.equal(s.nextStep()!.command, 'say one');
  const done = s.step();
  assert.deepEqual([done.line, done.command], [first.line, first.command]);
  assert.deepEqual(says(s), ['one']);
  assert.equal(s.nextStep()!.command, 'say two');
});

test('nextStep follows the blocks of a placed chain and returns null at the end of the tick', () => {
  const s = new Simulation(parse(SRC));
  s.activate('a');
  const seen: string[] = [];
  for (let n = s.nextStep(); n; n = s.nextStep()) {
    seen.push(`${n.line}:${n.command}`);
    s.step();
  }
  assert.deepEqual(seen, ['2:say one', '3:say two', '4:say three']);
  assert.equal(s.midTick, true);
  assert.equal(s.nextStep(), null);
  s.step();
  assert.equal(s.midTick, false);
  assert.equal(s.tick, 1);
});

test('stepping with nextStep gives the same result as advance', () => {
  const a = new Simulation(parse(SRC));
  const b = new Simulation(parse(SRC));
  a.activate('a');
  b.activate('a');
  a.advance(2);
  while (b.tick < 2) {
    b.nextStep();
    b.step();
  }
  assert.deepEqual(says(b), says(a));
});
