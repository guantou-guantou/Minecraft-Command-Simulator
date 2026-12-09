import test from 'node:test';
import assert from 'node:assert/strict';
import { MockTransport, parseReplay } from '../src/importer/transport/mock.ts';

test('mock: steps match in order and unknown commands fall back', async () => {
  const t = new MockTransport({
    steps: [
      { match: '^gamerule sendcommandfeedback false$', outcome: 'ok' },
      { match: 'structure load .*', outcome: 'rejected', message: 'unknown structure' },
    ],
    fallback: 'ok',
  });
  const [a, b, c] = await t.sendBatch(['gamerule sendcommandfeedback false', 'structure load x ~ ~ ~', 'say hi']);
  assert.equal(a.outcome, 'ok');
  assert.equal(b.outcome, 'rejected');
  assert.equal(b.message, 'unknown structure');
  assert.equal(c.outcome, 'ok');
  assert.deepEqual(t.commands, ['gamerule sendcommandfeedback false', 'structure load x ~ ~ ~', 'say hi']);
  assert.equal(t.stats.sent, 3);
  assert.equal(t.stats.rejected, 1);
});

test('mock: the fallback models a server that drops everything', async () => {
  const t = new MockTransport({ fallback: 'timeout' });
  const [r] = await t.sendBatch(['fill 0 0 0 1 1 1 stone']);
  assert.equal(r.outcome, 'timeout');
  assert.equal(t.stats.timeouts, 1);
});

test('replay: jsonl parsing skips comments and reports bad lines', () => {
  const steps = parseReplay(['# recorded run', '{"match":"^say","outcome":"ok"}', '', '{"match":"^fill","outcome":"rejected"}'].join('\n'));
  assert.equal(steps.length, 2);
  assert.equal(steps[1].outcome, 'rejected');
  assert.throws(() => parseReplay('{"outcome":"ok"}'), /match is required/);
  assert.throws(() => parseReplay('{oops}'), /replay line 1/);
});
