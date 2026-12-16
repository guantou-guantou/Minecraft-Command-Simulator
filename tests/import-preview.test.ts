import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { buildBdx } from '../src/bdx/bdx.ts';
import { previewOutput } from '../src/project/preview.ts';
import { exportMcstructure } from '../src/nbt/mcstructure.ts';
import { translated, importOrigin } from '../src/ui/importPosition.ts';

test('offline preview preserves negative offsets for bare, gzip and brotli BDX and ignores air', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcsim-bdx-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'用户文件.BDX');
  const {content}=buildBdx([
    {pos:[-2,1,-7],block:{id:'minecraft:stone_button',states:{}}},
    {pos:[4,3,5],block:{id:'minecraft:stone',states:{}}},
    {pos:[10,10,10],block:{id:'minecraft:air',states:{}}},
    {pos:[-20,-20,-20],block:{id:'minecraft:structure_void',states:{}}},
  ]);
  for(const bytes of [content,Buffer.concat([Buffer.from('BDZ'),gzipSync(content)]),Buffer.concat([Buffer.from('BD@'),brotliCompressSync(content)])]){
    fs.writeFileSync(file,bytes);
    const {scene,cells}=previewOutput(file);
    assert.equal(scene.target,'bdx');
    assert.equal(cells.length,2);
    assert.deepEqual(scene.minOffset,[-2,1,-7]);
    assert.deepEqual(scene.size,[7,3,13]);
    assert.equal(translated([100,64,-50],scene.minOffset!),'98, 65, -57');
    assert.deepEqual(fs.readFileSync(file),Buffer.from(bytes));
  }
  fs.writeFileSync(file,'BD@broken');
  assert.throws(()=>previewOutput(file));
  assert.throws(()=>previewOutput(file+'.txt'),/BDX/);
});

test('external structure uses the target anchor once and includes native entity positions', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcsim-mc-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'scene.mcstructure');
  fs.writeFileSync(file,exportMcstructure({
    origin:[123,70,-105],size:[2,1,1],
    blocks:[{id:'minecraft:stone',states:{}},{id:'minecraft:air',states:{}}],
    entities:[{type:'minecraft:cow',name:null,rot:[30,0],pos:[1.5,0,.5],items:{},tags:[]}],
  }));
  const result=previewOutput(file);
  assert.deepEqual(result.scene.size,[2,1,1]);
  assert.deepEqual(result.scene.maxOffset,[1.5,0,.5]);
  assert.equal(translated([-30,-59,23],result.entities[0].pos),'-28.5, -59, 23.5');
});

test('preview coordinates require three signed integers',()=>{
  assert.deepEqual(importOrigin([' -30','+64','0']),[-30,64,0]);
  for(const x of ['', '  ', '1.5', '~', 'Infinity','1e4','9007199254740992']) assert.equal(importOrigin([x,'0','0']),null);
});

test('current scene: preview and import plan use the same translated corner, with no double offset', async () => {
  const { parse } = await import('../src/language/parser.ts');
  const { sceneToBdx } = await import('../src/plugins/importer/sceneBdx.ts');
  const { parseBdx, bdxToCells } = await import('../src/bdx/bdx.ts');
  const { planImport } = await import('../src/importer/plan.ts');
  const program = parse('block(type=stone, pos=(10, 64, 20))\nblock(type=gold_block, pos=(12, 65, 23))');
  const { content, origin } = sceneToBdx(program, 'overworld');
  const { cells } = bdxToCells(parseBdx(content));
  assert.deepEqual(origin, [10, 64, 20]);
  const target = importOrigin(['100', '70', '-30'])!;
  const gold = cells.find(c => c.block.id === 'minecraft:gold_block')!;
  assert.equal(translated(target, gold.pos), '102, 71, -27');
  assert.deepEqual(planImport(cells, [], { at: target }).bounds, { from: target, to: [102, 71, -27] });
  assert.deepEqual(planImport(cells, [], { at: origin }).bounds, { from: origin, to: [12, 65, 23] });
});
