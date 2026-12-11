import type { Entity } from '../engine/types.ts';
import { evaluate, parseAnimationMolang, type MolangValue } from '../engine/molang.ts';
import { poseBones, type Animation } from '../resources/animation.ts';
import { positionBase, type Geometry } from '../resources/geometry.ts';
import { mul, scale, type Mat4 } from '../resources/mat4.ts';
import type { AnimRef, ClientEntity, PackData, RenderController } from '../resources/pack.ts';
import { boneMatrices, entityMatrix } from '../resources/skeleton.ts';
import { builtinGeometry } from './builtinGeometries.ts';
import { builtinEntityBatches, minecartCargo } from './entityExtras.ts';
import { geometryBatches, type Batches } from './mesh.ts';

export type EntityDraw = 'drawn' | 'no-model';

const scaleOf = (expr: string | null, vars: Record<string, MolangValue> = {}): number => {
  if (!expr) return 1;
  try {
    const v = evaluate(parseAnimationMolang(expr), { vars, temp: {}, query: () => 0 }).value;
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 1;
  } catch {
    return 1;
  }
};

/** Queries answered when nothing is happening: 0, except a wolf's tail, which rests at 0.6283 radians (36 degrees) and so hangs back and down instead of straight into its body. */
const restQuery = (name: string): number => (name === 'tail_angle' ? Math.PI / 5 : 0);

/** What the scripts and render controllers see: like `restQuery`, but the entity has lived half a second of a 22-tick life, so a projectile or a fang that only shows itself after it has started is drawn. */
const aliveQuery = (name: string): number => (name === 'life_time' ? 0.5 : name === 'life_span' ? 22 : restQuery(name));

/** Queries whose answer at rest is not 0 for one kind of entity (an elder guardian is elder: its render controller picks the elder texture by it). */
const REST_QUERIES: Record<string, Record<string, number>> = {
  'minecraft:elder_guardian': { is_elder: 1, is_in_water: 1 },
  'minecraft:guardian': { is_in_water: 1 },
};

/** Entities whose scripts move a variable a little closer to its goal on every evaluation (a guardian's spikes), so they are run until it has settled: a guardian that lies still in the water has its spikes out. */
const SETTLE: Record<string, number> = { 'minecraft:guardian': 200, 'minecraft:elder_guardian': 200 };
const queryFor = (id: string, base: (name: string) => number): ((name: string) => number) => {
  const extra = REST_QUERIES[id];
  return extra ? (name) => extra[name] ?? base(name) : base;
};

