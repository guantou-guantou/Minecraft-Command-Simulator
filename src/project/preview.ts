import fs from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { bdxToCells, parseBdx, templateCells } from '../bdx/bdx.ts';
import { importMcstructure } from '../nbt/mcstructure.ts';
import { hash, type Receipt } from './output.ts';

type Scene = Receipt['scenes'][number];
export type OutputScene = ReturnType<typeof previewOutput>;

/** Decode the published bytes in the project worker. No simulation or commands run. */
export function previewOutput(file: string, digest: string, scene: Scene) {
  const limit = 32 * 1024 * 1024;
  if (fs.statSync(file).size > limit) throw Error('结构文件超过 32 MiB，无法预览');
  const bytes = fs.readFileSync(file);
  if (hash(bytes) !== digest) throw Error('结构文件已在构建后修改，无法按原清单预览');
  const template = scene.target === 'mcstructure' ? importMcstructure(bytes) : null;
  if (!template && bytes.toString('ascii',0,3) !== 'BD@') throw Error('Invalid build BDX');
  const {cells,warnings} = template ? {cells:templateCells(template),warnings:[]} :
    bdxToCells(parseBdx(brotliDecompressSync(bytes.subarray(3), {maxOutputLength:limit})));
  const entities = template?.entities.map(({type,name,pos,rot})=>({type,name,pos,rot})) ?? [];
  if (!cells.length && !entities.length) throw Error('结构中没有可预览的方块或实体');
  // Cap the mesh before sending data to the renderer. Never silently crop the structure.
  if (cells.length + entities.length > 30000) throw Error('结构超过 30,000 个方块和实体，无法预览');
  return {scene, warnings, entities, cells:cells.map(({pos,block:{id,states,cb,entityNbt}})=>({
    pos,id,states,cb,entityNbt:id === 'minecraft:bed' ? entityNbt : undefined,
  }))};
}
