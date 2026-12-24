import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyResult, describeDegraded } from '../src/plugins/importer/result.ts';
import { redactText } from '../src/plugins/importer/redact.ts';
import type { ImporterPlanSummary } from '../src/ui/desktop.ts';

const plan = (over: Partial<ImporterPlanSummary> = {}): ImporterPlanSummary => ({
  name: 'a.bdx', format: 'bdx', blocks: 10, size: [1, 1, 1], from: [0, 0, 0], to: [0, 0, 0], commands: 100, fills: 5, setblocks: 5, entities: 0,
  commandBlocks: 0, containerSlots: 0, signs: 0, signMode: 'skip', degraded: [], degradedTotal: 0, warnings: [], ...over,
});
const summary = (over: Record<string, unknown> = {}) => ({
  signs: 0, signsSent: 0, signsMatched: 0, signFailures: [], itemSlots: 0, itemSlotsOk: 0, commandBlocks: 0, commandBlocksSent: 0, degradedBlocks: 0,
  commands: 100, ok: 100, rejected: 0, timeouts: 0, stopped: false, reason: null, rejectedCommands: [], ...over,
});

test('every receipt ok and nothing left over is the only case that counts as ok', () => {
  assert.equal(classifyResult(summary(), plan()).verdict, 'ok');
});

test('structure blocks count as confirmed only after their readback matches', () => {
  const ok = classifyResult(summary({ structureBlocks: 2, structureBlocksOk: 2 }), plan());
  assert.equal(ok.verdict, 'ok');
  assert.equal(ok.confirmed.structureBlocks, 2);
  const partial = classifyResult(summary({ structureBlocks: 2, structureBlocksOk: 1 }), plan());
  assert.equal(partial.verdict, 'partial');
  assert.equal(partial.confirmed.structureBlocks, 1);
  assert.equal(partial.unconfirmed.structureBlocksNotOk, 1);
});

test('command blocks that were only sent are unconfirmed, so the result is partial', () => {
  const c = classifyResult(summary({ commandBlocks: 3, commandBlocksSent: 3 }), plan());
  assert.equal(c.verdict, 'partial');
  assert.equal(c.unconfirmed.commandBlocksSent, 3);
});

test('rejected and timed out commands are unconfirmed (a rejection can mean "no change"), not failures', () => {
  const c = classifyResult(summary({ ok: 90, rejected: 6, timeouts: 4 }), plan());
  assert.equal(c.verdict, 'partial');
  assert.deepEqual([c.unconfirmed.rejected, c.unconfirmed.timeouts, c.confirmed.commands], [6, 4, 90]);
});

test('a run that stopped early, or command blocks never sent, is a failure with the count of commands not sent', () => {
  const stopped = classifyResult(summary({ stopped: true, reason: 'connection lost: x', commands: 40, ok: 40 }), plan());
  assert.equal(stopped.verdict, 'failed');
  assert.equal(stopped.failed.notSent, 60);
  assert.equal(classifyResult(summary({ commandBlocks: 5, commandBlocksSent: 3 }), plan()).failed.commandBlocksUnsent, 2);
});

test('what the planner could not write is skipped, and a skipped part keeps the result from being ok', () => {
  const c = classifyResult(summary(), plan({ degradedTotal: 4, entities: 2 }));
  assert.equal(c.verdict, 'partial');
  assert.deepEqual([c.skipped.degraded, c.skipped.entities], [4, 2]);
});

test('degraded reasons are sorted into kinds with their slot numbers', () => {
  assert.deepEqual(describeDegraded('unsupported block NBT').map((d) => d.kind), ['nbt']);
  assert.deepEqual(describeDegraded('unsupported item NBT in slot 3, invalid item or slot 4').map((d) => [d.kind, d.slot]), [['itemNbt', 3], ['invalid', 4]]);
  assert.equal(describeDegraded('something new')[0].kind, 'other');
});

test('redaction hides typed values, phone numbers, long ids, tokens, addresses and user names, and keeps coordinates', () => {
  const text = 'login 13800138000 uid 1234567890123456789 server 12345678 at 1.95.233.225:19067 /Users/someone/Desktop/a.bdx fill 0 64 0 15 64 15 stone token eyJhbGciOi.eyJzdWIiOiIx.abc123';
  const out = redactText(text, ['12345678']);
  assert.doesNotMatch(out, /13800138000|1234567890123456789|12345678|1\.95\.233|someone|eyJhbGci/);
  assert.match(out, /fill 0 64 0 15 64 15 stone/);
  assert.match(out, /\/Users\/«已隐藏»\/Desktop/);
});
