import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { templateCells, type BdxCell } from '../src/bdx/bdx.ts';
import type { StructureTemplate } from '../src/engine/structure.ts';
import type { BlockData } from '../src/engine/types.ts';
import { fmtStates } from '../src/engine/world.ts';
import { loadStructureFile } from '../src/importer/load.ts';
import { planImport } from '../src/importer/plan.ts';
import { exportMcstructure, importMcstructure } from '../src/nbt/mcstructure.ts';
import { readNbt } from '../src/nbt/nbt.ts';

const random = (seed: number) => () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const kinds: BlockData[] = [
  { id: 'minecraft:stone', states: {} }, { id: 'minecraft:dirt', states: {} }, { id: 'minecraft:oak_log', states: { pillar_axis: 'x' } }, { id: 'minecraft:oak_log', states: { pillar_axis: 'y' } },
];

/** A structure of 20 x 9 x 18 with solid layers, holes and a command block. */
function sample(): StructureTemplate {
  const rnd = random(7);
  const size: [number, number, number] = [20, 9, 18];
  const blocks: BlockData[] = Array.from({ length: 20 * 9 * 18 }, () => (rnd() < 0.3 ? { id: 'minecraft:air', states: {} } : { ...kinds[Math.floor(rnd() * 1.3 * kinds.length) % kinds.length] }));
  blocks[100] = { id: 'minecraft:command_block', states: { facing_direction: 1, conditional_bit: false }, cb: { command: 'say hi', delay: 3, power: 'always_on', line: 0, rotation: [0, 0] } };
  return { size, origin: [5, 6, 7], blocks, entities: [] };
}

test('long lists of ints are packed only on request, with the same numbers', () => {
  const bytes = exportMcstructure(sample());
  const list = (r: ReturnType<typeof readNbt>) => {
    const st = r.value.t === 'compound' && r.value.v.structure;
    const outer = st && st.t === 'compound' && st.v.block_indices;
    const inner = outer && outer.t === 'list' && outer.v[0];
    assert.ok(inner && inner.t === 'list');
    return inner;
  };
  const plain = list(readNbt(bytes));
  const packed = list(readNbt(bytes, { packInts: true }));
  assert.equal(plain.packed, undefined);
  assert.deepEqual([...packed.packed!], plain.v.map((n) => n.v));
  assert.throws(() => readNbt(bytes.subarray(0, 4000), { packInts: true }), /Unexpected end of data|Bad length/);
});

test('cells without data share their block, cells with data have their own', () => {
  const t = sample();
  t.blocks[101] = structuredClone(t.blocks[100]);
  t.blocks[101].cb!.command = 'say other';
  const back = importMcstructure(exportMcstructure(t));
  assert.deepEqual(back.blocks.map((b) => [b.id, fmtStates(b.states)]), t.blocks.map((b) => [b.id, fmtStates(b.states)]));
  assert.equal(back.blocks[100].cb!.command, 'say hi');
  assert.equal(back.blocks[101].cb!.command, 'say other');
  assert.ok(new Set(back.blocks).size <= kinds.length + 3);
  assert.deepEqual(exportMcstructure(importMcstructure(exportMcstructure(back))), exportMcstructure(back));
});

test('the cells of a .mcstructure can be walked more than once and give the plan of an array', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mccs-large-'));
  try {
    const file = join(dir, 'a.mcstructure');
    writeFileSync(file, exportMcstructure(sample()));
    const { cells } = loadStructureFile(file);
    const array = templateCells(importMcstructure(exportMcstructure(sample())));
    assert.equal(cells.length, array.length);
    assert.deepEqual([...cells], array);
    assert.deepEqual([...cells], array);
    assert.deepEqual(planImport(cells, [], { at: [-3, 70, 1000] }), planImport(array, [], { at: [-3, 70, 1000] }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** What the commands of a plan build: the last write to each cell. */
function build(commands: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of commands) {
    const w = c.split(' ');
    const n = w.slice(1, 7).map(Number);
    const [a, b, block] = w[0] === 'fill' ? [n.slice(0, 3), n.slice(3), w.slice(7).join(' ')] : [n.slice(0, 3), n.slice(0, 3), w.slice(4).join(' ')];
    for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) out.set(`${x},${y},${z}`, block);
  }
  return out;
}

test('merged fills build exactly the cells, also across chunks, far apart and at negative places', () => {
  const rnd = random(3);
  const cells: BdxCell[] = [];
  const taken = new Set<string>();
  for (const base of [[-40, -3, -35], [0, 0, 0], [200000, 100, -300000]]) {
    for (let i = 0; i < 4000; i++) {
      const pos = [base[0] + Math.floor(rnd() * 24), base[1] + Math.floor(rnd() * 10), base[2] + Math.floor(rnd() * 24)] as [number, number, number];
      if (taken.has(pos.join())) continue;
      taken.add(pos.join());
      cells.push({ pos, block: kinds[pos[1] & 1 ? 0 : Math.floor(rnd() * 2)] });
    }
  }
  const plan = planImport(cells, [], { at: [0, 0, 0] });
  const built = build(plan.phases.flatMap((p) => p.batches.flat()));
  assert.equal(built.size, cells.length);
  for (const c of cells) assert.equal(built.get(c.pos.join()), c.block.id);
  assert.ok(plan.stats.commands < cells.length);
});

test('several blocks at one place (BDX): each kind is merged on its own, the later kind stays', () => {
  const cells: BdxCell[] = [];
  for (let x = 0; x < 6; x++) cells.push({ pos: [x, 0, 0], block: kinds[0] });
  cells.push({ pos: [2, 0, 0], block: kinds[1] }, { pos: [2, 0, 0], block: kinds[1] }, { pos: [0, 0, 0], block: kinds[1] });
  const commands = planImport(cells, [], { at: [0, 0, 0] }).phases.flatMap((p) => p.batches.flat());
  assert.deepEqual(commands, ['fill 0 0 0 5 0 0 minecraft:stone', 'setblock 0 0 0 minecraft:dirt', 'setblock 2 0 0 minecraft:dirt']);
});

test('a preview that ran out of memory says that the structure is too large', () => {
  const { previewFailure } = createRequire(import.meta.url)('../electron/importer-core.cjs') as { previewFailure(lines: string[]): string };
  assert.match(previewFailure(['FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory', ' 1: 0x57ddaac node::Abort()']), /结构太大/);
  assert.match(previewFailure(['some reason']), /some reason/);
  assert.match(previewFailure([]), /没有结果/);
});
