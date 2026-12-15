import type { OutputScene } from '../project/preview.ts';
import type { Vec3 } from '../language/types.ts';
import { extent3 } from '../engine/extent.ts';
import { commandInfo, linksOf, type BlockInfo } from '../plugins/chains/model.ts';
import { chainBatches } from '../plugins/chains/scene3d.ts';
import { boxBatches } from '../render/mesh.ts';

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

export function outputMesh({cells, entities, scene}: OutputScene) {
  const commands: BlockInfo[] = [];
  const markers: Marker[] = [];
  const button = scene.helper?.button.join(',');
  for (const cell of cells) {
    const {id,pos} = cell;
    const command = commandInfo(pos,cell) ?? undefined;
    if (command) commands.push(command);
    markers.push({pos, lo:pos, hi:pos.map(v=>v+1) as Vec3, title:id, command});
  }
  const mesh = chainBatches(commands,{links:linksOf(commands),ran:null,selected:null,step:null});
  const skip = new Set<import('../resources/geometry.ts').FaceName>();
  for (const m of markers) {
    if (m.command) continue;
    const key = m.pos.join(',');
    const color = key === button ? '#ffc555' : m.title.includes('water') ? '#469ad6' : '#8196ac';
    const inset = key === button ? 0.22 : 0.012;
    m.lo = m.pos.map(v=>v+inset) as Vec3;
    m.hi = m.pos.map(v=>v+1-inset) as Vec3;
    boxBatches([0,0,0], m.lo, m.hi, colorBox(color), skip, mesh);
  }
  for (const {pos,type,name} of entities) {
    const [x,y,z] = pos;
    const lo:Vec3 = [x-.24,y,z-.24], hi:Vec3 = [x+.24,y+.96,z+.24];
    markers.push({pos,lo,hi,title:name ? type+' · '+name : type});
    boxBatches([0,0,0],lo,hi,colorBox('#52d6ba'),skip,mesh);
  }
  const [lo,hi] = extent3(markers.flatMap(m=>[m.lo,m.hi]),p=>p);
  if (!markers.length) throw Error('Empty structure');
  const center = lo.map((v,i)=>(v+hi[i])/2) as Vec3;
  return {mesh,markers,center,floor:Math.floor(lo[1]),commands:commands.length,
    span:Math.max(1,Math.hypot(...hi.map((v,i)=>v-lo[i])))};
}
