import type { Entity } from '../engine/types.ts';
import { evaluate, parseAnimationMolang } from '../engine/molang.ts';
import { poseBones, type Animation } from '../resources/animation.ts';
import { positionBase, type Geometry } from '../resources/geometry.ts';
import { mul, scale, type Mat4 } from '../resources/mat4.ts';
import type { AnimRef, ClientEntity, PackData } from '../resources/pack.ts';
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

/** Queries answered when nothing is happening: 0, except a wolf's tail, which rests at 0.6283 radians (36 degrees) and so hangs back and down instead of straight into its body. */
const restQuery = (name: string): number => (name === 'tail_angle' ? Math.PI / 5 : 0);

const on = (cond?: string): boolean => {
  if (!cond) return true;
  try {
    const v = evaluate(parseAnimationMolang(cond), { vars: {}, temp: {}, query: () => 0 }).value;
    return v !== 0 && v !== null && v !== '';
  } catch {
    return false;
  }
};

/** The states of a controller to try, best first: a resting state before the one it starts in (a cat starts lying down). */
const REST = ['default', 'standing', 'walking', 'walk', 'idle', 'normal', 'third_person'];

/**
 * The animations an entity plays when nothing is happening (every query is 0): its `scripts.animate` list, and for each animation
 * controller the state that looks like standing still, each entry only when its condition holds. This is what puts a spider's
 * legs down, an enderman's arms at its sides and a wolf's body level.
 */
export function restAnimations(pack: PackData, client: ClientEntity): Animation[] {
  const out: Animation[] = [];
  const seen = new Set<string>();
  const playId = (id: string, depth: number): void => {
    if (depth > 3) return;
    if (id.startsWith('controller.')) {
      const c = pack.animationControllers.get(id);
      const state = c && ([...REST, c.initial].find((s) => c.states[s]) ?? c.initial);
      for (const r of (c && state && c.states[state]) || []) play(r, depth + 1);
      return;
    }
    const a = /\.bob(\.|$)/.test(id) ? undefined : pack.animations.get(id);
    if (a && !seen.has(id)) {
      seen.add(id);
      out.push(a);
    }
  };
  const play = (ref: AnimRef, depth: number): void => {
    if (on(ref.cond)) playId(client.animations[ref.name] ?? client.controllers[ref.name] ?? ref.name, depth);
  };
  for (const r of client.animateRefs) play(r, 0);
  for (const id of Object.values(client.controllers)) playId(id, 0);
  return out;
}

/**
 * Quadrupeds whose body is a tall box in the file (cat, fox): the game lays it down about its pivot, and so the tail pieces
 * (a cat's tail is two boxes chained along z, a fox's tail one box that reaches back from the body); children stay where they are.
 */
export function layDownBody(geo: Geometry, rest: Map<string, { rotation: number[] }>): Geometry {
  const body = geo.bones.find((b) => b.name.toLowerCase() === 'body');
  const legs = geo.bones.filter((b) => /leg/i.test(b.name) && !/^(left|right)leg$/i.test(b.name)).length;
  const c = body?.cubes[0];
  if (!body || !c || legs < 4 || body.bindRotation.some((v) => v) || c.rotation || Math.abs(rest.get('body')?.rotation[0] ?? 0) > 1 || c.size[1] < c.size[2] * 1.3) return geo;
  const lie = (b: Geometry['bones'][number]) => b === body || (/^tail/i.test(b.name) && !b.bindRotation.some((v) => v) && !!b.cubes[0] && !b.cubes[0].rotation && b.cubes[0].size[1] > b.cubes[0].size[2] * 1.3);
  return { ...geo, bones: geo.bones.map((b) => (lie(b) ? { ...b, bindRotation: [90, 0, 0] as [number, number, number] } : b)) };
}

/** The geometry to draw an entity with when it rests: a quadruped's tall body box laid down (see `layDownBody`). */
export function restGeometry(pack: PackData, client: ClientEntity, geo: Geometry): Geometry {
  const bind = new Map(geo.bones.map((b) => [b.name.toLowerCase(), b.rotation]));
  const pose = poseBones(restAnimations(pack, client), { bind, pivots: positionBase(geo), vars: {}, query: restQuery });
  return layDownBody(geo, pose);
}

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
  const bind = new Map(geo.bones.map((b) => [b.name.toLowerCase(), b.rotation]));
  const pose = poseBones(restAnimations(pack, client), { bind, pivots: positionBase(geo), vars: {}, query: restQuery });
  const shown = layDownBody(geo, pose);
  geometryBatches(shown, boneMatrices(shown, pose), world, texture, pack.hiddenBones(client, geo, () => 0), out);
  return 'drawn';
}
