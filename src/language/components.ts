import type { Candidate } from './complete.ts';

/**
 * Completion inside the item components of /give, /replaceitem and `item(components=...)`: the four components a command can set
 * (`minecraft:can_place_on`, `minecraft:can_destroy`, `minecraft:item_lock`, `minecraft:keep_on_death`) and what is inside them.
 * The shapes follow the Bedrock documentation; they were not checked against the NetEase version one by one.
 */
const CARET = '\u2038';

const snip = (template: string): { insert: string; caret: number } => {
  const caret = template.indexOf(CARET);
  return { insert: template.replace(CARET, ''), caret: caret < 0 ? template.length : caret };
};
const cand = (label: string, template: string, kind: Candidate['kind'], detail?: string): Candidate => ({ label, kind, ...snip(template), ...(detail ? { detail } : {}) });

const ROOT: Record<string, { detail: string; template: string }> = {
  'minecraft:can_place_on': { detail: 'blocks the item can be placed on (adventure mode)', template: `{"blocks":["${CARET}"]}` },
  'minecraft:can_destroy': { detail: 'blocks the item can break (adventure mode)', template: `{"blocks":["${CARET}"]}` },
  'minecraft:item_lock': { detail: 'keep the item in its slot or the inventory', template: `{"mode":"${CARET}"}` },
  'minecraft:keep_on_death': { detail: 'the item stays when the player dies', template: '{}' },
};
const INNER: Record<string, Record<string, { detail: string; template: string }>> = {
  'minecraft:can_place_on': { blocks: { detail: 'list of block ids', template: `["${CARET}"]` } },
  'minecraft:can_destroy': { blocks: { detail: 'list of block ids', template: `["${CARET}"]` } },
  'minecraft:item_lock': { mode: { detail: 'lock_in_slot or lock_in_inventory', template: `"${CARET}"` } },
  'minecraft:keep_on_death': {},
};
const LOCK_MODES = [
  { value: 'lock_in_slot', detail: 'the item cannot leave its slot' },
  { value: 'lock_in_inventory', detail: 'the item cannot leave the inventory' },
];

/** The opener offered where the components argument starts: `{}` with the caret between the braces. */
export const COMPONENTS_OPENER: Candidate = { label: '{', insert: '{}', caret: 1, kind: 'param', detail: 'item components' };

interface Frame {
  type: 'obj' | 'arr';
  key: string | null;
  used: Set<string>;
  state: 'key' | 'colon' | 'value' | 'elem' | 'comma';
}

export interface ComponentsResult {
  cut: number;
  extend: number;
  items: Candidate[];
}

/**
 * `json` is the components from its `{` up to the cursor, `after` the rest of the line. Returns null where nothing is known.
 * `blocks` are the block ids to suggest inside `blocks` lists (without the minecraft: prefix).
 */
export function componentCandidates(json: string, after: string, blocks: readonly string[]): ComponentsResult | null {
  const stack: Frame[] = [];
  let str: { start: number; role: 'key' | 'value' } | null = null;
  const top = () => stack[stack.length - 1];
  const done = () => {
    const t = top();
    if (t) t.state = 'comma';
  };
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (str) {
      if (ch === '\\') i++;
      else if (ch === '"') {
        const t = top();
        if (t && str.role === 'key') {
          t.key = json.slice(str.start + 1, i);
          t.used.add(t.key);
          t.state = 'colon';
        } else done();
        str = null;
      }
      continue;
    }
    if (/\s/.test(ch)) continue;
    const t = top();
    if (ch === '"') str = { start: i, role: t?.type === 'obj' && t.state === 'key' ? 'key' : 'value' };
    else if (ch === '{' || ch === '[') stack.push({ type: ch === '{' ? 'obj' : 'arr', key: null, used: new Set(), state: ch === '{' ? 'key' : 'elem' });
    else if (ch === '}' || ch === ']') {
      stack.pop();
      done();
    } else if (ch === ':') {
      if (t) t.state = 'value';
    } else if (ch === ',') {
      if (t) {
        t.state = t.type === 'obj' ? 'key' : 'elem';
        if (t.type === 'obj') t.key = null;
      }
    } else done();
  }
  const t = top();
  if (!t) return null;
  const depth = stack.length;
  const root = stack[0]?.key ?? '';
  const closeQuote = after.startsWith('"') ? 1 : 0;
  const colonFollows = /^"?\s*:/.test(after);
  const stripNs = (s: string) => s.replace(/^minecraft:/, '');

  /** The keys an object at this depth can have: the components at the top, the settings of one component inside it. */
  const keys = (): Record<string, { detail: string; template: string }> | null => (depth === 1 && t.type === 'obj' ? ROOT : depth === 2 && t.type === 'obj' ? INNER[root] ?? null : null);

  if (str) {
    const partial = json.slice(str.start + 1);
    if (str.role === 'key') {
      const all = keys();
      if (!all) return null;
      const typed = partial.toLowerCase();
      const items = Object.entries(all)
        .filter(([k]) => !t.used.has(k) || k === partial)
        .filter(([k]) => k.startsWith(typed) || stripNs(k).startsWith(stripNs(typed)))
        .map(([k, v]) => cand(k, `${k}"${colonFollows ? '' : `:${v.template}`}`, 'param', v.detail));
      return items.length ? { cut: partial.length, extend: closeQuote, items } : null;
    }
    if (depth === 2 && t.type === 'obj' && root === 'minecraft:item_lock' && t.key === 'mode') {
      const items = LOCK_MODES.filter((m) => m.value.startsWith(partial)).map((m): Candidate => ({ label: m.value, insert: m.value, kind: 'value', detail: m.detail }));
      return items.length ? { cut: partial.length, extend: 0, items } : null;
    }
    if (depth === 3 && t.type === 'arr' && (root === 'minecraft:can_place_on' || root === 'minecraft:can_destroy')) {
      const typed = stripNs(partial);
      const seen = new Set<string>();
      const items = blocks
        .map(stripNs)
        .filter((b) => b.startsWith(typed) && !seen.has(b) && seen.add(b))
        .slice(0, 50)
        .map((b): Candidate => ({ label: b, insert: partial.startsWith('minecraft:') ? `minecraft:${b}` : b, kind: 'value', detail: 'block' }));
      return items.length ? { cut: partial.length, extend: 0, items } : null;
    }
    return null;
  }

  if (t.type === 'obj' && t.state === 'key') {
    const all = keys();
    if (!all) return null;
    const items = Object.entries(all).filter(([k]) => !t.used.has(k)).map(([k, v]) => cand(k, `"${k}":${v.template}`, 'param', v.detail));
    return items.length ? { cut: 0, extend: 0, items } : null;
  }
  if (t.type === 'obj' && t.state === 'value') {
    const k = depth === 1 ? ROOT[t.key ?? ''] : depth === 2 ? INNER[root]?.[t.key ?? ''] : undefined;
    return k ? { cut: 0, extend: 0, items: [cand(k.template.replace(CARET, '').slice(0, 12) || '{}', k.template, 'param', k.detail)] } : null;
  }
  if (t.type === 'arr' && t.state === 'elem' && depth === 3 && (root === 'minecraft:can_place_on' || root === 'minecraft:can_destroy')) {
    return { cut: 0, extend: 0, items: [cand('""', `"${CARET}"`, 'param', 'a block id')] };
  }
  return null;
}
