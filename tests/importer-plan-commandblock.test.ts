import assert from 'node:assert/strict';
import test from 'node:test';
import { planImport } from '../src/importer/plan.ts';
import type { BdxCell } from '../src/bdx/bdx.ts';
import { buildBdx, parseBdx } from '../src/bdx/bdx.ts';
import { byte, compound, int, string as nbtString } from '../src/nbt/nbt.ts';

/** BDX 风格：命令方块内容在 block.cb 里（buildBdx 也正是靠它写出 26/27/36 号操作）。 */
const cbCell = (): BdxCell => ({
  pos: [1, 2, 3],
  block: {
    id: 'minecraft:repeating_command_block',
    states: { facing_direction: 3 },
    cb: { mode: 'rep', command: 'say hello', name: 'my-cb', delay: 5, firstTick: false, track: true, conditional: false, power: 'always_on' },
    entityNbt: compound({
      id: nbtString('CommandBlock'),
      TickDelay: int(5),
      TrackOutput: byte(1),
      Conditional: byte(0),
      auto: byte(1),
      ExecuteOnFirstTick: byte(0),
      CustomName: nbtString('my-cb'),
    }),
  },
} as unknown as BdxCell);

test('plan: 命令方块从"降级清单"变成 commandBlocks，NBT 字段按名映射', () => {
  const plan = planImport([cbCell()], [], { at: [0, 0, 0], fills: false });
  assert.equal(plan.degraded.length, 0, '命令方块不该再进降级清单');
  assert.equal(plan.commandBlocks.length, 1);
  const cb = plan.commandBlocks[0];
  assert.deepEqual(cb.pos, [1, 2, 3]);
  assert.equal(cb.spec.command, 'say hello');
  assert.equal(cb.spec.mode, 1, 'repeating_command_block → mode 1');
  assert.equal(cb.spec.tickDelay, 5);
  assert.equal(cb.spec.needsRedstone, false, 'auto=1 → 保持开启');
  assert.equal(cb.spec.shouldTrackOutput, true);
  assert.equal(cb.spec.name, 'my-cb');
  // 方块本身仍然要放
  const place = plan.phases.find((p) => p.kind === 'place')!;
  assert.ok(place.batches.flat().some((c) => c.includes('repeating_command_block')));
});

test('plan: 普通带 NBT 的方块仍然是降级（命令写不了它的 NBT）', () => {
  const chest = {
    pos: [0, 0, 0],
    block: { id: 'minecraft:chest', states: {}, entityNbt: compound({ Items: nbtString('x') }) },
  } as unknown as BdxCell;
  const plan = planImport([chest], [], { at: [0, 0, 0], fills: false });
  assert.equal(plan.commandBlocks.length, 0);
  assert.equal(plan.degraded.length, 1);
});

test('bdx: 命令方块走 BDX 自己的 cb 字段（不是 entityNbt），plan 能读出来', async () => {
  const { content } = buildBdx([cbCell()]);
  const back = parseBdx(content);
  assert.equal(back.blocks.length, 1);
  assert.equal(back.blocks[0].name, 'repeating_command_block', 'BDX 里名字不带命名空间');
  const { bdxToCells } = await import('../src/bdx/bdx.ts');
  const { cells } = bdxToCells(back);
  assert.equal(cells[0].block.id, 'minecraft:repeating_command_block', 'bdxToCells 会补命名空间');
  const plan = planImport(cells, [], { at: [0, 0, 0], fills: false });
  assert.equal(plan.commandBlocks.length, 1, '真实 BDX 路径也要能识别命令方块');
  assert.equal(plan.commandBlocks[0].spec.command, 'say hello');
  assert.equal(plan.commandBlocks[0].spec.mode, 1);
});
