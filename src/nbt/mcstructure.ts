import type { BlockStates, Vec3 } from '../language/types.ts';
import { entitySlotKey, type Inventory } from '../language/items.ts';
import { containerItems, itemFrom, itemNbt } from './items.ts';
import { cellIndex, type SavedEntity, type StructureTemplate } from '../engine/structure.ts';
import type { BlockData } from '../engine/types.ts';
import { AIR, COMMAND_BLOCK_MODE } from '../engine/world.ts';
import { byte, compound, float, int, list, long, readNbt, short, string, writeNbt, NbtError, type Nbt } from './nbt.ts';

/** Block state version written into palettes (what the NetEase sample file used); newer games upgrade older versions on load. */
export const BLOCK_VERSION = 18168865;
const CB_VERSION = 45;

const FURNACES: Record<string, string> = {
  'minecraft:furnace': 'Furnace', 'minecraft:lit_furnace': 'Furnace', 'minecraft:blast_furnace': 'BlastFurnace', 'minecraft:lit_blast_furnace': 'BlastFurnace',
  'minecraft:smoker': 'Smoker', 'minecraft:lit_smoker': 'Smoker',
};
export const CONTAINERS: Record<string, string> = {
  'minecraft:chest': 'Chest', 'minecraft:trapped_chest': 'Chest', 'minecraft:barrel': 'Barrel', 'minecraft:hopper': 'Hopper',
  'minecraft:dispenser': 'Dispenser', 'minecraft:dropper': 'Dropper', 'minecraft:shulker_box': 'ShulkerBox', 'minecraft:undyed_shulker_box': 'ShulkerBox',
};
const MODE_ID = { imp: 0, rep: 1, cha: 2 } as const;
const ARMOR = ['head', 'chest', 'legs', 'feet'];

const ints3 = (v: Vec3) => list(3, v.map((n) => int(n)));
const field = <T extends Nbt['t']>(c: Nbt | undefined, k: string, t: T): Extract<Nbt, { t: T }> | undefined => {
  const n = c?.t === 'compound' ? c.v[k] : undefined;
  return n && n.t === t ? (n as Extract<Nbt, { t: T }>) : undefined;
};
const num = (c: Nbt | undefined, k: string, d = 0): number => {
  const n = c?.t === 'compound' ? c.v[k] : undefined;
  return n && (n.t === 'byte' || n.t === 'short' || n.t === 'int' || n.t === 'float' || n.t === 'double') ? n.v : d;
};
const str = (c: Nbt | undefined, k: string, d = ''): string => field(c, k, 'string')?.v ?? d;
const listOf = (c: Nbt | undefined, k: string): Nbt[] => field(c, k, 'list')?.v ?? [];

function stateNbt(v: string | number | boolean): Nbt {
  return typeof v === 'boolean' ? byte(v ? 1 : 0) : typeof v === 'number' ? int(v) : string(v);
}

/** The block entity data of a block (command block, container, or anything kept in `entityNbt`), placed at `at`. */
export function blockEntityOf(b: BlockData, at: Vec3): Nbt | null {
  const raw: Record<string, Nbt> = b.entityNbt?.t === 'compound' ? { ...b.entityNbt.v } : {};
  const pos = { x: int(at[0]), y: int(at[1]), z: int(at[2]) };
  const fill = (defaults: Record<string, Nbt>) => Object.fromEntries([...Object.entries(defaults).filter(([k]) => !(k in raw)), ...Object.entries(raw)]);
  if (b.cb) {
    const mode = COMMAND_BLOCK_MODE[b.id] ?? 'imp';
    return compound({
      ...fill({
        LPCondionalMode: byte(0), LPRedstoneMode: byte(0), LastExecution: long(0), LastOutput: string(''), LastOutputParams: list(8, []),
        SuccessCount: int(0), Version: int(CB_VERSION), conditionMet: byte(0), isMovable: byte(1), powered: byte(0),
      }),
      Command: string(b.cb.command), CustomName: string(b.cb.name ?? ''), ExecuteOnFirstTick: byte(b.cb.firstTick ? 1 : 0), LPCommandMode: int(MODE_ID[mode]),
      TickDelay: int(b.cb.delay), TrackOutput: byte(b.cb.track === false ? 0 : 1), auto: byte(b.cb.power === 'always_on' ? 1 : 0),
      conditionalMode: byte(b.states.conditional_bit === true ? 1 : 0), id: string('CommandBlock'), ...pos,
    });
  }
  // Furnaces are only written when a command put something into them; the block entity of a file is kept as it is.
  const kind = CONTAINERS[b.id] ?? (b.items && Object.keys(b.items).length ? FURNACES[b.id] : undefined);
  if (kind) {
    const items = Object.entries(b.items ?? {}).flatMap(([k, it]) => {
      const m = /:(\d+)$/.exec(k);
      return m ? [itemNbt(it, Number(m[1]))] : [];
    });
    return compound({ ...fill({ Findable: byte(0), IsIgnoreShuffle: byte(0), IsOpened: byte(0), isMovable: byte(1) }), Items: !b.items && raw.Items?.t === 'list' ? raw.Items : list(10, items), id: string(kind), ...pos });
  }
  return b.entityNbt ? compound({ ...raw, ...pos }) : null;
}
function entityNbt(e: SavedEntity, origin: Vec3, uid: number): Nbt {
  const base = e.raw?.t === 'compound' ? { ...e.raw.v } : {};
  const slot = (key: string) => (e.items[key] ? itemNbt(e.items[key]) : compound({ Count: byte(0), Damage: short(0), Name: string(''), WasPickedUp: byte(0) }));
  const v: Record<string, Nbt> = {
    Persistent: byte(1), OnGround: byte(1), Dead: byte(0), FallDistance: float(0), Invulnerable: byte(0),
    Mainhand: list(10, [slot(entitySlotKey(false, 0, 'slot.weapon.mainhand', 0))]),
    Offhand: list(10, [slot(entitySlotKey(false, 0, 'slot.weapon.offhand', 0))]),
    Armor: list(10, [...ARMOR.map((p) => slot(`slot.armor.${p}:0`)), compound({ Count: byte(0), Damage: short(0), Name: string(''), WasPickedUp: byte(0) })]),
    definitions: list(8, [string(`+${e.type}`)]),
    ...base,
    identifier: string(e.type),
    Pos: list(5, e.pos.map((n, i) => float(n + origin[i]))),
    Rotation: list(5, [float(e.rot[0]), float(e.rot[1])]),
    Tags: list(8, e.tags.map((t) => string(t))),
    UniqueID: long(-4294967296n + BigInt(uid)),
  };
  if (e.name) {
    v.CustomName = string(e.name);
    v.CustomNameVisible = byte(1);
  } else if (!e.raw) delete v.CustomName;
  return compound(v);
}

