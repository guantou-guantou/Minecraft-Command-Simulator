import assert from 'node:assert/strict';
import test from 'node:test';
import { readPermissionState } from '../src/importer/transport/netease.ts';
import { runPlan } from '../src/importer/runner.ts';
import type { Transport, SendResult } from '../src/importer/transport.ts';
import type { ImportPlan } from '../src/importer/plan.ts';

const okResult = (command: string): SendResult => ({ command, outcome: 'ok', at: Date.now(), ms: 1 });

/** 一个只记录经过的命令的假传输层。 */
function fakeTransport(opts: { permission?: { build: boolean; teleport: boolean; raw: Record<string, unknown> } | null; failOnBatch?: number; probeOutcomes?: string[] } = {}) {
  const sent: string[] = [];
  let fillBatches = 0;
  const transport: Transport & { permissions(): { build: boolean; teleport: boolean; raw: Record<string, unknown> } | null } = {
    kind: 'fake',
    stats: { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 },
    permissions: () => opts.permission ?? null,
    probe: async () => ({ ok: true, detail: '' }),
    send: async (c: string) => okResult(c),
    sendBatch: async (commands: string[]) => {
      // 权限探测是"只有一条命令"的批次，单独按 probeOutcomes 走
      if (commands.length === 1 && /^execute run tp /.test(commands[0]) && opts.probeOutcomes) {
        const outcome = opts.probeOutcomes.shift() ?? 'ok';
        sent.push(commands[0]);
        return [{ command: commands[0], outcome: outcome as SendResult['outcome'], at: Date.now(), ms: 1 }];
      }
      if (commands[0]?.startsWith('fill ')) {
        fillBatches += 1;
        if (opts.failOnBatch && fillBatches === opts.failOnBatch) throw new Error('socket closed');
      }
      sent.push(...commands);
      return commands.map(okResult);
    },
    close: async () => undefined,
  };
  return { transport, sent, fillBatches: () => fillBatches };
}

const plan = (n: number): ImportPlan => ({
  phases: [{ kind: 'blocks', batches: Array.from({ length: n }, (_, i) => [`fill ${i} 0 0 ${i} 0 0 stone`]) }],
  commandBlocks: [],
  stats: { blocks: n, fills: n, setblocks: 0, commands: n, skippedAir: 0, entities: 0 },
  degraded: [],
  warnings: [],
}) as unknown as ImportPlan;

test('权限表：从 ModEventS2C 里认出 PermissionStateInit', () => {
  const value = ['ModEventS2C', ['Minecraft', 'aiPartnerCommand', 'PermissionStateInit', { permission: { build: true, teleport: 1, mine: false } }]];
  const p = readPermissionState(value);
  assert.equal(p?.build, true);
  assert.equal(p?.teleport, true);
  assert.equal((p?.raw as Record<string, unknown>).mine, false);
});

test('权限表：结构不认识时返回 null（交给探测命令，而不是当成没权限）', () => {
  assert.equal(readPermissionState(['ModEventS2C', ['Minecraft', 'x', 'SomethingElse', {}]]), null);
  assert.equal(readPermissionState(null), null);
});

test('导入前会等权限：权限表说能建就直接过，不发探测命令', async () => {
  const { transport, sent } = fakeTransport({ permission: { build: true, teleport: true, raw: {} } });
  const permission: string[] = [];
  await runPlan(transport, plan(1), {
    teleport: { name: 'bot', to: [0, 64, 0] },
    onPermission: (p) => permission.push(p.state),
    waitForPermission: true,
  });
  assert.deepEqual(permission, ['granted']);
  const teleports = sent.filter((c) => /tp @a\[name="bot"\]/.test(c));
  assert.equal(teleports.length, 1, 'granted 时只该有 teleport 那一条，没有额外探测');
});

test('导入前会等权限：探测失败就一直等，第 3 次成功后才开始导入', async () => {
  const { transport, sent } = fakeTransport({ permission: null, probeOutcomes: ['rejected', 'rejected', 'ok'] });
  const states: string[] = [];
  const summary = await runPlan(transport, plan(2), {
    teleport: { name: 'bot', to: [0, 64, 0] },
    onPermission: (p) => states.push(p.state),
    permissionPollMs: 1,
    permissionTimeoutMs: 5000,
  });
  assert.equal(states.at(-1), 'granted');
  assert.equal(states.filter((s) => s === 'waiting').length, 3);
  assert.equal(summary.ok, 2);
  assert.ok(sent.some((c) => /tp @a\[name="bot"\]/.test(c)));
});

test('导入前会等权限：超时抛错并说明怎么授权', async () => {
  const { transport } = fakeTransport({ permission: null, probeOutcomes: Array(50).fill('rejected') });
  await assert.rejects(
    () =>
      runPlan(transport, plan(1), {
        teleport: { name: 'bot', to: [0, 64, 0] },
        permissionPollMs: 1,
        permissionTimeoutMs: 20,
        waitForPermission: true,
      }),
    /\/op bot/,
  );
});

test('断线续导：第六批出错后，从第 7 批继续（前面不重发）', async () => {
  const first = fakeTransport({ permission: { build: true, teleport: true, raw: {} }, failOnBatch: 6 });
  let cursor = 0;
  await assert.rejects(
    () =>
      runPlan(first.transport, plan(10), {
        teleport: { name: 'bot', to: [0, 64, 0] },
        onBatchDone: (n) => {
          cursor = n;
        },
      }),
    /socket closed/,
  );
  assert.equal(cursor, 5, '出错前完成了 5 批');

  const second = fakeTransport({ permission: { build: true, teleport: true, raw: {} } });
  const summary = await runPlan(second.transport, plan(10), {
    teleport: { name: 'bot', to: [0, 64, 0] },
    resumeFrom: cursor,
  });
  // 跳过的 5 批不重复发送：只发了剩下 5 批
  const fills = second.sent.filter((c) => c.startsWith('fill '));
  assert.equal(fills.length, 5);
  assert.equal(fills[0].startsWith('fill 5 '), true);
  assert.equal(summary.ok, 5);
});
