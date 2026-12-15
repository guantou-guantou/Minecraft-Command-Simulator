import { previewOutput } from "../src/project/preview.ts";
import { outputMesh } from "../src/ui/outputMesh.ts";
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { brotliDecompressSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { buildProject, publish } from '../src/project/build.ts';
import { sceneToBdx } from '../vscode/src/convert.ts';
import { parseBdx, bdxToCells } from '../src/bdx/bdx.ts';
import { importMcstructure } from '../src/nbt/mcstructure.ts';
import { complete, sceneFrom } from '../src/language/complete.ts';
import { analyzeDoc, lineSpans } from '../src/ui/highlight.ts';
import { parse } from '../src/language/parser.ts';
import { configOf, includeCompletion } from '../src/project/project.ts';

function fixture(t:TestContext) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mcsim-build-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const root=path.join(tmp,'测试项目');
  fs.cpSync('examples/arena',root,{recursive:true,filter:f=>path.basename(f)!=='build'});
  const file=(name:string)=>path.join(root,name);
  return {root,file,write:(n:string,s:string)=>fs.writeFileSync(file(n),s),read:(n:string)=>fs.readFileSync(file(n))};
}
test('CLI and desktop builder use the same project inputs, files and scene coordinates', t=>{
  const {root,file,read}=fixture(t);
  const r=buildProject(root);
  assert.ok(r.ok,JSON.stringify(r.problems));
  assert.equal(r.tests.length,2);
  const mc=importMcstructure(read('build/scene.mcstructure'));
  const bdx=bdxToCells(parseBdx(brotliDecompressSync(read('build/scene.bdx').subarray(3))));
  assert.deepEqual(mc.origin,[8,64,0]);
  assert.deepEqual(bdx.cells.map(c=>c.pos),[[0,0,0],[1,0,0],[2,0,0]]);
  for(const [i,c] of bdx.cells.entries()){
    assert.equal(c.block.cb?.command,mc.blocks[i].cb?.command);
    assert.equal(c.block.states.facing_direction,mc.blocks[i].states.facing_direction);
    assert.equal(c.block.id,mc.blocks[i].id);
  }
  assert.equal(read('build/functions/arena/reward.mcfunction').toString(),'scoreboard players add Alice points 1\n');
  const cli=spawnSync(process.execPath,['src/cli.ts','build',file('mcsim.json'),'--json'],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stdout+cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout).receipt,r.receipt);
});
test('failed tests and missing required tests preserve prior outputs and hand-written files', t=>{
  const {root,file,read,write}=fixture(t);
  assert.ok(buildProject(root).ok);
  write('build/manual.txt','keep');
  const prior=read('build/.mcsim-build.json');
  write('tests/combat.mcsim','test bad:\n    run combat\n    expect score Alice points == 9');
  const result=buildProject(root);
  assert.equal(result.ok,false);
  assert.equal(result.problems[0].file,'tests/combat.mcsim');
  assert.equal(result.problems[0].line,3);
  write('tests/combat.mcsim','');
  assert.match(buildProject(root).problems[0].message,/requireTests/);
  assert.deepEqual(read('build/.mcsim-build.json'),prior);
  publish(root,'build',new Map());
  assert.equal(read('build/manual.txt').toString(),'keep');
  assert.ok(!fs.existsSync(file('build/scene.bdx')));
});
test('reject collisions, stale buffers, modified outputs and unsafe directories', t=>{
  const {root,file,read,write}=fixture(t);
  assert.equal(buildProject(root,{raw:'{}',files:{}}).ok,false);
  assert.ok(buildProject(root).ok);
  write('build/commands.txt','manual');
  assert.equal(buildProject(root).ok,false);
  assert.equal(read('build/commands.txt').toString(),'manual');
  assert.throws(()=>publish(root,'build',new Map()));
  write('src/combat.mcsim','chain a(pos=gatePos):\n    /say a\nchain b(pos=gatePos):\n    /say b');
  assert.ok(buildProject(root).problems.some(p=>p.message.includes('占位冲突')));
  for (const outDir of ['.', '..','../other','/tmp','src/../build','.git','a\\b'])
    assert.throws(()=>configOf(JSON.stringify({version:1,entry:'main.mcsim',build:{outDir}})));
  fs.symlinkSync(path.dirname(root),file('link'),'junction');
  assert.throws(()=>publish(root,'link',new Map()));
});
test('include keyword, quoted path, comments and two successive completions',()=>{
  const x='include "src/a.mcsim" # include';
  const spans=lineSpans(x,analyzeDoc(x)[0]);
  assert.deepEqual(spans.map(s=>s.cls),['hl-kw','hl-str','hl-cm']);
  const scene=sceneFrom('',parse(''));
  const item=complete('inc',3,scene).items[0];
  assert.equal(item.insert,'include ""');
  const p=includeCompletion('main.mcsim',['main.mcsim','src/a.mcsim'],item.insert,item.caret!)!;
  assert.equal(item.insert.slice(0,p.from)+p.options[0]+'"'+item.insert.slice(p.to),'include "src/a.mcsim"');
  assert.equal(complete('    inc',7,scene).items.some(i=>i.label==='include'),false);
});

