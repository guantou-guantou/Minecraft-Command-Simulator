import type { Simulation } from '../engine/simulation.ts';
import type { Dimension } from '../language/dimension.ts';

export type Watch = {type:'score'; holder:string; objective:string}
  | {type:'tags'; id:number} | {type:'block'; dim:Dimension; cell:string};

export function readWatch(sim:Simulation, w:Watch):string {
  const world=sim.world;
  if(w.type==='score') {
    const scores=world.scores.get(w.objective);
    const player=world.entities.find(e=>e.type==='minecraft:player' && e.name===w.holder);
    const entity=player??world.entities.find(e=>e.handle===w.holder);
    const named=scores?.get('n:'+w.holder);
    const score=entity && scores?.get('e:'+entity.id);
    return String((player ? score : named ?? score) ?? '—');
  }
  if(w.type==='tags') {
    const entity=world.entities.find(e=>e.id===w.id);
    return entity ? [...entity.tags].sort().join(', ') || '∅' : '—';
  }
  const b=world.dimensions.get(w.dim)?.blocks.get(w.cell);
  return b ? [b.id.replace(/^minecraft:/,''),...Object.entries(b.states).map(([k,v])=>k+'='+v),b.cb?.command].filter(Boolean).join(' ') : 'air';
}
