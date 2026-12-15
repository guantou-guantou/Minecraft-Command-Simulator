import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { configOf } from '../src/project/project.ts';
import { renameEdits } from '../src/project/rename.ts';

const files = createRequire(import.meta.url)('../electron/project.cjs');

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsim-rename-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = fs.realpathSync(dir);
  files.create(root, 'mcsim.json', JSON.stringify({ version: 1, entry: 'main.mcsim', tests: ['test.mcsim'], build: { outDir: 'dist' } }));
  files.create(root, 'main.mcsim', '\uFEFFinclude "src/module.mcsim" # keep\r\n');
  files.create(root, 'src/module.mcsim', 'include "a.mcsim"\n');
  files.create(root, 'src/a.mcsim', '/say hi');
  files.create(root, 'test.mcsim', 'test t:\n    run main');
  function preview(from: string, to: string) {
    const data = files.snapshot(root);
    return renameEdits({ ...data, config: configOf(data.raw) }, from, to);
  }
  const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
  return { root, preview, read };
}

test('moving scripts updates incoming and outgoing references, config, BOM and CRLF', (t) => {
  const { root, preview, read } = fixture(t);
  const change = preview('src/module.mcsim', '子目录/模块.mcsim');
  assert.deepEqual(change.edits.map((e) => e.name).sort(), ['main.mcsim', 'src/module.mcsim']);
  assert.equal(read('src/module.mcsim'), 'include "a.mcsim"\n');
  files.rename(root, change);
  assert.equal(read('main.mcsim'), '\uFEFFinclude "子目录/模块.mcsim" # keep\r\n');
  assert.equal(read('子目录/模块.mcsim'), 'include "../src/a.mcsim"\n');
  files.rename(root, preview('main.mcsim', 'src/start.mcsim'));
  files.rename(root, preview('test.mcsim', 'tests/check.mcsim'));
  assert.deepEqual(JSON.parse(read('mcsim.json')), {
    version: 1, entry: 'src/start.mcsim', tests: ['tests/check.mcsim'], build: { outDir: 'dist' },
  });
});

test('stale rename previews fail before writing, existing files are never replaced', (t) => {
  const { root, preview, read } = fixture(t);
  const change = preview('src/module.mcsim', 'module.mcsim');
  fs.writeFileSync(path.join(root, 'src/module.mcsim'), '/say changed');
  assert.throws(() => files.rename(root, change), /File changed/);
  assert.equal(read('main.mcsim'), '\uFEFFinclude "src/module.mcsim" # keep\r\n');
  assert.equal(read('src/module.mcsim'), '/say changed');
  assert.throws(() => files.create(root, 'main.mcsim'));
  assert.throws(() => files.rename(root, preview('main.mcsim', 'src/a.mcsim')));
  assert.equal(read('src/a.mcsim'), '/say hi');
});

test('project operations skip links and reserved folders, including for new files', (t) => {
  const { root } = fixture(t);
  fs.symlinkSync(root, path.join(root, 'link'), 'junction');
  assert.equal(files.snapshot(root).files.length, 4);
  for (const name of ['link/a.mcsim', '../a.mcsim', '.git/a.mcsim', 'node_modules/test.mcsim'])
    assert.throws(() => files.create(root, name));
});

test('move multiple roots, then copy a directory without redirecting its callers', (t) => {
  const {root,read}=fixture(t);
  const plan=(moves:{from:string;to:string}[],copy=false)=>{
    const snapshot=files.snapshot(root);
    return renameEdits({...snapshot,config:configOf(snapshot.raw)},moves[0].from,moves[0].to,moves,copy);
  };
  fs.mkdirSync(path.join(root,'empty'));
  assert.ok(files.snapshot(root).directories.includes('empty'));
  files.rename(root,plan([{from:'src',to:'lib/code'},{from:'test.mcsim',to:'checks/unit.mcsim'}]));
  assert.match(read('main.mcsim'),/lib\/code\/module/);
  assert.deepEqual(JSON.parse(read('mcsim.json')).tests,['checks/unit.mcsim']);
  files.rename(root,plan([{from:'lib/code',to:'copy'}],true));
  assert.match(read('main.mcsim'),/lib\/code\/module/);
  assert.equal(read('copy/module.mcsim'),'include "a.mcsim"\n');
  assert.equal(read('copy/a.mcsim'),'/say hi');
  assert.throws(()=>files.rename(root,plan([{from:'copy',to:'copy/inside'}])));
  assert.throws(()=>files.rename(root,plan([{from:'copy',to:'lib/code'}])));
});

test('undo a move and any earlier edits when a later reference is stale',t=>{
  const {root,preview,read}=fixture(t);
  const change=preview('src/module.mcsim','moved.mcsim');
  change.edits.push({name:'test.mcsim',before:'outdated',after:'no'});
  assert.throws(()=>files.rename(root,change),/File changed/);
  assert.ok(!fs.existsSync(path.join(root,'moved.mcsim')));
  assert.equal(read('src/module.mcsim'),'include "a.mcsim"\n');
  assert.match(read('main.mcsim'),/src\/module/);
});

test('multi-selection goes to the trash as one bundle or is restored together', async t => {
  const {root,read} = fixture(t);
  const {trashSelection} = createRequire(import.meta.url)('../electron/project-actions.cjs');
  files.create(root,'a.mcsim','other');
  const names = ['a.mcsim','src/a.mcsim'];
  let calls = 0;
  await assert.rejects(trashSelection(root,names,files.target,async (dir:string) => {
    calls++;
    assert.equal(fs.readFileSync(path.join(dir,'a.mcsim'),'utf8'),'other');
    assert.equal(fs.readFileSync(path.join(dir,'src/a.mcsim'),'utf8'),'/say hi');
    throw Error('trash unavailable');
  }),/trash unavailable/);
  assert.equal(calls,1);
  assert.equal(read('a.mcsim'),'other');
  assert.equal(read('src/a.mcsim'),'/say hi');
  assert.ok(!fs.readdirSync(root).some(n=>n.startsWith('.mcsim-stage-')));
});
