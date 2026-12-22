import { CELL_COPY, CELL_INSERT, CODE_LENGTH_ORDER, COPY_BASE, COPY_BITS, FIRST_DISTANCES, INSERT_BASE, INSERT_BITS } from './tables.ts';

/** Brotli decompression (RFC 7932). Browsers have no brotli for pages, and a .bdx file is brotli after its `BD@` header. */

export interface Dictionary { words: Uint8Array; transforms: { prefix: Uint8Array; kind: number; suffix: Uint8Array }[] }

const fail = (what: string): never => { throw new Error(`Damaged brotli data: ${what}`); };

class BitReader {
  private data: Uint8Array;
  private pos = 0;
  private acc = 0;
  private count = 0;
  /** Zero bytes supplied after the end; a few are normal look-ahead, using them is an error. */
  private padding = 0;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  private fill(): void {
    while (this.count <= 24) {
      let b = 0;
      if (this.pos < this.data.length) b = this.data[this.pos++];
      else if (++this.padding > 8) fail('unexpected end');
      this.acc |= b << this.count;
      this.count += 8;
    }
  }

  /** The next 16 bits or more, without using them up. */
  peek(): number {
    if (this.count < 16) this.fill();
    return this.acc;
  }

  skip(n: number): void {
    this.acc >>>= n;
    this.count -= n;
  }

  /** The next `n` bits (0 to 24). */
  bits(n: number): number {
    if (!n) return 0;
    if (this.count < n) this.fill();
    const v = this.acc & ((1 << n) - 1);
    this.skip(n);
    return v;
  }

  /** Bytes from the next byte boundary on; the bits skipped to get there must be zero. */
  bytes(n: number): Uint8Array {
    if (this.bits(this.count & 7)) fail('bits set before a byte boundary');
    const start = this.pos + this.padding - (this.count >> 3);
    if (start + n > this.data.length) fail('unexpected end');
    this.pos = start + n;
    this.acc = this.count = this.padding = 0;
    return this.data.subarray(start, start + n);
  }

  /** The stream is over: nothing past the end of the data may have been used. */
  finish(): void {
    if (this.padding * 8 > this.count) fail('unexpected end');
  }
}

const FAST = 9;

/** A prefix code: a table for codes up to 9 bits, and counts per length to walk longer ones. */
class PrefixCode {
  private fast = new Int32Array(1 << FAST).fill(-1);
  private counts = new Uint16Array(16);
  private symbols: number[] = [];

  constructor(lengths: ArrayLike<number>) {
    for (let len = 1; len < 16; len++) for (let s = 0; s < lengths.length; s++) if (lengths[s] === len) { this.symbols.push(s); this.counts[len]++; }
    if (!this.symbols.length) fail('empty prefix code');
    if (this.symbols.length === 1) {
      this.fast.fill(this.symbols[0] << 4); // a code of one symbol takes no bits
      return;
    }
    let code = 0;
    let at = 0;
    for (let len = 1; len <= FAST; len++, code <<= 1) for (let i = 0; i < this.counts[len]; i++, code++) {
      let first = 0;
      for (let b = 0; b < len; b++) if (code & (1 << b)) first |= 1 << (len - 1 - b);
      const entry = (this.symbols[at++] << 4) | len;
      for (let k = first; k < 1 << FAST; k += 1 << len) this.fast[k] = entry;
    }
  }

  read(r: BitReader): number {
    const bits = r.peek();
    const e = this.fast[bits & ((1 << FAST) - 1)];
    if (e >= 0) {
      r.skip(e & 15);
      return e >> 4;
    }
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= (bits >> (len - 1)) & 1;
      const n = this.counts[len];
      if (code - first < n) {
        r.skip(len);
        return this.symbols[index + code - first];
      }
      index += n;
      first = (first + n) << 1;
      code <<= 1;
    }
    return fail('bad prefix code');
  }
}

/** The static code of the code length code lengths: value and length by the next four bits. */
const CL_VALUE = [0, 4, 3, 2, 0, 4, 3, 1, 0, 4, 3, 2, 0, 4, 3, 5];
const CL_LENGTH = [2, 2, 2, 3, 2, 2, 2, 4, 2, 2, 2, 3, 2, 2, 2, 4];

