import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** The core (parser, engine, NBT, BDX, converters) must run in plain Node: the CLI, tests and a future editor extension depend on that. */
const CORE = ['src/project', 'src/language', 'src/engine', 'src/nbt', 'src/bdx', 'src/convert', 'src/export.ts'];

function files(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((n) => files(join(path, n)));
}

test('core modules do not import the UI, plugins, React or Electron, and use no browser globals', () => {
  const problems: string[] = [];
  for (const file of CORE.flatMap(files).filter((f) => /\.tsx?$/.test(f))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      if (/(^|\/)(ui|plugins)\//.test(spec) || spec === 'react' || spec.startsWith('react/') || spec === 'react-dom' || spec === 'electron' || spec.startsWith('@codemirror/')) problems.push(`${file}: imports ${spec}`);
    }
    for (const g of ['document.', 'window.', 'localStorage', 'navigator.']) if (new RegExp(`(^|[^\\w.])${g.replace('.', '\\.')}`).test(text)) problems.push(`${file}: uses ${g}`);
  }
  assert.deepEqual(problems, []);
});
test('the renderer never imports the importer: it only talks to the main process', () => {
  const problems: string[] = [];
  for (const file of files('src/ui').concat(files('src/plugins')).filter((f) => /\.tsx?$/.test(f))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      // `src/plugins/importer` 是面板自身的目录，不算越界
      if (/(^|\/)importer\//.test(spec) && !spec.startsWith('./') && !spec.startsWith('../importer/')) problems.push(`${file}: imports ${spec}`);
      if (/src\/importer/.test(spec)) problems.push(`${file}: imports ${spec}`);
    }
  }
  assert.deepEqual(problems, []);
});