test('BDX project build preserves the anchor, accounts for the button and matches scene export', t => {
  const {root,write,read} = fixture(t);
  const text = [
    'block(type=stone, pos=(20, 64, -10))',
    'c = ent(type=cow, pos=(21.5, 64.0, -8.5))',
    'p = ent(type=player, name=Alice, pos=(1, 2, 3))',
    'chain demo(pos=(20, 65, -10)):',
    '    /say test'
  ].join('\n');
  write('main.mcsim',text);
  write('mcsim.json',JSON.stringify({version:1,entry:'main.mcsim',build:{targets:['bdx']}}));
  const result = buildProject(root);
  assert.ok(result.ok,JSON.stringify(result.problems));
  assert.equal(result.receipt!.chains,1);
  assert.equal(result.receipt!.blocks,1);
  const s = result.receipt!.scenes[0];
  assert.deepEqual(s.origin,[20,64,-10]);
  assert.deepEqual(s.minOffset,[-1,0,0]);
  assert.deepEqual(s.maxOffset,[1,1,3]);
  assert.deepEqual(s.size,[3,2,4]);
  assert.deepEqual(s.helper,{entities:1,commandBlocks:2,head:[0,0,3],button:[-1,0,3],clearTo:[31,0,3]});
  assert.ok(result.warnings.some(w=>w.includes('跳过玩家 1')));
  const unpack = (b:Uint8Array) => brotliDecompressSync(b.subarray(3));
  const raw = unpack(read('build/scene.bdx'));
  const other = sceneToBdx(text);
  assert.ok(other.ok);
  assert.deepEqual(raw,unpack(other.bytes));
  const {cells} = bdxToCells(parseBdx(raw));
  assert.deepEqual(cells.find(c=>c.block.id==='minecraft:stone_button')?.pos,s.helper!.button);
  assert.equal(cells.filter(c=>c.block.cb?.command.startsWith('summon cow')).length,1);
  assert.equal(cells.filter(c=>c.block.cb?.command.startsWith('fill ')).length,1);
  assert.ok(buildProject(root).ok); // persisted receipt also passes validation
});

test('entity-only BDX, optional cleanup, and explicit opt-out without overwriting a previous build', t => {
  const {root,write,read} = fixture(t);
  const config = (bdx:unknown) => JSON.stringify({version:1,entry:'main.mcsim',build:{targets:['bdx'],bdx}});
  write('main.mcsim','c = ent(type=cow, pos=(10, 64, -40))');
  write('mcsim.json',config({selfDestruct:false}));
  const result = buildProject(root);
  assert.ok(result.ok,JSON.stringify(result.problems));
  const s = result.receipt!.scenes[0];
  assert.equal(s.helper?.commandBlocks,1);
  assert.equal(s.helper?.clearTo,undefined);
  assert.deepEqual(s.origin,[10,64,-40]);
  assert.deepEqual(s.size,[2,1,1]);
  const prior=read('build/scene.bdx');
  const {cells}=bdxToCells(parseBdx(brotliDecompressSync(prior.subarray(3))));
  assert.equal(cells.length,2);
  assert.match(cells.find(c=>c.block.cb)!.block.cb!.command,/^summon cow /);
  write('mcsim.json',config({entityCommands:false}));
  assert.equal(buildProject(root).ok,false);
  assert.deepEqual(read('build/scene.bdx'),prior);
  write('main.mcsim','block(type=stone, pos=(0,0,0))\nc = ent(type=cow, pos=(10,64,-40))');
  const skipped=buildProject(root);
  assert.ok(skipped.ok && skipped.warnings.some(w=>w.includes('跳过 1 个实体')));
  assert.equal(skipped.receipt!.scenes[0].helper,undefined);
  assert.deepEqual(skipped.receipt!.scenes[0].size,[1,1,1]);
  for (const invalid of [null,[],{selfDestruct:1},{entityCommands:'no'},{wrong:true}])
    assert.throws(()=>configOf(config(invalid)),/build.bdx/);
});

