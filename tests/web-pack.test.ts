import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import lib from '../electron/lib.cjs';
import { PackData } from '../src/resources/pack.ts';
import { bundle, checkPack, collect, collectZip, PackFiles, wanted, type PackDir } from '../src/web/pack.ts';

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

/** A deflated archive made with Node's zlib, with a folder entry and a comment at the end. */
function zipOf(files: [string, Buffer][], change: (o: { name: string; flags: number; method: number; size: number }) => void = () => {}): Blob {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let at = 0;
  for (const [name, data] of files) {
    const o = { name, flags: 0x800, method: name.endsWith('.png') ? 0 : 8, size: data.length };
    const packed = o.method ? deflateRawSync(data) : data;
    change(o);
    const n = Buffer.from(name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(o.flags, 8); c.writeUInt16LE(o.method, 10);
    c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(o.size, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    locals.push(l, n, packed); central.push(c, n); at += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22), comment = Buffer.from('made by a test');
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16); end.writeUInt16LE(comment.length, 20);
  return new Blob([Buffer.concat([...locals, dir, end, comment])]);
}
const packed = (prefix: string): [string, Buffer][] => (fs.readdirSync(MINI, { recursive: true, encoding: 'utf8' })).map((p) => p.replace(/\\/g, '/'))
  .map((p): [string, Buffer] => (fs.statSync(path.join(MINI, p)).isDirectory() ? [`${prefix}${p}/`, Buffer.alloc(0)] : [prefix + p, fs.readFileSync(path.join(MINI, p))]));

test('a packed pack gives the same files as the folder, also from a folder inside the archive', async () => {
  const plain = await collect(dirOf(MINI));
  const sorted = async (l: { path: string; file: Blob }[]) => (await Promise.all(l.map(async (f) => [f.path, Buffer.from(await f.file.arrayBuffer()).toString('base64')]))).sort();
  const want = await sorted(plain);
  for (const prefix of ['', 'bedrock/resource_pack/']) assert.deepEqual(await sorted(await collectZip(zipOf([...packed(prefix), [`${prefix}sounds/a.ogg`, Buffer.from('x')], ['other/deep/er/manifest.json', Buffer.from('{}')]]))), want);
  assert.deepEqual(await collectZip(zipOf([['readme.txt', Buffer.from('hi')]])), [], 'checkPack then names what is missing');
});

test('damaged, encrypted and lying archives are refused', async () => {
  await assert.rejects(collectZip(new Blob(['not a zip'])), /Not a zip/);
  await assert.rejects(collectZip(zipOf(packed(''), (o) => { o.flags |= 1; })), /Encrypted/);
  await assert.rejects(collectZip(zipOf(packed(''), (o) => { if (o.name === 'blocks.json') o.size = 5; })), /Damaged/);
  await assert.rejects(collectZip(zipOf(packed(''), (o) => { if (o.method) o.method = 99; })), /Unsupported compression/);
  await assert.rejects(collectZip(zipOf(packed(''), (o) => { o.size = 2 ** 31; })), /300 MB/);
  const whole = zipOf(packed(''));
  await assert.rejects(collectZip(whole.slice(2000)), /Damaged/);
});
