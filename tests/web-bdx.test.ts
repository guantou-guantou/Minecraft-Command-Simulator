import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { brotliCompressSync, brotliDecompressSync, constants, crc32, gzipSync } from 'node:zlib';
import { CONTEXT_TABLES, brotliDecode, parseDictionary } from '../src/web/brotli/decode.ts';
import { brotliEncode, codeLengths } from '../src/web/brotli/encode.ts';
import { DICTIONARY, TRANSFORMS } from '../src/web/brotli/dictionary.generated.ts';
import { bdxFile, decodeStructureFile } from '../src/web/bdx.ts';
import { buildBdx, parseBdx } from '../src/bdx/bdx.ts';
import { exportSceneBlocks } from '../src/engine/scene-export.ts';
import { parse } from '../src/language/parser.ts';

const lib = createRequire(import.meta.url)('../electron/lib.cjs') as { bdxFile(c: Uint8Array): Buffer; decodeStructureFile(b: Uint8Array): { kind: string; content: Buffer } };
const words = Buffer.from(DICTIONARY, 'base64');
const packed = Buffer.from(TRANSFORMS, 'base64');
const dictionary = parseDictionary(words, packed);
const same = (a: Uint8Array, b: Uint8Array, what: string) => assert.ok(Buffer.from(a).equals(Buffer.from(b)), what);

/** Repeatable numbers from 0 to 1, so a failure can be run again. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Data of several kinds: noise, few symbols, repeats at changing distances, long runs. */
function sample(kind: number, length: number, rnd: () => number): Buffer {
  const b = Buffer.alloc(length);
  let back = 1 + Math.floor(rnd() * 40);
  for (let i = 0; i < length; i++) {
    if (kind === 0) b[i] = rnd() * 256;
    else if (kind === 1) b[i] = 65 + rnd() * 3;
    else if (kind === 2) {
      if (rnd() < 0.02) back = 1 + Math.floor(rnd() * Math.min(i + 1, 30000));
      b[i] = i >= back && rnd() < 0.97 ? b[i - back] : rnd() * 256;
    } else b[i] = i % 5000 < 4000 ? 0 : 32 + rnd() * 90;
  }
  return b;
}

const tutorial = readFileSync(new URL('../docs/语法教学.md', import.meta.url));
const edge: [string, Buffer][] = [
  ['nothing', Buffer.alloc(0)], ['one byte', Buffer.from('a')], ['two bytes', Buffer.from('ab')], ['one symbol', Buffer.alloc(100, 7)],
  ['zeros over several blocks', Buffer.alloc(700000)], ['every byte once', Buffer.from(Array.from({ length: 256 }, (_, i) => i))],
  ['one block exactly', sample(2, 1 << 18, random(1))], ['a block and a byte', sample(2, (1 << 18) + 1, random(2))],
  ['noise over several blocks', sample(0, 600000, random(3))], ['text', tutorial],
];

test('tables match the check values of RFC 7932', () => {
  assert.deepEqual([words.length, crc32(words), packed.length, crc32(packed), dictionary.transforms.length], [122784, 0x5136cb04, 648, 0x3d965f81, 121]);
  assert.deepEqual(CONTEXT_TABLES.map((t) => crc32(t)), [0x8e91efb7, 0xd01a32f4, 0x0dd7a0d6]);
});

test('what the encoder writes is read back by Node and by our decoder', () => {
  for (const [name, data] of edge) {
    const out = brotliEncode(data);
    same(brotliDecompressSync(out), data, `Node: ${name}`);
    same(brotliDecode(out), data, `own decoder: ${name}`);
    assert.ok(out.length <= data.length + 16 + 8 * Math.ceil(data.length / (1 << 18)), `${name} does not grow: ${out.length}`);
  }
  const rnd = random(4);
  for (let i = 0; i < 400; i++) {
    const data = sample(i % 4, Math.floor(rnd() ** 3 * 20000), rnd);
    const out = brotliEncode(data);
    same(brotliDecompressSync(out), data, `Node: sample ${i}`);
    same(brotliDecode(out), data, `own decoder: sample ${i}`);
  }
});

test('the decoder reads what Node writes at every quality, window and mode', () => {
  const { BROTLI_PARAM_QUALITY: Q, BROTLI_PARAM_LGWIN: W, BROTLI_PARAM_MODE: M } = constants;
  for (const [name, data] of edge) for (const q of [0, 1, 4, 6, 9]) same(brotliDecode(brotliCompressSync(data, { params: { [Q]: q } }), dictionary), data, `${name}, quality ${q}`);
  same(brotliDecode(brotliCompressSync(tutorial, { params: { [Q]: 11, [M]: 1 } }), dictionary), tutorial, 'text, quality 11');
  const rnd = random(5);
  for (let i = 0; i < 360; i++) {
    const q = i % 12;
    const at = Math.floor(rnd() * tutorial.length);
    const data = i % 5 === 4 ? tutorial.subarray(at, at + 9000) : sample(i % 5, Math.floor(rnd() ** 2 * 12000), rnd);
    const params = { [Q]: q, [W]: 10 + (i % 15), [M]: i % 3 };
    same(brotliDecode(brotliCompressSync(data, { params }), dictionary), data, `sample ${i}, ${JSON.stringify(params)}`);
  }
});

