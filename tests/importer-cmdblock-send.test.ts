import assert from 'node:assert/strict';
import test from 'node:test';
import { runPlan } from '../src/importer/runner.ts';
import { planImport, type ImportPlan } from '../src/importer/plan.ts';
import type { BdxCell } from '../src/bdx/bdx.ts';
import type { Transport } from '../src/importer/transport.ts';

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

test('命令方块：长指令照常写（不再留到最后），在结果里列出；NC_CMDBLOCK_LONG=0 才跳过并说明', async () => {
  process.env.NC_CMDBLOCK_GAP_MS = '0';
  process.env.NC_CMDBLOCK_SETTLE_MS = '0';
  process.env.NC_CMDBLOCK_LINGER_MS = '0';
  try {
    const { t, log } = rig();
    const long = `say ${'你'.repeat(300)}`;
    const summary = await runPlan(t as never, plan([block(0, long), block(1, 'say hi'), block(2, `say ${'a'.repeat(1900)}`)]), { waitForPermission: false });
    assert.equal(log.filter((l) => l.startsWith('send')).length, 3, 'all three are sent');
    assert.deepEqual(summary.longCommandBlocks.map((b) => b.pos[0]), [0, 2]);
    assert.equal(summary.rejectedCommands.length, 0);
    process.env.NC_CMDBLOCK_LONG = '0';
    const second = await runPlan(rig().t as never, plan([block(0, long)]), { waitForPermission: false });
    assert.equal(second.rejectedCommands.length, 1);
    assert.match(second.rejectedCommands[0].message ?? '', /NC_CMDBLOCK_LONG=0/);
  } finally {
    for (const k of ['NC_CMDBLOCK_GAP_MS', 'NC_CMDBLOCK_SETTLE_MS', 'NC_CMDBLOCK_LINGER_MS', 'NC_CMDBLOCK_LONG']) delete process.env[k];
  }
});

test('命令方块：按位置分组，机器人逐组走过去再写（服务端只收约 13 格内的写入）', async () => {
  process.env.NC_CMDBLOCK_GAP_MS = '0';
  process.env.NC_CMDBLOCK_SETTLE_MS = '0';
  process.env.NC_CMDBLOCK_LINGER_MS = '0';
  process.env.NC_CMDBLOCK_MOVE_MS = '0';
  try {
    const log: string[] = [];
    const t = {
      kind: 'fake',
      sendBatch: async (cmds: string[]) => (log.push(...cmds.map((c) => `cmd:${c}`)), cmds.map((command) => ({ command, outcome: 'ok' }))),
      sendRawPacket: () => log.push('send'),
      flush: async () => undefined,
    };
    // two clusters 40 blocks apart: 3 blocks around x=0 and 2 around x=40
    const blocks = [block(0, 'say a'), block(2, 'say b'), block(40, 'say c'), block(1, 'say d'), block(41, 'say e')];
    await runPlan(t as never, plan(blocks), { waitForPermission: false, teleport: { name: 'Bot', to: [20, 70, 0] } });
    const moves = log.filter((l) => l.startsWith('cmd:'));
    assert.equal(moves.length, 2 + 1, 'the first teleport of the plan, then one per group');
    const idx = log.map((l, i) => (l.startsWith('cmd:') ? i : -1)).filter((i) => i >= 0);
    assert.equal(log.slice(idx[0] + 1, idx[1]).length, 0, 'no packet before the first move');
    assert.equal(log.slice(idx[0], idx[1] + 1).filter((l) => l === 'send').length, 0);
    assert.equal(log.slice(idx[1] + 1, idx[2]).filter((l) => l === 'send').length, 3, 'three blocks near x=0 are written from the first stand');
    assert.equal(log.slice(idx[2] + 1).filter((l) => l === 'send').length, 2, 'two blocks near x=40 from the second');
    assert.match(log[idx[1]], /tp @a\[name="Bot"\] 1 66 0/, 'it stands above the middle of the first cluster');
    assert.match(log[idx[2]], /tp @a\[name="Bot"\] 41 66 0/);
  } finally {
    for (const k of ['NC_CMDBLOCK_GAP_MS', 'NC_CMDBLOCK_SETTLE_MS', 'NC_CMDBLOCK_LINGER_MS', 'NC_CMDBLOCK_MOVE_MS']) delete process.env[k];
  }
});


