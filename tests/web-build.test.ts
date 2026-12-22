import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { checkSite, IMPORTER_MARKERS, type SiteFile } from '../scripts/web-check.ts';
import { isUpdate, siteLinks } from '../src/web/update.ts';
import { CORE_METHODS } from '../src/ui/platform.ts';
import { menuAction } from '../src/web/keys.ts';
import { decodeText, encodeText } from '../src/web/files.ts';

function files(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((n) => files(join(path, n)));
}

test('the core platform interface leaves out the importer, AI and ACP, and keeps project folders apart', () => {
  for (const m of CORE_METHODS) assert.doesNotMatch(m, /^(importer|onImporter|ai|onAi|acp|onAcp|chat|project|buildProject|watchProject|cancelBuild|chooseOutput|openProject|dependency|previewStructure)/, m);
});

test('the web entry never imports the importer or the desktop plugin list', () => {
  const problems: string[] = [];
  for (const file of [...files('src/web'), 'src/plugins/common.ts', 'src/ui/mount.tsx', 'src/ui/App.tsx', 'src/ui/platform.ts']) {
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      if (/(^|\/)(importer\/|builtin\.ts)/.test(m[1])) problems.push(`${file}: imports ${m[1]}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('the web build contains no importer code and keeps the CSP and the tutorial', async () => {
  const source = files('src/plugins/importer').map((f) => readFileSync(f, 'utf8')).join('\n') + readFileSync('src/ui/desktop.ts', 'utf8');
  for (const m of IMPORTER_MARKERS) assert.ok(source.includes(m), `marker ${m} no longer exists; pick another`);
  const out = mkdtempSync(join(tmpdir(), 'mccs-web-'));
  try {
    await build({ configFile: 'vite.web.config.ts', logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
    const all = files(out);
    const names = all.map((f) => f.slice(out.length + 1).replace(/\\/g, '/'));
    assert.ok(names.includes('index.html'), names.join(', '));
    assert.ok(names.includes('docs/tutorial.html'));
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /script-src 'self'/);
    for (const f of all.filter((x) => /\.(js|html)$/.test(x))) {
      const text = readFileSync(f, 'utf8');
      for (const m of IMPORTER_MARKERS) assert.ok(!text.includes(m), `${m} found in ${f}`);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('web shortcuts follow the desktop menu and leave the browser its own keys', () => {
  const key = (k: string, o: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o }) as KeyboardEvent;
  assert.equal(menuAction(key('s', { ctrlKey: true }), false), 'save');
  assert.equal(menuAction(key('S', { ctrlKey: true, shiftKey: true }), false), 'saveAs');
  assert.equal(menuAction(key('s', { metaKey: true }), true), 'save');
  assert.equal(menuAction(key('s', { metaKey: true }), false), null);
  assert.equal(menuAction(key('o', { ctrlKey: true }), false), 'open');
  assert.equal(menuAction(key('n', { ctrlKey: true }), false), null);
  assert.equal(menuAction(key('w', { ctrlKey: true }), false), null);
  assert.equal(menuAction(key('F5'), false), 'run');
  assert.equal(menuAction(key('F5', { shiftKey: true }), false), 'reset');
  assert.equal(menuAction(key('F5', { ctrlKey: true }), false), null);
  assert.equal(menuAction(key('F6', { shiftKey: true }), false), 'tick20');
  assert.equal(menuAction(key('F8', { shiftKey: true }), false), 'debugStop');
  assert.equal(menuAction(key('F1'), false), 'help');
  assert.equal(menuAction(key('a'), false), null);
});

test('web text files keep their line endings like the desktop', () => {
  assert.deepEqual(decodeText('\uFEFFa\r\nb\r\n'), { content: 'a\nb\n', eol: 'crlf' });
  assert.deepEqual(decodeText('a\nb'), { content: 'a\nb', eol: 'lf' });
  assert.equal(encodeText('a\nb', 'crlf'), 'a\r\nb');
  assert.equal(encodeText('a\r\nb', 'lf'), 'a\nb');
});

const enc = (s: string) => new TextEncoder().encode(s);
const page = `<meta http-equiv="Content-Security-Policy" content="script-src 'self'"><script src="./assets/a.js"></script>`;
const site = (more: Record<string, string> = {}): SiteFile[] => Object.entries({ 'index.html': page, 'assets/a.js': 'let a', 'docs/tutorial.html': '', 'licenses.txt': '', 'version.json': '{}', ...more }).map(([path, s]) => ({ path, data: enc(s) }));

test('a web package is refused when it holds importer code, source maps, private folders or gaps', () => {
  assert.deepEqual(checkSite(site(), ['someone']), []);
  const bad: [Record<string, string>, RegExp][] = [
    [{ 'assets/a.js': `x.${IMPORTER_MARKERS[0]}()` }, /importer code/],
    [{ 'assets/a.js': '//# sourceMappingURL=a.js.map' }, /source map/],
    [{ 'assets/a.js': '"/Users/someone/x"' }, /folder of the computer/],
    [{ 'assets/a.js': '"C:\\\\Users\\\\me"' }, /folder of the computer/],
    [{ 'licenses.txt': 'by someone' }, /private text/],
    [{ 'assets/a.js.map': '{}' }, /unexpected kind/],
    [{ '.env.json': '{}' }, /unexpected kind/],
    [{ 'index.html': page.replace('./assets', '/assets') }, /not relative/],
    [{ 'index.html': page.replace('a.js', 'b.js') }, /b\.js is missing/],
    [{ 'index.html': page.replace('Content-Security', '') }, /security policy/],
  ];
  for (const [change, message] of bad) assert.match(checkSite(site(change), ['someone']).join('\n'), message);
  assert.match(checkSite(site().filter((f) => f.path !== 'licenses.txt')).join(), /licenses\.txt is missing/);
});

test('a new build is noticed, and only proper links are taken from site.json', () => {
  assert.equal(isUpdate({ version: '1', build: 'b' }, 'a'), true);
  for (const same of [{ build: 'a' }, {}, null, 'x', { build: 3 }, { build: '' }]) assert.equal(isUpdate(same, 'a'), false);
  assert.equal(isUpdate({ build: 'b' }, ''), false, 'a build that was not packed never asks');
  assert.deepEqual(siteLinks({ links: [{ title: ' A ', url: 'https://a.example/x' }, { title: 'B', url: 'javascript:alert(1)' }, { title: '', url: 'https://b.example' }, null, { url: 'https://c.example' }] }), [{ title: 'A', url: 'https://a.example/x' }]);
  for (const junk of [null, {}, { links: 'x' }, []]) assert.deepEqual(siteLinks(junk), []);
});

test('the Nginx example sends the policy the page is built with, and no location loses the headers', () => {
  const conf = readFileSync('deploy/web/nginx.conf.example', 'utf8');
  const header = /add_header Content-Security-Policy "([^"]+)"/.exec(conf)![1].split('; ');
  const built = [...readFileSync('vite.config.ts', 'utf8').matchAll(/^  "([a-z-]+ .*)",$/gm)].map((m) => m[1]);
  assert.ok(built.length >= 7);
  for (const rule of built) assert.ok(header.includes(rule), rule);
  for (const m of conf.matchAll(/location [^{]*\{([^}]*)\}/g)) assert.doesNotMatch(m[1], /add_header/);
});
