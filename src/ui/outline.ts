import { logicalLines } from '../language/lines.ts';
import type { Program } from '../language/types.ts';
import { INCLUDE, type Project } from '../project/project.ts';

export const sections = ['chains', 'functions', 'variables', 'entities', 'tests', 'includes'] as const;
export type Section = typeof sections[number];
export interface SymbolItem {
  kind: Section;
  name: string;
  line: number;
  physical: number;
}

/** Parsed names keep their original virtual line for navigation. A file's implicit
 * main starts at its first top-level command, even if other files also contribute. */
export function outlineSymbols(program: Program, text: string, project?: Project) {
  const files = new Map<string, SymbolItem[]>();
  const lines = project ? undefined : logicalLines(text);
  function add(kind: Section, name: string, line: number) {
    const loc = project?.locations.get(line);
    const file = loc?.file ?? '';
    const physical = loc?.physical ?? ((lines?.[line - 1]?.physical ?? 0) + 1);
    if (!files.has(file)) files.set(file, []);
    files.get(file)!.push({ kind, name, line, physical });
  }
  for (const c of program.chains) {
    if (c.line) add('chains', c.name, c.line);
    else {
      const seen = new Set<string>();
      for (const n of c.nodes) {
        const file = project?.locations.get(n.line)?.file ?? '';
        if (!seen.has(file)) add('chains', c.name, n.line);
        seen.add(file);
      }
    }
  }
  for (const f of program.functions) add('functions', f.name, f.line);
  for (const e of program.entities) add('entities', e.handle ?? e.name ?? e.type, e.line);
  for (const t of program.tests) add('tests', t.name, t.line);
  // Position/rotation assignments and includes are consumed during parsing.
  function declarations(source: ReturnType<typeof logicalLines>, reverse?: Map<number, number>) {
    for (const l of source) {
      const line = reverse ? reverse.get(l.physical + 1) : l.line;
      if (!line) continue;
      const variable = /^([A-Za-z_]\w*)\s*=\s*(?:rot\s*)?\(/.exec(l.text);
      if (variable) add('variables', variable[1], line);
      const inc = INCLUDE.exec(l.text);
      if (inc) add('includes', inc[1], line);
    }
  }
  if (project) {
    for (const [name, source] of project.sources) declarations(logicalLines(source), project.reverse.get(name));
  } else if (lines) declarations(lines);
  return files;
}