function readCode(r: BitReader, alphabet: number): PrefixCode {
  const skip = r.bits(2);
  const lengths = new Uint8Array(alphabet);
  if (skip === 1) {
    const n = r.bits(2) + 1;
    const width = 32 - Math.clz32(alphabet - 1);
    const symbols: number[] = [];
    for (let i = 0; i < n; i++) {
      const s = r.bits(width);
      if (s >= alphabet || symbols.includes(s)) fail('bad symbol in a prefix code');
      symbols.push(s);
    }
    const shape = [[1], [1, 1], [1, 2, 2], n === 4 && r.bits(1) ? [1, 2, 3, 3] : [2, 2, 2, 2]][n - 1];
    symbols.forEach((s, i) => { lengths[s] = shape[i]; });
    return new PrefixCode(lengths);
  }
  const clLengths = new Uint8Array(18);
  let space = 32;
  let used = 0;
  for (let i = skip; i < 18 && space > 0; i++) {
    const b = r.peek() & 15;
    r.skip(CL_LENGTH[b]);
    const len = CL_VALUE[b];
    clLengths[CODE_LENGTH_ORDER[i]] = len;
    if (len) { space -= 32 >> len; used++; }
  }
  if (space !== 0 && used !== 1) fail('bad code lengths');
  const cl = new PrefixCode(clLengths);
  let at = 0;
  let previous = 8;
  let repeat = 0;
  let repeated = 0;
  space = 32768;
  while (at < alphabet && space > 0) {
    const s = cl.read(r);
    if (s < 16) {
      repeat = 0;
      lengths[at++] = s;
      if (s) { previous = s; space -= 32768 >> s; }
      continue;
    }
    const extra = s - 14;
    const value = s === 16 ? previous : 0;
    if (value !== repeated) { repeat = 0; repeated = value; }
    const before = repeat;
    if (repeat) repeat = (repeat - 2) << extra;
    repeat += r.bits(extra) + 3;
    const n = repeat - before;
    if (at + n > alphabet) fail('too many code lengths');
    lengths.fill(value, at, at + n);
    at += n;
    if (value) space -= n * (32768 >> value);
  }
  if (space !== 0) fail('incomplete prefix code');
  return new PrefixCode(lengths);
}

/** A number from 1 to 256 (block types, prefix trees). */
function readCount(r: BitReader): number {
  if (!r.bits(1)) return 1;
  const n = r.bits(3);
  return (1 << n) + 1 + r.bits(n);
}

const BLOCK_BASE = [1, 5, 9, 13, 17, 25, 33, 41, 49, 65, 81, 97, 113, 145, 177, 209, 241, 305, 369, 497, 753, 1265, 2289, 4337, 8433, 16625];
const BLOCK_BITS = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 24];

/** The block type of the next literal, command or distance; `next()` before each one switches the type when a block is used up. */
class Blocks {
  readonly types: number;
  type = 0;
  private last = 1;
  private left = Infinity;
  private typeCode: PrefixCode | null = null;
  private countCode: PrefixCode | null = null;
  private r: BitReader;

  constructor(r: BitReader) {
    this.r = r;
    this.types = readCount(r);
    if (this.types < 2) return;
    this.typeCode = readCode(r, this.types + 2);
    this.countCode = readCode(r, 26);
    this.readLength();
  }

  private readLength(): void {
    const c = this.countCode!.read(this.r);
    this.left = BLOCK_BASE[c] + this.r.bits(BLOCK_BITS[c]);
  }

  next(): void {
    if (this.left === 0) {
      const c = this.typeCode!.read(this.r);
      const to = c === 0 ? this.last : c === 1 ? (this.type + 1) % this.types : c - 2;
      this.last = this.type;
      this.type = to;
      this.readLength();
    }
    this.left--;
  }
}

function readContextMap(r: BitReader, size: number): { trees: number; map: Uint8Array } {
  const trees = readCount(r);
  const map = new Uint8Array(size);
  if (trees < 2) return { trees, map };
  const runs = r.bits(1) ? r.bits(4) + 1 : 0;
  const code = readCode(r, trees + runs);
  for (let i = 0; i < size;) {
    const s = code.read(r);
    if (s === 0) i++;
    else if (s <= runs) {
      i += (1 << s) + r.bits(s);
      if (i > size) fail('context map too long');
    } else map[i++] = s - runs;
  }
  if (r.bits(1)) {
    const front = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 0; i < size; i++) {
      const v = front.splice(map[i], 1)[0];
      front.unshift(v);
      map[i] = v;
    }
  }
  return { trees, map };
}