/** A stream that is nothing but one dictionary word: `length` letters, word `index`, transformation `transform`. */
function wordStream(length: number, bits: number, index: number, transform: number, size: number): Buffer {
  const out: number[] = [];
  const put = (n: number, v: number) => { for (let i = 0; i < n; i++) out.push(Math.floor(v / 2 ** i) & 1); };
  put(1, 0); // 64 KB window
  put(2, 1); // the last block, not empty
  put(2, 0);
  put(16, size - 1);
  put(13, 0);
  put(4, 1); put(8, 0); // literals: one unused symbol
  const base = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 18, 22, 30];
  const extra = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3];
  let c = 0;
  while (base[c + 1] <= length) c++;
  put(4, 1); put(10, (c < 8 ? 128 : 192) + (c & 7)); // no literals, copy code c, a distance of its own
  const v = index + transform * 2 ** bits + 1 + 3;
  const n = Math.floor(Math.log2(v)) - 1;
  put(4, 1); put(6, 16 + 2 * (n - 1) + (Math.floor(v / 2 ** n) & 1));
  put(extra[c], length - base[c]);
  put(n, v % 2 ** n);
  const bytes = Buffer.alloc(Math.ceil(out.length / 8));
  out.forEach((b, i) => { bytes[i >> 3] |= b << (i & 7); });
  return bytes;
}

test('every transformation of dictionary words of every length gives what Node gives', () => {
  const bitsOf = [0, 0, 0, 0, 10, 10, 11, 11, 10, 10, 10, 10, 10, 9, 9, 8, 7, 7, 8, 7, 7, 6, 6, 5, 5];
  const rnd = random(6);
  let checked = 0;
  for (let length = 4; length <= 24; length++) for (let t = 0; t < 121; t++) for (let k = 0; k < 3; k++) {
    const index = Math.floor(rnd() * 2 ** bitsOf[length]);
    const { prefix, kind, suffix } = dictionary.transforms[t];
    const cut = kind >= 12 ? kind - 11 : kind >= 3 ? kind - 2 : 0;
    const size = prefix.length + Math.max(0, length - cut) + suffix.length;
    if (!size) continue;
    const stream = wordStream(length, bitsOf[length], index, t, size);
    same(brotliDecode(stream, dictionary), brotliDecompressSync(stream), `length ${length}, transformation ${t}, word ${index}`);
    checked++;
  }
  assert.ok(checked > 7000, String(checked));
});

test('prefix codes stay within the length limit and are complete', () => {
  const fib = [1, 1];
  while (fib.length < 30) fib.push(fib.at(-1)! + fib.at(-2)!);
  for (const [freq, limit] of [[fib, 15], [fib.slice(0, 18), 5], [[0, 3, 0, 1], 15], [Array(704).fill(1), 15]] as const) {
    const l = [...codeLengths(freq, limit)];
    assert.ok(Math.max(...l) <= limit);
    assert.equal(l.reduce((n, x) => n + (x ? 2 ** -x : 0), 0), 1);
  }
});

test('damaged data gives an error, never wrong content without one or an endless loop', () => {
  const good = brotliCompressSync(tutorial.subarray(0, 20000), { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } });
  for (const cut of [0, 1, 10, 1000, good.length - 1]) assert.throws(() => brotliDecode(good.subarray(0, cut), dictionary), /brotli/i, `cut at ${cut}`);
  assert.throws(() => brotliDecode(good), /dictionary is needed/);
  assert.throws(() => brotliDecode(brotliEncode(Buffer.alloc(5000)), undefined, 1000), /too large/);
  const rnd = random(7);
  for (let i = 0; i < 300; i++) {
    const bad = Buffer.from(good);
    bad[Math.floor(rnd() * bad.length)] ^= 1 << Math.floor(rnd() * 8);
    let node: Buffer | null = null;
    try { node = brotliDecompressSync(bad); } catch { /* refused */ }
    let own: Uint8Array | null = null;
    try { own = brotliDecode(bad, dictionary); } catch { /* refused */ }
    // Where both accept the data they must agree, and what Node reads must not be refused.
    if (node) { assert.ok(own, `flip ${i} refused`); same(own, node, `flip ${i}`); }
  }
});

test('web and desktop BDX files read each other and hold the same content', async () => {
  const scene = exportSceneBlocks(parse(`
fill(type=stone, from=(0,0,0), to=(12,3,12))
block(type=chest, position=(3, 5, 3))
chain a(position=(0, 8, 0), facing=east):
    cb(mode=rep, power=always_on)
    /execute as @a at @s run say 你好
    /scoreboard players add @a x 1
`));
  const { content } = buildBdx(scene.cells);
  const web = bdxFile(content);
  const desktop = lib.bdxFile(content);
  assert.equal(Buffer.from(web.subarray(0, 3)).toString('latin1'), 'BD@');
  const onDesktop = lib.decodeStructureFile(web);
  const onWeb = await decodeStructureFile(new Uint8Array(desktop));
  assert.deepEqual([onDesktop.kind, onWeb.kind], ['bdx', 'bdx']);
  same(onDesktop.content, content, 'desktop reads the web file');
  same(onWeb.content, content, 'web reads the desktop file');
  assert.ok(parseBdx(new Uint8Array(onDesktop.content)).blocks.length > 500);
});

test('the web version opens the sample BDX, gzip BDX and mcstructure files like the desktop app', async () => {
  const bdx = readFileSync(new URL('./fixtures/enchant-trim-test.bdx', import.meta.url));
  const structure = readFileSync(new URL('./fixtures/test_structure.mcstructure', import.meta.url));
  const gzip = Buffer.concat([Buffer.from('BDZ'), gzipSync(lib.decodeStructureFile(bdx).content)]);
  for (const [name, file] of [['BD@', bdx], ['BDZ', gzip], ['mcstructure', structure]] as const) {
    const web = await decodeStructureFile(new Uint8Array(file));
    const desktop = lib.decodeStructureFile(file);
    assert.equal(web.kind, desktop.kind, name);
    same(web.content, desktop.content, name);
  }
});