test('build events follow actual work; declining publication never modifies previous files', t => {
  const {root,write,read} = fixture(t);
  const initial = buildProject(root);
  assert.ok(initial.ok);
  for (const [name,size] of Object.entries(initial.receipt!.sizes!))
    assert.equal(read('build/'+name).byteLength,size);
  const prior = read('build/.mcsim-build.json');
  const bdx = read('build/scene.bdx');
  write('main.mcsim',read('main.mcsim').toString()+'\n/say changed');
  const phases: string[] = [];
  const cancelled = buildProject(root, undefined, event => {
    phases.push(event.phase === 'generate' ? event.detail : event.phase);
    return event.phase !== 'publish';
  });
  assert.deepEqual(phases,['load','check','tests','commands','manifest','functions','bdx','mcstructure','verify','publish']);
  assert.ok(!cancelled.ok && cancelled.cancelled);
  assert.deepEqual(read('build/.mcsim-build.json'),prior);
  assert.deepEqual(read('build/scene.bdx'),bdx);
  assert.ok(!fs.readdirSync(root).some(n=>n.startsWith('.mcsim-stage-')));
  write('tests/combat.mcsim','test bad:\n    expect score Alice points == 99');
  phases.length=0;
  const failed = buildProject(root, undefined, e=>{ phases.push(e.phase); });
  assert.ok(!failed.ok && !failed.cancelled);
  assert.deepEqual(phases,['load','check','tests']);
});

test('defaults build a self-cleaning BDX, preview keeps negative button offsets and rejects modified bytes', t=>{
  const {root,file,write}=fixture(t);
  write('mcsim.json',JSON.stringify({version:1,entry:'main.mcsim'}));
  write('main.mcsim','');
  assert.match(buildProject(root).problems[0].message,/没有可导出的结构/);
  write('main.mcsim','c = ent(type=cow, pos=(1.5, 0.0, 1.5))');
  const r=buildProject(root).receipt!;
  assert.deepEqual(r.targets,['bdx','commands','functions']);
  assert.deepEqual(Object.keys(r.files).sort(),['commands.txt','scene.bdx']);
  const load=()=>previewOutput(file('build/scene.bdx'),r.files['scene.bdx'],r.scenes[0]);
  const preview=load();
  assert.ok(preview.scene.helper?.clearTo);
  const mesh=outputMesh(preview);
  assert.equal(mesh.commands,2);
  assert.equal(mesh.markers.find(m=>m.title.endsWith('stone_button'))!.pos[0],-1);
  assert.ok(mesh.markers.some(m=>m.command?.command.startsWith('summon cow')));
  write('build/scene.bdx','edited');
  assert.throws(load,/修改/);
});

test('MCStructure preview shows native entities and matches command offsets in the BDX preview', t=>{
  const {root,file,write}=fixture(t);
  write('mcsim.json',JSON.stringify({version:1,entry:'main.mcsim',build:{targets:['mcstructure','bdx']}}));
  write('main.mcsim','c = ent(type=cow, pos=(1.5, 0.0, 1.5))\nchain demo(pos=(0,0,0)):\n    /say preview');
  const r=buildProject(root).receipt!;
  const [mc,bdx]=r.scenes.map(s=>previewOutput(file('build/scene.'+s.target),r.files['scene.'+s.target],s));
  assert.equal(mc.entities[0].type,'minecraft:cow');
  assert.equal(bdx.entities.length,0);
  const command=(s:typeof mc)=>outputMesh(s).markers.find(m=>m.command?.command==='say preview')!;
  assert.deepEqual(command(mc).pos,command(bdx).pos);
});