test('命令方块：目标常加载区在 78 内容包全部发完并 flush 之后才移除', async () => {
  process.env.NC_CMDBLOCK_SETTLE_MS = '0';
  process.env.NC_CMDBLOCK_LINGER_MS = '0';
  process.env.NC_CMDBLOCK_GAP_MS = '0';
  const command: BdxCell = {
    pos: [3, 64, 0],
    block: {
      id: 'minecraft:command_block',
      states: { facing_direction: 2 },
      cb: { command: 'say kept', name: '', delay: 0, power: 'needs_redstone', firstTick: false, track: true, line: 0, rotation: [0, 0] },
    } as never,
  };
  const plan = planImport([{ pos: [0, 64, 0], block: { id: 'minecraft:stone', states: {} } as never }, command], [], { at: [0, 0, 0] });
  const events: string[] = [];
  const transport = {
    kind: 'fake',
    pacesCommands: true,
    stats: { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 },
    sendBatch: async (commands: string[]) => {
      events.push(...commands.map((c) => `cmd:${c}`));
      return commands.map((c) => ({ command: c, outcome: 'ok' as const, at: 0, ms: 0 }));
    },
    sendRawPacket: () => events.push('raw'),
    flush: async () => events.push('flush'),
    beginTargetTickingArea: async () => { events.push('tick:begin'); return { ok: true, detail: 'target', active: true }; },
    endTargetTickingArea: async () => { events.push('tick:end'); return { ok: true, detail: 'target' }; },
    probe: async () => ({ ok: true, detail: '' }),
    send: async () => ({ command: '', outcome: 'ok' as const, at: 0, ms: 0 }),
    close: async () => undefined,
  } as unknown as Transport;
  try {
    await runPlan(transport, plan, { waitForPermission: false, commandRatePerSecond: 0 });
    const rawAt = events.indexOf('raw');
    const endAt = events.indexOf('tick:end');
    assert.ok(rawAt >= 0, `expected a 78 packet, events=${JSON.stringify(events)}`);
    assert.ok(endAt > rawAt, `target ticking area ended before command-block content: ${JSON.stringify(events)}`);
  } finally {
    for (const k of ['NC_CMDBLOCK_SETTLE_MS', 'NC_CMDBLOCK_LINGER_MS', 'NC_CMDBLOCK_GAP_MS']) delete process.env[k];
  }
});


test('命令方块：只有有内容的内容进入数据进度', async () => {
  process.env.NC_CMDBLOCK_SETTLE_MS = '0';
  process.env.NC_CMDBLOCK_LINGER_MS = '0';
  process.env.NC_CMDBLOCK_GAP_MS = '0';
  const bars: string[] = [];
  const transport = {
    kind: 'fake',
    pacesCommands: true,
    stats: { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 },
    sendBatch: async (commands: string[]) => commands.map((c) => ({ command: c, outcome: 'ok' as const, at: 0, ms: 0 })),
    sendRawPacket: () => undefined,
    flush: async () => undefined,
    actionbar: async (text: string) => { bars.push(text); },
    probe: async () => ({ ok: true, detail: '' }),
    send: async () => ({ command: '', outcome: 'ok' as const, at: 0, ms: 0 }),
    close: async () => undefined,
  } as unknown as Transport;
  try {
    const p = plan([block(0, 'say content'), block(1, '   ')]);
    await runPlan(transport, p, { waitForPermission: false, commandRatePerSecond: 0 });
    const last = bars.at(-1) ?? '';
    assert.match(last, /数据 .*§f1\/1 §a100%/);
    assert.match(last, /命令方块 §f1\/1/);
    assert.doesNotMatch(last, /命令方块 §f[01]\/2/);
  } finally {
    for (const k of ['NC_CMDBLOCK_SETTLE_MS', 'NC_CMDBLOCK_LINGER_MS', 'NC_CMDBLOCK_GAP_MS']) delete process.env[k];
  }
});
