import type { Vec3 } from '../language/types.ts';

export function importOrigin(values:string[]):Vec3|null {
  if (values.length!==3 || !values.every(v=>/^[+-]?\d+$/.test(v.trim()) && Number.isSafeInteger(Number(v)))) return null;
  return values.map(Number) as Vec3;
}

export function translated(at:Vec3,pos:number[]):string {
  return pos.map((v,i)=>Number((v+at[i]).toFixed(4))).join(', ');
}
