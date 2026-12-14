import test from 'node:test';
import assert from 'node:assert/strict';
import { planImport } from '../src/importer/plan.ts';
import type { BdxCell } from '../src/bdx/bdx.ts';
import type { BlockData } from '../src/engine/types.ts';

const cell = (pos: [number, number, number], id: string, extra: Partial<BlockData> = {}): BdxCell => ({
  pos,
  block: { id: `minecraft:${id}`, states: {}, ...extra } as BlockData,
});

test('plan: air and structure_void are dropped, blocks keep their position', () => {
  const plan = planImport([cell([0, 0, 0], 'stone'), cell([1, 0, 0], 'air'), cell([2, 0, 0], 'structure_void')], [], { at: [100, 64, -20] });
  assert.equal(plan.stats.skippedAir, 2);
  const place = plan.phases.find((p) => p.kind === 'place')!;
  assert.equal(place.batches[0].length, 1);
  assert.equal(place.batches[0][0], 'setblock 100 64 -20 minecraft:stone');
});

test('plan: identical neighbours merge into one fill', () => {
  const cells: BdxCell[] = [];
  for (let x = 0; x < 3; x++) for (let z = 0; z < 2; z++) cells.push(cell([x, 0, z], 'stone'));
  const plan = planImport(cells, [], { at: [0, 0, 0] });
  const place = plan.phases.find((p) => p.kind === 'place')!;
  assert.deepEqual(place.batches[0], ['fill 0 0 0 2 0 1 minecraft:stone']);
  assert.equal(plan.stats.fills, 1);
});

test('plan: block states are written in the bracket form the game expects', () => {
  const plan = planImport([cell([0, 0, 0], 'oak_stairs', { states: { upside_down_bit: false, weirdo_direction: 2 } })], [], { at: [0, 0, 0] });
  const place = plan.phases.find((p) => p.kind === 'place')!;
  assert.equal(place.batches[0][0], 'setblock 0 0 0 minecraft:oak_stairs["upside_down_bit"=false,"weirdo_direction"=2]');
});

test('plan: block NBT is reported instead of silently dropped', () => {
  const plan = planImport(
    [cell([1, 2, 3], 'chest', { entityNbt: { t: 'compound', v: { id: { t: 'string', v: 'Chest' }, x: { t: 'int', v: 1 } } } as never })],
    [],
    { at: [0, 0, 0] },
  );
  assert.equal(plan.degraded.length, 1);
  assert.equal(plan.degraded[0].block, 'minecraft:chest');
  assert.match(plan.degraded[0].reason, /block NBT/);
  const place = plan.phases.find((p) => p.kind === 'place')!;
  assert.equal(place.batches[0][0], 'setblock 1 2 3 minecraft:chest');
});

test('plan: batches respect the size and the prepare/restore phases wrap the import', () => {
  const cells: BdxCell[] = [];
  for (let x = 0; x < 10; x++) cells.push(cell([x, 0, 0], 'stone', { states: { variant: x } }));
  const plan = planImport(cells, [], { at: [0, 0, 0], batchSize: 4, fills: false, quietFeedback: true });
  assert.equal(plan.phases[0].kind, 'prepare');
  assert.deepEqual(plan.phases[0].batches[0], ['gamerule sendcommandfeedback false']);
  const place = plan.phases.find((p) => p.kind === 'place')!;
  assert.deepEqual(place.batches.map((b) => b.length), [4, 4, 2]);
  assert.equal(plan.phases[plan.phases.length - 1].kind, 'restore');
  assert.deepEqual(plan.phases[plan.phases.length - 1].batches[0], ['gamerule sendcommandfeedback true']);
});

test('plan: clearing the box uses the full footprint', () => {
  const plan = planImport([cell([2, 0, 3], 'stone')], [], { at: [0, 0, 0], clear: 'box' });
  assert.deepEqual(plan.phases[0].batches[0][0], 'fill 2 0 3 2 0 3 air');
});

test('plan: fills are cut at 16-block tile edges by default', () => {
  const cells: BdxCell[] = [];
  for (let x = 0; x < 40; x++) cells.push(cell([x, 0, 0], 'stone'));
  const plan = planImport(cells, [], { at: [0, 0, 0] });
  const place = plan.phases.find((p) => p.kind === 'place')!;
  assert.deepEqual(place.batches[0], [
    'fill 0 0 0 15 0 0 minecraft:stone',
    'fill 16 0 0 31 0 0 minecraft:stone',
    'fill 32 0 0 39 0 0 minecraft:stone',
  ]);

  const wide = planImport(cells, [], { at: [0, 0, 0], fillChunk: 48 });
  assert.deepEqual(wide.phases.find((p) => p.kind === 'place')!.batches[0], ['fill 0 0 0 39 0 0 minecraft:stone']);
});

test('plan: commands are ordered tile by tile, so one batch stays in one place', () => {
  const cells: BdxCell[] = [];
  for (let y = 0; y < 2; y++) for (let x = 0; x < 32; x++) cells.push(cell([x, y, 0], y ? 'dirt' : 'stone'));
  const cmds = planImport(cells, [], { at: [0, 0, 0] }).phases.find((p) => p.kind === 'place')!.batches.flat();
  assert.deepEqual(cmds, [
    'fill 0 0 0 15 0 0 minecraft:stone',
    'fill 0 1 0 15 1 0 minecraft:dirt',
    'fill 16 0 0 31 0 0 minecraft:stone',
    'fill 16 1 0 31 1 0 minecraft:dirt',
  ]);
});

test('plan: entities are summoned with their yaw', () => {
  const plan = planImport([cell([0, 0, 0], 'stone')], [{ type: 'minecraft:pig', name: null, pos: [0.5, 1, 0.5], rot: [90, 0], tags: [], items: {} as never }], { at: [10, 5, 10] });
  const place = plan.phases.find((p) => p.kind === 'place')!;
  assert.ok(place.batches.flat().includes('summon minecraft:pig 10.5 6 10.5 90'));
});

test('load: mcworld (zip) and schematic (gzip) are refused with a clear message instead of a NBT parse error', async () => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { loadStructureFile } = await import('../src/importer/load.ts');
  const dir = mkdtempSync(join(tmpdir(), 'mcsim-load-'));
  writeFileSync(join(dir, 'a.mcworld'), Buffer.from([0x50, 0x4b, 3, 4, 0, 0]));
  writeFileSync(join(dir, 'a.schematic'), Buffer.from([0x1f, 0x8b, 8, 0, 0, 0]));
  assert.throws(() => loadStructureFile(join(dir, 'a.mcworld')), /mcworld.*没有实现/);
  assert.throws(() => loadStructureFile(join(dir, 'a.schematic')), /schematic.*没有实现/);
});