/** Builds the NBT tree of a .mcstructure file. */
export function templateToNbt(t: StructureTemplate): Nbt {
  const palette: Nbt[] = [];
  const seen = new Map<string, number>();
  const layer: Nbt[] = [];
  const positionData: Record<string, Nbt> = {};
  for (let x = 0; x < t.size[0]; x++)
    for (let y = 0; y < t.size[1]; y++)
      for (let z = 0; z < t.size[2]; z++) {
        const i = cellIndex(t.size, x, y, z);
        const b = t.blocks[i];
        const k = `${b.id}|${JSON.stringify(Object.entries(b.states).sort())}`;
        let p = seen.get(k);
        if (p === undefined) {
          p = palette.length;
          seen.set(k, p);
          const val = b.cb ? Number(b.states.facing_direction ?? 0) | (b.states.conditional_bit === true ? 8 : 0) : 0;
          palette.push(compound({
            name: string(b.id),
            states: compound(Object.fromEntries(Object.entries(b.states).map(([sk, sv]) => [sk, stateNbt(sv)]))),
            val: short(val), version: int(BLOCK_VERSION),
          }));
        }
        layer.push(int(p));
        const be = blockEntityOf(b, [t.origin[0] + x, t.origin[1] + y, t.origin[2] + z]);
        const ticks = t.waiting?.filter((w) => w.cell === i).map((w) => compound({ tick_delay: int(w.delay) })) ?? [];
        if (be || ticks.length) positionData[String(i)] = compound({ ...(be ? { block_entity_data: be } : {}), ...(ticks.length ? { tick_queue_data: list(10, ticks) } : {}) });
      }
  return compound({
    format_version: int(1),
    size: ints3(t.size),
    structure: compound({
      block_indices: list(9, [list(3, layer), list(3, layer.map(() => int(-1)))]),
      entities: list(10, t.entities.map((e, i) => entityNbt(e, t.origin, i + 1))),
      palette: compound({ default: compound({ block_palette: list(10, palette), block_position_data: compound(positionData) }) }),
    }),
    structure_world_origin: ints3(t.origin),
  });
}

export const exportMcstructure = (t: StructureTemplate): Uint8Array => writeNbt(templateToNbt(t));

function stateValue(n: Nbt): string | number | boolean {
  if (n.t === 'byte') return n.v !== 0;
  if (n.t === 'string') return n.v;
  if (n.t === 'short' || n.t === 'int' || n.t === 'float' || n.t === 'double') return n.v;
  throw new NbtError(`Unsupported block state value of type ${n.t}`);
}

