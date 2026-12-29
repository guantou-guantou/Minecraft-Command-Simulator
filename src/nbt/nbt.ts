/** Bedrock NBT: little endian, as used by .mcstructure files (no header, no compression). */
export type Nbt =
  | { t: 'byte'; v: number }
  | { t: 'short'; v: number }
  | { t: 'int'; v: number }
  | { t: 'long'; v: bigint }
  | { t: 'float'; v: number }
  | { t: 'double'; v: number }
  | { t: 'string'; v: string }
  | { t: 'bytes'; v: number[] }
  | { t: 'ints'; v: number[] }
  | { t: 'longs'; v: bigint[] }
  /** `packed`: only from `readNbt(bytes, { packIntsAt })`, for a long list of ints at that place; `v` is empty then, and `writeNbt` does not know it. */
  | { t: 'list'; of: TagId; v: Nbt[]; packed?: Int32Array }
  | { t: 'compound'; v: Record<string, Nbt> };

export type TagId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

const ID: Record<Nbt['t'], TagId> = {
  byte: 1, short: 2, int: 3, long: 4, float: 5, double: 6, bytes: 7, string: 8, list: 9, compound: 10, ints: 11, longs: 12,
};
const NAME: Record<number, Nbt['t']> = Object.fromEntries(Object.entries(ID).map(([k, v]) => [v, k])) as Record<number, Nbt['t']>;

export const tagId = (n: Nbt): TagId => ID[n.t];

export const byte = (v: number): Nbt => ({ t: 'byte', v });
export const short = (v: number): Nbt => ({ t: 'short', v });
export const int = (v: number): Nbt => ({ t: 'int', v });
export const long = (v: bigint | number): Nbt => ({ t: 'long', v: BigInt(v) });
export const float = (v: number): Nbt => ({ t: 'float', v });
export const double = (v: number): Nbt => ({ t: 'double', v });
export const string = (v: string): Nbt => ({ t: 'string', v });
export const compound = (v: Record<string, Nbt>): Nbt => ({ t: 'compound', v });
export const list = (of: TagId, v: Nbt[]): Nbt => ({ t: 'list', of, v });

const utf8 = new TextEncoder();

