import type { Entity } from '../engine/types.ts';
import { evaluate, parseAnimationMolang } from '../engine/molang.ts';
import { mul, scale, type Mat4 } from '../resources/mat4.ts';
import type { PackData } from '../resources/pack.ts';
import { boneMatrices, entityMatrix } from '../resources/skeleton.ts';
import { geometryBatches, type Batches } from './mesh.ts';

export type EntityDraw = 'drawn' | 'no-model';

const scaleOf = (expr: string | null): number => {
  if (!expr) return 1;
  try {
    const v = evaluate(parseAnimationMolang(expr), { vars: {}, temp: {}, query: () => 0 }).value;
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 1;
  } catch {
    return 1;
  }
};

/**
 * The model of an entity from the pack's client entity file: its default geometry and texture in the bind pose (no animation),
 * with the bones its render controller hides left out. Entities the pack has no model for are reported, not drawn.
 */
export function entityBatches(pack: PackData, e: Entity, out: Batches): EntityDraw {
  const client = pack.entities.get(e.type.includes(':') ? e.type : `minecraft:${e.type}`);
  if (!client) return 'no-model';
  const geo = pack.geometries.get(client.geometry.default ?? Object.values(client.geometry)[0] ?? '');
  const texture = client.textures.default ?? Object.values(client.textures)[0];
  if (!geo || !texture) return 'no-model';
  const world: Mat4 = mul(entityMatrix(e.pos, e.rot[0]), scale([1, 1, 1].map(() => scaleOf(client.scale)) as [number, number, number]));
  geometryBatches(geo, boneMatrices(geo, new Map()), world, texture, pack.hiddenBones(client, geo, () => 0), out);
  return 'drawn';
}
