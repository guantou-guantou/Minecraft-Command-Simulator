import { diagnose } from '../../src/diagnose.ts';
import { complete, sceneFrom, type Candidate } from '../../src/language/complete.ts';
import { explainAt, hintAt } from '../../src/language/hint.ts';
import { mapLogical, spanOf } from '../../src/language/spans.ts';
import { analyzeDoc, lineSpans } from '../../src/ui/highlight.ts';
import { toggleComment } from '../../src/ui/editing.ts';
import type { Program } from '../../src/language/types.ts';
import { wrapScript } from '../../src/language/format.ts';
import { logicalLines } from '../../src/language/lines.ts';
import { parse } from '../../src/language/parser.ts';
import { runTests, type TestResult } from '../../src/engine/testrun.ts';
import { Simulation } from '../../src/engine/simulation.ts';
import { snapshot } from '../../src/engine/snapshot.ts';
import { formatEvent } from '../../src/eventlog.ts';
import { exportAllCommands, exportAllManifest, exportFunctionFiles, functionWarning } from '../../src/export.ts';

/** Everything here works on plain text and character offsets; server.ts turns them into protocol positions. */
export interface Span {
  from: number;
  to: number;
}

export interface Problem extends Span {
  message: string;
}

let parsed: { text: string; program: Program } | null = null;

