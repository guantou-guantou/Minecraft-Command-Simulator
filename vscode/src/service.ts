import { diagnose } from '../../src/diagnose.ts';
import { complete, sceneFrom, type Candidate } from '../../src/language/complete.ts';
import { explainAt, hintAt } from '../../src/language/hint.ts';
import { wrapScript } from '../../src/language/format.ts';
import { logicalLines } from '../../src/language/lines.ts';
import { parse } from '../../src/language/parser.ts';
import { runTests, type TestResult } from '../../src/engine/testrun.ts';

/** Everything here works on plain text and character offsets; server.ts turns them into protocol positions. */
export interface Span {
  from: number;
  to: number;
}

export interface Problem extends Span {
  message: string;
}

const lineStarts = (text: string): number[] => {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') out.push(i + 1);
  return out;
};

/** The span of a physical line without its indentation and line ending. */
function lineSpan(text: string, starts: number[], index: number): Span {
  const raw = text.slice(starts[index], starts[index + 1] ?? text.length).replace(/\r?\n$/, '');
  const lead = raw.length - raw.trimStart().length;
  return { from: starts[index] + lead, to: starts[index] + raw.trimEnd().length };
}

export function problems(text: string): Problem[] {
  const starts = lineStarts(text);
  const logical = new Map(logicalLines(text).map((g) => [g.line, g]));
  return diagnose(text).all.map((d) => {
    if (d.span && d.span.to > d.span.from) return { message: d.message, ...d.span };
    const g = logical.get(d.line);
    if (!g) return { message: d.message, from: 0, to: 0 };
    const first = lineSpan(text, starts, g.physical);
    const last = lineSpan(text, starts, g.physical + g.count - 1);
    return { message: d.message, from: first.from, to: Math.max(first.from, last.to) };
  });
}

export interface Item {
  label: string;
  insert: string;
  kind: Candidate['kind'];
  detail?: string;
}

export interface Completions extends Span {
  items: Item[];
}

export function completions(text: string, offset: number, structures: string[] = []): Completions {
  const c = complete(text, offset, sceneFrom(text, parse(text), structures));
  return { from: c.from, to: c.to, items: c.items };
}

export interface Hover extends Span {
  lines: string[];
}

export function hover(text: string, offset: number): Hover | null {
  const starts = lineStarts(text);
  let line = starts.length - 1;
  while (starts[line] > offset) line--;
  const lineText = text.slice(starts[line], starts[line + 1] ?? text.length).replace(/\r?\n$/, '');
  const info = explainAt(lineText, offset - starts[line], text);
  return info ? { from: starts[line] + info.from, to: starts[line] + info.to, lines: info.lines } : null;
}

export interface Signature {
  label: string;
  /** [start, end] of each parameter inside the label. */
  parameters: [number, number][];
  active: number;
}

export function signatures(text: string, offset: number): Signature[] {
  const h = hintAt(text, offset);
  if (!h) return [];
  if (h.kind === 'decl') {
    const { name, keys, current } = h.hint;
    const head = `${name}(`;
    let label = head;
    const parameters: [number, number][] = [];
    keys.forEach((k, i) => {
      if (i) label += ', ';
      parameters.push([label.length, label.length + k.length]);
      label += k;
    });
    return [{ label: `${label})`, parameters, active: current ? Math.max(0, keys.indexOf(current)) : -1 }];
  }
  return h.hint.sigs.map(({ sig, active }) => {
    let label = '/';
    const parameters: [number, number][] = [];
    sig.forEach((p, i) => {
      if (i) label += ' ';
      const t = p.optional ? `[${p.text}]` : p.text;
      parameters.push([label.length, label.length + t.length]);
      label += t;
    });
    return { label, parameters, active: Math.min(active, sig.length - 1) };
  });
}

export interface TestItem {
  name: string;
  /** 0-based physical line of the `test name:` header. */
  line: number;
}

export function tests(text: string): TestItem[] {
  return parse(text).tests.map((t) => ({ name: t.name, line: t.line - 1 }));
}

export function runAll(text: string, only?: string[]): TestResult[] {
  return runTests(parse(text), undefined, only ? new Set(only) : undefined);
}

export function format(text: string): string {
  return wrapScript(text);
}
