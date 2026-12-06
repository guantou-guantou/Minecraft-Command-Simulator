import type { Candidate, Scene } from './complete.ts';

/**
 * Completion inside the JSON of /tellraw and /titleraw: the keys of a rawtext (`rawtext`, `text`, `translate`, `with`, `score`,
 * `selector`, `name`, `objective`) and the values that have a known set (selectors, objectives). The shapes are the ones of the
 * Bedrock rawtext message; they were not checked against the NetEase version one by one.
 */

/** Marks where the caret goes in a template. */
const CARET = '\u2038';

type Schema = 'root' | 'components' | 'component' | 'with' | 'withList' | 'score';
type ValueKind = 'text' | 'selector' | 'objective' | 'scoreName' | Schema;

/** What each key of an object holds. */
const KEYS: Record<'root' | 'component' | 'score', Record<string, { kind: ValueKind; detail: string; template: string }>> = {
  root: { rawtext: { kind: 'components', detail: 'list of text parts', template: `[{"text":"${CARET}"}]` } },
  component: {
    text: { kind: 'text', detail: 'plain text', template: `"${CARET}"` },
    translate: { kind: 'text', detail: 'language key', template: `"${CARET}"` },
    with: { kind: 'with', detail: 'parameters of translate', template: `["${CARET}"]` },
    score: { kind: 'score', detail: 'a score', template: `{"name":"${CARET}","objective":""}` },
    selector: { kind: 'selector', detail: 'names of the entities a selector matches', template: `"${CARET}"` },
  },
  score: {
    name: { kind: 'scoreName', detail: 'who (a name or a selector; * is the reader)', template: `"${CARET}"` },
    objective: { kind: 'objective', detail: 'objective', template: `"${CARET}"` },
  },
};

const ELEMENTS: Record<string, { label: string; detail: string; template: string }[]> = {
  components: [
    { label: '{"text":""}', detail: 'plain text', template: `{"text":"${CARET}"}` },
    { label: '{"translate":""}', detail: 'language key', template: `{"translate":"${CARET}"}` },
    { label: '{"score":{...}}', detail: 'a score', template: `{"score":{"name":"${CARET}","objective":""}}` },
    { label: '{"selector":""}', detail: 'selector names', template: `{"selector":"${CARET}"}` },
  ],
  withList: [{ label: '""', detail: 'a parameter', template: `"${CARET}"` }],
};

const WITH_VALUES = [
  { label: '[""]', detail: 'list of parameters', template: `["${CARET}"]` },
  { label: '{"rawtext":[...]}', detail: 'parameters as a rawtext', template: `{"rawtext":[{"text":"${CARET}"}]}` },
];

/** The whole message as a first suggestion, for the argument that has nothing in it yet. */
export const RAWTEXT_TEMPLATE = snippet(`{"rawtext":[{"text":"${CARET}"}]}`);

function snippet(template: string): { insert: string; caret: number } {
  const caret = template.indexOf(CARET);
  return { insert: template.replace(CARET, ''), caret: caret < 0 ? template.length : caret };
}

const cand = (label: string, template: string, detail?: string): Candidate => {
  const s = snippet(template);
  return { label, insert: s.insert, caret: s.caret, kind: 'param', ...(detail ? { detail } : {}) };
};

interface Frame {
  type: 'obj' | 'arr';
  schema: Schema;
  used: Set<string>;
  key: string | null;
  /** obj: key (a key is next), colon, value; arr: elem (an element is next); comma: a value is done. */
  state: 'key' | 'colon' | 'value' | 'elem' | 'comma';
}

function childSchema(parent: Frame | undefined, opener: '{' | '['): Schema | null {
  if (!parent) return opener === '{' ? 'root' : null;
  if (parent.type === 'arr') return parent.schema === 'components' && opener === '{' ? 'component' : parent.schema === 'with' && opener === '{' ? 'root' : null;
  const k = parent.schema === 'root' || parent.schema === 'component' || parent.schema === 'score' ? KEYS[parent.schema][parent.key ?? ''] : undefined;
  if (!k) return null;
  if (k.kind === 'components' && opener === '[') return 'components';
  if (k.kind === 'with') return opener === '[' ? 'withList' : 'root';
  if (k.kind === 'score' && opener === '{') return 'score';
  return null;
}

export interface RawtextResult {
  /** The text to replace starts this many characters before the cursor and ends `extend` characters after it. */
  cut: number;
  extend: number;
  items: Candidate[];
}

/**
 * `json` is the message from its opening brace up to the cursor, `after` the rest of the line after the cursor (it tells whether
 * the editor already closed a quote). Returns null when the cursor is not at a place the message has suggestions for.
 */
