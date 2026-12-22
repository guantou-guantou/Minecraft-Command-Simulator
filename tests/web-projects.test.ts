import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { buildProject } from '../src/project/build.ts';
import { configOf, resolveProject } from '../src/project/project.ts';
import { renameEdits } from '../src/project/rename.ts';
import { startBuild, type Runner } from '../src/web/project/build.ts';
import { CopyFolder, emptyTree, HandleFolder, safePath, walk, type DirHandle, type Folder, type Tree } from '../src/web/project/folder.ts';
import { generate } from '../src/web/project/generate.ts';
import { change, projectFiles, publish, readText, snapshot, transfer } from '../src/web/project/ops.ts';
import { sha256 } from '../src/web/project/sha256.ts';

const desktop = createRequire(import.meta.url)('../electron/project.cjs') as { snapshot(root: string, entry?: string): { raw: string; files: { name: string; content: string; eol: string }[]; directories: string[] } };

/** The browser's folder handles over a real folder, with the errors the File System Access API gives. */
function handleOf(dir: string): DirHandle {
  const fail = (name: string) => { throw new DOMException(name, name); };
  const at = (name: string, kind: 'file' | 'directory', create?: boolean) => {
    assert.doesNotMatch(name, /[/\\]|^\.{0,2}$/, 'a handle takes one name at a time');
    const p = path.join(dir, name);
    const stat = fs.statSync(p, { throwIfNoEntry: false });
    if (!stat && !create) fail('NotFoundError');
    if (stat && stat.isDirectory() !== (kind === 'directory')) fail('TypeMismatchError');
    if (!stat) { if (kind === 'file') fs.writeFileSync(p, ''); else fs.mkdirSync(p); }
    return p;
  };
  return {
    kind: 'directory',
    name: path.basename(dir),
    async *entries() {
      if (!fs.existsSync(dir)) fail('NotFoundError');
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) yield [d.name, { kind: d.isDirectory() ? 'directory' as const : 'file' as const }] as [string, { kind: 'file' | 'directory' }];
    },
    getDirectoryHandle: async (name, o) => handleOf(at(name, 'directory', o?.create)),
    getFileHandle: async (name, o) => {
      const p = at(name, 'file', o?.create);
      return {
        getFile: async () => ({ arrayBuffer: async () => new Uint8Array(fs.readFileSync(p)).buffer }),
        createWritable: async () => {
          const parts: Uint8Array[] = [];
          return { write: async (d) => { parts.push(new Uint8Array(d)); }, close: async () => fs.writeFileSync(p, Buffer.concat(parts)) };
        },
      };
    },
    removeEntry: async (name, o) => {
      const p = path.join(dir, name);
      if (!fs.existsSync(p)) fail('NotFoundError');
      fs.rmSync(p, { recursive: !!o?.recursive });
    },
  };
}

function arena(t: TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mccs-webproject-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const make = (name: string) => {
    const root = path.join(tmp, name);
    fs.cpSync('examples/arena', root, { recursive: true, filter: (f) => path.basename(f) !== 'build' });
    return root;
  };
  return { make };
}

function copyFolder(): { folder: Folder; tree: () => Tree } {
  let tree = emptyTree();
  // Through a clone, like the browser's storage.
  return { folder: new CopyFolder(async () => structuredClone(tree), async (x) => { tree = structuredClone(x); }), tree: () => tree };
}
async function copyOf(root: string) {
  const c = copyFolder();
  const real = new HandleFolder(handleOf(root));
  for (const n of (await walk(real)).files) await c.folder.write(n, await real.read(n));
  return c;
}

const direct: Runner = (input, on) => { generate(structuredClone(input), (m) => on(structuredClone(m))); return { stop() {} }; };
async function expectedOf(folder: Folder) {
  const s = await snapshot(folder, 'r');
  const files = new Map(s.files.map((f) => [f.name, f.content]));
  return { raw: s.raw!, files: Object.fromEntries(resolveProject(configOf(s.raw!), (n) => files.get(n)!).sources) };
}
const build = async (folder: Folder, run = direct) => startBuild(folder, await expectedOf(folder), run, () => {}).result;
const outputs = (root: string) => fs.readdirSync(path.join(root, 'build'), { recursive: true, encoding: 'utf8' }).filter((n) => fs.statSync(path.join(root, 'build', n)).isFile()).sort();

test('sha256 gives the same digests as Node for every padding length', () => {
  for (const n of [0, 1, 3, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000, 70001]) {
    const data = Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 255);
    assert.equal(sha256(data), createHash('sha256').update(data).digest('hex'), String(n));
  }
  assert.equal(sha256('命令'), createHash('sha256').update('命令').digest('hex'));
  assert.equal(sha256(new Uint8Array(200).subarray(7, 100)), createHash('sha256').update(new Uint8Array(93)).digest('hex'));
});

