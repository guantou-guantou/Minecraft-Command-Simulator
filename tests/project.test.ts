import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { configOf, definitionAt, includeCompletion, resolveProject, resolvePath } from '../src/project/project.ts';
import { loadProject } from '../src/project/node.ts';
import { outlineSymbols } from '../src/ui/outline.ts';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { exportAllManifest } from '../src/export.ts';
import { runTests } from '../src/engine/testrun.ts';

function fixture(files: Record<string, string>, tests: string[] = []) {
  return resolveProject({ version: 1, entry: 'main.mcsim', tests }, (file) => {
    if (!(file in files)) throw Error('missing');
    return files[file];
  });
}
test('four scripts share declarations, tests, world and manifest with one equivalent source', () => {
  const p = loadProject('examples/arena')!.project;
  assert.deepEqual(p.diagnostics, []);
  assert.equal(p.sources.size, 4);
  const single = parse(fs.readFileSync('tests/fixtures/arena-single.mcsim', 'utf8'));
  assert.deepEqual(single.diagnostics, []);
  assert.deepEqual(p.program.chains.map((c) => c.name), single.chains.map((c) => c.name));
  const state = (program: typeof single) => {
    const sim = new Simulation(program);
    sim.runChain('combat');
    return [sim.world.scores, sim.world.entities.map((e) => [...e.tags]), runTests(program).map((t) => t.passed), exportAllManifest(program.chains)];
  };
  assert.deepEqual(state(p.program), state(single));
  assert.equal(p.label(p.program.functions[0].commands[0].line), 'src/scene.mcsim:4');
  assert.equal(definitionAt(p, 'src/combat.mcsim', '/function arena/reward', 15)?.file, 'src/scene.mcsim');
  assert.equal(definitionAt(p, 'src/combat.mcsim', 'chain combat(pos=gatePos):', 20)?.physical, 1);
});
test('relative depth-first expansion, duplicate include, implicit main and path suggestions', () => {
  const files = { 'main.mcsim': 'include "子/a.mcsim"\ninclude "./x.mcsim"\n/say last',
    '子/a.mcsim': 'include "../x.mcsim"\n/say second', 'x.mcsim': '/say first' };
  const p = fixture(files);
  assert.deepEqual(p.diagnostics, []);
  assert.deepEqual(p.program.chains[0].nodes.map((n) => n.command), ['say first', 'say second', 'say last']);
  assert.deepEqual(includeCompletion('子/a.mcsim', Object.keys(files), 'include "../x"', 13)?.options, ['../x.mcsim']);
});
test('same line in two files, CRLF, continued token offsets, forward and reverse locations', () => {
  const value = '\r\n'.repeat(7) + '/wrongcmd';
  const b = '\r\n'.repeat(7) + '/scoreboard \\\r\n   nonsense';
  const p = fixture({ 'main.mcsim': 'include "a.mcsim"\ninclude "b.mcsim"', 'a.mcsim': value, 'b.mcsim': b });
  assert.equal(p.reverse.get('b.mcsim')!.get(8), p.reverse.get('b.mcsim')!.get(9));
  assert.notEqual(p.reverse.get('a.mcsim')!.get(8), p.reverse.get('b.mcsim')!.get(8));
  const d = p.diagnostics.find((x) => x.source.file === 'b.mcsim')!;
  assert.equal(d.source.physical, 9);
  assert.equal(b.slice(d.source.from, d.source.to), 'nonsense');
  assert.equal(p.locate(p.reverse.get('a.mcsim')!.get(8)!)?.physical, 8);
});
test('cycles show the entire route and bad imports point to the caller', () => {
  const p = fixture({ 'main.mcsim': 'include "a.mcsim"', 'a.mcsim': 'include "main.mcsim"\ninclude "not.mcsim"' });
  assert.match(p.diagnostics[0].message, /main.mcsim → a.mcsim → main.mcsim/);
  assert.equal(p.diagnostics[1].source.file, 'a.mcsim');
  for (const x of ['../x.mcsim','D:/x.mcsim','/x.mcsim','x.txt']) assert.throws(() => resolvePath('main.mcsim', x));
  assert.throws(() => configOf('{"version":2}'));
});
test('files cannot borrow a chain, pending cb or continuation from another source', () => {
  for (const source of ['cb(mode=imp)', '/say abc \\', '    include "b.mcsim"', 'if:']) {
    const p = fixture({ 'main.mcsim': 'include "a.mcsim"\n/say b', 'a.mcsim': source });
    assert.ok(p.diagnostics.length, source);
  }
  const p = fixture({ 'main.mcsim': 'chain mine:\n    /say hi\ninclude "a.mcsim"', 'a.mcsim': '    /say orphan' });
  assert.equal(p.program.chains[0].nodes.length, 1);
  assert.ok(p.diagnostics.length);
});
test('test files cannot change the scene, duplicate declarations name both files', () => {
  const code = 'x = (1,2,3)\nchain gate:\n    /say hi\nfunction f:\n    /say ok\ntest t:\n    run gate';
  const p = fixture({ 'main.mcsim': code + '\ninclude "a.mcsim"', 'a.mcsim': code, 't.mcsim': 'block(type=stone,pos=(1,2,3))' }, ['t.mcsim']);
  assert.equal(p.program.blocks.length, 0);
  for (const file of ['main.mcsim','a.mcsim']) for (const kind of ['variable','chain','function','test'])
    assert.ok(p.diagnostics.some((d) => d.message.includes('Duplicate ' + kind) && d.source.file === file));
});
test('disk loader rejects a symlink leaving the root; unsaved files overlay the same snapshot', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsim-project-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'root'));
  const main = path.join(dir, 'root/main.mcsim');
  fs.writeFileSync(main, 'include "escape/secret.mcsim"');
  fs.writeFileSync(path.join(dir, 'secret.mcsim'), '/say secret');
  fs.symlinkSync(dir, path.join(dir, 'root/escape'), 'junction');
  assert.match(loadProject(main)!.project.diagnostics[0].message, /leaves project root/);
  const overlay = new Map([[main,'include "memory.mcsim"'],[path.join(dir,'root/memory.mcsim'),'/say edited']]);
  assert.equal(loadProject(main, overlay)!.project.program.chains[0].nodes[0].command, 'say edited');
});
test('CLI project check, run and parallel tests preserve source files', () => {
  for (const cmd of ['check','run','test']) {
    const r = spawnSync(process.execPath, ['src/cli.ts', cmd, 'examples/arena', '--json', ...(cmd === 'test' ? ['--jobs','2'] : [])], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const data = JSON.parse(r.stdout);
    assert.ok(data.ok);
    if (cmd === 'test') assert.deepEqual(data.tests.map((x: { file: string }) => x.file), ['tests/combat.mcsim','tests/combat.mcsim']);
    if (cmd === 'run') assert.ok(data.events.some((e: { file: string }) => e.file === 'src/scene.mcsim'));
  }
});

test('a loop may have multiple generated blocks for the same source line', () => {
  const p = fixture({ 'main.mcsim': 'include "loops.mcsim"', 'loops.mcsim': 'chain a at (0, 0, 0):\n    while n tmp <= 2:\n        /say e\n' });
  assert.deepEqual(p.diagnostics, []);
  const line = p.reverse.get('loops.mcsim')!.get(2)!;
  assert.ok(p.nodes.get(line)!.length > 1);
  for (const node of p.nodes.get(line)!) {
    const block = p.program.chains.find((c) => c.name === node.chain)!.nodes[node.index];
    assert.equal(p.label(block.line), 'loops.mcsim:2');
  }
});

test('outline separates variables, entities, includes and same-named files with physical lines', () => {
  const p = fixture({
    'main.mcsim':'include "src/demo.mcsim"\n/say main',
    'src/demo.mcsim':'# ignore = (1, 2)\r\nwhere = (1, \\\r\n  2, 3)\r\ncow = ent(type=cow, pos=where)\r\n/say child',
    'tests/demo.mcsim':'test start:\n    run main',
  }, ['tests/demo.mcsim']);
  const index = outlineSymbols(p.program, p.text, p);
  const rows = (name:string) => index.get(name)!.map(s=>[s.kind,s.name,s.physical]);
  assert.deepEqual(rows('main.mcsim'),[['chains','main',2],['includes','src/demo.mcsim',1]]);
  assert.deepEqual(rows('src/demo.mcsim'),[['chains','main',5],['entities','cow',4],['variables','where',2]]);
  assert.deepEqual(rows('tests/demo.mcsim'),[['tests','start',1]]);
  for (const [file,items] of index) for (const item of items) {
    assert.equal(p.locate(item.line)?.file,file);
    assert.equal(p.locate(item.line)?.physical,item.physical);
  }
  const text = 'rotA = rot(90, \\\n  0)\nchain foo:\n    /say hi';
  assert.deepEqual(outlineSymbols(parse(text),text).get('')?.map(s=>s.physical),[3,1]);
});
