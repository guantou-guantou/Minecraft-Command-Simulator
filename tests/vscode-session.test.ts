import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../vscode/src/session.ts';

const SRC = 'chain a at (0, 0, 0):\n    /execute as @e \\\n        run say one\n    /say two\n    /say three\n';
const says = (lines: string[]) => lines.filter((l) => l.includes('[chat/say]')).map((l) => l.replace(/^t\d+ \[chat\/say\] (\[[^\]]*\] )?/, ''));
const opt = { file: '/p/s.mcsim', all: true };

test('step runs one block at a time and reports it with its physical line', () => {
  const s = new Sessions();
  const first = s.run('u', SRC, 'step', opt);
  assert.deepEqual([first.step?.chain, first.step?.index, first.step?.line], ['a', 0, 1]);
  assert.ok(first.lines.some((l) => l.startsWith('[step] a[0] line 2: ')), first.lines.join('\n'));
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
  assert.match(broken.lines[0], /^line \d+: /);
  const unknown = s.run('d', SRC, 'advance', { file: 'f', chains: ['zzz'] });
  assert.deepEqual(unknown.lines, ['No such chain: zzz']);
});

const REP = 'chain r at (0, 0, 0):\n    cb(mode=rep, power=needs_redstone)\n    /say tick\n';
const ticks = (lines: string[]) => lines.filter((l) => l.includes('[chat/say]')).length;

test('run runs each chain once, then advance continues in the same world without starting anything', () => {
  const s = new Sessions();
  const run = s.act('u', REP, 'run', { file: 'f', all: true }, 0);
  assert.equal(ticks(run.lines), 1);
  assert.equal(run.tick, 0);
  assert.equal(ticks(s.act('u', REP, 'advance', { file: 'f', all: true }, 2).lines), 0);
  assert.equal(s.act('u', REP, 'advance', { file: 'f', all: true }, 0).tick, 2);
});

test('activate and deactivate start and stop a repeat chain', () => {
  const s = new Sessions();
  const o = { file: 'f', all: true };
  const on = s.act('u', REP, 'activate', o);
  assert.ok(on.lines.some((l) => l.startsWith('[activated: ')));
  assert.equal(ticks(s.act('u', REP, 'advance', o, 3).lines), 3);
  s.act('u', REP, 'deactivate', o);
  assert.equal(ticks(s.act('u', REP, 'advance', o, 2).lines), 0);
});

test('run with ticks activates the chains and advances, and the next advance carries on', () => {
  const s = new Sessions();
  const o = { file: 'f', all: true };
  assert.equal(ticks(s.act('u', REP, 'run', o, 3).lines), 3);
  assert.equal(ticks(s.act('u', REP, 'advance', o, 1).lines), 1);
});

test('run starts a new world each time, commands run in the world as it is', () => {
  const s = new Sessions();
  const o = { file: 'f', all: true };
  s.act('u', SRC, 'run', o, 0);
  s.act('u', SRC, 'advance', o, 2);
  const cmd = s.act('u', SRC, 'command', { file: 'f', commands: ['/say direct'] });
  assert.deepEqual(says(cmd.lines), ['direct']);
  assert.equal(cmd.tick, 2);
  assert.equal(cmd.reset, false);
  const again = s.act('u', SRC, 'run', o, 0);
  assert.equal(again.tick, 0);
  assert.equal(again.reset, true);
});

test('a bare advance still starts the chosen chains when nothing was run or activated yet', () => {
  const s = new Sessions();
  assert.equal(ticks(s.act('u', REP, 'advance', { file: 'f', all: true }, 2).lines), 2);
});

test('run can add the world state to the log, and refuses unknown chains and broken scripts', () => {
  const s = new Sessions();
  assert.match(s.act('u', SRC, 'run', { file: 'f', all: true, state: true }, 0).lines.at(-1)!, /"entities"/);
  assert.deepEqual(s.act('u', SRC, 'run', { file: 'f', chains: ['zzz'] }, 0).lines, ['No such chain: zzz']);
  const broken = s.act('b', 'chain x at (0, 0, 0):\n    ???\n', 'run', { file: 'f', all: true }, 0);
  assert.equal(broken.ok, false);
  assert.match(broken.lines[0], /^line \d+: /);
});
