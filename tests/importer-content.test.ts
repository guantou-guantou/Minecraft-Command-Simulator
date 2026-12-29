import assert from 'node:assert/strict';
import test from 'node:test';
import { bdxToCells, buildBdx, parseBdx } from '../src/bdx/bdx.ts';
import { loadStructureFile } from '../src/importer/load.ts';
import { commandCenter, planImport } from '../src/importer/plan.ts';
import { applyBlockEntity, blockEntityOf, exportMcstructure, importMcstructure } from '../src/nbt/mcstructure.ts';
import { byte, compound, list, short, string } from '../src/nbt/nbt.ts';
import type { BlockData } from '../src/engine/types.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { parse } from '../src/language/parser.ts';

import { importComplete, runPlan, type RunSummary } from '../src/importer/runner.ts';
import { MockTransport } from '../src/importer/transport/mock.ts';
import { cellsToMcsim } from '../src/convert/to-mcsim.ts';

const at: [number, number, number] = [0, 64, 0];
test('真实结构与 BDX：条件状态进入命令方块计划', () => {
  const cells = [...loadStructureFile('tests/fixtures/test_structure.mcstructure').cells];
  for (const input of [cells, bdxToCells(parseBdx(buildBdx(cells).content)).cells]) {
    const p = planImport(input, [], { at });
    assert.equal(p.commandBlocks[0].spec.conditional, true);
  }
});

test('真实箱子：先放方块再恢复物品，目标坐标包含偏移', () => {
  const cells = [...loadStructureFile('tests/fixtures/test_structure.mcstructure').cells];
  const p = planImport(cells.filter(c => c.block.id === 'minecraft:chest'), [], { at });
  const commands = p.phases.flatMap(phase => phase.batches.flat());
  assert.match(commands[0], /^setblock /);
  assert.deepEqual(commandCenter(commands[1]), [2, 65, 2]);
  const s = new Simulation(parse(''));
  for (const cmd of commands) s.runCommand(cmd, null, [0, 0, 0]);
  assert.equal(s.world.getBlockData([2, 65, 2]).items?.['slot.container:13'].id, 'minecraft:diamond');
});

test('BDX 40：只有 items 的容器也要写入，非法 ID 不拼进指令', () => {
  const { cells } = bdxToCells({ warnings: [], blocks: [{ name: 'chest', states: '[]', pos: [0,0,0],
    chest: [{ name: 'minecraft:apple', count: 2, data: 0, slot: 4 }, { name: 'bad id', count: 1, data: 0, slot: 5 }] }] });
  const plan = planImport(cells, [], { at });
  assert.deepEqual(plan.phases.flatMap(p => p.batches.flat()).slice(1), ['replaceitem block 0 64 0 slot.container 4 minecraft:apple 2 0']);
  assert.equal(plan.degraded.length, 1);
});

test('箱子自定义物品：文件往返保留原始标签，普通指令导入报告降级', () => {
  const block: BlockData = { id: 'minecraft:chest', states: {} };
  const item = compound({ Slot: byte(4), Name: string('minecraft:apple'), Count: byte(2), Damage: short(0),
    tag: compound({ display: compound({ Name: string('纪念品'), Lore: list(8, [string('第一行')]) }) }) });
  const raw = compound({ id: string('Chest'), Items: list(10, [item]) });
  applyBlockEntity(block, raw);
  const bytes = exportMcstructure({ size: [1,1,1], blocks: [block], entities: [], origin: at });
  const mc = importMcstructure(bytes).blocks[0];
  const bdx = bdxToCells(parseBdx(buildBdx([{ pos: at, block: mc }]).content)).cells;
  const n = bdx[0].block.entityNbt;
  assert.ok(n?.t === 'compound' && n.v.Items.t === 'list');
  assert.deepEqual(n.v.Items.v[0], item);
  const plan = planImport(bdx, [], { at });
  assert.equal(plan.degraded.length, 1);
  assert.equal(plan.stats.commands, 1);
  delete mc.items!['slot.container:4'];
  const empty = blockEntityOf(mc, at);
  assert.ok(empty?.t === 'compound');
  assert.deepEqual(empty.v.Items, list(10, []));
});

