import { CELL_COPY, CELL_INSERT, CODE_LENGTH_ORDER, COPY_BASE, COPY_BITS, FIRST_DISTANCES, INSERT_BASE, INSERT_BITS } from './tables.ts';

/**
 * Brotli compression (RFC 7932): repeated strings from a 4 MB window and one prefix code each for literals, lengths and distances.
 * It leaves out block types, contexts and the static dictionary, so files are a little larger than those of the reference encoder,
 * but any brotli decoder reads them.
 */

const WINDOW_BITS = 22;
const REACH = (1 << WINDOW_BITS) - 16;
/** Input bytes per block: each gets its own prefix codes. */
const BLOCK = 1 << 18;
const MIN_MATCH = 4;
const MAX_MATCH = 1 << 16;
const GOOD_MATCH = 256;
const CHAIN = 48;

class BitWriter {
  private buf: Uint8Array;
  private at = 0;
  private acc = 0;
  private count = 0;

  constructor(capacity: number) {
    this.buf = new Uint8Array(capacity);
  }

  private reserve(n: number): void {
    if (this.at + n <= this.buf.length) return;
    const bigger = new Uint8Array(Math.max(this.at + n, this.buf.length * 2));
    bigger.set(this.buf.subarray(0, this.at));
    this.buf = bigger;
  }

  /** Appends the low `n` bits (0 to 24) of `v`. */
  write(n: number, v: number): void {
    this.acc |= v << this.count;
    this.count += n;
    this.reserve(4);
    while (this.count >= 8) {
      this.buf[this.at++] = this.acc & 255;
      this.acc >>>= 8;
      this.count -= 8;
    }
  }

  align(): void {
    if (this.count) this.write(8 - this.count, 0);
  }

  /** Whole bytes; the writer must be at a byte boundary. */
  bytes(b: Uint8Array): void {
    this.reserve(b.length);
    this.buf.set(b, this.at);
    this.at += b.length;
  }

  finish(): Uint8Array<ArrayBuffer> {
    this.align();
    return this.buf.slice(0, this.at);
  }

  /** The state, to go back to with `rewind` when a block turns out larger than its plain bytes. */
  mark(): [number, number, number] {
    return [this.at, this.acc, this.count];
  }

  rewind(m: [number, number, number]): void {
    [this.at, this.acc, this.count] = m;
  }

  get size(): number {
    return this.at;
  }
}

/** Lengths (at most `limit`) of a prefix code for the symbols that occur. A single symbol gets length 1. */
export function codeLengths(freq: ArrayLike<number>, limit: number): Uint8Array {
  const lengths = new Uint8Array(freq.length);
  const used: number[] = [];
  for (let s = 0; s < freq.length; s++) if (freq[s]) used.push(s);
  if (used.length < 2) {
    for (const s of used) lengths[s] = 1;
    return lengths;
  }
  // Rare symbols are counted as more frequent until the deepest one fits.
  for (let floor = 1; ; floor *= 2) {
    const weight = used.map((s) => Math.max(freq[s], floor));
    const order = used.map((_, i) => i).sort((a, b) => weight[a] - weight[b] || a - b);
    const w = order.map((i) => weight[i]);
    const parent: number[] = [];
    const n = w.length;
    let leaf = 0;
    let node = n;
    const take = () => (leaf < n && (node >= w.length || w[leaf] <= w[node]) ? leaf++ : node++);
    for (let k = n; k < 2 * n - 1; k++) {
      const a = take();
      const b = take();
      w.push(w[a] + w[b]);
      parent[a] = parent[b] = k;
    }
    const depth: number[] = [];
    depth[2 * n - 2] = 0;
    for (let k = 2 * n - 3; k >= 0; k--) depth[k] = depth[parent[k]] + 1;
    if (depth[0] <= limit) {
      order.forEach((i, k) => { lengths[used[i]] = depth[k]; });
      return lengths;
    }
  }
}

/** The canonical codes of the lengths, first bit lowest as the stream wants them. */
function codesOf(lengths: Uint8Array): Uint16Array {
  const codes = new Uint16Array(lengths.length);
  let code = 0;
  for (let len = 1; len < 16; len++, code <<= 1) for (let s = 0; s < lengths.length; s++) if (lengths[s] === len) {
    let v = 0;
    for (let b = 0; b < len; b++) if (code & (1 << b)) v |= 1 << (len - 1 - b);
    codes[s] = v;
    code++;
  }
  return codes;
}

const CL_BITS = [[2, 0], [4, 7], [3, 3], [2, 2], [2, 1], [4, 15]];

