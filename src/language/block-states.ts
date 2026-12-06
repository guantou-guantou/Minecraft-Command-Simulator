import type { Candidate } from './complete.ts';
import { BLOCK_STATE_SET, STATE_SETS, STATE_TYPES } from './block-states.generated.ts';

/**
 * Completion inside the `["name"=value, ...]` of a block. The names of the states of each block and whether a state is a boolean,
 * a number or a string come from the official Mojang package (block-states.generated.ts). The package has no list of values, so
 * the values below are written by hand for the states whose values are well known; none of them were checked in the game.
 */
const COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'silver', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

const VALUES: Record<string, { values: string[]; detail?: string[] }> = {
  facing_direction: { values: range(0, 5), detail: ['down', 'up', 'north', 'south', 'west', 'east'] },
  'minecraft:cardinal_direction': { values: ['north', 'south', 'east', 'west'] },
  'minecraft:vertical_half': { values: ['bottom', 'top'] },
  weirdo_direction: { values: range(0, 3) },
  direction: { values: range(0, 3) },
  redstone_signal: { values: range(0, 15) },
  liquid_depth: { values: range(0, 15) },
  growth: { values: range(0, 7) },
  color: { values: COLORS },
  pillar_axis: { values: ['x', 'y', 'z'] },
  torch_facing_direction: { values: ['unknown', 'west', 'east', 'north', 'south', 'top'] },
  wood_type: { values: ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak'] },
  sand_type: { values: ['normal', 'red'] },
  dirt_type: { values: ['normal', 'coarse'] },
};

const short = (id: string) => id.replace(/^minecraft:/, '');

/** The states a block has, in the order of the game's data; empty for a block without states or an unknown id. */
export function statesOf(block: string): string[] {
  const i = BLOCK_STATE_SET[short(block)];
  return i === undefined ? [] : STATE_SETS[i];
}

/** The values of a state: true and false for a boolean, the hand-written list when there is one, otherwise nothing to suggest. */
export function valuesOf(state: string): { value: string; detail?: string }[] {
  if (STATE_TYPES[state] === 'b') return ['true', 'false'].map((value) => ({ value }));
  const v = VALUES[state];
  return v ? v.values.map((value, i) => ({ value, ...(v.detail?.[i] ? { detail: v.detail[i] } : {}) })) : [];
}

export interface StatesResult {
  /** Replace this many characters before the cursor and this many after it. */
  cut: number;
  extend: number;
  items: Candidate[];
}

/** The opener offered after a block that has states: `[]` with the caret between the brackets. */
export const statesOpener = (block: string): Candidate | null =>
  statesOf(block).length ? { label: '[', insert: '[]', caret: 1, kind: 'param', detail: 'block states' } : null;

/**
 * `partial` is the states from its `[` up to the cursor, `after` the rest of the line. Offers the names of the states that are not
 * written yet (inserted as `"name"=`), and after `=` the values the state can have (strings in quotes).
 */
export function stateCandidates(block: string | null, partial: string, after = ''): StatesResult | null {
  if (!block || !partial.startsWith('[')) return null;
  const all = statesOf(block);
  if (!all.length) return null;
  const entries: string[] = [];
  let cur = '';
  let quoted = false;
  for (const ch of partial.slice(1)) {
    if (ch === '"') quoted = !quoted;
    if (ch === ']' && !quoted) return null;
    if (ch === ',' && !quoted) {
      entries.push(cur);
      cur = '';
    } else cur += ch;
  }
  const used = new Set(entries.map((e) => e.split('=')[0].trim().replace(/^"|"$/g, '')));
  const entry = cur.trimStart();
  const eq = entry.indexOf('=');
  const closeQuote = after.startsWith('"') ? 1 : 0;
  if (eq < 0) {
    const typed = entry.replace(/^"/, '');
    const items = all
      .filter((s) => !used.has(s) && s.startsWith(typed))
      .map((s): Candidate => ({ label: s, insert: `${entry.startsWith('"') ? '' : '"'}${s}"=`, kind: 'param', detail: STATE_TYPES[s] === 'b' ? 'true or false' : STATE_TYPES[s] === 'n' ? 'number' : 'text' }));
    return items.length ? { cut: entry.length - (entry.startsWith('"') ? 1 : 0), extend: entry.startsWith('"') ? closeQuote : 0, items } : null;
  }
  const name = entry.slice(0, eq).trim().replace(/^"|"$/g, '');
  if (!all.includes(name)) return null;
  const value = entry.slice(eq + 1).trimStart();
  const asText = STATE_TYPES[name] === 's';
  const typed = value.replace(/^"/, '');
  const items = valuesOf(name)
    .filter((v) => v.value.startsWith(typed))
    .map((v): Candidate => ({ label: v.value, insert: asText && !value.startsWith('"') ? `"${v.value}"` : asText ? `${v.value}"` : v.value, kind: 'value', ...(v.detail ? { detail: v.detail } : {}) }));
  return items.length ? { cut: value.startsWith('"') ? value.length - 1 : value.length, extend: value.startsWith('"') ? closeQuote : 0, items } : null;
}
