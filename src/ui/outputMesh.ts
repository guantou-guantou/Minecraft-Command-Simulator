import type { OutputScene } from '../project/preview.ts';
import type { Vec3 } from '../language/types.ts';
import { extent3 } from '../engine/extent.ts';
import { commandInfo, linksOf, type BlockInfo } from '../plugins/chains/model.ts';
import { chainBatches } from '../plugins/chains/scene3d.ts';
import { World } from '../engine/world.ts';
import type { PackData } from '../resources/pack.ts';
import { ChunkedScene } from '../render/chunks.ts';
import { entityBatches } from '../render/entities.ts';
import { batchBounds } from '../render/pick.ts';
import { boxBatches, type Batches, type Batch } from '../render/mesh.ts';

export interface Marker {
  pos: Vec3;
  lo: Vec3;
  hi: Vec3;
  title: string;
  command?: BlockInfo;
}

function colorBox(color: string) {
  const key = 'solid:' + color;
  return {up:key, down:key, north:key, south:key, east:key, west:key};
}

export type PreviewMode = 'simple' | 'pack' | 'chains';

export function outputMesh({cells, entities, scene}: OutputScene, mode: PreviewMode = 'simple', pack?: PackData | null) {
  const textured = mode === 'pack' && pack;
  const [min,max] = cells.length ? extent3(cells,c=>c.pos) : [[0,0,0] as Vec3,[0,0,0] as Vec3];
  const world = textured ? new World({min,max}) : null;
  const chunks = world ? new ChunkedScene() : null;
  const models: Batch[] = [];
  const entityMarkers: Marker[] = [];
  let missingModels = 0;

  const commands: BlockInfo[] = [];
  const markers: Marker[] = [];
  const button = scene.helper?.button.join(',');
  for (const cell of cells) {
    const {id,pos} = cell;
    const command = commandInfo(pos,cell) ?? undefined;
    if (command) commands.push(command);
    else if (mode==='chains' && pos.join(',')!==button) continue;
    if (world) world.setBlockData(pos,cell);
    markers.push({pos, lo:pos, hi:pos.map(v=>v+1) as Vec3, title:id, command});
  }
  if (chunks && world && pack) chunks.update(world,pack,cells.length);
  const mesh:Batches = world ? new Map() : chainBatches(commands,{links:linksOf(commands),ran:null,selected:null,step:null});
  const skip = new Set<import('../resources/geometry.ts').FaceName>();
  for (const m of markers) {
    if (m.command || world) continue;
    const key = m.pos.join(',');
    const color = key === button ? '#ffc555' : m.title.includes('water') ? '#469ad6' : '#8196ac';
    const inset = key === button ? 0.22 : 0.012;
    m.lo = m.pos.map(v=>v+inset) as Vec3;
    m.hi = m.pos.map(v=>v+1-inset) as Vec3;
    boxBatches([0,0,0], m.lo, m.hi, colorBox(color), skip, mesh);
  }
  if (mode !== 'chains') for (const {pos,type,name,rot} of entities) {
    const [x,y,z] = pos;
    const lo:Vec3 = [x-.24,y,z-.24], hi:Vec3 = [x+.24,y+.96,z+.24];
    const marker = {pos,lo,hi,title:name ? type+' · '+name : type};
    markers.push(marker);
    entityMarkers.push(marker);
    if (world && pack) {
      const own:Batches = new Map();
      try {
        entityBatches(pack,world.addEntity(type,name,pos,rot),own);
        const bounds = batchBounds(own);
        if (bounds) {
          Object.assign(marker,bounds);
          models.push(...own.values());
          continue;
        }
      } catch { /* A malformed entity model still gets a position marker. */ }
      missingModels++;
    }
    boxBatches([0,0,0],lo,hi,colorBox('#52d6ba'),skip,mesh);
  }
  const [lo,hi] = extent3(markers.flatMap(m=>[m.lo,m.hi]),p=>p);
  if (!markers.length) throw Error('Empty structure');
  const center = lo.map((v,i)=>(v+hi[i])/2) as Vec3;
  return {mesh,markers,center,world,chunks,models,entityMarkers,missingModels,floor:Math.floor(lo[1]),commands:commands.length,
    span:Math.max(1,Math.hypot(...hi.map((v,i)=>v-lo[i])))};
}
