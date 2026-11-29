import test from 'node:test';
import assert from 'node:assert/strict';
import { extent, extent3 } from '../src/engine/extent.ts';
import { cellsToTemplate, type BdxCell } from '../src/bdx/bdx.ts';
import { cellsToMcsim } from '../src/convert/to-mcsim.ts';

test('extent works on lists far longer than a function call can take', () => {
  const big = Array.from({ length: 400_000 }, (_, i) => i - 5);
  assert.deepEqual(extent(big), [-5, 399_994]);
  assert.deepEqual(extent([]), [Infinity, -Infinity]);
  assert.deepEqual(extent3([[1, 5, 3], [-2, 7, 3]], (p) => p), [[-2, 5, 3], [1, 7, 3]]);
});

test('large block lists convert without a RangeError', () => {
  const cells: BdxCell[] = [];
  for (let x = 0; x < 100; x++) for (let z = 0; z < 100; z++) for (let y = 0; y < 14; y++) cells.push({ pos: [x, y, z], block: { id: 'minecraft:stone', states: {} } });
  assert.ok(cells.length > 130_000);
  const tpl = cellsToTemplate(cells);
  assert.deepEqual(tpl.size, [100, 14, 100]);
  assert.throws(() => cellsToTemplate([{ pos: [0, 0, 0], block: cells[0].block }, { pos: [3000, 0, 3000], block: cells[0].block }]), /too big/);
  assert.ok(cellsToMcsim(cells, [], { source: 'big', offset: [0, 0, 0], fills: true, entities: false }).text.length > 0);
});