export class NbtWriter {
  private bytes = new Uint8Array(1024);
  private view = new DataView(this.bytes.buffer);
  private at = 0;
  /** Makes room for `n` more bytes and returns where they start. */
  private take(n: number): number {
    const at = this.at;
    this.at += n;
    if (this.at > this.bytes.length) {
      const grown = new Uint8Array(Math.max(this.at, this.bytes.length * 2));
      grown.set(this.bytes.subarray(0, at));
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    return at;
  }
  // `take` can replace the view, so it has to run before the view is read.
  private u8(n: number) {
    const at = this.take(1);
    this.bytes[at] = n & 0xff;
  }
  private i32(n: number) {
    const at = this.take(4);
    this.view.setInt32(at, n, true);
  }
  private i64(n: bigint) {
    const at = this.take(8);
    this.view.setBigInt64(at, n, true);
  }
  private str(s: string) {
    const b = utf8.encode(s);
    const at = this.take(2 + b.length);
    this.view.setUint16(at, b.length, true);
    this.bytes.set(b, at + 2);
  }
  private payload(n: Nbt): void {
    switch (n.t) {
      case 'byte': return this.u8(n.v);
      case 'short': {
        const at = this.take(2);
        return this.view.setInt16(at, n.v, true);
      }
      case 'int': return this.i32(n.v);
      case 'long': return this.i64(n.v);
      case 'float': {
        const at = this.take(4);
        return this.view.setFloat32(at, n.v, true);
      }
      case 'double': {
        const at = this.take(8);
        return this.view.setFloat64(at, n.v, true);
      }
      case 'string': return this.str(n.v);
      case 'bytes':
        this.i32(n.v.length);
        for (const b of n.v) this.u8(b);
        return;
      case 'ints':
        this.i32(n.v.length);
        for (const i of n.v) this.i32(i);
        return;
      case 'longs':
        this.i32(n.v.length);
        for (const i of n.v) this.i64(i);
        return;
      case 'list':
        this.u8(n.v.length ? tagId(n.v[0]) : n.of);
        this.i32(n.v.length);
        for (const item of n.v) this.payload(item);
        return;
      case 'compound':
        for (const [k, child] of Object.entries(n.v)) {
          this.u8(tagId(child));
          this.str(k);
          this.payload(child);
        }
        this.u8(0);
    }
  }
  write(root: Nbt, name = ''): Uint8Array {
    this.at = 0;
    this.u8(tagId(root));
    this.str(name);
    this.payload(root);
    return this.bytes.slice(0, this.at);
  }
}

export class NbtError extends Error {}

/** Lists of ints from this length on are packed at the place the reader is asked to. */
const PACK_FROM = 1024;

export interface ReadOptions {
  /**
   * Keeps the long lists of ints in the list at this path (compound keys from the root) as an Int32Array: an object
   * per number costs gigabytes in a structure file of some 100 MB. Lists anywhere else, such as in the data of a
   * block, are read as usual, because everything that reads or writes them expects their items in `v`.
   */
  packIntsAt?: readonly string[];
}

class Reader {
  at = 0;
  view: DataView;
  bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  need(n: number) {
    if (this.at + n > this.bytes.length) throw new NbtError(`Unexpected end of data at byte ${this.at}`);
  }
  u8() {
    this.need(1);
    return this.bytes[this.at++];
  }
  i8() {
    this.need(1);
    return this.view.getInt8(this.at++);
  }
  i16() {
    this.need(2);
    const v = this.view.getInt16(this.at, true);
    this.at += 2;
    return v;
  }
  i32() {
    this.need(4);
    const v = this.view.getInt32(this.at, true);
    this.at += 4;
    return v;
  }
  i64() {
    this.need(8);
    const v = this.view.getBigInt64(this.at, true);
    this.at += 8;
    return v;
  }
  f32() {
    this.need(4);
    const v = this.view.getFloat32(this.at, true);
    this.at += 4;
    return v;
  }
  f64() {
    this.need(8);
    const v = this.view.getFloat64(this.at, true);
    this.at += 8;
    return v;
  }
  str() {
    const n = this.view.getUint16((this.need(2), this.at), true);
    this.at += 2;
    this.need(n);
    const s = new TextDecoder().decode(this.bytes.subarray(this.at, this.at + n));
    this.at += n;
    return s;
  }
  count() {
    const n = this.i32();
    if (n < 0 || n > this.bytes.length) throw new NbtError(`Bad length ${n} at byte ${this.at}`);
    return n;
  }
  ints(n: number): Int32Array {
    this.need(n * 4);
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++, this.at += 4) out[i] = this.view.getInt32(this.at, true);
    return out;
  }
  /** `pack`: the keys that still lead to the lists to pack; empty in the list that holds them, undefined off the path. */
  payload(id: number, depth: number, pack?: readonly string[]): Nbt {
    if (depth > 512) throw new NbtError('NBT nested too deeply');
    switch (id) {
      case 1: return { t: 'byte', v: this.i8() };
      case 2: return { t: 'short', v: this.i16() };
      case 3: return { t: 'int', v: this.i32() };
      case 4: return { t: 'long', v: this.i64() };
      case 5: return { t: 'float', v: this.f32() };
      case 6: return { t: 'double', v: this.f64() };
      case 7: return { t: 'bytes', v: Array.from({ length: this.count() }, () => this.i8()) };
      case 8: return { t: 'string', v: this.str() };
      case 9: {
        const of = this.u8();
        const n = this.count();
        if (of === 0 && n > 0) throw new NbtError('List of end tags');
        const here = pack?.length === 0 ? pack : undefined;
        if (here && of === 3 && n >= PACK_FROM) return { t: 'list', of, v: [], packed: this.ints(n) };
        return { t: 'list', of: of as TagId, v: Array.from({ length: n }, () => this.payload(of, depth + 1, here)) };
      }
      case 10: {
        const v: Record<string, Nbt> = {};
        for (;;) {
          const t = this.u8();
          if (t === 0) break;
          const k = this.str();
          v[k] = this.payload(t, depth + 1, pack?.length && pack[0] === k ? pack.slice(1) : undefined);
        }
        return { t: 'compound', v };
      }
      case 11: return { t: 'ints', v: Array.from({ length: this.count() }, () => this.i32()) };
      case 12: return { t: 'longs', v: Array.from({ length: this.count() }, () => this.i64()) };
      default: throw new NbtError(`Unknown tag type ${id} at byte ${this.at - 1}`);
    }
  }
}

/** Reads one named root tag from the start of `bytes` and tells how many bytes it took. */
export function readNbtPrefix(bytes: Uint8Array, options?: ReadOptions): { name: string; value: Nbt; length: number } {
  const r = new Reader(bytes);
  const id = r.u8();
  if (id !== 10) throw new NbtError(`Expected a compound at the root, found tag ${id}`);
  const name = r.str();
  const value = r.payload(id, 0, options?.packIntsAt);
  return { name, value, length: r.at };
}

/** Reads one named root tag. */
export function readNbt(bytes: Uint8Array, options?: ReadOptions): { name: string; value: Nbt } {
  const { name, value } = readNbtPrefix(bytes, options);
  return { name, value };
}

export const writeNbt = (root: Nbt, name = ''): Uint8Array => new NbtWriter().write(root, name);

export { NAME as TAG_NAMES };

/** Compact text form for debugging and tests. */
export function dump(n: Nbt, depth = 0, max = 6): string {
  const pad = '  '.repeat(depth);
  switch (n.t) {
    case 'compound':
      return `{\n${Object.entries(n.v).map(([k, c]) => `${pad}  ${k}: ${dump(c, depth + 1, max)}`).join('\n')}\n${pad}}`;
    case 'list':
      return `[${n.v.length}x ${NAME[n.of] ?? n.of}]${n.v.length && n.v.length <= max ? ` [${n.v.map((c) => dump(c, depth + 1, max)).join(', ')}]` : n.v.length ? ` first=${dump(n.v[0], depth + 1, max)}` : ''}`;
    case 'bytes': case 'ints': return `${n.t}(${n.v.length})`;
    case 'longs': return `longs(${n.v.length})`;
    case 'string': return JSON.stringify(n.v);
    case 'long': return `${n.v}L`;
    default: return `${n.v}${n.t === 'byte' ? 'b' : n.t === 'short' ? 's' : n.t === 'float' ? 'f' : ''}`;
  }
}