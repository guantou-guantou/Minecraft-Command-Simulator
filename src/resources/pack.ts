import { parseLenientJson } from './json.ts';
import { parseGeometryFile, type FaceName, type Geometry } from './geometry.ts';
import { parseAnimationFile, type Animation } from './animation.ts';
import { evaluate, parseAnimationMolang, type MolangValue } from '../engine/molang.ts';

/** How the pack's files are reached (the desktop bridge in the app, the file system in tests). Paths use `/`. */
export interface PackReader {
  list(dir: string): Promise<string[]>;
  text(rel: string): Promise<string | null>;
  base64(rel: string): Promise<string | null>;
}

export interface ClientEntity {
  id: string;
  textures: Record<string, string>;
  geometry: Record<string, string>;
  /** Short name to animation or animation-controller id. */
  animations: Record<string, string>;
  animate: string[];
  /** The `scripts.animate` entries with their conditions, and the short names of the entity's `animation_controllers` (name to controller id). */
  animateRefs: AnimRef[];
  controllers: Record<string, string>;
  renderControllers: string[];
  /** The `render_controllers` entries with the Molang condition each is drawn under (a layer: the model, an outer shell, glowing eyes, ...). */
  renderRefs?: AnimRef[];
  /** Short name to material name (`Material.default` in a render controller stands for materials.default). */
  materials?: Record<string, string>;
  /** `scripts.pre_animation`: Molang statements, run before every frame, that set the variables (`v.swelling_scale1`, ...) the animations read. */
  preAnimation?: string[];
  /** `scripts.initialize`: run once, when the entity appears. */
  initialize?: string[];
  /** `min_engine_version` as numbers (empty when missing): files for newer engines replace older ones with the same identifier. */
  minEngine: number[];
  /** The `scripts.scale` expression (a number or Molang), or null. */
  scale: string | null;
}

/** An animation (or animation controller) named in a client entity or a controller state, with the Molang condition that switches it on. */
export interface AnimRef {
  name: string;
  cond?: string;
}

export interface AnimController {
  initial: string;
  states: Record<string, AnimRef[]>;
}

export interface RenderController {
  /** The `geometry`, `textures` and `materials` expressions (`Geometry.default`, `query.is_baby ? Texture.baby : Texture.default`, ...), and the `arrays` they index. */
  geometry?: string | null;
  textures?: string[];
  materials?: string[];
  arrays?: Record<string, string[]>;
  /** Bone name patterns (`*` matches anything) with the Molang that says whether they are shown. */
  partVisibility: { pattern: string; expr: string }[];
}

/** Block ids whose blocks.json entry still uses an older name. */
export const BLOCK_ALIASES: Record<string, string> = { grass_block: 'grass', iron_chain: 'chain', sea_lantern: 'seaLantern', trip_wire: 'tripWire' };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const strip = (id: string) => id.replace(/^minecraft:/, '');

async function json(r: PackReader, rel: string): Promise<unknown> {
  const t = await r.text(rel);
  if (t === null) return null;
  try {
    return parseLenientJson(t);
  } catch {
    return null;
  }
}

async function eachJson(r: PackReader, dir: string): Promise<unknown[]> {
  const names = (await r.list(dir)).filter((n) => n.endsWith('.json')).sort();
  return Promise.all(names.map((n) => json(r, `${dir}/${n}`)));
}

/** The first texture path of a terrain/item texture entry (variations and overlays keep their first image). */
function texturePath(entry: unknown): string | null {
  const t = isObj(entry) ? entry.textures : null;
  const first = Array.isArray(t) ? t[0] : t;
  if (typeof first === 'string') return first;
  if (isObj(first) && typeof first.path === 'string') return first.path;
  return null;
}

function animRefs(list: unknown): AnimRef[] {
  return (Array.isArray(list) ? list : []).flatMap((a): AnimRef[] => (typeof a === 'string' ? [{ name: a }] : isObj(a) ? Object.entries(a).map(([name, cond]) => ({ name, cond: String(cond) })) : []));
}

/** Compares dotted version numbers: negative when a is older than b. */
export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** What the renderer needs from a Bedrock resource pack, loaded once. */
export class PackData {
  geometries = new Map<string, Geometry>();
  animations = new Map<string, Animation>();
  entities = new Map<string, ClientEntity>();
  renderControllers = new Map<string, RenderController>();
  animationControllers = new Map<string, AnimController>();
  blocks: Obj = {};
  terrain: Obj = {};
  items: Obj = {};
  /** Image names (without extension) in textures/items. */
  itemFiles = new Set<string>();
  /** Texture paths whose terrain_texture.json entry has an overlay_color: their alpha channel marks the part the biome colour tints (grass sides). */
  overlays = new Set<string>();
  /** Animated textures (texture path without extension) and the index of their first frame; the image is a column of square frames. */
  flipbooks = new Map<string, number>();
  /** Image names (without extension) in textures/entity and textures/entity/bed (block entities such as chests, signs and beds use them). */
  entityFiles = new Set<string>();
  bedFiles = new Set<string>();
  chestFiles = new Set<string>();
  shulkerFiles = new Set<string>();