/** Fills `b.cb`, `b.items` and `b.entityNbt` from the block entity data of a block (the reverse of blockEntityOf). */
export function applyBlockEntity(b: BlockData, be: Nbt): void {
  const id = str(be, 'id');
  if (id === 'CommandBlock') {
    b.cb = {
      command: str(be, 'Command'), delay: num(be, 'TickDelay'), power: num(be, 'auto') ? 'always_on' : 'needs_redstone', line: 0, rotation: [0, 0],
      name: str(be, 'CustomName'), firstTick: num(be, 'ExecuteOnFirstTick') !== 0, track: num(be, 'TrackOutput', 1) !== 0,
    };
  } else if (Object.values(CONTAINERS).includes(id)) {
    b.items = containerItems(field(be, 'Items', 'list') ?? list(10, []));
  }
  b.entityNbt = be;
}
/** Reads a .mcstructure file into a structure template. Throws NbtError for anything that is not a structure. */
export function importMcstructure(bytes: Uint8Array): StructureTemplate {
  const root = readNbt(bytes, { packIntsAt: ['structure', 'block_indices'] }).value;
  const sizeL = field(root, 'size', 'list');
  const st = field(root, 'structure', 'compound');
  if (root.t !== 'compound' || !sizeL || sizeL.v.length !== 3 || !st) throw new NbtError('Not a .mcstructure file: size or structure is missing');
  const size = sizeL.v.map((n) => (n.t === 'int' ? n.v : 0)) as Vec3;
  const oL = field(root, 'structure_world_origin', 'list');
  const origin = (oL ? oL.v.map((n) => (n.t === 'int' ? n.v : 0)) : [0, 0, 0]) as Vec3;
  const dflt = field(field(st, 'palette', 'compound'), 'default', 'compound');
  const pal = listOf(dflt, 'block_palette');
  const layer0 = listOf(st, 'block_indices')[0];
  if (!dflt || !layer0 || layer0.t !== 'list') throw new NbtError('Not a .mcstructure file: block_indices or palette is missing');
  const total = size[0] * size[1] * size[2];
  const indices = layer0.packed ?? layer0.v.map((idx) => (idx.t === 'int' ? idx.v : -1));
  if (indices.length !== total) throw new NbtError(`Block count ${indices.length} does not match size ${size.join('x')}`);
  const positionData = field(dflt, 'block_position_data', 'compound')?.v ?? {};
  const waiting = Object.entries(positionData).flatMap(([cell, data]) => listOf(data, 'tick_queue_data').map((w) => ({ cell: Number(cell), delay: Math.max(0, num(w, 'tick_delay')) })));
  // Cells without data of their own share one object per palette entry: a file of some 100 MB has tens of millions of cells.
  const air: BlockData = { id: AIR, states: {} };
  const shared = new Map<number, BlockData>();
  const paletteBlock = (k: number): BlockData => {
    const known = shared.get(k);
    if (known) return known;
    const entry = pal[k];
    if (!entry) return air;
    const states: BlockStates = {};
    for (const [sk, sv] of Object.entries(field(entry, 'states', 'compound')?.v ?? {})) states[sk] = stateValue(sv);
    const b: BlockData = { id: str(entry, 'name'), states };
    shared.set(k, b);
    return b;
  };
  const blocks: BlockData[] = new Array(total);
  for (let i = 0; i < total; i++) blocks[i] = paletteBlock(indices[i]);
  for (const [cell, data] of Object.entries(positionData)) {
    const be = field(data, 'block_entity_data', 'compound');
    const i = Number(cell);
    if (!field(be, 'id', 'string') || !(i >= 0 && i < total) || !pal[indices[i]]) continue;
    blocks[i] = { ...blocks[i], states: { ...blocks[i].states } };
    applyBlockEntity(blocks[i], be!);
  }
  const entities: SavedEntity[] = listOf(st, 'entities').map((e) => {
    const pos = listOf(e, 'Pos').map((n) => (n.t === 'float' || n.t === 'double' ? n.v : 0));
    const rot = listOf(e, 'Rotation').map((n) => (n.t === 'float' ? n.v : 0));
    const items: Inventory = {};
    const main = itemFrom(listOf(e, 'Mainhand')[0] ?? compound({}));
    const off = itemFrom(listOf(e, 'Offhand')[0] ?? compound({}));
    if (main) items['slot.weapon.mainhand:0'] = main;
    if (off) items['slot.weapon.offhand:0'] = off;
    listOf(e, 'Armor').slice(0, 4).forEach((a, i) => {
      const it = itemFrom(a);
      if (it) items[`slot.armor.${ARMOR[i]}:0`] = it;
    });
    return {
      type: str(e, 'identifier'), name: str(e, 'CustomName') || null,
      pos: [(pos[0] ?? 0) - origin[0], (pos[1] ?? 0) - origin[1], (pos[2] ?? 0) - origin[2]], rot: [rot[0] ?? 0, rot[1] ?? 0],
      tags: listOf(e, 'Tags').flatMap((t) => (t.t === 'string' ? [t.v] : [])), items, raw: e,
    };
  });
  return { size, origin, blocks, entities, ...(waiting.length ? { waiting } : {}) };
}