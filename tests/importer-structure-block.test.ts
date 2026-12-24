import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { importMcstructure } from '../src/nbt/mcstructure.ts';
import { templateCells } from '../src/bdx/bdx.ts';
import { planImport } from '../src/importer/plan.ts';
import { buildStructureBlockUpdate } from '../src/importer/netease/block-entity.ts';
import { Reader } from '../src/importer/net/bytes.ts';
import { MockTransport } from '../src/importer/transport/mock.ts';
import { importComplete, runPlan } from '../src/importer/runner.ts';

test('planner：BDX 里的结构方块生成 StructureBlockUpdate 任务，不降级', () => {
  const t = importMcstructure(new Uint8Array(fs.readFileSync(new URL('./fixtures/test_structure.mcstructure', import.meta.url))));
  const sb = templateCells(t).find((c) => c.block.id === 'minecraft:structure_block');
  assert.ok(sb);
  const plan = planImport([{ pos: [0, 0, 0], block: sb.block }], [], { at: [100, 64, 200], signMode: 'skip' });
  assert.equal(plan.degraded.length, 0);
  assert.equal(plan.structureBlocks?.length, 1);
  const task = plan.structureBlocks![0];
  assert.deepEqual(task.pos, [100, 64, 200]);
  assert.equal(task.nbt.t, 'compound');
  if (task.nbt.t !== 'compound') return;
  assert.equal(task.nbt.v.structureName?.v, 'mystructure:test_structure');
  assert.equal(task.nbt.v.x?.v, 100);
  assert.equal(task.nbt.v.y?.v, 64);
  assert.equal(task.nbt.v.z?.v, 200);
  assert.equal(task.nbt.v.data?.v, 1);
});

test('runner：结构方块回读成功才计入 confirmed', async () => {
  const t = importMcstructure(new Uint8Array(fs.readFileSync(new URL('./fixtures/test_structure.mcstructure', import.meta.url))));
  const sb = templateCells(t).find((c) => c.block.id === 'minecraft:structure_block');
  assert.ok(sb);
  const plan = planImport([{ pos: [0, 0, 0], block: sb.block }], [], { at: [100, 64, 200], signMode: 'skip' });
  const transport = Object.assign(new MockTransport(), {
    async writeStructureBlocks(tasks: unknown[]) {
      return tasks.map(() => ({ ok: true, detail: 'ok' }));
    },
  });
  const summary = await runPlan(transport, plan);
  assert.equal(summary.structureBlocks, 1);
  assert.equal(summary.structureBlocksOk, 1);
  assert.equal(importComplete(summary), true);
});

test('StructureBlockUpdate(90) 使用协议 898 布局，模式字段是有符号 varint', () => {
  const bytes = buildStructureBlockUpdate({
    position: [1, 2, 3],
    structureName: 'ns:name',
    filteredStructureName: '',
    dataField: 'field',
    includePlayers: true,
    showBoundingBox: true,
    structureBlockType: 1,
    settings: {
      paletteName: 'default',
      ignoreEntities: true,
      ignoreBlocks: false,
      allowNonTickingChunks: false,
      size: [4, 5, 6],
      offset: [0, -1, 0],
      lastEditingPlayerUniqueID: -4294967295n,
      rotation: 1,
      mirror: 2,
      animationMode: 1,
      animationDuration: 1.5,
      integrity: 100,
      seed: 0x12345678,
      pivot: [0.25, 1.5, -2.5],
    },
    redstoneSaveMode: 1,
    shouldTrigger: false,
    waterlogged: true,
  });
  const r = new Reader(bytes);
  assert.equal(r.varint(), 90);
  assert.equal(r.zigzag(), 1);
  assert.equal(r.varint(), 2);
  assert.equal(r.zigzag(), 3);
  assert.equal(r.str(), 'ns:name');
  assert.equal(r.str(), '');
  assert.equal(r.str(), 'field');
  assert.equal(r.bool(), true);
  assert.equal(r.bool(), true);
  assert.equal(r.zigzag(), 1, 'StructureBlockType must be a signed zigzag varint32');
  assert.equal(r.str(), 'default');
  assert.equal(r.bool(), true);
  assert.equal(r.bool(), false);
  assert.equal(r.bool(), false);
  assert.equal(r.zigzag(), 4);
  assert.equal(r.varint(), 5);
  assert.equal(r.zigzag(), 6);
  assert.equal(r.zigzag(), 0);
  assert.equal(r.varint(), (-1) >>> 0);
  assert.equal(r.zigzag(), 0);
  assert.equal(r.zigzag64(), -4294967295n);
  assert.equal(r.u8(), 1);
  assert.equal(r.u8(), 2);
  assert.equal(r.u8(), 1);
  assert.ok(Math.abs(r.f32le() - 1.5) < 1e-6);
  assert.ok(Math.abs(r.f32le() - 100) < 1e-3);
  assert.equal(r.u32le(), 0x12345678);
  assert.ok(Math.abs(r.f32le() - 0.25) < 1e-6);
  assert.ok(Math.abs(r.f32le() - 1.5) < 1e-6);
  assert.ok(Math.abs(r.f32le() - -2.5) < 1e-6);
  assert.equal(r.zigzag(), 1);
  assert.equal(r.bool(), false);
  assert.equal(r.bool(), true);
  assert.equal(r.remaining, 0);
});
