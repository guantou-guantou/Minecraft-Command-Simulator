import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { OutputScene } from '../src/project/preview.ts';
import { outputMesh } from '../src/ui/outputMesh.ts';
import { PackData } from '../src/resources/pack.ts';

const root = path.join(import.meta.dirname,'fixtures','mini-pack');
const pack = await PackData.load({
  list:async d=>fs.existsSync(path.join(root,d))?fs.readdirSync(path.join(root,d)):[],
  text:async p=>fs.existsSync(path.join(root,p))?fs.readFileSync(path.join(root,p),'utf8'):null,
  base64:async ()=>null,
});
const sample:OutputScene = {
  scene:{target:'mcstructure',origin:[8,64,0],dimension:'overworld',size:[101,2,1]},
  cells:[
    {pos:[0,0,0],id:'minecraft:stone',states:{},cb:undefined,entityNbt:undefined},
    {pos:[100,0,0],id:'minecraft:command_block',states:{facing_direction:5},cb:undefined,entityNbt:undefined},
  ],
  entities:[{type:'minecraft:fox',name:'fox',rot:[90,0],pos:[0.5,1,.5]}],warnings:[],
};

test('pack preview uses real chunk meshes outside the simulator region, and posed native entities',()=>{
  const model=outputMesh(sample,'pack',pack);
  assert.equal(model.chunks?.stats.chunks,2);
  assert.ok(model.chunks?.batches.some(b=>b.texture==='textures/blocks/stone'));
  assert.equal(model.world?.entities[0].rot[0],90);
  assert.ok(model.models.some(b=>b.texture==='textures/entity/fox/fox'));
  assert.equal(model.missingModels,0);
  assert.equal(model.mesh.size,0);
});

test('chain view excludes scenery and native entities, but keeps the actual BDX helper button',()=>{
  const chains=outputMesh(sample,'chains');
  assert.deepEqual(chains.markers.map(m=>m.pos),[[100,0,0]]);
  assert.equal(chains.markers[0].command?.facing,'east');
  const bdx:OutputScene={...sample,entities:[],scene:{...sample.scene,target:'bdx',
    helper:{button:[-1,0,0],head:[0,0,0],entities:1,commandBlocks:1}},
    cells:[...sample.cells,{...sample.cells[0],pos:[-1,0,0],id:'minecraft:stone_button'}]};
  assert.equal(outputMesh(bdx,'chains').markers.length,2);
  assert.equal(outputMesh(bdx,'pack',pack).world?.entities.length,0);
});

test('missing models retain a pickable marker and missing packs show only chains',()=>{
  const scene = {...sample, cells:[],entities:[{...sample.entities[0],type:'custom:missing'}]};
  const model=outputMesh(scene,'pack',pack);
  assert.equal(model.missingModels,1);
  assert.equal(model.entityMarkers.length,1);
  assert.ok(model.mesh.size);
  assert.deepEqual(outputMesh(sample,'pack',null).markers.map(m=>m.pos),[[100,0,0]]);
});
