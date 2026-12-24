import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NeteaseTransport } from '../src/importer/transport/netease.ts';

test('大结构目标常加载拆成多个不超过 100 区块的区域并在结束时移除', async () => {
  const t = Object.create(NeteaseTransport.prototype) as any;
  t.link = {};
  t.joined = true;
  t.sendBatch = async (commands: string[]) => commands.map((command) => ({ outcome: 'ok', command, at: 0, ms: 0 }));
  const r = await t.beginTargetTickingArea({ from: [210, 150, 210], to: [409, 157, 409] });
  assert.equal(r.active, true);
  const adds = t.targetTickNames as string[];
  assert.deepEqual(adds, ['mcsimtarget1', 'mcsimtarget2']);
  const end = await t.endTargetTickingArea();
  assert.equal(end.ok, true);
  assert.deepEqual(t.targetTickNames, []);
});
