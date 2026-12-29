import type { Entity } from '../../engine/types.ts';
import { Simulation } from '../../engine/simulation.ts';
import { parse } from '../../language/parser.ts';
import { poseBones, type Animation } from '../../resources/animation.ts';
import { positionBase, type Geometry } from '../../resources/geometry.ts';
import { invertAffine, mul, mulAll, translate, type Mat4 } from '../../resources/mat4.ts';
import type { ClientEntity, PackData } from '../../resources/pack.ts';
import { boneMatrices, entityMatrix } from '../../resources/skeleton.ts';
import { restGeometry } from '../../render/entities.ts';
import { blockBatches, geometryBatches, spriteBatches, type Batches } from '../../render/mesh.ts';
import { translucentAlpha } from '../../render/shapes.ts';
import { prerequisiteCommands } from './core.ts';
import { centerHeight, effectiveVars, hasStandardOutputs, isAdvanced, isAdvancedFlat, modelMatrix } from './render.ts';

export const FOX = 'minecraft:fox';
export const HELD_BONE = 'held_item';

export interface FoxRig {
  entity: ClientEntity;
  geo: Geometry;
  /** The geometry to draw while the body is not turned by an animation: the fox's tall body and tail boxes laid down. Once the prerequisite's `animation.warden.move` turns the body by 90 degrees the body lies without it (user, 2026-12), so `geo` is used. */
  restGeo: Geometry;
  texture: string;
  /** The animations the fox always plays (its `animate` list without the controllers). */
  base: Animation[];
  hidden: Set<string>;
  /** From the held_item bone to the displayed block (a unit block centred on it). */
  itemOffset: Mat4;
}

/**
 * Queries the animations read. query.model_scale = 1/16 is what the Basic Edition prerequisite assumes (ypos in 1/16 block
 * through the minecart animation); body_y_rotation is the entity's yaw. Everything else is 0.
 */
const queryFor = (e: Pick<Entity, 'rot'>) => (name: string) => (name === 'model_scale' ? 1 / 16 : name === 'body_y_rotation' ? e.rot[0] : 0);

/** The world matrix of every bone of a fox and of its held_item bone, from the animations it plays and its variables. */
export function foxPose(rig: FoxRig, pack: PackData, e: Pick<Entity, 'anims' | 'molang' | 'pos' | 'rot'>): { bones: Map<string, Mat4>; world: Mat4; held: Mat4; missing: string[]; turned: boolean } {
  const ids = Object.values(e.anims).map((a) => a.animation);
  const missing = ids.filter((id) => !pack.animations.has(id));
  const anims = [...rig.base, ...ids.flatMap((id) => pack.animations.get(id) ?? [])];
  const bind = new Map(rig.geo.bones.map((b) => [b.name.toLowerCase(), b.rotation]));
  const pose = poseBones(anims, { bind, pivots: positionBase(rig.geo), vars: e.molang, query: queryFor(e) });
  const bones = boneMatrices(rig.geo, pose);
  const world = entityMatrix(e.pos, e.rot[0]);
  return { bones, world, held: mul(world, bones.get(HELD_BONE)!), missing, turned: Math.abs(pose.get('body')?.rotation[0] ?? 0) > 1 };
}

/**
 * Where the game draws the held item relative to held_item is in the game's code, not in the pack, so it is fitted to what was
 * seen in game (user, 2026-12): with the Basic Edition prerequisite and everything else at its default, a fox at an absolute
 * x.0 y z.0 shows its block centred on the fox's x and z (the block straddles four cells) and with its bottom face at the fox's
 * y (the block rests on a surface at the fox's height); xpos=8, zpos=8 then put it exactly on one cell. How the offset behaves
 * under xrot, scale and the base positions is NOT checked yet.
 */
