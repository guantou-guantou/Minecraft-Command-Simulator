import test from 'node:test';
import assert from 'node:assert/strict';
import { planImport } from '../src/importer/plan.ts';
import { runPlan, type JournalEntry } from '../src/importer/runner.ts';
import { MockTransport } from '../src/importer/transport/mock.ts';
import type { BdxCell } from '../src/bdx/bdx.ts';
import type { BlockData } from '../src/engine/types.ts';

const cells = (n: number): BdxCell[] =>
  Array.from({ length: n }, (_, i) => ({ pos: [i, 0, 0], block: { id: 'minecraft:stone', states: { variant: i } } as BlockData }));

test('runner: every batch is sent, journaled and counted', async () => {
  const plan = planImport(cells(9), [], { at: [0, 0, 0], batchSize: 4, fills: false });
  const t = new MockTransport({ fallback: 'ok' });
  const journal: JournalEntry[] = [];
  const summary = await runPlan(t, plan, { journal: (e) => journal.push(e) });
  assert.equal(summary.ok, t.commands.length);
  assert.equal(summary.rejected, 0);
  assert.equal(summary.stopped, false);
  assert.equal(journal.length, summary.batches);
  assert.equal(journal.reduce((n, e) => n + e.commands, 0), t.commands.length);
});

test('runner: rejections are collected with their messages', async () => {
  const plan = planImport(cells(4), [], { at: [0, 0, 0], batchSize: 2, fills: false });
  const t = new MockTransport({ steps: [{ match: 'setblock 1 0 0', outcome: 'rejected', message: 'Unknown block type' }], fallback: 'ok' });
  const summary = await runPlan(t, plan, {});
  assert.equal(summary.rejected, 1);
  assert.equal(summary.rejectedCommands[0].message, 'Unknown block type');
  assert.equal(summary.stopped, false);
});

test('runner: a dead connection stops the run at the batch boundary', async () => {
  const plan = planImport(cells(12), [], { at: [0, 0, 0], batchSize: 2, fills: false });
  const t = new MockTransport({ steps: [{ match: 'setblock 4 0 0', outcome: 'disconnected', message: 'socket closed' }], fallback: 'ok' });
  const summary = await runPlan(t, plan, {});
  assert.equal(summary.stopped, true);
  assert.match(summary.reason ?? '', /socket closed/);
  assert.ok(t.commands.length <= 8, `sent ${t.commands.length} of 12`);
});

test('runner: the caller can stop between batches', async () => {
  const plan = planImport(cells(20), [], { at: [0, 0, 0], batchSize: 2, fills: false });
  const t = new MockTransport({ fallback: 'ok' });
  let done = 0;
  const summary = await runPlan(t, plan, { shouldStop: () => done >= 3, onProgress: () => done++ });
  assert.equal(summary.stopped, true);
  assert.equal(summary.reason, 'stopped by the caller');
});
