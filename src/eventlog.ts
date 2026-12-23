import type { SimEvent } from './engine/types.ts';

/**
 * One line of the run log for an event. `where` turns a script line number into the text that names it
 * ("line 3" by default; the VS Code extension passes `path:line` so the Output panel makes it a link).
 * With a custom `where` (the editors), error messages also say which line they came from and every kind of line starts right
 * after the tick, so chat lines and trace lines line up; the command line keeps its indented trace lines.
 */
export function formatEvent(e: SimEvent, where?: (line: number) => string): string {
  const t = `t${e.tick}`;
  const at = where ?? ((n: number) => `line ${n}`);
  const pad = where ? ' ' : '   ';
  if (e.type === 'chat') return `${t} [${e.block ? 'block' : 'chat'}/${e.kind}] ${e.sender === null ? '' : `[${e.sender}] `}${e.text}${where && e.kind === 'error' && e.line > 0 ? ` (${at(e.line)})` : ''}`;
  if (e.type === 'trace') return `${t}${pad}${at(e.line)}${e.branch ? ` [${e.branch}]` : ''}: ${e.message}${e.status ? ` (${e.status})` : ''}`;
  if (e.type === 'change') return `${t}${pad}${at(e.line)}: ${e.target}: ${e.what}`;
  if (e.type === 'screen') return `${t} [screen/${e.slot}] -> ${e.to}: ${e.text}`;
  return `${t}${pad}${at(e.line)}: particle ${e.id} at (${e.pos.join(', ')})`;
}
