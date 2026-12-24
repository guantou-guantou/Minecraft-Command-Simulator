import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport } from '../src/importer/plan.ts';
import { MockTransport } from '../src/importer/transport/mock.ts';
import { runPlan } from '../src/importer/runner.ts';

test('runner 在批次超过间隔后发送掉落物清理命令', async () => {
  const old = process.env.NC_KILL_ITEM_INTERVAL;
  process.env.NC_KILL_ITEM_INTERVAL = '1';
  try {
    const transport = new MockTransport({
      steps: [{ match: '^setblock 0 64 0 ', outcome: 'ok', delayMs: 1200 }],
    });
    const plan = planImport([{ pos: [0, 0, 0], block: { id: 'minecraft:stone', states: {} } }], [], { at: [0, 64, 0], signMode: 'skip' });
    await runPlan(transport, plan, { phaseGapMs: 0 });
    assert.ok(transport.commands.some((c) => c === 'kill @e[type=item]'));
  } finally {
    if (old === undefined) delete process.env.NC_KILL_ITEM_INTERVAL;
    else process.env.NC_KILL_ITEM_INTERVAL = old;
  }
});
