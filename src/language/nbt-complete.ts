import type { Candidate } from './complete.ts';
import { CONTAINERS } from '../nbt/mcstructure.ts';

/**
 * Completion inside the `nbt={...}` of `block(...)`: the block entity data (SNBT) of the blocks the simulator models: command
 * blocks, containers and structure blocks. The keys and their types are those the simulator itself reads and writes
 * (src/nbt/mcstructure.ts); for any other block only the keys every block entity has are offered. Not checked against the NetEase
 * version one by one.
 */
const CARET = '\u2038';
type Type = 'string' | 'byte' | 'short' | 'int' | 'long' | 'float' | 'list' | 'compound';

interface Key {
  type: Type;
  detail: string;
}

const COMMON: Record<string, Key> = {
  id: { type: 'string', detail: 'the block entity id' },
  isMovable: { type: 'byte', detail: '1b: a piston can move it' },
  CustomName: { type: 'string', detail: 'custom name' },
};

const COMMAND_BLOCK: Record<string, Key> = {
  Command: { type: 'string', detail: 'the command' },
  CustomName: { type: 'string', detail: 'name shown in the output' },
  TickDelay: { type: 'int', detail: 'delay in ticks' },
  ExecuteOnFirstTick: { type: 'byte', detail: '1b: run on the first tick (repeating)' },
  TrackOutput: { type: 'byte', detail: '1b: keep the last output' },
  auto: { type: 'byte', detail: '1b: always active' },
  conditionalMode: { type: 'byte', detail: '1b: conditional' },
  LPCommandMode: { type: 'int', detail: '0 impulse, 1 repeat, 2 chain' },
  LPCondionalMode: { type: 'byte', detail: 'conditional (as written by the game)' },
  LPRedstoneMode: { type: 'byte', detail: 'needs redstone' },
  LastExecution: { type: 'long', detail: 'tick of the last run' },
  LastOutput: { type: 'string', detail: 'last output text' },
  LastOutputParams: { type: 'list', detail: 'parameters of the last output' },
  SuccessCount: { type: 'int', detail: 'result of the last run' },
  Version: { type: 'int', detail: 'data version' },
  conditionMet: { type: 'byte', detail: 'condition was met' },
  powered: { type: 'byte', detail: 'receives a redstone signal' },
  isMovable: COMMON.isMovable,
  id: { type: 'string', detail: 'CommandBlock' },
};

const CONTAINER: Record<string, Key> = {
  Items: { type: 'list', detail: 'the items: {Count, Damage, Name, Slot}' },
  Findable: { type: 'byte', detail: 'found by /loot-like searches' },
  IsIgnoreShuffle: { type: 'byte', detail: 'keep the slots in order' },
  IsOpened: { type: 'byte', detail: 'is open' },
  CustomName: COMMON.CustomName,
  isMovable: COMMON.isMovable,
  id: { type: 'string', detail: 'Chest, Barrel, Hopper, Dispenser, Dropper or ShulkerBox' },
};

const STRUCTURE_BLOCK: Record<string, Key> = {
  structureName: { type: 'string', detail: 'name of the structure' },
  dataField: { type: 'string', detail: 'data (data mode)' },
  data: { type: 'int', detail: 'mode: 1 save, 2 load, 3 corner, 4 data' },
  xStructureSize: { type: 'int', detail: 'size along x' },
  yStructureSize: { type: 'int', detail: 'size along y' },
  zStructureSize: { type: 'int', detail: 'size along z' },
  xStructureOffset: { type: 'int', detail: 'offset along x' },
  yStructureOffset: { type: 'int', detail: 'offset along y' },
  zStructureOffset: { type: 'int', detail: 'offset along z' },
  showBoundingBox: { type: 'byte', detail: 'draw the box' },
  ignoreEntities: { type: 'byte', detail: 'leave entities out' },
  includePlayers: { type: 'byte', detail: 'include players' },
  removeBlocks: { type: 'byte', detail: 'remove the blocks after saving' },
  integrity: { type: 'float', detail: 'percent of blocks kept when loading' },
  seed: { type: 'long', detail: 'seed of the integrity roll' },
  rotation: { type: 'byte', detail: 'rotation' },
  mirror: { type: 'byte', detail: 'mirror' },
  animationMode: { type: 'byte', detail: 'animation mode' },
  animationSeconds: { type: 'float', detail: 'animation seconds' },
  isPowered: { type: 'byte', detail: 'receives a redstone signal' },
  isMovable: COMMON.isMovable,
  id: { type: 'string', detail: 'StructureBlock' },
};

const ITEM: Record<string, Key> = {
  Name: { type: 'string', detail: 'item id, like minecraft:stick' },
  Count: { type: 'byte', detail: 'stack size' },
  Damage: { type: 'short', detail: 'data value' },
  Slot: { type: 'byte', detail: 'slot number' },
  WasPickedUp: { type: 'byte', detail: 'was picked up' },
};

const VALUES: Record<string, { value: string; detail: string }[]> = {
  LPCommandMode: [{ value: '0', detail: 'impulse' }, { value: '1', detail: 'repeat' }, { value: '2', detail: 'chain' }],
  id: [],
};

const COMMAND_BLOCKS = new Set(['command_block', 'repeating_command_block', 'chain_command_block']);
const short = (id: string) => id.replace(/^minecraft:/, '');

export type NbtKind = 'commandBlock' | 'container' | 'structureBlock' | 'other';

export const nbtKindOf = (block: string): NbtKind => {
  const id = short(block);
  return COMMAND_BLOCKS.has(id) ? 'commandBlock' : `minecraft:${id}` in CONTAINERS ? 'container' : id === 'structure_block' ? 'structureBlock' : 'other';
};

