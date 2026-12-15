import { stripComment } from '../language/lines.ts';
import { INCLUDE, relativePath, resolvePath, type Config } from './project.ts';

export type Move = { from: string; to: string };
export const under = (s: string, dir: string) => s === dir || s.startsWith(dir + '/');
export function moved(s: string, moves: Move[]) {
  const match = moves.find(m => under(s,m.from));
  return match ? match.to + s.slice(match.from.length) : s;
}

export function renameEdits(folder: { config: Config; raw: string | null; files: { name: string; content: string }[] }, from: string, to: string, moves: Move[] = [{from,to}], copy = false) {
  const edits = [];
  const move = (s: string) => moved(s,moves);
  for (const f of folder.files) {
    if (copy && move(f.name) === f.name) continue;
    const after = f.content.split('\n').map((line) => {
      const inc = INCLUDE.exec(stripComment(line).trimEnd());
      if (!inc) return line;
      const child = resolvePath(f.name, inc[1]);
      if (move(child) === child && move(f.name) === f.name) return line;
      const path = relativePath(move(f.name), move(child));
      return line.replace('"' + inc[1] + '"', () => '"' + path + '"');
    }).join('\n');
    if (after !== f.content) edits.push({ name: f.name, before: f.content, after });
  }
  const c = folder.config;
  if (!copy && folder.raw && (move(c.entry) !== c.entry || c.tests?.some(t => move(t) !== t))) {
    const next = { ...c, entry: move(c.entry), tests: c.tests?.map(move) };
    edits.push({ name: 'mcsim.json', before: folder.raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), after: JSON.stringify(next, null, 2) + '\n' });
  }
  return { kind: 'rename' as const, from, to, edits, moves, copy };
}
