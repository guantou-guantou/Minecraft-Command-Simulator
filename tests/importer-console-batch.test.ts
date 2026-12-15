import assert from 'node:assert/strict';
import test from 'node:test';
import { byte, compound, list, short, string } from '../src/nbt/nbt.ts';
import { applyBlockEntity } from '../src/nbt/mcstructure.ts';
import type { BlockData } from '../src/engine/types.ts';
import { planImport } from '../src/importer/plan.ts';
import { importComplete, runPlan } from '../src/importer/runner.ts';
import { MockTransport } from '../src/importer/transport/mock.ts';
import { buildSignNbt } from '../src/importer/netease/block-entity.ts';
import { buildConsoleBankCommands, copyCommand, makeConsoleBankLayout } from '../src/importer/netease/console.ts';
import type { SignTask } from '../src/importer/nbt/sign.ts';
import type { ConsoleContainerTask } from '../src/importer/console-task.ts';

const at: [number, number, number] = [0, 64, 0];
const tag = compound({ display: compound({ Name: string('批量命名') }) });
const chestCell = (x: number): Parameters<typeof planImport>[0][number] => {
  const block: BlockData = { id: 'minecraft:chest', states: {} };
  applyBlockEntity(block, compound({
    id: string('Chest'),
    Items: list(10, [compound({
      Slot: byte(0), Count: byte(1), Name: string('minecraft:apple'), Damage: short(0), tag,
    })]),
  }));
  return { pos: [x, 0, 0], block };
};
const signCell = (x: number, text: string): Parameters<typeof planImport>[0][number] => ({
  pos: [x, 0, 0],
  block: { id: 'minecraft:standing_sign', states: {}, entityNbt: buildSignNbt([91, 7, 3], text, '') },
});

test('固定控制台批量布局：源箱/牌位/站位各自不重复，copy 不移动源', () => {
  const layout = makeConsoleBankLayout(100, -40, 200);
  assert.equal(layout.sources.length, 4);
  assert.equal(layout.signs.length, 4);
  assert.equal(layout.signStands.length, 4);
  const sourceKeys = layout.sources.map((p) => p.join(','));
  const signKeys = layout.signs.map((p) => p.join(','));
  const standKeys = layout.signStands.map((p) => p.join(','));
  assert.equal(new Set(sourceKeys).size, 4);
  assert.equal(new Set(signKeys).size, 4);
  assert.equal(new Set(standKeys).size, 4);
  assert.equal(sourceKeys.includes(layout.anvil.join(',')), false);
  assert.equal(sourceKeys.includes(layout.staging.join(',')), false);
  const cmds = buildConsoleBankCommands(layout);
  assert.equal(cmds.some((c) => /chest/.test(c)), false, '源箱按批次现场建，平台命令不预放箱子');
  assert.ok(cmds.some((c) => c.includes('anvil')));
  assert.equal(copyCommand([1, 2, 3], [4, 5, 6]), 'clone 1 2 3 1 2 3 4 5 6 masked');
});

test('runner：固定控制台按每批 4 个箱子处理并统一开关会话', async () => {
  const p = planImport([0, 2, 4, 6, 8].map(chestCell), [], { at, nbtItems: true });
  assert.equal(p.consoleContainers.length, 5);
  const groups: number[][] = [];
  let begins = 0, ends = 0, markerBegins = 0, markerEnds = 0;
  const t = Object.assign(new MockTransport(), {
    async beginTargetTickingArea() { markerBegins++; return { ok: true, detail: 'target' }; },
    async endTargetTickingArea() { markerEnds++; return { ok: true, detail: 'target clear' }; },
    async beginConsole() { begins++; return { ok: true, detail: 'console' }; },
    async endConsole() { ends++; return { ok: true, detail: 'console clear' }; },
    async consoleContainers(tasks: ConsoleContainerTask[]) {
      groups.push(tasks.map((x) => x.pos[0]));
      return tasks.map((x) => ({ ok: true, detail: `ok ${x.pos[0]}` }));
    },
    async writeSignsPlaced() { throw new Error('没有告示牌，不应调用'); },
  });
  const s = await runPlan(t, p, { phaseGapMs: 0 });
  assert.deepEqual(groups, [[0, 2, 4, 6], [8]]);
  assert.equal(begins, 1);
  assert.equal(ends, 1);
  assert.equal(markerBegins, 1);
  assert.equal(markerEnds, 1);
  assert.equal(s.itemSlotsOk, 5);
  assert.equal(s.containerSlotsOk, 5);
  assert.equal(importComplete(s), true);
});

test('runner：控制台会话失败就停、保留源并在结果里给未处理告示牌记账', async () => {
  const p = planImport([chestCell(0), signCell(2, '失败后的牌')], [], { at, nbtItems: true, signMode: 'write' });
  assert.equal(p.consoleContainers.length, 1);
  assert.equal(p.signs.length, 1);
  let ends = 0, signBatches = 0;
  const t = Object.assign(new MockTransport(), {
    async beginTargetTickingArea() { return { ok: true, detail: 'target' }; },
    async endTargetTickingArea() { return { ok: true, detail: 'target clear' }; },
    async beginConsole() { return { ok: true, detail: 'console' }; },
    async endConsole() { ends++; return { ok: false, detail: '源保留' }; },
    async consoleContainers() { return [{ ok: false, detail: '源箱回读失败' }]; },
    async writeSignsPlaced() { signBatches++; throw new Error('不应继续'); },
  });
  const s = await runPlan(t, p, { phaseGapMs: 0 });
  assert.equal(ends, 1);
  assert.equal(signBatches, 0);
  assert.equal(s.stopped, true);
  assert.equal(importComplete(s), false);
  assert.equal(s.signFailures.length, 1);
  assert.equal(s.signFailures[0].status, 'skipped');
  assert.match(s.reason ?? '', /源箱回读失败|源保留/);
});

test('runner：固定控制台按每批 4 块告示牌处理', async () => {
  const p = planImport([0, 2, 4, 6, 8].map((x) => signCell(x, `牌 ${x}`)), [], { at, signMode: 'write' });
  assert.equal(p.signs.length, 5);
  const groups: SignTask[][] = [];
  const t = Object.assign(new MockTransport(), {
    async beginTargetTickingArea() { return { ok: true, detail: 'target' }; },
    async endTargetTickingArea() { return { ok: true, detail: 'target clear' }; },
    async beginConsole() { return { ok: true, detail: 'console' }; },
    async endConsole() { return { ok: true, detail: 'clear' }; },
    async consoleContainers() { return []; },
    async writeSignsPlaced(tasks: SignTask[]) {
      groups.push(tasks);
      return tasks.map(() => ({ sent: true, status: 'match' as const, detail: 'ok' }));
    },
  });
  const s = await runPlan(t, p, { phaseGapMs: 0 });
  assert.deepEqual(groups.map((g) => g.length), [4, 1]);
  assert.equal(s.signsSent, 5);
  assert.equal(s.signsMatched, 5);
  assert.equal(importComplete(s), true);
});