/** Writes the prefix code for the counted symbols and returns the function that writes a symbol. */
function writeCode(w: BitWriter, freq: Uint32Array): (s: number) => void {
  const lengths = codeLengths(freq, 15);
  let last = lengths.length - 1;
  while (last > 0 && !lengths[last]) last--;
  const first = lengths.findIndex((l) => l > 0);
  if (first < 0 || first === last) {
    w.write(4, 1); // a simple code of one symbol, which then takes no bits
    w.write(32 - Math.clz32(lengths.length - 1), Math.max(first, 0));
    return () => {};
  }

  // Runs: 17 repeats zero, 16 repeats the previous length; a row of them makes one longer run, most significant digit first.
  const tokens: [number, number][] = [];
  const run = (symbol: number, bits: number, n: number) => {
    const digits: [number, number][] = [];
    for (let v = n - 3; ; v = (v >> bits) - 1) {
      digits.push([symbol, v & ((1 << bits) - 1)]);
      if (v >> bits === 0) break;
    }
    tokens.push(...digits.reverse());
  };
  for (let s = 0; s <= last;) {
    const v = lengths[s];
    let n = 1;
    while (s + n <= last && lengths[s + n] === v) n++;
    s += n;
    if (v) { tokens.push([v, 0]); n--; }
    if (n >= 3) run(v ? 16 : 17, v ? 2 : 3, n);
    else for (; n > 0; n--) tokens.push([v, 0]);
  }

  const clFreq = new Uint32Array(18);
  for (const [s] of tokens) clFreq[s]++;
  const cl = codeLengths(clFreq, 5);
  const single = cl.reduce((n, l) => n + (l ? 1 : 0), 0) === 1;
  w.write(2, 0);
  let space = 32;
  for (let i = 0; i < 18 && space > 0; i++) {
    const len = cl[CODE_LENGTH_ORDER[i]];
    w.write(CL_BITS[len][0], CL_BITS[len][1]);
    if (len) space -= 32 >> len;
  }
  const clCodes = codesOf(cl);
  for (const [s, extra] of tokens) {
    if (!single) w.write(cl[s], clCodes[s]);
    if (s > 15) w.write(s - 14, extra);
  }
  const codes = codesOf(lengths);
  return (s) => w.write(lengths[s], codes[s]);
}

/** The code of a length: the last one whose smallest value is not above it. */
function lengthCode(base: number[], n: number): number {
  let c = base.length - 1;
  while (base[c] > n) c--;
  return c;
}

interface Command { insert: number; copy: number; distance: number }

/** Distance symbol, extra bits and their value (no direct codes, no postfix). */
function distanceCode(distance: number, ring: number[]): [number, number, number] {
  const known = ring.indexOf(distance);
  if (known >= 0) return [known, 0, 0];
  const v = distance + 3;
  const n = 30 - Math.clz32(v);
  return [16 + 2 * (n - 1) + ((v >> n) & 1), n, v & ((1 << n) - 1)];
}

/** Writes one block. `ring` is updated like the decoder does. */
function writeBlock(w: BitWriter, data: Uint8Array, start: number, end: number, commands: Command[], ring: number[]): void {
  const length = end - start - 1;
  const nibbles = length < 1 << 16 ? 4 : length < 1 << 20 ? 5 : 6;
  w.write(1, 0);
  w.write(2, nibbles - 4);
  w.write(4 * nibbles, length);
  w.write(1, 0);
  // One block type each, no postfix or direct distances, one literal context mode and one tree each: all zero bits.
  w.write(3 + 6 + 2 + 2, 0);

  const litFreq = new Uint32Array(256);
  const cmdFreq = new Uint32Array(704);
  const distFreq = new Uint32Array(64);
  const coded = [];
  let at = start;
  for (const c of commands) {
    for (let i = 0; i < c.insert; i++) litFreq[data[at + i]]++;
    at += c.insert + c.copy;
    const ins = lengthCode(INSERT_BASE, c.insert);
    // After the block's last literals the copy part is not used; the shortest one has no extra bits.
    const cop = c.copy ? lengthCode(COPY_BASE, c.copy) : 0;
    const dist = c.copy ? distanceCode(c.distance, ring) : null;
    if (dist?.[0]) { ring.pop(); ring.unshift(c.distance); }
    const implicit = dist?.[0] === 0 && ins < 8 && cop < 16;
    let cell = implicit ? 0 : 2;
    while (CELL_INSERT[cell] !== ins >> 3 || CELL_COPY[cell] !== cop >> 3) cell++;
    const symbol = cell * 64 + (ins & 7) * 8 + (cop & 7);
    cmdFreq[symbol]++;
    const explicit = implicit ? null : dist;
    if (explicit) distFreq[explicit[0]]++;
    coded.push({ c, ins, cop, symbol, dist: explicit });
  }
  const literal = writeCode(w, litFreq);
  const command = writeCode(w, cmdFreq);
  const distance = writeCode(w, distFreq);
  at = start;
  for (const { c, ins, cop, symbol, dist } of coded) {
    command(symbol);
    w.write(INSERT_BITS[ins], c.insert - INSERT_BASE[ins]);
    if (c.copy) w.write(COPY_BITS[cop], c.copy - COPY_BASE[cop]);
    for (let i = 0; i < c.insert; i++) literal(data[at + i]);
    at += c.insert + c.copy;
    if (dist) {
      distance(dist[0]);
      w.write(dist[1], dist[2]);
    }
  }
}