function provisionalItemOffset(rig: Omit<FoxRig, 'itemOffset'>, pack: PackData): Mat4 {
  const sim = new Simulation(parse('f = ent(type=fox, pos=(0.5, 4, 0.5), tags=["wiki:fmbe"])\n'));
  for (const c of prerequisiteCommands('wiki:fmbe')) sim.runCommand(`/${c}`, null, [0, 0, 0]);
  const fox = sim.world.entities[0];
  const { held } = foxPose({ ...rig, itemOffset: translate([0, 0, 0]) }, pack, fox);
  return mul(invertAffine(held) ?? translate([0, 0, 0]), translate([fox.pos[0], fox.pos[1] + 0.5, fox.pos[2]]));
}

/** The fox model of a pack, or the reason it cannot be used. */
export function foxRig(pack: PackData): FoxRig | { error: string } {
  const entity = pack.entities.get(FOX);
  if (!entity) return { error: 'The resource pack has no client entity for minecraft:fox' };
  const geoId = entity.geometry.default ?? Object.values(entity.geometry)[0];
  const geo = geoId ? pack.geometries.get(geoId) : undefined;
  if (!geo) return { error: `The resource pack has no geometry ${geoId ?? 'for the fox'}` };
  if (!geo.bones.some((b) => b.name.toLowerCase() === HELD_BONE)) return { error: `The fox geometry has no ${HELD_BONE} bone` };
  const texture = entity.textures.default ?? Object.values(entity.textures)[0];
  if (!texture) return { error: 'The fox has no texture in the resource pack' };
  const base = entity.animate.map((a) => entity.animations[a]).filter((id) => id && !id.startsWith('controller.')).flatMap((id) => pack.animations.get(id) ?? []);
  const hidden = pack.hiddenBones(entity, geo, () => 0);
  const rig = { entity, geo, restGeo: restGeometry(pack, entity, geo), texture, base, hidden };
  return { ...rig, itemOffset: provisionalItemOffset(rig, pack) };
}

/**
 * Where the block is when the Basic Edition prerequisite is running: the formula of that prerequisite (base position, scale,
 * rotation, position of a unit block centred on the fox's x and z, resting on its y). In game (user, 2026-12) xpos, zpos,
 * xbasepos, xrot and scale (horizontally and vertically) behave exactly like this: the block turns and shrinks about its own
 * centre. The model computed from the fox geometry of the vanilla pack differs from it by 0.2 to 0.4 block for rotation, scale
 * and base position, so it is used for the fox and for prerequisites of other makers only. The Advanced prerequisite for 3D blocks
 * uses the formula too (seen in game, pack 14).
 */
export const formulaMatrix = (e: Pick<Entity, 'pos' | 'molang'>): Mat4 => mulAll(translate([e.pos[0], e.pos[1] + centerHeight(e.molang), e.pos[2]]), modelMatrix(effectiveVars(e.molang)));

export const HELD_SLOT = 'slot.weapon.mainhand:0';

/** The triangles of one fox and the block or item it holds; `item` says what was drawn for the held item. */
export function foxBatches(rig: FoxRig, pack: PackData, e: Entity, out: Batches = new Map(), showFox = true): { item: 'block' | 'sprite' | 'none' | 'empty'; missing: string[] } {
  const { bones, world, held, missing, turned } = foxPose(rig, pack, e);
  if (showFox) geometryBatches(turned ? rig.geo : rig.restGeo, bones, world, rig.texture, rig.hidden, out);
  const id = e.items[HELD_SLOT]?.id;
  if (!id) return { item: 'empty', missing };
  const m = hasStandardOutputs(e.molang) || (isAdvanced(e.molang) && !isAdvancedFlat(e.molang)) ? formulaMatrix(e) : mul(held, rig.itemOffset);
  const faces = pack.blockFaces(id);
  if (faces) {
    blockBatches(m, faces, out, undefined, translucentAlpha(id));
    return { item: 'block', missing };
  }
  const icon = pack.itemTexture(id);
  if (icon) {
    spriteBatches(m, icon, out);
    return { item: 'sprite', missing };
  }
  return { item: 'none', missing };
}