test('the browser reads a project folder exactly like the desktop', async (t) => {
  const root = arena(t).make('p');
  fs.writeFileSync(path.join(root, 'crlf.mcsim'), '\uFEFF/say a\r\n/say b\r\n');
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules/x.mcsim'), '');
  const web = await snapshot(new HandleFolder(handleOf(root)), 'web/p1/p');
  const node = desktop.snapshot(fs.realpathSync(root));
  const sorted = <T,>(list: T[], key: (x: T) => string) => [...list].sort((a, b) => (key(a) < key(b) ? -1 : 1));
  assert.equal(web.raw, node.raw);
  assert.deepEqual(sorted(web.directories, String), sorted(node.directories, String));
  assert.deepEqual(sorted(web.files, (f) => f.name).map(({ name, content, eol }) => ({ name, content, eol })), sorted(node.files, (f) => f.name).map(({ name, content, eol }) => ({ name, content, eol })));
  assert.ok(web.files.every((f) => f.path === `web/p1/p/${f.name}`));
  assert.equal((await snapshot((await copyOf(root)).folder, 'web/p1/p')).files.length, web.files.length);
});

test('a web build writes the same files, manifest and receipt as the desktop, and each side accepts the other\'s', async (t) => {
  const { make } = arena(t);
  const a = make('a'), b = make('b');
  const node = buildProject(a);
  assert.ok(node.ok, JSON.stringify(node.problems));
  const folder = new HandleFolder(handleOf(b));
  const web = await build(folder);
  assert.ok(web.ok, JSON.stringify(web.problems));
  assert.deepEqual(outputs(b), outputs(a));
  for (const n of outputs(a)) {
    const [x, y] = [a, b].map((r) => fs.readFileSync(path.join(r, 'build', n)));
    if (n === 'scene.bdx') assert.deepEqual(brotliDecompressSync(y.subarray(3)), brotliDecompressSync(x.subarray(3)), 'same content; only the compression differs');
    else if (!n.endsWith('.json')) assert.deepEqual(y, x, n);
  }
  assert.deepEqual({ ...web.receipt, files: 0, sizes: 0 }, { ...node.receipt, files: 0, sizes: 0 });
  assert.deepEqual([web.tests, web.warnings], [node.tests, node.warnings]);
  assert.equal((await projectFiles(folder, 'r')).outdated, false);
  assert.equal(buildProject(b).ok, true, 'the desktop rebuilds over a web build');
  assert.equal((await build(folder)).ok, true, 'and the web over a desktop build');
  fs.appendFileSync(path.join(b, 'main.mcsim'), '\n# changed\n');
  assert.equal((await projectFiles(folder, 'r')).outdated, true);
});

test('a web build refuses edited outputs, failed checks and sources that change meanwhile, and leaves the old outputs', async (t) => {
  const root = arena(t).make('p');
  const { folder } = await copyOf(root);
  assert.ok((await build(folder)).ok);
  const good = await folder.read('build/commands.txt');
  await folder.write('build/commands.txt', new TextEncoder().encode('mine'));
  assert.match((await build(folder)).problems[0].message, /手动修改/);
  assert.equal(await readText(folder, 'build/commands.txt'), 'mine');
  await assert.rejects(publish(folder, 'build', new Map()), /手动修改/);
  await folder.write('build/commands.txt', good);

  const main = await readText(folder, 'main.mcsim');
  const racing: Runner = (input, on, fail) => { void folder.write('main.mcsim', new TextEncoder().encode(main + '\n# x\n')).then(() => direct(input, on, fail)); return { stop() {} }; };
  const raced = await build(folder, racing);
  assert.equal(raced.ok, false);
  assert.match(raced.problems[0].message, /源码发生变化/);
  await folder.write('main.mcsim', new TextEncoder().encode(main + '\n/nonsense\n'));
  const bad = await build(folder);
  assert.equal(bad.ok, false);
  assert.equal(bad.problems[0].file, 'main.mcsim');
  assert.deepEqual(await folder.read('build/commands.txt'), good);

  await publish(folder, 'build', new Map());
  assert.equal((await walk(folder)).files.some((n) => n.startsWith('build/')), false, 'clean removes what the build wrote');
});

