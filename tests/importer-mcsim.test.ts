import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadStructureFile } from '../src/importer/load.ts';

const projectRoot = path.resolve(import.meta.dirname, '..');

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mccs-mcsim-'));
}

test('loadStructureFile directly imports the starting scene of a .mcsim script', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'sample.mcsim');
    fs.writeFileSync(file, [
      'block(type=chest, pos=(0, 64, 0))',
      'item(target=(0, 64, 0), slot=slot.container, index=2, type=apple, count=2)',
      'block(type=stone, pos=(2, 64, 0))',
      'fill(type=glass, from=(0, 66, 0), to=(1, 66, 1))',
      'ent(type=armor_stand, pos=(3, 64, 0))',
      'chain demo at (4, 64, 0):',
      '    /say hi',
    ].join('\n'));
    const loaded = loadStructureFile(file);
    assert.equal(loaded.format, 'mcsim');
    assert.equal(loaded.name, 'sample.mcsim');
    assert.equal([...loaded.cells].filter((c) => c.block.id === 'minecraft:glass').length, 4);
    const chest = [...loaded.cells].find((c) => c.block.id === 'minecraft:chest');
    assert.ok(chest);
    assert.equal(chest.block.items?.['slot.container:2']?.id, 'minecraft:apple');
    assert.equal(chest.block.items?.['slot.container:2']?.count, 2);
    assert.equal(loaded.entities.length, 1);
    assert.equal(loaded.entities[0].type, 'minecraft:armor_stand');
    assert.ok([...loaded.cells].some((c) => (c.block.cb?.command ?? '').includes('say hi')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a .mcsim selected inside a project resolves includes against the nearest mcsim.json', () => {
  const dir = tempDir();
  try {
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'mcsim.json'), JSON.stringify({ version: 1, entry: 'src/main.mcsim' }));
    fs.writeFileSync(path.join(dir, 'shared.mcsim'), 'block(type=stone, pos=(0, 64, 0))\n');
    const main = path.join(dir, 'src', 'main.mcsim');
    fs.writeFileSync(main, 'include "../shared.mcsim"\nblock(type=glass, pos=(1, 64, 0))\n');
    const loaded = loadStructureFile(main);
    assert.equal(loaded.format, 'mcsim');
    assert.deepEqual([...loaded.cells].map((c) => c.block.id).sort(), ['minecraft:glass', 'minecraft:stone']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a nether-only .mcsim imports that dimension and reports excluded dimensions', () => {
  const dir = tempDir();
  try {
    const nether = path.join(dir, 'nether.mcsim');
    fs.writeFileSync(nether, 'block(type=stone, pos=(0, 64, 0), dm=nether)\n');
    const onlyNether = loadStructureFile(nether);
    assert.equal(onlyNether.cells.length, 1);
    assert.deepEqual(onlyNether.warnings, []);

    const both = path.join(dir, 'both.mcsim');
    fs.writeFileSync(both, [
      'block(type=stone, pos=(0, 64, 0))',
      'block(type=stone, pos=(8, 64, 8), dm=nether)',
    ].join('\n'));
    const overworld = loadStructureFile(both);
    assert.equal(overworld.cells.length, 1);
    assert.match(overworld.warnings.join('\n'), /nether/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a malformed .mcsim fails with a file and line message', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'bad.mcsim');
    fs.writeFileSync(file, 'block(type=stone, pos=(0,64,0)\n');
    assert.throws(() => loadStructureFile(file), /\.mcsim 解析失败（bad\.mcsim:1）/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the importer picker and panel offer .mcsim files', () => {
  const main = fs.readFileSync(path.join(projectRoot, 'electron', 'main.cjs'), 'utf8');
  assert.match(main, /name: 'Structure or script', extensions: \['bdx', 'mcstructure', 'mcsim'\]/);
  const panel = fs.readFileSync(path.join(projectRoot, 'src', 'plugins', 'importer', 'ImporterPanel.tsx'), 'utf8');
  assert.match(panel, /placeholder="\*\.bdx \/ \*\.mcstructure \/ \*\.mcsim"/);
});