const on = (cond?: string, query: (name: string) => number = () => 0): boolean => {
  if (!cond) return true;
  try {
    const v = evaluate(parseAnimationMolang(cond), { vars: {}, temp: {}, query }).value;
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
  const legBones = geo.bones.filter((b) => /leg/i.test(b.name) && !/^(left|right)leg$/i.test(b.name));
  const legs = legBones.length;
  const c = body?.cubes[0];
  // the body may be several boxes stacked along y (a polar bear's rear and front half): measure them together
  const extent = (i: number) => (body ? Math.max(...body.cubes.map((k) => k.origin[i] + k.size[i])) - Math.min(...body.cubes.map((k) => k.origin[i])) : 0);
  const head = geo.bones.find((x) => x.name.toLowerCase() === 'head');
  // a creeper's head sits on top of its tall body: that body is standing, not a lying quadruped's
  if (body && c && head && head.pivot[1] >= Math.max(...body.cubes.map((k) => k.origin[1] + k.size[1])) - 1) return geo;
  if (!body || !c || legs < 4 || body.bindRotation.some((v) => v) || body.cubes.some((k) => k.rotation) || Math.abs(rest.get('body')?.rotation[0] ?? 0) > 1 || extent(1) < extent(2) * 1.3) return geo;
  const lie = (b: Geometry['bones'][number]) => b === body || (/^tail/i.test(b.name) && !b.bindRotation.some((v) => v) && !!b.cubes[0] && !b.cubes[0].rotation && b.cubes[0].size[1] > b.cubes[0].size[2] * 1.3);
  return { ...geo, bones: geo.bones.map((b) => (lie(b) ? { ...b, bindRotation: [90, 0, 0] as [number, number, number] } : b)) };
}

/** The geometry to draw an entity with when it rests: a quadruped's tall body box laid down (see `layDownBody`). */
export function restGeometry(pack: PackData, client: ClientEntity, geo: Geometry): Geometry {
  const bind = new Map(geo.bones.map((b) => [b.name.toLowerCase(), b.rotation]));
  const pose = poseBones(restAnimations(pack, client), { bind, pivots: positionBase(geo), vars: {}, query: restQuery });
  return layDownBody(geo, pose);
}

/** Variables the game sets from the entity's own data (not from any script) that the render controllers read: a goat has both its horns. */
const REST_VARS: Record<string, Record<string, MolangValue>> = { 'minecraft:goat': { goat_has_left_horn: 1, goat_has_right_horn: 1 } };

/** Fixes for geometries whose file does not say everything the game does: the pack's snow golem lists both arms on the same side, the game turns the second one around. */
/**
 * The dragon's file has one `neck` bone, and a second wing that is the first one moved sideways instead of mirrored; the game draws
 * its animation's `neck1` to `neck5` and `tail1` to `tail12` from that one neck box (a tail piece is a neck piece) and mirrors the wing.
 */
export function mendDragon(g: Geometry): Geometry {
  const neck = g.bones.find((b) => b.name === 'neck');
  const mirrored = (b: Geometry['bones'][number], name: string): Geometry['bones'][number] => ({
    ...b, name, pivot: [-b.pivot[0], b.pivot[1], b.pivot[2]],
    cubes: b.cubes.map((c) => ({ ...c, origin: [-(c.origin[0] + c.size[0]), c.origin[1], c.origin[2]] as [number, number, number], mirror: !c.mirror })),
  });
  const wing = g.bones.find((b) => b.name === 'wing');
  const tip = g.bones.find((b) => b.name === 'wingtip');
  if (!neck || !wing || !tip) return g;
  const copies = [...Array(5)].map((_, i) => ({ ...neck, name: `neck${i + 1}` })).concat([...Array(12)].map((_, i) => ({ ...neck, name: `tail${i + 1}` })));
  // The lower legs and feet are written like the game's code writes them, relative to the part above (pivot and boxes), with no parent.
  const chain: Record<string, string> = { rearlegtip: 'rearleg', rearfoot: 'rearlegtip', rearlegtip1: 'rearleg1', rearfoot1: 'rearlegtip1', frontlegtip: 'frontleg', frontfoot: 'frontlegtip', frontlegtip1: 'frontleg1', frontfoot1: 'frontlegtip1' };
  const byName = new Map(g.bones.map((b) => [b.name, b]));
  const absolute = new Map<string, [number, number, number]>();
  const place = (b: Geometry['bones'][number]): Geometry['bones'][number] => {
    const parentName = chain[b.name];
    const up = parentName ? byName.get(parentName) : undefined;
    if (!up) return b;
    const at = absolute.get(parentName) ?? (up.pivot as [number, number, number]);
    // the file's y of a part written relative to the one above has 24 added (the conversion from the code's y-down turned a distance into a height)
    const pivot: [number, number, number] = [at[0] + b.pivot[0], at[1] + b.pivot[1] - 24, at[2] + b.pivot[2]];
    absolute.set(b.name, pivot);
    return { ...b, parent: parentName, pivot, cubes: b.cubes.map((c) => ({ ...c, origin: [c.origin[0] + at[0], c.origin[1] - 24 + at[1], c.origin[2] + at[2]] as [number, number, number] })) };
  };
  const ordered = ['rearlegtip', 'rearfoot', 'rearlegtip1', 'rearfoot1', 'frontlegtip', 'frontfoot', 'frontlegtip1', 'frontfoot1'];
  const placed = new Map<string, Geometry['bones'][number]>();
  for (const name of ordered) if (byName.has(name)) placed.set(name, place(byName.get(name)!));
  const bones = g.bones.filter((b) => !['neck', 'wing1', 'wingtip1'].includes(b.name)).map((b) => placed.get(b.name) ?? b);
  return { ...g, bones: [...bones, mirrored(wing, 'wing1'), mirrored(tip, 'wingtip1'), ...copies] };
}

const FIXES: Record<string, (g: Geometry) => Geometry> = {
  'geometry.dragon': mendDragon,
  'geometry.snowgolem.v1.8': (g) => ({ ...g, bones: g.bones.map((b) => (b.name === 'arm2' ? { ...b, bindRotation: [0, 180, 0] as [number, number, number] } : b)) }),
};

/**
 * The variables an entity's scripts (`initialize`, `pre_animation`) set when nothing is happening. The animations read them
 * (a creeper's `variable.swelling_scale1` is 1 only because its pre_animation says so; unset it is 0 and the creeper shrinks to nothing).
 */
export function restVars(client: ClientEntity): Record<string, MolangValue> {
  const query = queryFor(client.id, aliveQuery);
  const vars: Record<string, MolangValue> = { ...REST_VARS[client.id] };
  const run = (statements: string[], rounds: number) => {
    for (let round = 0; round < rounds; round++) {
      for (const statement of statements) {
        try {
          evaluate(parseAnimationMolang(statement), { vars, temp: {}, query });
        } catch {
          // a statement our Molang cannot read leaves its variable unset
        }
      }
    }
  };
  run(client.initialize ?? [], 1);
  run(client.preAnimation ?? [], SETTLE[client.id] ?? 1);
  return vars;
}

/** One drawn layer of an entity: a render controller with its geometry, texture and whether its material blends. */
export interface Layer {
  controller: string;
  geo: Geometry;
  texture: string;
  blend: boolean;
}

/** Materials that blend the layer over the model (slime's outer shell, a guardian's ghost, wind, a charged creeper's swirl); every other material is drawn solid with its transparent texels cut out. */
const BLEND_MATERIAL = /(^|_)(outer|ghost|charged|wind|beam)(_|$)/;

/**
 * What a render controller expression names at rest (`Geometry.default`, `query.is_baby ? Texture.baby : Texture.default`,
 * `Array.skins[query.variant]`): the part after the dot, lower case. Every query is 0 except the rest values.
 */
export function pickName(expr: string, prefix: 'Geometry' | 'Texture' | 'Material', rc: RenderController, query: (name: string) => number = restQuery): string | null {
  let e = expr;
  for (let i = 0; i < 4 && /Array\./i.test(e); i++) {
    e = e.replace(/Array\.(\w+)\s*\[([^\]]*)\]/gi, (_m, name: string, idx: string) => {
      const list = rc.arrays?.[name.toLowerCase()] ?? [];
      let n = 0;
      try {
        n = Math.floor(Number(evaluate(parseAnimationMolang(idx), { vars: {}, temp: {}, query }).value));
      } catch {
        n = 0;
      }
      return list[Math.min(Math.max(Number.isFinite(n) ? n : 0, 0), Math.max(0, list.length - 1))] ?? '';
    });
  }
  const quoted = e.replace(new RegExp(`\\b${prefix}\\.(\\w+)`, 'gi'), (_m, name: string) => `'${name.toLowerCase()}'`);
  try {
    const v = evaluate(parseAnimationMolang(quoted), { vars: {}, temp: {}, query }).value;
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

const lookup = <T>(table: Record<string, T> | undefined, key: string | null): T | undefined => {
  if (!table || !key) return undefined;
  const k = Object.keys(table).find((x) => x.toLowerCase() === key);
  return k === undefined ? undefined : table[k];
};

/**
 * The layers an entity draws when nothing is happening, one per render controller whose condition holds: the body, an outer
 * shell, glowing eyes, wind. Each takes its geometry and texture from the controller's own expressions.
 */
export function entityLayers(pack: PackData, client: ClientEntity): Layer[] {
  const refs: AnimRef[] = client.renderRefs?.length ? client.renderRefs : client.renderControllers.map((name) => ({ name }));
  const out: Layer[] = [];
  const query = queryFor(client.id, restQuery);
  for (const ref of refs) {
    if (!on(ref.cond, query)) continue;
    const rc = pack.renderControllers.get(ref.name);
    if (!rc?.geometry || !rc.textures?.length) continue;
    const geoId = lookup(client.geometry, pickName(rc.geometry, 'Geometry', rc, query)) ?? '';
    const found = pack.geometries.get(geoId) ?? builtinGeometry(geoId);
    const geo = found && FIXES[found.id] ? FIXES[found.id](found) : found;
    const texture = lookup(client.textures, pickName(rc.textures[0], 'Texture', rc, query));
    if (!geo || !texture) continue;
    const material = lookup(client.materials, rc.materials?.[0] ? pickName(rc.materials[0], 'Material', rc, query) : null) ?? '';
    out.push({ controller: ref.name, geo, texture, blend: BLEND_MATERIAL.test(material) });
  }
  return out;
}

/** The alpha a blended layer is drawn with: below 1 puts it in the blended pass, and the texture's own alpha does the rest. */
const BLEND_ALPHA = 0.999;

/**
 * The entity's own scale in the game's behavior files (not in the resource pack): `scripts.scale` is written against it. A rabbit's
 * client script says 1 / 0.6 because the rabbit itself is 0.6; the two cancel and the model is drawn at its own size.
 */
const OWN_SCALE: Record<string, number> = { 'minecraft:rabbit': 0.6 };

/**
 * The model of an entity from the pack's client entity file at rest: every layer its render controllers draw, in the bind
 * pose plus the animations that play when nothing happens, with the bones each controller hides left out. Entities the pack
 * has no model for are reported, not drawn.
 */
export function entityBatches(pack: PackData, e: Entity, out: Batches): EntityDraw {
  const client = pack.entities.get(e.type.includes(':') ? e.type : `minecraft:${e.type}`);
  if (!client) return builtinEntityBatches(pack, e, out) ? 'drawn' : 'no-model';
  let layers = entityLayers(pack, client);
  if (!layers.length) {
    const geoId = client.geometry.default ?? Object.values(client.geometry)[0] ?? '';
    const geo = pack.geometries.get(geoId) ?? builtinGeometry(geoId);
    const texture = client.textures.default ?? Object.values(client.textures)[0];
    if (!geo || !texture) return 'no-model';
    layers = [{ controller: '', geo, texture, blend: false }];
  }
  const vars = restVars(client);
  const world: Mat4 = mul(entityMatrix(e.pos, e.rot[0]), scale([1, 1, 1].map(() => scaleOf(client.scale, vars) * (OWN_SCALE[client.id] ?? 1)) as [number, number, number]));
  const base = layers[0].geo;
  const bind = new Map(base.bones.map((b) => [b.name.toLowerCase(), b.rotation]));
  const pose = poseBones(restAnimations(pack, client), { bind, pivots: positionBase(base), vars, query: queryFor(client.id, restQuery) });
  for (const layer of layers) {
    const shown = layDownBody(layer.geo, pose);
    const hidden = pack.hiddenBones(client, layer.geo, queryFor(client.id, aliveQuery), layer.controller ? [layer.controller] : undefined, vars);
    geometryBatches(shown, boneMatrices(shown, pose), world, layer.texture, hidden, out, layer.blend ? BLEND_ALPHA : undefined);
  }
  minecartCargo(pack, e, out);
  return 'drawn';
}