const UTF8_1 = new Uint8Array(256);
const UTF8_2 = new Uint8Array(256);
const SIGNED = new Uint8Array(256);
{
  const ascii = [
    8, 12, 16, 12, 12, 20, 12, 16, 24, 28, 12, 12, 32, 12, 36, 12, 44, 44, 44, 44, 44, 44, 44, 44, 44, 44, 32, 32, 24, 40, 28, 12,
    12, 48, 52, 52, 52, 48, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48, 52, 52, 52, 52, 52, 24, 12, 28, 12, 12,
    12, 56, 60, 60, 60, 56, 60, 60, 60, 56, 60, 60, 60, 60, 60, 56, 60, 60, 60, 60, 60, 56, 60, 60, 60, 60, 60, 24, 12, 28, 12, 0,
  ];
  UTF8_1[9] = UTF8_1[10] = UTF8_1[13] = 4;
  UTF8_1.set(ascii, 32);
  for (let i = 128; i < 256; i++) UTF8_1[i] = (i & 1) | (i < 192 ? 0 : 2);
  for (let i = 33; i < 256; i++) UTF8_2[i] = i >= 224 ? 2 : i > 126 ? 0 : i >= 97 && i <= 122 ? 3 : (i >= 48 && i <= 57) || (i >= 65 && i <= 90) ? 2 : 1;
  for (let i = 1; i < 256; i++) SIGNED[i] = i < 16 ? 1 : i < 64 ? 2 : i < 128 ? 3 : i < 192 ? 4 : i < 240 ? 5 : i < 255 ? 6 : 7;
}
/** The context tables, exported for the check against the values in the RFC. */
export const CONTEXT_TABLES = [UTF8_1, UTF8_2, SIGNED];

function context(mode: number, p1: number, p2: number): number {
  if (mode === 0) return p1 & 63;
  if (mode === 1) return p1 >> 2;
  if (mode === 2) return UTF8_1[p1] | UTF8_2[p2];
  return (SIGNED[p1] << 3) | SIGNED[p2];
}

/** log2 of the number of dictionary words of each length. */
const WORD_BITS = [0, 0, 0, 0, 10, 10, 11, 11, 10, 10, 10, 10, 10, 9, 9, 8, 7, 7, 8, 7, 7, 6, 6, 5, 5];

/** Uppercases the character at `at` the way the transformations do; returns its length. */
function ferment(w: Uint8Array, at: number): number {
  if (w[at] < 192) {
    if (w[at] >= 97 && w[at] <= 122) w[at] ^= 32;
    return 1;
  }
  if (w[at] < 224) {
    if (at + 1 < w.length) w[at + 1] ^= 32;
    return 2;
  }
  if (at + 2 < w.length) w[at + 2] ^= 5;
  return 3;
}

function dictionaryWord(d: Dictionary, length: number, id: number): Uint8Array[] {
  const bits = WORD_BITS[length];
  if (!bits) fail('bad dictionary word length');
  const t = d.transforms[Math.floor(id / (1 << bits))] ?? fail('bad dictionary word');
  let offset = 0;
  for (let i = 4; i < length; i++) offset += i << WORD_BITS[i];
  offset += (id & ((1 << bits) - 1)) * length;
  let w = new Uint8Array(d.words.subarray(offset, offset + length)); // a copy: some transformations change it
  if (t.kind === 1) ferment(w, 0);
  else if (t.kind === 2) for (let i = 0; i < w.length;) i += ferment(w, i);
  else if (t.kind >= 12) w = w.subarray(0, Math.max(0, length - (t.kind - 11)));
  else if (t.kind >= 3) w = w.subarray(Math.min(length, t.kind - 2));
  return [t.prefix, w, t.suffix];
}

const RING_INDEX = [0, 1, 2, 3, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1];
const RING_ADD = [0, 0, 0, 0, -1, 1, -2, 2, -3, 3, -1, 1, -2, 2, -3, 3];

/**
 * Decompresses a whole brotli stream. The dictionary is needed only for streams that refer to it (most made by other programs do).
 * More than `limit` bytes of output is an error.
 */
