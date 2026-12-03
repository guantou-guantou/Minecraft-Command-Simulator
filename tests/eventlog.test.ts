import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatEvent } from '../src/eventlog.ts';
import type { SimEvent } from '../src/engine/types.ts';

const say: SimEvent = { type: 'chat', kind: 'say', tick: 3, line: 4, sender: 'A', text: 'hi' };
const trace: SimEvent = { type: 'trace', tick: 3, line: 4, branch: null, status: null, message: 'ran' };
const change: SimEvent = { type: 'change', tick: 3, line: 4, target: 'A', what: 'moved' };
const error: SimEvent = { type: 'chat', kind: 'error', tick: 3, line: 4, sender: null, text: 'bad' };

test('the command line keeps its indented trace lines', () => {
  assert.equal(formatEvent(say), 't3 [chat/say] <A> hi');
  assert.equal(formatEvent(trace), 't3   line 4: ran');
  assert.equal(formatEvent(change), 't3   line 4: A: moved');
  assert.equal(formatEvent(error), 't3 [chat/error] bad');
});

test('with a custom line label (the editors) every line starts right after the tick, so they line up', () => {
  const where = (n: number) => `line ${n}`;
  const lines = [say, trace, change].map((e) => formatEvent(e, where));
  assert.deepEqual(lines, ['t3 [chat/say] <A> hi', 't3 line 4: ran', 't3 line 4: A: moved']);
  assert.equal(formatEvent(error, where), 't3 [chat/error] bad (line 4)');
});
