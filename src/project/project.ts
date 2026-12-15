import { parse } from '../language/parser.ts';
import { logicalLines, stripComment } from '../language/lines.ts';
import { mapLogical, spanOf } from '../language/spans.ts';
import type { Diagnostic } from '../language/types.ts';
import { diagnose } from '../diagnose.ts';

import type { BdxEntityOptions } from '../bdx/scene.ts';
import { parseDimension } from '../language/dimension.ts';

export const TARGETS = ['commands','manifest','functions','bdx','mcstructure'] as const;
export type Target = typeof TARGETS[number];
export const DEFAULT_TARGETS: Target[] = ['commands', 'manifest', 'functions'];
export interface Config {
  build?: { outDir?: string; targets?: Target[]; requireTests?: boolean; dimension?: string; bdx?: BdxEntityOptions };
  version: 1;
  name?: string;
  entry: string;
  tests?: string[];
}

export function resolvePath(from: string, spec: string): string {
  if (!spec || /[\\:\0"\r\n]/.test(spec) || spec.startsWith('/') || !/\.mcsim$/i.test(spec))
    throw Error(`Expected a relative .mcsim path with / separators: ${spec}`);
  const parts = from.split('/').slice(0, -1);
  for (const part of spec.split('/')) {
    if (!part || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (!parts.pop()) throw Error(`Path leaves project root: ${spec}`);
  }
  return parts.join('/');
}

export function relativePath(from: string, to: string) {
  const a = from.split('/').slice(0, -1), b = to.split('/');
  while (a.length && a[0] === b[0]) { a.shift(); b.shift(); }
  return '../'.repeat(a.length) + b.join('/');
}

export function configOf(text: string): Config {
  const c = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (c?.version !== 1 || typeof c.entry !== 'string' || (c.name !== undefined && typeof c.name !== 'string')
    || (c.tests !== undefined && (!Array.isArray(c.tests) || c.tests.some((x: unknown) => typeof x !== 'string'))))
    throw Error('mcsim.json requires version 1, entry and optional tests (array of paths)');
  const b = c.build;
  if (b !== undefined) {
    if (!b || typeof b !== 'object' || Array.isArray(b) ||
        Object.keys(b).some(k => !['targets','outDir','requireTests','dimension','bdx'].includes(k)))
      throw Error('Invalid mcsim.json build settings');
    if (b.bdx !== undefined && (!b.bdx || typeof b.bdx !== 'object' || Array.isArray(b.bdx) ||
        Object.entries(b.bdx).some(([key,value]) => !['entityCommands','selfDestruct'].includes(key) || typeof value !== 'boolean')))
      throw Error('Invalid build.bdx settings');
    if (b.outDir !== undefined && (typeof b.outDir !== 'string' ||
        b.outDir.split('/').some((s: string) => !s || /[\\:*?"<>|\x00-\x1f]|[. ]$/.test(s) || /^(\.git|node_modules|\.svn|mcsim\.json|.*\.mcsim)$/i.test(s))))
      throw Error('Invalid build.outDir');
    if (b.targets !== undefined && (!Array.isArray(b.targets) || !b.targets.length ||
        b.targets.some((t: Target) => !TARGETS.includes(t)) || new Set(b.targets).size !== b.targets.length))
      throw Error('Invalid build.targets');
    if (b.requireTests !== undefined && typeof b.requireTests !== 'boolean') throw Error('Invalid build.requireTests');
    if (b.dimension !== undefined && !parseDimension(b.dimension)) throw Error('Invalid build.dimension');
  }
  return { ...c, entry: resolvePath('', c.entry), tests: c.tests?.map((p: string) => resolvePath('', p)) };
}

export interface Source {
  file: string;
  physical: number;
  logical: number;
  from: number;
  to: number;
  count: number;
  start: number;
}

export const INCLUDE = /^include\s+"([^"]+)"\s*$/;
export const hasInclude = (text: string) => /^[ \t]*include(?:\s|$)/m.test(text);

function lineStarts(text: string) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

/** The reader receives only normalised root-relative paths. A snapshot reads each source once.
 * Each virtual line holds one logical command, including inside functions and tests. */
export function resolveProject(config: Config, read: (relative: string) => string) {
  const sources = new Map<string, string>();
  const layouts = new Map<string, number[]>();
  const locations = new Map<number, Source>();
  const reverse = new Map<string, Map<number, number>>();
  const deps = new Map<string, Set<string>>();
  const definitions = new Map<string, number>();
  const lines: string[] = [], stack: string[] = [];
  const boundaries = new Set<number>();
  const errors: Diagnostic[] = [];
  const duplicates = new Set<number>();
  const report = (line: number, message: string) => errors.push({ line, message });
  let offset = 0;
  function emit(code: string, src: Omit<Source,'start'>) {
    const line = lines.push(code);
    locations.set(line, { ...src, start: offset });
    offset += code.length + 1;
    return line;
  }
  function boundary(src: Source) {
    // Nonblank, unindented separators close test/function blocks before parsing.
    const n = emit('!', src);
    boundaries.add(n);
    return n;
  }
  function label(n: number) {
    const s = locations.get(n);
    return s ? `${s.file}:${s.physical}` : `line ${n}`;
  }
  function visit(file: string, at: number, testsOnly: boolean) {
    if (stack.includes(file)) return report(at, 'Circular include: ' + [...stack, file].join(' → '));
    if (sources.has(file)) {
      if (testsOnly) report(at, 'Test file already loaded: ' + file);
      return;
    }
    let raw: string;
    try { raw = read(file).replace(/^\uFEFF/, ''); }
    catch (e) { report(at, `Cannot load ${file}: ${(e as Error).message}`); return; }
    const starts = lineStarts(raw);
    sources.set(file, raw);
    layouts.set(file, starts);
    const back = new Map<number, number>(), children = new Set<string>();
    reverse.set(file, back);
    deps.set(file, children);
    stack.push(file);
    let inTest = false, block = false;
    const physical = raw.split('\n');
    for (const g of logicalLines(raw)) {
      const code = g.text, trimmed = code.trim();
      const end = g.physical + g.count - 1;
      const src = { file, physical: g.physical + 1, logical: g.line, count: g.count,
        from: starts[g.physical], to: starts[end] + physical[end].replace(/\r$/, '').length, start: offset };
      const n = lines.length + 1;
      for (let i = 0; i < g.count; i++) back.set(src.physical + i, n);
      if (stripComment(physical[end]).trimEnd().endsWith('\\') ||
          (end === physical.length - 1 && !physical[end] && g.count > 1))
        report(n, 'Unfinished continuation at end of file');
      if (g.count > 1 && physical.slice(g.physical + 1, end + 1).some((x) => /^include\s/.test(x)))
        report(n, 'An include cannot continue a previous line');
      const indented = /^\s/.test(code);
      if (trimmed && !indented) inTest = /^test\s+[\w.-]+\s*:$/.test(code);
      if (testsOnly && trimmed && !inTest) {
        emit('', src);
        report(n, 'Test files may only contain test blocks');
        continue;
      }
      if (/^include(?:\s|$)/.test(trimmed)) {
        boundary(src);
        block = false;
        const m = INCLUDE.exec(code);
        if (!m || g.count !== 1) { report(n, 'Use include "file.mcsim" on its own top-level line'); continue; }
        let child: string;
        try { child = resolvePath(file, m[1]); } catch (e) { report(n, (e as Error).message); continue; }
        children.add(child);
        visit(child, n, false);
        boundary(src);
        continue;
      }
      if (trimmed && indented && !block) report(n, 'Indented statement without a local block header');
      if (trimmed && !indented) block = /^(chain|function|test)\s.+:\s*$/.test(code);
      emit(code, src);
      const header = /^(chain|function|test)\s+([\w./-]+)/.exec(code);
      const variable = /^([A-Za-z_]\w*)\s*=/.exec(code);
      const key = header ? header[1] + ':' + header[2] : variable ? 'variable:' + variable[1] : '';
      if (key) {
        const first = definitions.get(key);
        if (!first) definitions.set(key, n);
        else if (header || locations.get(first)?.file !== file) {
          duplicates.add(n);
          report(first, `Duplicate ${key} at ${label(n)}`);
          report(n, `Duplicate ${key}, first declared at ${label(first)}`);
        }
      }
    }
    stack.pop();
  }
  const root = { file: 'mcsim.json', physical: 1, logical: 1, count: 1, from: 0, to: 0, start: 0 };
  visit(resolvePath('', config.entry), boundary(root), false);
  for (const file of config.tests ?? []) visit(resolvePath('', file), boundary(root), true);
  const text = lines.join('\n');
  const program = parse(text, boundaries);
  // The project error also identifies the first declaration. Keep other errors on the same line.
  program.diagnostics = program.diagnostics.filter((d) =>
    !duplicates.has(d.line) || !/^(Duplicate (chain|function|test) "|".+" is already (defined|an entity handle))/.test(d.message));
  program.diagnostics.push(...errors);
  const nodes = new Map<number, { chain: string; index: number }[]>();
  for (const c of program.chains) c.nodes.forEach((node, index) => {
    if (!nodes.has(node.line)) nodes.set(node.line, []);
    nodes.get(node.line)!.push({ chain: c.name, index });
  });
  function locate(line: number, span?: Diagnostic['span']) {
    const s = locations.get(line);
    if (!s) return undefined;
    let { from, to, physical } = s;
    const starts = layouts.get(s.file);
    if (span && starts && !boundaries.has(line)) {
      const mapped = mapLogical(sources.get(s.file)!, { text: '', line: s.logical, physical: physical - 1, count: s.count });
      ({ from, to } = spanOf(mapped, span.from - s.start, span.to - s.start));
      while (physical < starts.length && starts[physical] <= from) physical++;
    }
    return { ...s, from, to, physical, column: from - (starts?.[physical - 1] ?? 0) + 1 };
  }
  const diagnostics = diagnose(text, program).all.map((d) => ({ ...d, source: locate(d.line, d.span)! }));
  // Include exact contents in the version, so edits to comments/continuations also invalidate locations.
  const version = JSON.stringify([config.entry, config.tests, ...sources]);
  return { text, program, diagnostics, locations, reverse, locate, label, sources, deps, definitions, version, nodes };
}

export type Project = ReturnType<typeof resolveProject>;

export function definitionAt(project: Project, file: string, text: string, offset: number) {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const line = text.slice(start).split('\n', 1)[0];
  const inc = INCLUDE.exec(stripComment(line).trimEnd());
  if (inc) {
    try { return { file: resolvePath(file, inc[1]), physical: 1, from: 0, to: 0 }; } catch { return; }
  }
  const left = text.slice(start, offset);
  const word = (left.match(/[\w./-]*$/)?.[0] ?? '') + (text.slice(offset).match(/^[\w./-]*/)?.[0] ?? '');
  const prefix = left.slice(0, left.length - (left.match(/[\w./-]*$/)?.[0].length ?? 0));
  const kind = /function\s+$/.test(prefix) ? 'function' : /(?:chain|run|activate|deactivate)\s+$/.test(prefix) ? 'chain' : 'variable';
  const n = project.definitions.get(kind + ':' + word);
  return n ? project.locate(n) : undefined;
}

export function includeCompletion(file: string, paths: string[], text: string, pos: number) {
  const m = /^include\s+"([^"]*)$/.exec(text.slice(text.lastIndexOf('\n', pos - 1) + 1, pos));
  if (!m) return;
  const options = paths.filter((p) => p !== file).map((p) => relativePath(file, p)).filter((p) => p.startsWith(m[1]));
  const suffix = text.slice(pos).match(/^[^"\r\n]*"/)?.[0] ?? '';
  return { from: pos - m[1].length, to: pos + suffix.length, options };
}