export function brotliDecode(data: Uint8Array, dictionary?: Dictionary, limit = 1 << 29): Uint8Array<ArrayBuffer> {
  const r = new BitReader(data);
  let out = new Uint8Array(Math.max(1024, data.length * 4));
  let size = 0;
  const reserve = (n: number) => {
    if (size + n > limit) fail('the content is too large');
    if (size + n <= out.length) return;
    const bigger = new Uint8Array(Math.max(size + n, out.length * 2));
    bigger.set(out.subarray(0, size));
    out = bigger;
  };
  let wbits = 16;
  if (r.bits(1)) {
    const n = r.bits(3);
    if (n) wbits = 17 + n;
    else {
      const m = r.bits(3);
      if (m === 1) fail('unsupported window size');
      wbits = m ? 8 + m : 17;
    }
  }
  const window = (1 << wbits) - 16;
  /** The last four distances, latest first. */
  const ring = [...FIRST_DISTANCES];

  for (let last = false; !last;) {
    last = !!r.bits(1);
    if (last && r.bits(1)) break;
    const nibbles = r.bits(2) + 4;
    if (nibbles === 7) {
      if (last || r.bits(1)) fail('bad metadata block');
      const n = r.bits(2);
      let skip = 0;
      for (let i = 0; i < n; i++) skip |= r.bits(8) << (8 * i);
      if (n > 1 && skip >> (8 * (n - 1)) === 0) fail('bad metadata length');
      r.bytes(n ? skip + 1 : 0);
      continue;
    }
    let length = 0;
    for (let i = 0; i < nibbles; i++) {
      const v = r.bits(4);
      if (i > 3 && i === nibbles - 1 && !v) fail('bad block length');
      length |= v << (4 * i);
    }
    length++;
    reserve(length);
    if (!last && r.bits(1)) {
      out.set(r.bytes(length), size);
      size += length;
      continue;
    }

    const literals = new Blocks(r);
    const commands = new Blocks(r);
    const distances = new Blocks(r);
    const postfix = r.bits(2);
    const direct = r.bits(4) << postfix;
    const modes = Array.from({ length: literals.types }, () => r.bits(2));
    const litMap = readContextMap(r, 64 * literals.types);
    const distMap = readContextMap(r, 4 * distances.types);
    const litCodes = Array.from({ length: litMap.trees }, () => readCode(r, 256));
    const cmdCodes = Array.from({ length: commands.types }, () => readCode(r, 704));
    const distCodes = Array.from({ length: distMap.trees }, () => readCode(r, 16 + direct + (48 << postfix)));

    const end = size + length;
    while (size < end) {
      commands.next();
      const cmd = cmdCodes[commands.type].read(r);
      const cell = cmd >> 6;
      const ins = CELL_INSERT[cell] * 8 + ((cmd >> 3) & 7);
      const cop = CELL_COPY[cell] * 8 + (cmd & 7);
      const insert = INSERT_BASE[ins] + r.bits(INSERT_BITS[ins]);
      const copy = COPY_BASE[cop] + r.bits(COPY_BITS[cop]);
      if (size + insert > end) fail('block too long');
      for (let i = 0; i < insert; i++) {
        literals.next();
        const c = context(modes[literals.type], size ? out[size - 1] : 0, size > 1 ? out[size - 2] : 0);
        out[size++] = litCodes[litMap.map[64 * literals.type + c]].read(r);
      }
      if (size === end) break;

      let code = 0;
      if (cmd >= 128) {
        distances.next();
        code = distCodes[distMap.map[4 * distances.type + Math.min(copy - 2, 3)]].read(r);
      }
      let distance: number;
      if (code < 16) distance = ring[RING_INDEX[code]] + RING_ADD[code];
      else if (code < 16 + direct) distance = code - 15;
      else {
        const v = code - 16 - direct;
        const high = v >> postfix;
        const n = 1 + (high >> 1);
        distance = ((((2 + (high & 1)) << n) - 4 + r.bits(n)) << postfix) + (v & ((1 << postfix) - 1)) + direct + 1;
      }
      if (distance <= 0) fail('bad distance');
      const reach = Math.min(window, size);
      if (distance > reach) {
        if (!dictionary) throw new Error('The brotli dictionary is needed for this data');
        const parts = dictionaryWord(dictionary, copy, distance - reach - 1);
        if (size + parts[0].length + parts[1].length + parts[2].length > end) fail('block too long');
        for (const p of parts) { out.set(p, size); size += p.length; }
        continue;
      }
      if (code) { ring.pop(); ring.unshift(distance); }
      if (size + copy > end) fail('block too long');
      if (distance >= copy) out.copyWithin(size, size - distance, size - distance + copy);
      else for (let i = 0; i < copy; i++) out[size + i] = out[size + i - distance];
      size += copy;
    }
  }
  r.finish();
  return out.slice(0, size);
}

/** Unpacks the generated dictionary module. */
export function parseDictionary(words: Uint8Array, packed: Uint8Array): Dictionary {
  const transforms: Dictionary['transforms'] = [];
  for (let at = 0; at < packed.length;) {
    const p = packed.indexOf(0, at);
    const s = packed.indexOf(0, p + 2);
    transforms.push({ prefix: packed.subarray(at, p), kind: packed[p + 1], suffix: packed.subarray(p + 2, s) });
    at = s + 1;
  }
  return { words, transforms };
}
