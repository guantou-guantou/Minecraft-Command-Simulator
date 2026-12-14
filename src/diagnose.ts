import { parse } from './language/parser.ts';
import { lintCommands } from './language/cmdlint.ts';
import type { Diagnostic } from './language/types.ts';
import { lintProgram } from './engine/lint.ts';
import { mergeDiagnostics } from './language/diagnostics.ts';

export type FullDiagnostic = Diagnostic & { column?: number };

/** Every problem the editor would underline: parse errors, declaration checks and command syntax. */
export function diagnose(text: string, program: ReturnType<typeof parse> = parse(text)): { program: ReturnType<typeof parse>; all: FullDiagnostic[] } {
  const all = mergeDiagnostics(program.diagnostics, lintProgram(program), lintCommands(text))
    .map((d) => ({ ...d, ...(d.span ? { column: d.span.from - (text.lastIndexOf('\n', d.span.from - 1) + 1) + 1 } : {}) }));
  return { program, all };
}