const SCHEMAS: Record<NbtKind, Record<string, Key>> = { commandBlock: COMMAND_BLOCK, container: CONTAINER, structureBlock: STRUCTURE_BLOCK, other: COMMON };

/** The value written after a key, with the caret where the user types. */
const valueOf = (type: Type): { text: string; caret: number } => {
  switch (type) {
    case 'string': return { text: '""', caret: 1 };
    case 'byte': return { text: '1b', caret: 2 };
    case 'short': return { text: '0s', caret: 2 };
    case 'int': return { text: '0', caret: 1 };
    case 'long': return { text: '0L', caret: 2 };
    case 'float': return { text: '0.0f', caret: 4 };
    case 'list': return { text: '[]', caret: 1 };
    case 'compound': return { text: '{}', caret: 1 };
  }
};

const keyCandidate = (name: string, key: Key): Candidate => {
  const v = valueOf(key.type);
  return { label: name, insert: `${name}:${v.text}`, caret: name.length + 1 + v.caret, kind: 'param', detail: `${key.type}: ${key.detail}` };
};

/** The opener offered where the nbt starts: `{}` with the caret between the braces. */
export const NBT_OPENER: Candidate = { label: '{', insert: '{}', caret: 1, kind: 'param', detail: 'block entity data (SNBT)' };

interface Frame {
  type: 'obj' | 'arr';
  schema: 'root' | 'items' | 'item' | null;
  key: string | null;
  used: Set<string>;
  state: 'key' | 'value' | 'elem' | 'comma';
}

export interface NbtResult {
  cut: number;
  extend: number;
  items: Candidate[];
}

/** `nbt` is the data from its `{` up to the cursor; `block` the block the data belongs to; `itemIds` the ids offered for `Name`. */
export function nbtCandidates(nbt: string, block: string | null, itemIds: readonly string[]): NbtResult | null {
  if (!block || !nbt.startsWith('{')) return null;
  const stack: Frame[] = [];
  let str: { start: number } | null = null;
  const top = () => stack[stack.length - 1];
  const done = () => {
    const t = top();
    if (t) t.state = 'comma';
  };
  let ident = '';
  for (let i = 0; i < nbt.length; i++) {
    const ch = nbt[i];
    if (str) {
      if (ch === '\\') i++;
      else if (ch === '"') {
        done();
        str = null;
      }
      continue;
    }
    const t = top();
    if (ch === '"') {
      str = { start: i };
      continue;
    }
    if (/[\w.+-]/.test(ch)) {
      ident += ch;
      continue;
    }
    if (/\s/.test(ch)) continue;
    if (ch === ':' && t?.type === 'obj') {
      t.key = ident;
      t.used.add(ident);
      t.state = 'value';
    } else if (ch === '{' || ch === '[') {
      let schema: Frame['schema'] = null;
      if (!t) schema = ch === '{' ? 'root' : null;
      else if (t.type === 'obj' && t.schema === 'root' && t.key === 'Items' && ch === '[') schema = 'items';
      else if (t.type === 'arr' && t.schema === 'items' && ch === '{') schema = 'item';
      stack.push({ type: ch === '{' ? 'obj' : 'arr', schema, key: null, used: new Set(), state: ch === '{' ? 'key' : 'elem' });
    } else if (ch === '}' || ch === ']') {
      stack.pop();
      done();
    } else if (ch === ',') {
      if (t) {
        t.state = t.type === 'obj' ? 'key' : 'elem';
        if (t.type === 'obj') t.key = null;
      }
    } else if (ch === ';') {
      /* typed arrays like [B;1,2]: nothing to suggest inside */
    } else done();
    ident = '';
  }
  const t = top();
  if (!t) return null;
  const schema = SCHEMAS[nbtKindOf(block)];
  const keysOf = (): Record<string, Key> | null => (t.schema === 'root' ? schema : t.schema === 'item' ? ITEM : null);

  if (str) {
    const partial = nbt.slice(str.start + 1);
    if (t.type === 'obj' && t.schema === 'item' && t.key === 'Name') {
      const want = partial.replace(/^minecraft:/, '');
      const seen = new Set<string>();
      const items = itemIds
        .map(short)
        .filter((id) => id.startsWith(want) && !seen.has(id) && seen.add(id))
        .slice(0, 50)
        .map((id): Candidate => ({ label: `minecraft:${id}`, insert: `minecraft:${id}`, kind: 'value', detail: 'item' }));
      return items.length ? { cut: partial.length, extend: 0, items } : null;
    }
    return null;
  }

  if (t.type === 'obj' && t.state === 'key') {
    const keys = keysOf();
    if (!keys) return null;
    const typed = ident;
    const items = Object.entries(keys)
      .filter(([k]) => !t.used.has(k) && k.toLowerCase().startsWith(typed.toLowerCase()))
      .map(([k, v]) => keyCandidate(k, v));
    return items.length ? { cut: typed.length, extend: 0, items } : null;
  }
  if (t.type === 'obj' && t.state === 'value') {
    const known = t.key ? VALUES[t.key] : undefined;
    if (known?.length && t.schema === 'root') return { cut: ident.length, extend: 0, items: known.filter((v) => v.value.startsWith(ident)).map((v): Candidate => ({ label: v.value, insert: v.value, kind: 'value', detail: v.detail })) };
    return null;
  }
  if (t.type === 'arr' && t.state === 'elem' && t.schema === 'items') {
    const template = '{Count:1b,Damage:0s,Name:"",Slot:0b,WasPickedUp:0b}';
    return { cut: 0, extend: 0, items: [{ label: '{item}', insert: template, caret: template.indexOf('Name:"') + 6, kind: 'param', detail: 'an item: Count, Damage, Name, Slot' }] };
  }
  return null;
}
