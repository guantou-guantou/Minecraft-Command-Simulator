import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

const { createImporterRuns } = createRequire(import.meta.url)('../electron/importer-run.cjs');

function harness() {
  const events: { type: string }[] = [];
  const children: { stdin: PassThrough; signals: string[]; onEvent: (e: object) => void; onExit: (code: number | null) => void }[] = [];
  const send = (event: { type: string }) => events.push(event);
  const runs = createImporterRuns((callbacks: Pick<typeof children[number], 'onEvent' | 'onExit'>) => {
    const signals: string[] = [];
    const child = { ...callbacks, stdin: new PassThrough(), signals, kill(signal: string) { signals.push(signal); return true; } };
    children.push(child);
    return child;
  }, send, 15);
  const start = (config: object) => {
    runs.start({}, config, send);
    return children.at(-1)!;
  };
  return { runs, events, start };
}

test('a completed import with a live terminal remains visible and cancellable across panels', () => {
  const { runs, start, events } = harness();
  const first = start({ import: {}, terminal: true });
  const { id } = runs.state();
  first.onEvent({ type: 'result', summary: { blocks: 2 } });
  assert.deepEqual(runs.state(), { id, terminal: true, holding: true, stopping: false });
  assert.throws(() => start({}), /终端/);
  runs.write(id, 'say hello');
  runs.cancel(id);
  runs.cancel(id);
  assert.deepEqual(first.signals, ['SIGTERM']);
  assert.equal(runs.state().stopping, true);
  assert.throws(() => runs.write(id, 'say late'), /终端/);
  assert.throws(() => start({}));
  first.onExit(null);
  assert.equal(runs.state(), null);
  const second = start({ terminal: true });
  const next = runs.state();
  assert.notEqual(next.id, id);
  // A delayed event, exit, cancellation or command from an old tab cannot affect the new child.
  first.onEvent({ type: 'result', summary: {} });
  first.onExit(null);
  runs.cancel(id);
  assert.throws(() => runs.write(id, 'say stale'));
  assert.deepEqual(second.signals, []);
  assert.deepEqual(runs.state(), next);
  assert.equal(events.filter(e => e.type === 'exit').length, 1);
  second.onEvent({ type: 'stage', name: 'terminal', status: 'start' });
  assert.equal(runs.state().holding, true);
  second.onExit(0);
  assert.equal(runs.state(), null);
});

test('error, result and login notifications do not release the child before close', () => {
  const { runs, start } = harness();
  for (const config of [{ loginOnly: true }, { import: {} }]) {
    const child = start(config);
    assert.ok(child.stdin.writableEnded);
    child.onEvent({ type: 'error', message: 'failed' });
    assert.throws(() => start({}));
    child.onExit(1);
    assert.equal(runs.state(), null);
  }
});

test('a stuck child receives a forced stop, but a replacement never inherits the timer', async () => {
  const { runs, start } = harness();
  const child = start({ terminal: true });
  runs.cancel(runs.state().id);
  await delay(40);
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  child.onExit(null);
  const old = start({});
  runs.cancel(runs.state().id);
  old.onExit(null);
  const next = start({});
  await delay(40);
  assert.deepEqual(old.signals, ['SIGTERM']);
  assert.deepEqual(next.signals, []);
  next.onExit(0);
});

test('an input pipe error stops the owner and leaves the next import available', () => {
  const { runs, start } = harness();
  const child = start({ terminal: true });
  child.stdin.emit('error', new Error('broken pipe'));
  assert.deepEqual(child.signals, ['SIGTERM']);
  child.onExit(1);
  start({}).onExit(0);
  assert.equal(runs.state(), null);
});