test('a failed write puts the previous outputs back', async (t) => {
  const { folder, tree } = await copyOf(arena(t).make('p'));
  assert.ok((await build(folder)).ok);
  const before = structuredClone(tree().files);
  await folder.write('main.mcsim', new TextEncoder().encode((await readText(folder, 'main.mcsim')).replace(/say /g, 'say changed ') + '\n/say more\n'));
  let writes = 0;
  const full: Folder = Object.create(folder, { write: { value: async (n: string, d: Uint8Array) => { if (++writes === 3) throw Error('disk full'); return folder.write(n, d); } } });
  const r = await build(full);
  assert.equal(r.ok, false);
  assert.match(r.problems[0].message, /disk full/);
  for (const [n, d] of before) if (n.startsWith('build/')) assert.deepEqual(tree().files.get(n), d, n);
});

test('cancelling stops a build before anything is written', async (t) => {
  const { folder } = await copyOf(arena(t).make('p'));
  let stopped = false;
  let started = () => {};
  const running = new Promise<void>((r) => { started = r; });
  const job = startBuild(folder, await expectedOf(folder), () => { started(); return { stop: () => { stopped = true; } }; }, () => {});
  await running;
  assert.equal(job.cancel(), true);
  assert.equal((await job.result).cancelled, true);
  assert.equal(stopped, true);
  assert.equal(job.cancel(), false);
  assert.equal(await folder.kind('build'), null);
});

for (const kind of ['folder', 'copy'] as const) test(`moving, copying, creating and deleting in a project (${kind})`, async (t) => {
  const root = arena(t).make('p');
  const folder = kind === 'folder' ? new HandleFolder(handleOf(root)) : (await copyOf(root)).folder;
  const put = (n: string, s: string) => folder.write(n, new TextEncoder().encode(s));
  await put('lib/a.mcsim', '\uFEFF/say a\r\ninclude "../lib/b.mcsim"\r\n');
  await put('lib/b.mcsim', '/say b\n');
  await put('top.mcsim', 'include "lib/a.mcsim"\n');
  const now = () => snapshot(folder, 'r');
  const act = async (a: Parameters<typeof change>[3]) => change(folder, 'r', undefined, a, (await now()).revision);

  let s = await now();
  await act(renameEdits({ config: configOf(s.raw!), raw: s.raw, files: s.files }, 'lib', 'new/lib'));
  assert.equal(await folder.kind('lib'), null);
  assert.equal(await readText(folder, 'top.mcsim'), 'include "new/lib/a.mcsim"\n');
  assert.match(await readText(folder, 'new/lib/a.mcsim'), /^\uFEFF\/say a\r\ninclude ".*b\.mcsim"\r\n$/, 'byte order mark and line endings stay');

  await assert.rejects(change(folder, 'r', undefined, { kind: 'create', name: 'z.mcsim' }, s.revision), /请刷新/);
  await act({ kind: 'create', name: 'z.mcsim' });
  await assert.rejects(act({ kind: 'create', name: 'z.mcsim' }), /已存在/);
  await act({ kind: 'mkdir', name: 'empty/inner' });
  assert.ok((await now()).directories.includes('empty/inner'));

  // A stale edit in the middle undoes the copies; the originals were never touched.
  const before = (await now()).revision;
  await assert.rejects(transfer(folder, { copy: false, moves: [{ from: 'new', to: 'other' }], edits: [{ name: 'top.mcsim', before: 'old text', after: 'x' }] }), /File changed/);
  assert.equal((await now()).revision, before);
  await assert.rejects(transfer(folder, { copy: false, moves: [{ from: 'new', to: 'new/in' }], edits: [] }), /destination/);
  await assert.rejects(transfer(folder, { copy: false, moves: [{ from: 'z.mcsim', to: 'top.mcsim' }], edits: [] }), /destination/);

  await put('new/readme.txt', 'keep me');
  await assert.rejects(act({ kind: 'trash', names: ['z.mcsim', 'new'] }), /non-project/);
  assert.equal(await folder.kind('z.mcsim'), 'file', 'nothing is deleted when one item may not be');
  await act({ kind: 'trash', names: ['z.mcsim', 'new/lib'] });
  assert.equal(await folder.kind('new/lib'), null);
  assert.equal(await readText(folder, 'new/readme.txt'), 'keep me');

  s = await now();
  await act({ kind: 'edit', name: 'mcsim.json', before: s.raw!, after: s.raw!.replace('{', '{ ') });
  assert.notEqual((await now()).raw, s.raw);
});

test('paths that leave the project or reach reserved folders are refused', () => {
  for (const bad of ['../x.mcsim', 'a//b.mcsim', '/x.mcsim', './x.mcsim', '.git/x.mcsim', 'a/node_modules/x.mcsim', 'C:/x.mcsim', 'a\\b.mcsim', 'x.txt', '']) assert.throws(() => safePath(bad), bad);
  assert.equal(safePath('a/b.mcsim'), 'a/b.mcsim');
});