  static async load(r: PackReader): Promise<PackData> {
    const p = new PackData();
    const mobs = await json(r, 'models/mobs.json');
    const [geos, anims, ents, rcs, acs, blocks, terrain, items, itemFiles, flips, entityFiles, bedFiles, chestFiles, shulkerFiles] = await Promise.all([
      eachJson(r, 'models/entity'), eachJson(r, 'animations'), eachJson(r, 'entity'), eachJson(r, 'render_controllers'), eachJson(r, 'animation_controllers'),
      json(r, 'blocks.json'), json(r, 'textures/terrain_texture.json'), json(r, 'textures/item_texture.json'),
      r.list('textures/items'),
      json(r, 'textures/flipbook_textures.json'),
      r.list('textures/entity'),
      r.list('textures/entity/bed'),
      r.list('textures/entity/chest'),
      r.list('textures/entity/shulker'),
    ]);
    for (const f of Array.isArray(flips) ? flips : []) {
      if (!isObj(f) || typeof f.flipbook_texture !== 'string') continue;
      const first = Array.isArray(f.frames) && typeof f.frames[0] === 'number' ? f.frames[0] : 0;
      p.flipbooks.set(f.flipbook_texture, first);
    }
    const png = (l: string[]) => new Set(l.filter((n) => n.endsWith('.png')).map((n) => n.slice(0, -4)));
    p.entityFiles = png(entityFiles);
    p.bedFiles = png(bedFiles);
    p.chestFiles = png(chestFiles);
    p.shulkerFiles = png(shulkerFiles);
    p.itemFiles = new Set(itemFiles.filter((n) => n.endsWith('.png')).map((n) => n.slice(0, -4)));
    for (const g of [mobs, ...geos]) for (const [k, v] of parseGeometryFile(g, p.geometries)) p.geometries.set(k, v);
    for (const a of anims) for (const [k, v] of parseAnimationFile(a)) p.animations.set(k, v);
    for (const e of ents) {
      const d = isObj(e) && isObj(e['minecraft:client_entity']) && isObj((e['minecraft:client_entity'] as Obj).description) ? ((e['minecraft:client_entity'] as Obj).description as Obj) : null;
      if (!d || typeof d.identifier !== 'string') continue;
      const rec = (v: unknown) => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {});
      const scripts = isObj(d.scripts) ? d.scripts : {};
      const minEngine = typeof d.min_engine_version === 'string' ? d.min_engine_version.split('.').map(Number) : [];
      const old = p.entities.get(d.identifier);
      if (old && compareVersions(old.minEngine, minEngine) > 0) continue;
      p.entities.set(d.identifier, {
        id: d.identifier, minEngine, textures: rec(d.textures), geometry: rec(d.geometry), animations: rec(d.animations),
        animate: (Array.isArray(scripts.animate) ? scripts.animate : []).flatMap((a) => (typeof a === 'string' ? [a] : isObj(a) ? Object.keys(a) : [])),
        animateRefs: animRefs(scripts.animate),
        controllers: Object.assign({}, ...(Array.isArray(d.animation_controllers) ? d.animation_controllers : []).filter(isObj).map((o) => rec(o))),
        scale: typeof scripts.scale === 'number' || typeof scripts.scale === 'string' ? String(scripts.scale) : null,
        renderRefs: animRefs(d.render_controllers), materials: rec(d.materials),
        preAnimation: (Array.isArray(scripts.pre_animation) ? scripts.pre_animation : []).filter((x): x is string => typeof x === 'string'),
        initialize: (Array.isArray(scripts.initialize) ? scripts.initialize : []).filter((x): x is string => typeof x === 'string'),
        renderControllers: (Array.isArray(d.render_controllers) ? d.render_controllers : []).flatMap((c) => (typeof c === 'string' ? [c] : isObj(c) ? Object.keys(c) : [])),
      });
    }
    for (const f of acs) {
      const all = isObj(f) && isObj(f.animation_controllers) ? f.animation_controllers : {};
      for (const [id, c] of Object.entries(all)) {
        if (!isObj(c) || !isObj(c.states)) continue;
        const states: Record<string, AnimRef[]> = {};
        for (const [name, st] of Object.entries(c.states)) states[name] = isObj(st) ? animRefs(st.animations) : [];
        p.animationControllers.set(id, { initial: typeof c.initial_state === 'string' ? c.initial_state : 'default', states });
      }
    }
    for (const f of rcs) {
      const all = isObj(f) && isObj(f.render_controllers) ? f.render_controllers : {};
      for (const [id, c] of Object.entries(all)) {
        if (!isObj(c)) continue;
        const partVisibility = (Array.isArray(c.part_visibility) ? c.part_visibility : []).flatMap((o) => (isObj(o) ? Object.entries(o).map(([pattern, expr]) => ({ pattern, expr: String(expr) })) : []));
        const arrays: Record<string, string[]> = {};
        for (const group of Object.values(isObj(c.arrays) ? c.arrays : {})) {
          for (const [name, list] of Object.entries(isObj(group) ? group : {})) arrays[name.toLowerCase().replace(/^array\./, '')] = (Array.isArray(list) ? list : []).filter((x): x is string => typeof x === 'string');
        }
        const materials = (Array.isArray(c.materials) ? c.materials : [])
          .flatMap((o) => (isObj(o) ? Object.entries(o) : []))
          .sort(([a], [b]) => (a === '*' ? -1 : b === '*' ? 1 : 0))
          .flatMap(([, v]) => (typeof v === 'string' ? [v] : []));
        p.renderControllers.set(id, {
          partVisibility, arrays, materials,
          geometry: typeof c.geometry === 'string' ? c.geometry : null,
          textures: (Array.isArray(c.textures) ? c.textures : []).filter((x): x is string => typeof x === 'string'),
        });
      }
    }
    for (const entry of Object.values(isObj(terrain) && isObj(terrain.texture_data) ? terrain.texture_data : {})) {
      const list = isObj(entry) && Array.isArray(entry.textures) ? entry.textures : [];
      for (const x of list) if (isObj(x) && typeof x.path === 'string' && 'overlay_color' in x) p.overlays.add(x.path);
    }
    p.blocks = isObj(blocks) ? blocks : {};
    p.terrain = isObj(terrain) && isObj(terrain.texture_data) ? terrain.texture_data : {};
    p.items = isObj(items) && isObj(items.texture_data) ? items.texture_data : {};
    return p;
  }

  /** The texture path of every face of a block, or null when the pack has no textures for it. `lowerHalf`: the lower half of a door (its blocks.json entry names the upper texture). */
  blockFaces(id: string, lowerHalf = false): Record<FaceName, string> | null {
    const name = strip(id);
    const entry = this.blocks[name] ?? this.blocks[BLOCK_ALIASES[name] ?? ''] ?? this.blocks[name.replace(/^hard_/, '')];
    const tex = isObj(entry) ? entry.textures : undefined;
    const lower = (key: string) => (lowerHalf ? key.replace(/upper$/, 'lower').replace(/_top$/, '_bottom') : key);
    const path = (key: unknown) => (typeof key === 'string' ? texturePath(this.terrain[lower(key)] ?? this.terrain[key]) : null);
    if (typeof tex === 'string') {
      const p = path(tex);
      return p ? { north: p, south: p, east: p, west: p, up: p, down: p } : null;
    }
    if (!isObj(tex)) return null;
    const side = path(tex.side);
    const out = {
      up: path(tex.up), down: path(tex.down),
      north: path(tex.north) ?? side, south: path(tex.south) ?? side, east: path(tex.east) ?? side, west: path(tex.west) ?? side,
    };
    return Object.values(out).every((v) => v) ? (out as Record<FaceName, string>) : null;
  }

  /** The flat icon of an item: its item_texture.json entry, else textures/items/<id>.png; null when there is neither. */
  itemTexture(id: string): string | null {
    const name = strip(id);
    return texturePath(this.items[name]) ?? (this.itemFiles.has(name) ? `textures/items/${name}` : null);
  }

  /**
   * Bones no render controller shows, given the queries (anything not answered is 0). Each controller is a layer (the model,
   * a saddle, armour, ...), so a bone is hidden only when every controller hides it; inside one controller a later entry for
   * the same bone wins, as in the game.
   */
  hiddenBones(entity: ClientEntity, geo: Geometry, query: (name: string) => number, only?: string[], vars: Record<string, MolangValue> = {}): Set<string> {
    const layers: Set<string>[] = [];
    for (const id of only ?? entity.renderControllers) {
      const shown = new Map<string, boolean>();
      for (const { pattern, expr } of this.renderControllers.get(id)?.partVisibility ?? []) {
        let on = true;
        try {
          const v = evaluate(parseAnimationMolang(expr), { vars: { ...vars }, temp: {}, query: (n) => query(n) }).value;
          on = v !== 0 && v !== null && v !== '';
        } catch {
          // keep the bone shown when the expression cannot be read
        }
        const re = new RegExp(`^${pattern.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
        for (const b of geo.bones) if (re.test(b.name.toLowerCase())) shown.set(b.name.toLowerCase(), on);
      }
      layers.push(new Set([...shown].filter(([, on]) => !on).map(([b]) => b)));
    }
    return layers.length ? new Set([...layers[0]].filter((b) => layers.every((l) => l.has(b)))) : new Set();
  }
}
