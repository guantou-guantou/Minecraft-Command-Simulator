/**
 * MessagePack, the subset NetEase's custom channel uses.
 *
 * Only what a PyRpc frame carries: nil, bool, ints, floats, str, bin, array, map.
 * Ext types are rejected on purpose - a silent wrong decode is worse than an error.
 */

export class MsgpackError extends Error {}

export const encodeMsgpack = (value: unknown): Uint8Array => {
  const parts: Uint8Array[] = [];
  write(value, parts);
  return concat(parts);
};

const concat = (parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const u8 = (n: number) => new Uint8Array([n & 0xff]);
const u16 = (n: number) => new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
const u32 = (n: number) => new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function write(value: unknown, out: Uint8Array[]) {
  if (value === null || value === undefined) {
    out.push(u8(0xc0));
    return;
  }
  switch (typeof value) {
    case 'boolean':
      out.push(u8(value ? 0xc3 : 0xc2));
      return;
    case 'number':
      writeNumber(value, out);
      return;
    case 'string': {
      const bytes = textEncoder.encode(value);
      out.push(lengthHeader(bytes.length, 0xa0, 0xd9, 0xda, 0xdb), bytes);
      return;
    }
    case 'object': {
      if (value instanceof Uint8Array) {
        out.push(lengthHeader(value.length, -1, 0xc4, 0xc5, 0xc6), value);
        return;
      }
      if (Array.isArray(value)) {
        out.push(lengthHeader(value.length, 0x90, -1, 0xdc, 0xdd));
        for (const item of value) write(item, out);
        return;
      }
      const entries = Object.entries(value as Record<string, unknown>);
      out.push(lengthHeader(entries.length, 0x80, -1, 0xde, 0xdf));
      for (const [k, v] of entries) {
        write(k, out);
        write(v, out);
      }
      return;
    }
    default:
      throw new MsgpackError(`cannot encode a ${typeof value}`);
  }
}

function writeNumber(v: number, out: Uint8Array[]) {
  if (!Number.isFinite(v)) throw new MsgpackError(`cannot encode ${v}`);
  if (Number.isInteger(v)) {
    if (v >= 0 && v < 0x80) return void out.push(u8(v));
    if (v < 0 && v >= -32) return void out.push(u8(v + 256));
    if (v >= 0 && v <= 0xff) return void out.push(u8(0xcc), u8(v));
    if (v >= 0 && v <= 0xffff) return void out.push(u8(0xcd), u16(v));
    if (v >= 0 && v <= 0xffffffff) return void out.push(u8(0xce), u32(v));
    if (v >= -0x80 && v < 0) return void out.push(u8(0xd0), u8(v + 256));
    if (v >= -0x8000 && v < 0) return void out.push(u8(0xd1), u16(v + 0x10000));
    if (v >= -0x80000000 && v < 0) return void out.push(u8(0xd2), u32(v >>> 0));
    // Larger integers than 32 bits go out as float64; the wire accepts it and no field needs it.
  }
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, v);
  out.push(u8(0xcb), new Uint8Array(buf));
}

const lengthHeader = (n: number, fixBase: number, code8: number, code16: number, code32: number): Uint8Array => {
  if (fixBase >= 0 && n <= 15) return u8(fixBase + n);
  if (code8 >= 0 && n <= 0xff) return concat([u8(code8), u8(n)]);
  if (n <= 0xffff) return concat([u8(code16), u16(n)]);
  return concat([u8(code32), u32(n)]);
};

export function decodeMsgpack(bytes: Uint8Array): unknown {
  const r = new MsgReader(bytes);
  const value = r.read();
  return value;
}

class MsgReader {
  private view: DataView;
  off = 0;
  private buf: Uint8Array;

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private need(n: number) {
    if (this.off + n > this.buf.length) throw new MsgpackError(`msgpack: read past the end (${n} bytes)`);
  }

  private take(n: number): Uint8Array {
    this.need(n);
    const out = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return out;
  }

  read(): unknown {
    this.need(1);
    const b = this.buf[this.off++];
    if (b < 0x80) return b;
    if (b >= 0xe0) return b - 256;
    if (b >= 0xa0 && b <= 0xbf) return textDecoder.decode(this.take(b & 0x1f));
    if (b >= 0x90 && b <= 0x9f) return this.readArray(b & 0x0f);
    if (b >= 0x80 && b <= 0x8f) return this.readMap(b & 0x0f);
    switch (b) {
      case 0xc0:
        return null;
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xc4:
        return this.take(this.u8at());
      case 0xc5:
        return this.take(this.u16at());
      case 0xc6:
        return this.take(this.u32at());
      case 0xca:
        this.need(4);
        return (this.off += 4, this.view.getFloat32(this.off - 4));
      case 0xcb:
        this.need(8);
        return (this.off += 8, this.view.getFloat64(this.off - 8));
      case 0xcc:
        this.need(1);
        return this.buf[this.off++];
      case 0xcd:
        return this.u16at();
      case 0xce:
        return this.u32at();
      case 0xcf: {
        this.need(8);
        const v = this.view.getBigUint64(this.off);
        this.off += 8;
        return Number(v);
      }
      case 0xd0: {
        this.need(1);
        const v = this.buf[this.off++];
        return v > 127 ? v - 256 : v;
      }
      case 0xd1: {
        this.need(2);
        const v = this.view.getInt16(this.off);
        this.off += 2;
        return v;
      }
      case 0xd2: {
        this.need(4);
        const v = this.view.getInt32(this.off);
        this.off += 4;
        return v;
      }
      case 0xd3: {
        this.need(8);
        const v = this.view.getBigInt64(this.off);
        this.off += 8;
        return Number(v);
      }
      case 0xd9:
        return textDecoder.decode(this.take(this.u8at()));
      case 0xda:
        return textDecoder.decode(this.take(this.u16at()));
      case 0xdb:
        return textDecoder.decode(this.take(this.u32at()));
      case 0xdc:
        return this.readArray(this.u16at());
      case 0xdd:
        return this.readArray(this.u32at());
      case 0xde:
        return this.readMap(this.u16at());
      case 0xdf:
        return this.readMap(this.u32at());
      default:
        throw new MsgpackError(`msgpack: unsupported type byte 0x${b.toString(16)}`);
    }
  }

  private readArray(n: number): unknown[] {
    const out: unknown[] = [];
    for (let i = 0; i < n; i++) out.push(this.read());
    return out;
  }

  private readMap(n: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      const key = this.read();
      out[typeof key === 'string' ? key : String(key)] = this.read();
    }
    return out;
  }

  private u8at() {
    this.need(1);
    return this.buf[this.off++];
  }

  private u16at() {
    this.need(2);
    const v = this.view.getUint16(this.off);
    this.off += 2;
    return v;
  }

  private u32at() {
    this.need(4);
    const v = this.view.getUint32(this.off);
    this.off += 4;
    return v;
  }
}
