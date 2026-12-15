import fs from 'node:fs';
import { extent3 } from '../engine/extent.ts';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { bdxToCells, parseBdx, templateCells } from '../bdx/bdx.ts';
import { importMcstructure } from '../nbt/mcstructure.ts';
import { hash, type Receipt } from './output.ts';

type Scene = Receipt['scenes'][number];
export interface ImportArtifact {file:string; digest:string; scene:Scene}
export type OutputScene = ReturnType<typeof previewOutput>;

/** Decode published or external structures in an offline worker. No simulation or commands run. */
export function previewOutput(file: string, digest?: string, published?: Scene) {
  const limit = 32 * 1024 * 1024;
  if (!/\.(bdx|mcstructure)$/i.test(file)) throw Error('请选择 BDX 或 MCStructure 文件');
  const stat=fs.statSync(file);
  if (!stat.isFile()) throw Error('请选择结构文件');
  if (stat.size > limit) throw Error('结构文件超过 32 MiB，无法预览');
  const bytes = fs.readFileSync(file);
  if (digest !== undefined && hash(bytes) !== digest) throw Error('结构文件已在构建后修改，无法按原清单预览');
  const head=bytes.toString('latin1',0,3);
  const opts={maxOutputLength:limit};
  const content=head==='BD@' ? brotliDecompressSync(bytes.subarray(3),opts)
    : head==='BDZ' ? gunzipSync(bytes.subarray(3),opts) : head==='BDX' ? bytes : null;
  if (published && (published.target==='bdx')!==!!content) throw Error('结构格式与清单不一致');
  const template=content ? null : importMcstructure(bytes);
  const parsed=content ? bdxToCells(parseBdx(content)) : {cells:templateCells(template!),warnings:[]};
  // Match the import planner: air and structure_void do not place blocks.
  const cells=published ? parsed.cells : parsed.cells.filter(c=>!['minecraft:air','minecraft:structure_void'].includes(c.block.id));
  const warnings=parsed.warnings;
  const entities = template?.entities.map(({type,name,pos,rot})=>({type,name,pos,rot})) ?? [];
  if (!cells.length && !entities.length) throw Error('结构中没有可预览的方块或实体');
  // Cap the mesh before sending data to the renderer. Never silently crop the structure.
  if (cells.length + entities.length > 30000) throw Error('结构超过 30,000 个方块和实体，无法预览');
  const [minOffset,maxOffset]=extent3([...cells,...entities],c=>c.pos);
  const scene:Scene=published ?? {
    target:template?'mcstructure':'bdx',dimension:'',origin:[0,0,0],minOffset,maxOffset,
    size:template?.size ?? maxOffset.map((v,i)=>v-minOffset[i]+1),
  };
  return {scene, warnings, entities, cells:cells.map(({pos,block:{id,states,cb,entityNbt}})=>({
    pos,id,states,cb,entityNbt:id === 'minecraft:bed' ? entityNbt : undefined,
  }))};
}
