import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import lib from '../electron/lib.cjs';
import { PackData } from '../src/resources/pack.ts';
import { bundle, checkPack, collect, PackFiles, wanted, type PackDir } from '../src/web/pack.ts';

const MINI = path.join(import.meta.dirname, 'fixtures', 'mini-pack');

/** A folder handle over a real folder; `listed` records what was looked into. */
function dirOf(full: string, listed: string[] = []): PackDir {
  return {
    kind: 'directory', name: path.basename(full),
    async *entries() {
      listed.push(path.basename(full));
      for (const d of fs.readdirSync(full, { withFileTypes: true })) {
        const p = path.join(full, d.name);
        yield [d.name, d.isDirectory() ? dirOf(p, listed) : { kind: 'file' as const, getFile: async () => new Blob([fs.readFileSync(p)]) }];
      }
    },
  };
}
const mini = async () => new PackFiles(bundle('mini-pack', await collect(dirOf(MINI))));
const make = (files: Record<string, string>) => new PackFiles(bundle('p', Object.entries(files).map(([p, s]) => ({ path: p, file: new Blob([s]) }))));

test('a pack kept by the browser loads to the same data as the folder on the desktop', async () => {
  const files = await mini();
  const { path: folder, ...status } = await checkPack(files);
  assert.equal(folder, 'mini-pack');
  assert.deepEqual(status, lib.validatePack(fs, MINI));
  const web = await PackData.load({ list: async (d) => files.list(d), text: (p) => files.read(p, 'text'), base64: (p) => files.read(p, 'base64') });
  const at = (p: string) => path.join(MINI, p);
  const disk = await PackData.load({
    list: async (d) => (fs.existsSync(at(d)) ? fs.readdirSync(at(d)) : []),
    text: async (p) => (fs.existsSync(at(p)) ? fs.readFileSync(at(p), 'utf8') : null),
    base64: async () => null,
  });
  assert.ok(web.geometries.size && web.bedFiles.size);
  assert.deepEqual(web, disk);
});

test('every file comes back byte for byte, whatever the case of the path', async () => {
  const files = await mini();
  const all = (fs.readdirSync(MINI, { recursive: true, encoding: 'utf8' })).map((p) => p.replace(/\\/g, '/')).filter((p) => fs.statSync(path.join(MINI, p)).isFile() && wanted(p));
  assert.ok(all.some((p) => p.endsWith('.png')));
  for (const p of all) assert.equal(await files.read(p.toUpperCase(), 'base64'), fs.readFileSync(path.join(MINI, p)).toString('base64'), p);
  for (const p of ['gone.json', '../package.json', '', 'textures']) assert.equal(await files.read(p), null, p);
  assert.deepEqual(files.list('sounds'), []);
});

test('wrong folders are refused with the messages of the desktop', async () => {
  const error = async (files: Record<string, string>) => { const s = await checkPack(make(files)); return s.ok ? '' : s.error; };
  const rest = { 'blocks.json': '{}', 'textures/terrain_texture.json': '{}' };
  assert.match(await error({}), /missing manifest\.json, blocks\.json, textures\/terrain_texture\.json/);
  assert.match(await error({ ...rest, 'manifest.json': '{"modules":[{"type":"data"}]}' }), /no "resources" module/);
  assert.match(await error({ ...rest, 'manifest.json': 'null' }), /no "resources" module/);
  assert.match(await error({ ...rest, 'manifest.json': '{ nope' }), /cannot be read/);
  assert.equal(await error({ ...rest, 'manifest.json': '{"modules":[{"type":"resources"},]} // ok' }), '');
  assert.throws(() => new PackFiles({ folder: 'p', files: [{ path: 'a.json', size: 5 }], blob: new Blob(['abc']) }), /Incomplete/);
});

test('only the files the previews need are taken, and other folders are not looked into', async () => {
  const listed: string[] = [];
  const paths = (await collect(dirOf(path.resolve('tests'), listed))).map((f) => f.path);
  assert.deepEqual([paths, listed], [[], ['tests']]);
  for (const p of ['manifest.json', 'blocks.json', 'textures/blocks/deep/x.TGA', 'models/entity/a.json']) assert.ok(wanted(p), p);
  for (const p of ['sounds/a.ogg', 'sounds.json', 'textures/readme.txt', 'texts/a.json', 'sub/manifest.json']) assert.ok(!wanted(p), p);
});