test('脚本往返：同一箱子的普通物品和复杂物品都在，替换后不继承旧标签', () => {
  const block: BlockData = { id: 'minecraft:chest', states: {} };
  const tag = compound({ display: compound({ Name: string('箱中宝物') }) });
  const apple = (i: number) => compound({ Count: byte(1), Name: string('minecraft:apple'), Slot: byte(i), ...(i ? { tag } : {}) });
  applyBlockEntity(block, compound({ id: string('Chest'), Items: list(10, [apple(0), apple(1)]) }));
  // A stack moved to a new chest no longer has the original block entity.
  delete block.entityNbt;
  const text = cellsToMcsim([{ pos: [0,0,0], block }], [], { offset: at, fills: true, entities: false, source: 'chest.bdx' }).text;
  const program = parse(text);
  assert.deepEqual(program.diagnostics, []);
  const s = new Simulation(program);
  const items = () => s.world.getBlockData(at).items!;
  assert.equal(items()['slot.container:0'].id, 'minecraft:apple');
  assert.deepEqual(items()['slot.container:1'].rawNbt, apple(1));
  s.runCommand('replaceitem block 0 64 0 slot.container 1 apple', null, [0,0,0]);
  assert.equal(items()['slot.container:1'].rawNbt, undefined);
});

test('容器写入单独统计，告示牌跳过、物品被拒不得报告完整成功', async () => {
  const p = planImport([
    { pos: [0,0,0], block: { id: 'minecraft:chest', states: {}, items: {
      'slot.container:2': { id: 'minecraft:apple', count: 1, data: 0, components: {} },
    } } },
    { pos: [1,0,0], block: { id: 'minecraft:standing_sign', states: {}, entityNbt: compound({ Text: string('例子') }) } },
  ], [], { at, signMode: 'skip' });
  const s = await runPlan(new MockTransport(), p, { phaseGapMs: 0 });
  assert.equal(s.itemSlots, 1);
  assert.equal(s.itemSlotsOk, 1);
  assert.equal(s.degradedBlocks, 1);
  assert.equal(importComplete(s), false);
  const r = await runPlan(new MockTransport({ steps: [{ match: '^replaceitem', outcome: 'rejected' }] }), p, { phaseGapMs: 0 });
  assert.equal(r.itemSlotsOk, 0);
  assert.equal(r.rejected, 1);
  assert.equal(importComplete(r), false);
});

test('断线批次不推进续导游标，重连保留上轮回执统计', async () => {
  const p = planImport(['stone','dirt','gold_block'].map((id,i) => ({ pos: [i,0,0], block: { id: 'minecraft:' + id, states: {} } })), [], { at, batchSize: 1, fills: false });
  let cursor = 0;
  let previous: RunSummary | undefined;
  const first = await runPlan(new MockTransport({ steps: [{ match: 'dirt', outcome: 'disconnected' }] }), p, {
    onBatchDone(n, s) { cursor = n; previous = s; },
  });
  assert.ok(first.stopped);
  assert.equal(cursor, 1);
  const second = new MockTransport();
  const done = await runPlan(second, p, { resumeFrom: cursor, previous });
  assert.equal(done.ok, 3);
  assert.equal(second.commands.length, 2);
  assert.equal(importComplete(done), true);
});

test('混合槽位：跳过越界和带标签的物品，保留可导入槽位与标签编辑', () => {
  const block: BlockData = { id: 'minecraft:chest', states: {} };
  const tag = compound({ display: compound({ Name: string('礼物') }) });
  const apple = (i: number) => compound({ Slot: byte(i), Count: byte(1), Name: string('minecraft:apple'), ...(i === 3 ? { tag } : {}) });
  applyBlockEntity(block, compound({ id: string('Chest'), Items: list(10, [apple(3), apple(27), apple(5)]) }));
  block.items!['slot.container:3'].count = 7;
  const p = planImport([{ pos: [0,0,0], block }], [], { at });
  assert.deepEqual(p.phases.flatMap(phase => phase.batches.flat()).filter(cmd => cmd.startsWith('replaceitem')),
    ['replaceitem block 0 64 0 slot.container 5 minecraft:apple 1 0']);
  assert.equal(p.degraded.length, 1);
  assert.match(p.degraded[0].reason, /slot 3/);
  assert.match(p.degraded[0].reason, /slot 27/);
  const n = blockEntityOf(block, at);
  assert.ok(n?.t === 'compound' && n.v.Items.t === 'list');
  const item = n.v.Items.v.find(e => e.t === 'compound' && e.v.Slot.v === 3);
  assert.ok(item?.t === 'compound');
  assert.deepEqual(item.v.tag, tag);
  assert.deepEqual(item.v.Count, byte(7));
});
