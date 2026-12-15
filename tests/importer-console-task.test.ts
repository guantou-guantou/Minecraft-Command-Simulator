import assert from 'node:assert/strict';
import test from 'node:test';
import { byte, compound, list, short, string } from '../src/nbt/nbt.ts';
import { applyBlockEntity } from '../src/nbt/mcstructure.ts';
import type { BlockData } from '../src/engine/types.ts';
import { planImport } from '../src/importer/plan.ts';
import { importComplete, runPlan } from '../src/importer/runner.ts';
import { MockTransport } from '../src/importer/transport/mock.ts';

const at: [number, number, number] = [0, 64, 0];
const tag = compound({ display: compound({ Name: string('箱中宝物') }) });
const stack = (slot: number, named: boolean) => compound({
  Slot: byte(slot), Count: byte(1), Name: string('minecraft:apple'), Damage: short(0),
  ...(named ? { tag } : {}),
});
const chest = (): BdxCell => {
  const block: BlockData = { id: 'minecraft:chest', states: {} };
  applyBlockEntity(block, compound({ id: string('Chest'), Items: list(10, [stack(0, false), stack(1, true)]) }));
  return { pos: [0, 0, 0], block };
};

type BdxCell = Parameters<typeof planImport>[0][number];

test('nbtItems：带 display.Name 的箱子物品生成工作台任务，同时保留同箱普通物品', () => {
  const p = planImport([chest()], [], { at, nbtItems: true });
  assert.equal(p.degraded.length, 0);
  assert.equal(p.consoleContainers.length, 1);
  assert.deepEqual(p.consoleContainers[0], {
    pos: at,
    block: { id: 'minecraft:chest', states: {} },
    items: [
      { slot: 0, id: 'minecraft:apple', count: 1, data: 0 },
      { slot: 1, id: 'minecraft:apple', count: 1, data: 0, customName: '箱中宝物' },
    ],
  });
  const commands = p.phases.flatMap((phase) => phase.batches.flat());
  assert.equal(commands.some((cmd) => cmd.startsWith('replaceitem')), false);
});

test('nbtItems 关闭时完全保持旧行为：普通物品走命令，带标签物品降级', () => {
  const p = planImport([chest()], [], { at });
  assert.equal(p.consoleContainers.length, 0);
  assert.equal(p.degraded.length, 1);
  assert.match(p.degraded[0].reason, /slot 1/);
  assert.deepEqual(p.phases.flatMap((phase) => phase.batches.flat()).filter((cmd) => cmd.startsWith('replaceitem')),
    ['replaceitem block 0 64 0 slot.container 0 minecraft:apple 1 0']);
});

test('runner：工作台控制台任务成功才把这些槽位算作已确认', async () => {
  const p = planImport([chest()], [], { at, nbtItems: true });
  let seen: unknown;
  const ok = Object.assign(new MockTransport(), {
    async consoleContainer(task: unknown) {
      seen = task;
      return { ok: true, detail: 'ok' };
    },
  });
  const summary = await runPlan(ok, p, { phaseGapMs: 0 });
  assert.deepEqual(seen, p.consoleContainers[0]);
  assert.equal(summary.itemSlots, 2);
  assert.equal(summary.itemSlotsOk, 2);
  assert.equal(importComplete(summary), true);

  const noConsole = await runPlan(new MockTransport(), p, { phaseGapMs: 0 });
  assert.equal(noConsole.itemSlots, 2);
  assert.equal(noConsole.itemSlotsOk, 0);
  assert.equal(importComplete(noConsole), false);

  const failing = Object.assign(new MockTransport(), {
    async consoleContainer() { return { ok: false, detail: 'failed' }; },
  });
  const failed = await runPlan(failing, p, { phaseGapMs: 0 });
  assert.equal(failed.itemSlotsOk, 0);
  assert.equal(importComplete(failed), false);
});
