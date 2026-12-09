import assert from 'node:assert/strict';
import test from 'node:test';
import { runPlan } from '../src/importer/runner.ts';
import type { ImportPlan } from '../src/importer/plan.ts';

const block = (i: number, command: string) => ({
  pos: [i, 64, 0] as [number, number, number],
  spec: { command, mode: 2 as const, needsRedstone: false, conditional: false },
});

const rig = () => {
  const log: string[] = [];
  const t = {
    kind: 'fake',
    sendBatch: async () => [],
    sendRawPacket: (p: Uint8Array) => log.push(`send:${p.length}`),
    flush: async () => void log.push('flush'),
  };
  return { t, log };
};

const plan = (blocks: ReturnType<typeof block>[]): ImportPlan => ({ phases: [], commandBlocks: blocks } as unknown as ImportPlan);

test('命令方块：分块发送，每块之间等发送队列清空，不再一口气全发', async () => {
  process.env.NC_CMDBLOCK_CHUNK = '4';
  process.env.NC_CMDBLOCK_GAP_MS = '0';
  process.env.NC_CMDBLOCK_SETTLE_MS = '0';
  process.env.NC_CMDBLOCK_LINGER_MS = '0';
  try {
    const { t, log } = rig();
    const summary = await runPlan(t as never, plan(Array.from({ length: 10 }, (_, i) => block(i, `say ${i}`))), { waitForPermission: false });
    assert.equal(log.filter((l) => l.startsWith('send')).length, 10);
    assert.deepEqual(log.slice(0, 6).map((l) => l.split(':')[0]), ['send', 'send', 'send', 'send', 'flush', 'send'], 'a flush after every 4 packets');
    assert.equal(summary.rejectedCommands.length, 0);
  } finally {
    for (const k of ['NC_CMDBLOCK_CHUNK', 'NC_CMDBLOCK_GAP_MS', 'NC_CMDBLOCK_SETTLE_MS', 'NC_CMDBLOCK_LINGER_MS']) delete process.env[k];
  }
});

test('命令方块：超过包长预算的长指令不再被悄悄丢掉，留到最后单独发，并在结果里列出', async () => {
  process.env.NC_CMDBLOCK_GAP_MS = '0';
  process.env.NC_CMDBLOCK_SETTLE_MS = '0';
  process.env.NC_CMDBLOCK_LINGER_MS = '0';
  try {
    const { t, log } = rig();
    const long = `say ${'你'.repeat(300)}`;
    const summary = await runPlan(t as never, plan([block(0, long), block(1, 'say hi'), block(2, `say ${'a'.repeat(900)}`)]), { waitForPermission: false });
    const sent = log.filter((l) => l.startsWith('send')).map((l) => Number(l.split(':')[1]));
    assert.equal(sent.length, 3);
    assert.ok(sent[0] < 512, 'the normal one goes first');
    assert.ok(sent[1] > 512 && sent[2] > 512, 'the long ones follow');
    assert.deepEqual(summary.longCommandBlocks.map((b) => b.pos[0]), [0, 2]);
    assert.equal(summary.rejectedCommands.length, 0);
    process.env.NC_CMDBLOCK_LONG = '0';
    const second = await runPlan(rig().t as never, plan([block(0, long)]), { waitForPermission: false });
    assert.equal(second.rejectedCommands.length, 1, 'NC_CMDBLOCK_LONG=0 skips them, and says so');
    assert.match(second.rejectedCommands[0].message ?? '', /NC_CMDBLOCK_LONG=0/);
  } finally {
    for (const k of ['NC_CMDBLOCK_GAP_MS', 'NC_CMDBLOCK_SETTLE_MS', 'NC_CMDBLOCK_LINGER_MS', 'NC_CMDBLOCK_LONG']) delete process.env[k];
  }
});