export function rawtextCandidates(json: string, after: string, scene: Pick<Scene, 'objectives' | 'names'>, selectorArgs: (partial: string) => { cut: number; items: Candidate[] } | null): RawtextResult | null {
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
        const text = json.slice(str.start + 1, i);
        if (t && str.role === 'key') {
          t.key = text;
          t.used.add(text);
          t.state = 'colon';
        } else done();
        str = null;
      }
      continue;
    }
    if (/\s/.test(ch)) continue;
    const t = top();
    if (ch === '"') str = { start: i, role: t?.type === 'obj' && t.state === 'key' ? 'key' : 'value' };
    else if (ch === '{' || ch === '[') {
      const schema = childSchema(t, ch);
      if (!schema && stack.length) return null;
      if (!schema && ch === '[') return null;
      stack.push({ type: ch === '{' ? 'obj' : 'arr', schema: schema ?? 'root', used: new Set(), key: null, state: ch === '{' ? 'key' : 'elem' });
    } else if (ch === '}' || ch === ']') {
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
  const next = after[0] === '"' ? 1 : 0;
  const colonFollows = /^"?\s*:/.test(after);
  const match = (items: Candidate[], partial: string) => items.filter((x) => x.label.toLowerCase().startsWith(partial.toLowerCase()));

  if (str) {
    const partial = json.slice(str.start + 1);
    if (str.role === 'key' && t.type === 'obj' && (t.schema === 'root' || t.schema === 'component' || t.schema === 'score')) {
      const keys = KEYS[t.schema];
      const used = new Set([...t.used].filter((k) => k !== partial));
      const items = Object.entries(keys)
        .filter(([k]) => !used.has(k) && k.startsWith(partial))
        .map(([k, v]) => cand(k, `${k}"${colonFollows ? '' : `:${v.template}`}`, v.detail));
      return items.length ? { cut: partial.length, extend: next, items } : null;
    }
    if (str.role === 'value' && t.type === 'obj' && (t.schema === 'component' || t.schema === 'score')) {
      const kind = KEYS[t.schema][t.key ?? '']?.kind;
      const plain = (v: string, detail: string): Candidate => ({ label: v, insert: v, kind: 'value', detail });
      if (kind === 'selector' || kind === 'scoreName') {
        if (partial.startsWith('@')) {
          const s = selectorArgs(partial);
          return s && s.items.length ? { cut: s.cut, extend: 0, items: s.items } : null;
        }
        const base = ['@a', '@e', '@p', '@r', '@s', '@n'].map((s) => plain(s, 'selector'));
        const extra = kind === 'scoreName' ? [plain('*', 'whoever reads the message'), ...scene.names.map((n) => plain(n, 'entity name'))] : [];
        const items = match([...base, ...extra], partial);
        return items.length ? { cut: partial.length, extend: 0, items } : null;
      }
      if (kind === 'objective') {
        const items = match(scene.objectives.map((o) => plain(o, 'objective in this script')), partial);
        return items.length ? { cut: partial.length, extend: 0, items } : null;
      }
    }
    return null;
  }

  if (t.type === 'obj' && t.state === 'key' && (t.schema === 'root' || t.schema === 'component' || t.schema === 'score')) {
    const items = Object.entries(KEYS[t.schema]).filter(([k]) => !t.used.has(k)).map(([k, v]) => cand(k, `"${k}":${v.template}`, v.detail));
    return items.length ? { cut: 0, extend: 0, items } : null;
  }
  if (t.type === 'obj' && t.state === 'value' && (t.schema === 'root' || t.schema === 'component' || t.schema === 'score')) {
    const k = KEYS[t.schema][t.key ?? ''];
    if (!k) return null;
    if (k.kind === 'with') return { cut: 0, extend: 0, items: WITH_VALUES.map((v) => cand(v.label, v.template, v.detail)) };
    if (k.kind === 'components' || k.kind === 'score') return { cut: 0, extend: 0, items: [cand(k.kind === 'score' ? '{"name":"","objective":""}' : '[{"text":""}]', k.template, k.detail)] };
    if (k.kind === 'objective') return scene.objectives.length ? { cut: 0, extend: 0, items: scene.objectives.map((o) => cand(`"${o}"`, `"${o}"`, 'objective in this script')) } : null;
    if (k.kind === 'selector' || k.kind === 'scoreName') return { cut: 0, extend: 0, items: ['@a', '@e', '@p', '@r', '@s', '@n'].map((s) => cand(`"${s}"`, `"${s}"`, 'selector')) };
    return null;
  }
  if (t.type === 'arr' && t.state === 'elem' && ELEMENTS[t.schema]) {
    return { cut: 0, extend: 0, items: ELEMENTS[t.schema].map((e) => cand(e.label, e.template, e.detail)) };
  }
  return null;
}
