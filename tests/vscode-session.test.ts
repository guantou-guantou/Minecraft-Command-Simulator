import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../vscode/src/session.ts';

const SRC = 'chain a at (0, 0, 0):\n    /execute as @e \\\n        run say one\n    /say two\n    /say three\n';
const says = (lines: string[]) => lines.filter((l) => l.includes('[chat/say]')).map((l) => l.replace(/^t\d+ \[chat\/say\] (<[^>]*> )?/, ''));
const opt = { file: '/p/s.mcsim', all: true };

test('step runs one block at a time and reports it with its physical line', () => {
  const s = new Sessions();
  const first = s.run('u', SRC, 'step', opt);
  assert.deepEqual([first.step?.chain, first.step?.index, first.step?.line], ['a', 0, 1]);
  assert.ok(first.lines.some((l) => l.startsWith('[step] a[0] /p/s.mcsim:2: ')), first.lines.join('\n'));
  assert.equal(first.midTick, true);
  const second = s.run('u', SRC, 'step', opt);
  assert.deepEqual(says(second.lines), ['two']);
  assert.equal(second.step?.line, 3);
  s.run('u', SRC, 'step', opt);
  const end = s.run('u', SRC, 'step', opt);
  assert.equal(end.step?.line, null);
  assert.equal(end.midTick, false);
  assert.equal(end.tick, 1);
});

test('advance finishes the tick that step left half done, and only the new log lines come back', () => {
  const s = new Sessions();
  s.run('u', SRC, 'step', opt);
  const adv = s.run('u', SRC, 'advance', opt, 2);
  assert.deepEqual(says(adv.lines), ['two', 'three']);
  assert.equal(adv.tick, 2);
  assert.equal(adv.midTick, false);
  assert.deepEqual(says(s.run('u', SRC, 'advance', opt, 1).lines), []);
});

test('reset and a changed script start a fresh world', () => {
  const s = new Sessions();
  s.run('u', SRC, 'advance', opt);
  const r = s.run('u', SRC, 'reset', opt);
  assert.deepEqual([r.reset, r.tick], [true, 0]);
  assert.deepEqual(says(s.run('u', SRC, 'advance', opt).lines), ['two', 'three']);
  const changed = s.run('u', SRC.replace('three', 'four'), 'advance', opt);
  assert.equal(changed.reset, true);
  assert.equal(changed.tick, 1);
  assert.match(changed.lines[0], /the script changed/);
  assert.deepEqual(says(changed.lines), ['two', 'four']);
});

test('sessions are per document, and a broken script or unknown chain does not run', () => {
  const s = new Sessions();
  s.run('a', SRC, 'advance', opt);
  assert.equal(s.run('b', SRC, 'step', opt).tick, 0);
  const broken = s.run('c', 'chain x at (0, 0, 0):\n    ???\n', 'advance', opt);
  assert.equal(broken.ok, false);
  assert.match(broken.lines[0], /^\/p\/s\.mcsim:\d+: /);
  const unknown = s.run('d', SRC, 'advance', { file: 'f', chains: ['zzz'] });
  assert.deepEqual(unknown.lines, ['No such chain: zzz']);
});
