import fs from 'node:fs';
import path from 'node:path';
import { configOf, hasInclude, resolveProject, type Config } from './project.ts';

export function loadProject(input: string, overlay = new Map<string, string>()) {
  const absolute = path.resolve(input);
  const isDir = !overlay.has(absolute) && fs.statSync(absolute).isDirectory();
  const root = isDir ? absolute : path.dirname(absolute);
  const real = fs.realpathSync(root);
  function read(relative: string) {
    const full = path.resolve(root, relative);
    const disk = fs.existsSync(full) ? fs.realpathSync(full) : path.join(fs.realpathSync(path.dirname(full)), path.basename(full));
    const rel = path.relative(real, disk);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('Path leaves project root');
    return overlay.get(full) ?? fs.readFileSync(full, 'utf8');
  }
  let config: Config;
  if (isDir || path.basename(absolute) === 'mcsim.json') config = configOf(read('mcsim.json'));
  else {
    const entry = path.basename(absolute);
    const source = read(entry);
    if (!hasInclude(source)) return;
    overlay = new Map(overlay).set(absolute, source);
    config = { entry, version: 1 };
  }
  return { root, config, project: resolveProject(config, read) };
}
