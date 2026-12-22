import { extent3 } from '../engine/extent.ts';
import { bdxToCells, parseBdx, templateCells } from '../bdx/bdx.ts';
import { importMcstructure } from '../nbt/mcstructure.ts';
import type { Receipt } from './receipt.ts';

export type Scene = Receipt['scenes'][number];
export type OutputScene = ReturnType<typeof previewBytes>;
/** Largest structure file (and unpacked content) a preview reads. */
export const PREVIEW_LIMIT = 32 * 1024 * 1024;

/** What a structure file holds, ready to draw. `content` is the unpacked BDX, or null when `bytes` is a .mcstructure. */
export function previewBytes(bytes: Uint8Array, content: Uint8Array | null, published?: Scene) {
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