/** Finds repeated strings through chains of positions with the same hash of four bytes. */
class Matcher {
  private data: Uint8Array;
  private head = new Int32Array(1 << 16).fill(-1);
  private prev: Int32Array;
  private added = 0;

  constructor(data: Uint8Array) {
    this.data = data;
    this.prev = new Int32Array(data.length);
  }

  private hash(i: number): number {
    const d = this.data;
    return Math.imul(d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | (d[i + 3] << 24), 0x1e35a7bd) >>> 16;
  }

  private addTo(end: number): void {
    const stop = Math.min(end, this.data.length - 3);
    for (; this.added < stop; this.added++) {
      const h = this.hash(this.added);
      this.prev[this.added] = this.head[h];
      this.head[h] = this.added;
    }
  }

  private lengthAt(from: number, at: number, max: number): number {
    const d = this.data;
    let n = 0;
    while (n < max && d[from + n] === d[at + n]) n++;
    return n;
  }

  /** The best repeat at `at`, not reaching past `end`; its score weighs the bytes saved against the cost of the distance. */
  find(at: number, end: number, lastDistance: number): { copy: number; distance: number; score: number } | null {
    const max = Math.min(end - at, MAX_MATCH);
    if (max < MIN_MATCH) return null;
    this.addTo(at);
    let best: { copy: number; distance: number; score: number } | null = null;
    const offer = (from: number, bonus: number) => {
      const distance = at - from;
      if (best && this.data[from + best.copy] !== this.data[at + best.copy] && !bonus) return;
      const copy = this.lengthAt(from, at, max);
      if (copy < MIN_MATCH) return;
      const score = copy * 6 + bonus - (32 - Math.clz32(distance));
      if (score > 0 && (!best || score > best.score)) best = { copy, distance, score };
    };
    if (lastDistance <= at) offer(at - lastDistance, 16);
    let from = this.head[this.hash(at)];
    for (let k = 0; k < CHAIN && from >= 0 && at - from <= REACH; k++, from = this.prev[from]) {
      if (((best as { copy: number } | null)?.copy ?? 0) >= Math.min(GOOD_MATCH, max)) break;
      offer(from, 0);
    }
    return best;
  }
}

export function brotliEncode(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const w = new BitWriter(Math.max(64, data.length >> 2));
  w.write(4, 1 | ((WINDOW_BITS - 17) << 1));
  const matcher = new Matcher(data);
  let ring = [...FIRST_DISTANCES];
  for (let start = 0; start < data.length; start += BLOCK) {
    const end = Math.min(data.length, start + BLOCK);
    const commands: Command[] = [];
    let literals = start;
    let lastDistance = ring[0];
    for (let at = start; at < end;) {
      let m = matcher.find(at, end, lastDistance);
      if (!m) { at++; continue; }
      // A clearly better repeat one byte later is worth one more literal.
      while (m.copy < GOOD_MATCH) {
        const next = matcher.find(at + 1, end, lastDistance);
        if (!next || next.score <= m.score + 6) break;
        m = next;
        at++;
      }
      commands.push({ insert: at - literals, copy: m.copy, distance: m.distance });
      lastDistance = m.distance;
      at += m.copy;
      literals = at;
    }
    if (literals < end) commands.push({ insert: end - literals, copy: 0, distance: 0 });

    const mark = w.mark();
    const before = w.size;
    const nextRing = [...ring];
    writeBlock(w, data, start, end, commands, nextRing);
    if (w.size - before <= end - start) { ring = nextRing; continue; }
    // Not compressible: the plain bytes.
    w.rewind(mark);
    const length = end - start - 1;
    const nibbles = length < 1 << 16 ? 4 : 5;
    w.write(1, 0);
    w.write(2, nibbles - 4);
    w.write(4 * nibbles, length);
    w.write(1, 1);
    w.align();
    w.bytes(data.subarray(start, end));
  }
  w.write(2, 3); // an empty last block
  return w.finish();
}
