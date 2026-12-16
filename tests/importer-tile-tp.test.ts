import assert from 'node:assert/strict';
import test from 'node:test';
import { commandCenter, planImport } from '../src/importer/plan.ts';
import { runPlan } from '../src/importer/runner.ts';
import type { SendResult, Transport } from '../src/importer/transport.ts';
import type { BdxCell } from '../src/bdx/bdx.ts';

const ok = (command: string): SendResult => ({ command, outcome: 'ok', at: Date.now(), ms: 1 });

function recorder() {
  const sent: string[] = [];
  const transport: Transport = {
    kind: 'recorder',
    stats: { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 },
    probe: async () => ({ ok: true, detail: '' }),
    send: async (c) => ok(c),
    sendBatch: async (commands) => {
      sent.push(...commands);
      return commands.map(ok);
    },
    // 命令方块内容走裸包（78），没有这条能力命令方块段会整段跳过（真实传输层都有）
    sendRawPacket: (packet: Uint8Array) => {
      sent.push(`raw:${packet.length}`);
    },
    close: async () => undefined,
  } as Transport;
  return { transport, sent };
}

const stone = (x: number, y: number, z: number): BdxCell => ({ pos: [x, y, z], block: { id: 'minecraft:stone', states: {} } });

test('commandCenter：setblock 取自身，fill 取两端中点，别的命令返回 null', () => {
  assert.deepEqual(commandCenter('setblock 10 64 -4 minecraft:stone'), [10, 64, -4]);
  assert.deepEqual(commandCenter('fill 0 64 0 15 64 15 minecraft:stone'), [8, 64, 8]);
  assert.equal(commandCenter('execute run tp @a[name="bot"] 1 2 3'), null);
});

test('plan 给每批算出中心，远处的批次中心明显不同', () => {
  // 两个相距 200 格的方块团 → 合并成两条 fill → 用 batchSize=1 拆成两批
  const cells = [stone(0, 64, 0), stone(1, 64, 0), stone(200, 64, 0), stone(201, 64, 0)];
  const plan = planImport(cells, [], { at: [0, 0, 0], batchSize: 1, fills: false });
  const centers = plan.phases[0].batchCenters ?? [];
  assert.equal(centers.length, 4, `四条 setblock 应各成一批，实际 ${centers.length}`);
  const xs = centers.map((c) => c?.[0] ?? 0);
  assert.ok(Math.max(...xs) - Math.min(...xs) >= 100, `中心应分得很开，实际 ${JSON.stringify(xs)}`);
});

test('导入时按批中心把机器人挪过去：距离超过阈值才 tp', async () => {
  const { transport, sent } = recorder();
  const cells = [stone(0, 64, 0), stone(1, 64, 0), stone(200, 64, 0), stone(201, 64, 0)];
  const plan = planImport(cells, [], { at: [0, 0, 0], batchSize: 2 });
  await runPlan(transport, plan, {
    teleport: { name: 'bot', to: [0, 67, 0] },
    waitForPermission: false,
  });
  const tps = sent.filter((c) => c.includes('tp @a[name="bot"]'));
  // 第一条是开头的居中传送，之后应有一条指向远处那批（x ≥ 100）
  assert.ok(tps.length >= 2, `200 格外的批次应该再触发一次传送，实际 ${JSON.stringify(tps)}`);
  const far = tps.slice(1).filter((c) => Number(/-?\d+ -?\d+ -?\d+$/.exec(c)?.[0].split(' ')[0] ?? 0) >= 100);
  assert.ok(far.length >= 1, `传送应指向远处那批，实际 ${JSON.stringify(tps)}`);
});

test('近处的批次不重复传送（阈值内不动）', async () => {
  const { transport, sent } = recorder();
  const cells = [stone(0, 64, 0), stone(1, 64, 0), stone(2, 64, 0), stone(3, 64, 0)];
  const plan = planImport(cells, [], { at: [0, 0, 0], batchSize: 2 });
  await runPlan(transport, plan, { teleport: { name: 'bot', to: [2, 67, 0] }, waitForPermission: false });
  const tps = sent.filter((c) => c.includes('tp @a[name="bot"]'));
  assert.equal(tps.length, 1, `阈值内只该有开头的居中传送，实际 ${JSON.stringify(tps)}`);
});

test('命令方块按距离分组写入：远端组会先传送（linger 默认 0 也不影响）', async () => {
  const { transport, sent } = recorder();
  const cells: BdxCell[] = [];
  for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) cells.push(stone(x, 64, z));
  // 两个相距很远的命令方块，应被分成两组并各传送一次
  cells.push({ pos: [0, 65, 0], block: { id: 'minecraft:command_block', states: { facing_direction: 2 }, cb: { command: 'say a', delay: 0, power: 'needs_redstone', line: 0, rotation: [0, 0], name: '', firstTick: false, track: true } } });
  cells.push({ pos: [120, 65, 0], block: { id: 'minecraft:command_block', states: { facing_direction: 2 }, cb: { command: 'say b', delay: 0, power: 'needs_redstone', line: 0, rotation: [0, 0], name: '', firstTick: false, track: true } } });
  const plan = planImport(cells, [], { at: [0, 0, 0], batchSize: 8 });
  assert.equal(plan.commandBlocks.length, 2, '两个命令方块都要进清单');
  await runPlan(transport, plan, { teleport: { name: 'bot', to: [2, 67, 2] }, waitForPermission: false });
  const tps = sent.filter((c) => c.includes('tp @a[name="bot"]'));
  assert.ok(tps.some((c) => / 120 /.test(c)), `远端命令方块组应该被传送过去，实际 ${JSON.stringify(tps)}`);
});

test('进度回报：单位与 total 一致，最后一批后能走到 total（不会卡住）', async () => {
  const { transport } = recorder();
  const cells: BdxCell[] = [];
  for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) cells.push(stone(x, 64, z));
  const plan = planImport(cells, [], { at: [0, 0, 0], batchSize: 2, fills: false });
  const totalCommands = plan.phases.reduce((n, p) => n + p.batches.reduce((m, b) => m + b.length, 0), 0);
  const seen: { done: number; total: number }[] = [];
  await runPlan(transport, plan, {
    teleport: { name: 'bot', to: [0, 67, 0] },
    waitForPermission: false,
    onProgress: (done, total) => seen.push({ done, total }),
  });
  assert.ok(seen.length > 0);
  for (const p of seen) assert.equal(p.total, totalCommands, 'total 必须是命令总数');
  assert.equal(seen.at(-1)?.done, totalCommands, `最后一条进度应到达 total，实际 ${JSON.stringify(seen.at(-1))}`);
  // 单调不减
  for (let i = 1; i < seen.length; i += 1) assert.ok(seen[i].done >= seen[i - 1].done);
});

test('目标常加载生效时，远处批次不重复传送', async () => {
  const { transport, sent } = recorder();
  Object.assign(transport, {
    beginTargetTickingArea: async () => ({ ok: true, detail: 'target', active: true }),
    endTargetTickingArea: async () => ({ ok: true, detail: 'target' }),
  });
  const cells = [stone(0, 64, 0), stone(1, 64, 0), stone(200, 64, 0), stone(201, 64, 0)];
  const plan = planImport(cells, [], { at: [0, 0, 0], batchSize: 2 });
  await runPlan(transport, plan, {
    teleport: { name: 'bot', to: [0, 67, 0] },
    waitForPermission: false,
  });
  const tps = sent.filter((c) => c.includes('tp @a[name="bot"]'));
  assert.equal(tps.length, 1, `目标常加载时只应保留开头的居中传送，实际 ${JSON.stringify(tps)}`);
});