/** The parse of the last script asked about: completion, symbols and checks of one version of a document share it. */
export function programOf(text: string): Program {
  if (parsed?.text !== text) parsed = { text, program: parse(text) };
  return parsed.program;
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
  return diagnose(text, programOf(text)).all.map((d) => {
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
  /** Where the caret goes after the insertion, counted from the start of `insert`. */
  caret?: number;
}

export interface Completions extends Span {
  items: Item[];
}

export function completions(text: string, offset: number, structures: string[] = []): Completions {
  const c = complete(text, offset, sceneFrom(text, programOf(text), structures));
  return { from: c.from, to: c.to, items: c.items };
}

export interface Hover extends Span {
  lines: string[];
}

export function hover(text: string, offset: number): Hover | null {
  const starts = lineStarts(text);
  let line = starts.length - 1;
  while (starts[line] > offset) line--;
  const g = logicalLines(text).find((l) => l.physical <= line && line < l.physical + l.count);
  if (!g) return null;
  const m = mapLogical(text, g);
  let k = m.offsets.length - 1;
  while (k >= 0 && m.offsets[k] > offset) k--;
  if (k < 0 || offset - m.offsets[k] > 1) return null;
  const info = explainAt(m.text, k + (m.offsets[k] === offset ? 0 : 1), text);
  return info ? { ...spanOf(m, info.from, info.to), lines: info.lines } : null;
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

/** The 0-based physical line where logical line `n` (1-based, what the parser and the checks report) starts. */
export function physicalLine(text: string, n: number): number {
  const g = logicalLines(text).find((l) => l.line === n);
  return g ? g.physical : Math.max(0, n - 1);
}

export interface TestItem {
  name: string;
  /** 0-based physical line of the `test name:` header. */
  line: number;
}

export function tests(text: string): TestItem[] {
  return programOf(text).tests.map((t) => ({ name: t.name, line: physicalLine(text, t.line) }));
}

/** Test results with every line number turned into the 0-based line shown in the editor. */
export function runAll(text: string, only?: string[]): TestResult[] {
  const at = new Map(logicalLines(text).map((l) => [l.line, l.physical]));
  const phys = (n: number) => at.get(n) ?? Math.max(0, n - 1);
  return runTests(programOf(text), undefined, only ? new Set(only) : undefined).map((r) => ({
    ...r, line: phys(r.line), failures: r.failures.map((f) => ({ ...f, line: phys(f.line) })),
  }));
}

export function format(text: string): string {
  return wrapScript(text);
}

export interface Symbol {
  name: string;
  kind: 'chain' | 'function' | 'test';
  /** 0-based physical lines of the header and of the last line of the block. */
  line: number;
  end: number;
}

export function symbols(text: string): Symbol[] {
  const lines = text.split('\n');
  const endOf = (from: number) => {
    let end = from;
    for (let i = from + 1; i < lines.length; i++) {
      const l = lines[i].replace(/\r$/, '');
      if (l.trim() === '' || /^\s*#/.test(l)) continue;
      if (!/^\s/.test(l)) break;
      end = i;
    }
    return end;
  };
  const p = programOf(text);
  const raw: Omit<Symbol, 'end'>[] = [
    ...p.chains.filter((c) => c.line > 0).map((c) => ({ name: c.name, kind: 'chain' as const, line: physicalLine(text, c.line) })),
    ...p.functions.map((f) => ({ name: f.name, kind: 'function' as const, line: physicalLine(text, f.line) })),
    ...p.tests.map((t) => ({ name: t.name, kind: 'test' as const, line: physicalLine(text, t.line) })),
  ];
  return raw.sort((a, b) => a.line - b.line).map((s) => ({ ...s, end: endOf(s.line) }));
}

/** Where the function or chain named at `offset` is declared (`/function name`, `run|activate|deactivate name` in a test). */
export function definition(text: string, offset: number): Symbol | null {
  const starts = lineStarts(text);
  let line = starts.length - 1;
  while (starts[line] > offset) line--;
  const raw = text.slice(starts[line], starts[line + 1] ?? text.length).replace(/\r?\n$/, '');
  const col = offset - starts[line];
  const m = /^(\s*\/function\s+)([\w:.-]+)/.exec(raw) ?? /^(\s+(?:run|activate|deactivate)\s+)([\w:.-]+)/.exec(raw);
  if (!m || col < m[1].length || col > m[1].length + m[2].length) return null;
  const kind = m[1].includes('function') ? 'function' : 'chain';
  return symbols(text).find((s) => s.kind === kind && s.name === m[2]) ?? null;
}

export interface LineEdit {
  from: number;
  to: number;
  text: string;
  selStart: number;
  selEnd: number;
}

/** What Shift+Enter inserts at `offset`: ` \`, a new line, and the indentation (one more unit unless the line is already a continuation). */
export function continueLine(text: string, offset: number, unit = '    '): LineEdit {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const before = text.slice(lineStart, offset);
  const prevStart = text.lastIndexOf('\n', lineStart - 2) + 1;
  const prev = lineStart > 0 ? text.slice(prevStart, lineStart - 1) : '';
  const continued = /\\\s*$/.test(prev.replace(/\r$/, '').replace(/(^|\s)#.*$/, ''));
  const indent = /^[ \t]*/.exec(before)![0];
  const insert = `${before.endsWith(' ') ? '\\' : ' \\'}\n${indent}${continued ? '' : unit}`;
  return { from: offset, to: offset, text: insert, selStart: offset + insert.length, selEnd: offset + insert.length };
}

export { toggleComment };

export interface Token {
  line: number;
  from: number;
  to: number;
  cls: string;
}

/** Highlight spans for every physical line, with columns inside the line. The same rules as the simulator's editor. */
export function highlightTokens(text: string): Token[] {
  const info = analyzeDoc(text);
  const out: Token[] = [];
  text.split('\n').forEach((raw, line) => {
    const l = raw.replace(/\r$/, '');
    let end = 0;
    for (const s of lineSpans(l, info[line])) {
      if (s.from < end) continue;
      out.push({ line, from: s.from, to: s.to, cls: s.cls });
      end = s.to;
    }
  });
  return out;
}

export const chainNames = (text: string): string[] => programOf(text).chains.map((c) => c.name);

/** The command on the logical line at `offset` (a line that starts with a slash), and its 0-based physical line. */
export function commandAt(text: string, offset: number): { command: string; line: number } | null {
  const starts = lineStarts(text);
  let line = starts.length - 1;
  while (starts[line] > offset) line--;
  const g = logicalLines(text).find((l) => l.physical <= line && line < l.physical + l.count);
  const command = g && mapLogical(text, g).text.trim();
  return g && command?.startsWith('/') ? { command, line: g.physical } : null;
}

export interface RunOptions {
  /** The file the script lives in (log lines say only `line N`; the client knows which file the log is about). */
  file: string;
  chains?: string[];
  all?: boolean;
  /** Run no chain at all (only `commands`). */
  noChains?: boolean;
  /** 0: run each chain once; N: activate the chains and advance N ticks. */
  ticks?: number;
  /** Commands to run (as the console) after the chains. */
  commands?: string[];
  state?: boolean;
}

export interface RunReport {
  ok: boolean;
  errors: number;
  lines: string[];
}

export function runScript(text: string, o: RunOptions): RunReport {
  const program = programOf(text);
  const physical = new Map(logicalLines(text).map((l) => [l.line, l.physical]));
  const where = (n: number) => `line ${(physical.get(n) ?? Math.max(0, n - 1)) + 1}`;
  if (program.diagnostics.length) return { ok: false, errors: program.diagnostics.length, lines: program.diagnostics.map((d) => `${where(d.line)}: ${d.message}`) };
  const names = o.noChains ? [] : o.all ? program.chains.map((c) => c.name) : o.chains?.length ? o.chains : program.chains.slice(0, 1).map((c) => c.name);
  const unknown = names.filter((n) => !program.chains.some((c) => c.name === n));
  if (unknown.length) return { ok: false, errors: 1, lines: [`No such chain: ${unknown.join(', ')}`] };
  if (!names.length && !o.commands?.length) return { ok: false, errors: 1, lines: ['The script has no chain to run'] };
  const sim = new Simulation(program);
  const ticks = o.ticks ?? 0;
  if (ticks > 0) {
    for (const n of names) sim.activate(n);
    sim.advance(ticks);
  } else for (const n of names) sim.runChain(n);
  for (const c of o.commands ?? []) sim.runCommand(c, null, [0, 0, 0]);
  const errors = sim.events.filter((e) => e.type === 'chat' && e.kind === 'error').length;
  const lines = sim.events.map((e) => formatEvent(e, where));
  if (o.state) lines.push(JSON.stringify(snapshot(sim), null, 2));
  return { ok: errors === 0, errors, lines };
}

export interface ExportOptions {
  format: 'commands' | 'manifest' | 'functions';
  chains?: string[];
  all?: boolean;
}

export interface ExportResult {
  ok: boolean;
  /** `commands` and `manifest`: the whole text. */
  text?: string;
  /** `functions`: one file per function, with its path inside the chosen folder. */
  files?: { path: string; content: string }[];
  warning?: string;
  error?: string;
}

/** The same exports as `mcsim export`, so the files are identical. */
export function exportScript(text: string, o: ExportOptions): ExportResult {
  const program = programOf(text);
  if (program.diagnostics.length) return { ok: false, error: `The script has ${program.diagnostics.length} error(s); fix them first (see Problems).` };
  if (o.format === 'functions') {
    if (!program.functions.length) return { ok: false, error: 'The script defines no functions.' };
    return { ok: true, files: exportFunctionFiles(program) };
  }
  const names = o.all || !o.chains?.length ? program.chains.map((c) => c.name) : o.chains;
  const chains = names.map((n) => program.chains.find((c) => c.name === n));
  if (!chains.length || chains.some((c) => !c)) return { ok: false, error: `No such chain: ${names.filter((n) => !program.chains.some((c) => c.name === n)).join(', ') || '(none)'}` };
  const picked = chains.filter((c): c is NonNullable<typeof c> => !!c);
  const warn = functionWarning(program, picked.flatMap((c) => c.nodes.map((n) => n.command)));
  const warning = warn.defined.length ? `The script defines ${warn.defined.length} function(s) (${warn.defined.join(', ')}); the exported commands do not contain them. Export them with "Export Functions".` : undefined;
  return { ok: true, text: o.format === 'commands' ? exportAllCommands(picked) : exportAllManifest(picked), warning };
}

export interface ChainPick {
  /** Every chain of the script (the saved list was empty or none of it exists any more). */
  all: boolean;
  /** The chains to start when `all` is false. */
  chains: string[];
  /** Saved names the script no longer has. */
  dropped: string[];
}

/** The saved chain choice of a document against the chains the script has now: names that vanished are dropped, nothing left means all. */
export function normalizePick(saved: string[] | undefined, names: string[]): ChainPick {
  const kept = (saved ?? []).filter((n) => names.includes(n));
  const dropped = (saved ?? []).filter((n) => !names.includes(n));
  return !kept.length || kept.length === names.length ? { all: true, chains: [], dropped } : { all: false, chains: kept, dropped };
}
