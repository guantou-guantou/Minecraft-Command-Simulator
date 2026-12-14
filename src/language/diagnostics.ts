import type { Diagnostic } from './types.ts';

/**
 * Joins the problem lists of the parser, the declaration checks and the command checks into one list sorted by line.
 * The parser and the command check can report the same problem (a lone `/` is an empty command for both): a problem
 * without a span is dropped when another one with the same line and message has a span, and exact repeats are dropped.
 */
export function mergeDiagnostics<T extends Diagnostic>(...lists: T[][]): T[] {
  const all = lists.flat();
  const withSpan = new Set(all.filter((d) => d.span).map((d) => `${d.line}\u0000${d.message}`));
  const seen = new Set<string>();
  return all
    .filter((d) => {
      if (!d.span && withSpan.has(`${d.line}\u0000${d.message}`)) return false;
      const key = `${d.line}\u0000${d.message}\u0000${d.span?.from ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.line - b.line);
}
