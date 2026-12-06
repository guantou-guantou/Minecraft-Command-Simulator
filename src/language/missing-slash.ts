import { KNOWN_COMMANDS } from '../engine/known-commands.ts';
import { COMMANDS, SYNTAX_ONLY } from './grammar.ts';
import { stripComment } from './lines.ts';

/** More than three lines without the slash: fewer are probably typos the checker already points at, more are a pasted block of commands. */
export const MISSING_SLASH_THRESHOLD = 4;

const isCommand = (word: string) => KNOWN_COMMANDS.has(word) || word in COMMANDS || word in SYNTAX_ONLY;

/**
 * The 0-based physical lines that are commands written without the leading slash (`say hi` instead of `/say hi`), for example
 * after pasting commands from the game or from a function file. A line counts when its first word is a command and it is
 * not a declaration (`fill(...)`, `x = ...`), a block header (`function f:`), a comment or the continuation of a command.
 */
export function findMissingSlash(text: string): number[] {
  const found: number[] = [];
  const lines = text.split('\n');
  let continued = false;
  lines.forEach((raw, i) => {
    const code = stripComment(raw.replace(/\r$/, '')).trimEnd();
    const wasContinued = continued;
    continued = code.endsWith('\\');
    const t = code.trim();
    if (wasContinued || !t || t.startsWith('/') || t.endsWith(':')) return;
    const m = /^([A-Za-z_]+)(?=\s|$)/.exec(t);
    if (!m || !isCommand(m[1].toLowerCase())) return;
    const rest = t.slice(m[1].length).trimStart();
    if (rest.startsWith('(') || rest.startsWith('=')) return;
    found.push(i);
  });
  return found;
}

/** Puts the slash after the indentation of the given lines. */
export function addSlashes(text: string, lines: readonly number[]): string {
  const at = new Set(lines);
  return text.split('\n').map((l, i) => (at.has(i) ? l.replace(/^(\s*)/, '$1/') : l)).join('\n');
}
