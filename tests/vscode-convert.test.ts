import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeStructureFile, sceneToBdx, sceneToMcstructure, structureToScript } from '../vscode/src/convert.ts';
import { programOf } from '../vscode/src/service.ts';

const SAMPLE = new Uint8Array(readFileSync(new URL('./fixtures/test_structure.mcstructure', import.meta.url)));
const SCENE = 'block(type=stone, pos=(0, 0, 0))\nfill(type=glass, from=(2, 0, 0), to=(4, 2, 0))\nc = ent(type=cow, pos=(1.5, 0.0, 1.5))\nchain a at (0, 3, 0):\n    /say hi\n    /say two\n';

test('a real .mcstructure becomes a script that parses without errors', () => {
  const r = structureToScript(SAMPLE, { name: 'test_structure.mcstructure' });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.match(r.text, /^# Converted from test_structure\.mcstructure/);
  assert.deepEqual([r.stats.chains, r.stats.commandBlocks, r.stats.fills], [1, 1, 3]);
  assert.equal(programOf(r.text).diagnostics.length, 0);
  // Its only command block is conditional, and a chain can start with one.
  assert.match(r.text, /cb\([^)]*conditional=true/);
  assert.ok(!r.notes.some((n) => /conditional/.test(n)));
});

test('the offset moves the structure and fills can be switched off', () => {
  const plain = structureToScript(SAMPLE, { name: 's', fills: false });
  const moved = structureToScript(SAMPLE, { name: 's', offset: [10, 0, 5] });
  assert.equal(plain.ok && moved.ok, true);
  if (!plain.ok || !moved.ok) return;
  assert.ok(!/^fill\(/m.test(plain.text));
  assert.match(moved.text, /from=\(10, 0, 5\)/);
});

test('a scene survives export to .mcstructure and import back', () => {
  const out = sceneToMcstructure(SCENE);
  assert.equal(out.ok, true);
  if (!out.ok || !('size' in out)) return;
  assert.deepEqual(out.size, [5, 4, 2]);
  assert.equal(out.blocks, 12);
  assert.equal(out.entities, 1);
  assert.equal(decodeStructureFile(out.bytes).kind, 'mcstructure');
  const back = structureToScript(out.bytes, { name: 'scene.mcstructure' });
  assert.equal(back.ok, true);
  if (!back.ok) return;
  assert.equal(programOf(back.text).diagnostics.length, 0);
  assert.equal(back.stats.chains, 1);
  assert.equal(back.stats.entities, 1);
});

test('BDX export has the BD@ header, turns entities into command blocks, and imports back', () => {
  const out = sceneToBdx(SCENE);
  assert.equal(out.ok, true);
  if (!out.ok || !('commandBlocks' in out)) return;
  assert.equal(Buffer.from(out.bytes.subarray(0, 3)).toString(), 'BD@');
  assert.equal(decodeStructureFile(out.bytes).kind, 'bdx');
  assert.equal(out.commandBlocks, 4);
  assert.ok(out.notes.some((n) => /became 2 command block/.test(n)));
  const back = structureToScript(out.bytes, { name: 'scene.bdx' });
  assert.equal(back.ok, true);
  if (back.ok) assert.equal(programOf(back.text).diagnostics.length, 0);
  const without = sceneToBdx(SCENE, { entityCommands: false });
  assert.equal(without.ok && without.notes.some((n) => /left out/.test(n)), true);
  assert.equal(without.ok && 'commandBlocks' in without && without.commandBlocks, 2);
});

test('broken scripts, empty scenes and bad files are refused with a message', () => {
  const broken = sceneToMcstructure('chain a at (0, 0, 0):\n    ???\n');
  assert.equal(broken.ok, false);
  assert.match(!broken.ok ? broken.error : '', /fix them first/);
  assert.equal(sceneToBdx('chain a at (0, 0, 0):\n    ???\n').ok, false);
  const bad = structureToScript(new Uint8Array([1, 2, 3, 4]), { name: 'bad.bin' });
  assert.equal(bad.ok, false);
  assert.match(!bad.ok ? bad.error : '', /^Cannot read bad\.bin/);
});

test('functions in the script are reported as not exported', () => {
  const out = sceneToMcstructure(`function f:\n    /say y\n${SCENE}`);
  assert.equal(out.ok && /defines 1 function/.test(out.warning ?? ''), true);
});
