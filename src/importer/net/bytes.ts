/** Byte readers and writers shared by the RakNet and Bedrock layers. Pure: no Node, DOM or Electron globals. */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export class Reader {
  readonly buf: Uint8Array;
  readonly view: DataView;
  off = 0;

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get remaining() {
    return this.buf.length - this.off;
  }

  private need(n: number) {
    if (this.off + n > this.buf.length) throw new RangeError(`read of ${n} bytes past the end (${this.remaining} left)`);
  }

  u8() {
    this.need(1);
    return this.buf[this.off++];
  }

  i8() {
    const v = this.u8();
    return v > 127 ? v - 256 : v;
  }

  bool() {
    return this.u8() !== 0;
  }

  u16be() {
    this.need(2);
    const v = this.view.getUint16(this.off);
    this.off += 2;
    return v;
  }

  u16le() {
    this.need(2);
    const v = this.view.getUint16(this.off, true);
    this.off += 2;
    return v;
  }

  i32be() {
    this.need(4);
    const v = this.view.getInt32(this.off);
    this.off += 4;
    return v;
  }

  u32be() {
    this.need(4);
    const v = this.view.getUint32(this.off);
    this.off += 4;
    return v;
  }

  u24le() {
    this.need(3);
    const v = this.buf[this.off] | (this.buf[this.off + 1] << 8) | (this.buf[this.off + 2] << 16);
    this.off += 3;
    return v >>> 0;
  }

  u32le() {
    this.need(4);
    const v = this.view.getUint32(this.off, true);
    this.off += 4;
    return v;
  }

  i32le() {
    this.need(4);
    const v = this.view.getInt32(this.off, true);
    this.off += 4;
    return v;
  }

  f32le() {
    this.need(4);
    const v = this.view.getFloat32(this.off, true);
    this.off += 4;
    return v;
  }

  f64le() {
    this.need(8);
    const v = this.view.getFloat64(this.off, true);
    this.off += 8;
    return v;
  }

  u64be() {
    this.need(8);
    const v = this.view.getBigUint64(this.off);
    this.off += 8;
    return v;
  }

  u64le() {
    this.need(8);
    const v = this.view.getBigUint64(this.off, true);
    this.off += 8;
    return v;
  }

  /** Unsigned LEB128, at most five bytes (RakNet and Bedrock both use this). */
  varint() {
    let result = 0;
    for (let i = 0, shift = 0; i < 5; i++, shift += 7) {
      const b = this.u8();
      result |= (b & 0x7f) << shift;
      if (!(b & 0x80)) return result >>> 0;
    }
    throw new RangeError('varint longer than five bytes');
  }

  zigzag() {
    const v = this.varint();
    return (v >>> 1) ^ -(v & 1);
  }

  zigzag64() {
    const v = this.varint64();
    return (v >> 1n) ^ -(v & 1n);
  }

  varint64() {
    let result = 0n;
    for (let i = 0, shift = 0n; i < 10; i++, shift += 7n) {
      const b = this.u8();
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
    }
    throw new RangeError('varint64 longer than ten bytes');
  }

  str() {
    const n = this.varint();
    this.need(n);
    const s = textDecoder.decode(this.buf.subarray(this.off, this.off + n));
    this.off += n;
    return s;
  }

  bytes(n: number) {
    this.need(n);
    const b = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return b;
  }

  rest() {
    return this.bytes(this.remaining);
  }

  uuid() {
    const b = this.bytes(16);
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  /** A RakNet address string such as `127.0.0.1:19132`. */
  address() {
    const version = this.u8();
    if (version === 4) {
      const ip = this.bytes(4);
      const port = this.u16be();
      // RakNet stores IPv4 octets bitwise-inverted.
      return `${~ip[0] & 0xff}.${~ip[1] & 0xff}.${~ip[2] & 0xff}.${~ip[3] & 0xff}:${port}`;
    }
    if (version === 6) {
      this.need(2);
      const family = this.u16le();
      // 23 是 RakNet/JNI 里的 AF_INET6；原版 Linux 服写的是 10（glibc 的 AF_INET6）。
      if (family !== 23 && family !== 10) throw new RangeError(`unknown address family ${family}`);
      const port = this.u16be();
      const flow = this.u32le();
      void flow;
      const raw = this.bytes(16);
      this.need(4);
      const scope = this.u32le();
      void scope;
      const groups: string[] = [];
      for (let i = 0; i < 16; i += 2) groups.push(((raw[i] << 8) | raw[i + 1]).toString(16));
      return `[${groups.join(':')}]:${port}`;
    }
    throw new RangeError(`unknown address version ${version}`);
  }
}

export class Writer {
  private buf = new Uint8Array(64);
  private len = 0;

  private grow(n: number) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  get length() {
    return this.len;
  }

  u8(v: number) {
    this.grow(1);
    this.buf[this.len++] = v & 0xff;
    return this;
  }

  i8(v: number) {
    return this.u8(v < 0 ? v + 256 : v);
  }

  bool(v: boolean) {
    return this.u8(v ? 1 : 0);
  }

  u16be(v: number) {
    this.grow(2);
    new DataView(this.buf.buffer).setUint16(this.len, v & 0xffff);
    this.len += 2;
    return this;
  }

  u16le(v: number) {
    this.grow(2);
    new DataView(this.buf.buffer).setUint16(this.len, v & 0xffff, true);
    this.len += 2;
    return this;
  }

  u24le(v: number) {
    this.grow(3);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
    this.buf[this.len++] = (v >>> 16) & 0xff;
    return this;
  }

  u32le(v: number) {
    this.grow(4);
    new DataView(this.buf.buffer).setUint32(this.len, v >>> 0, true);
    this.len += 4;
    return this;
  }

  u64be(v: bigint) {
    this.grow(8);
    new DataView(this.buf.buffer).setBigUint64(this.len, BigInt.asUintN(64, v));
    this.len += 8;
    return this;
  }

  u32be(v: number) {
    this.grow(4);
    new DataView(this.buf.buffer).setUint32(this.len, v >>> 0);
    this.len += 4;
    return this;
  }

  f32le(v: number) {
    this.grow(4);
    new DataView(this.buf.buffer).setFloat32(this.len, v, true);
    this.len += 4;
    return this;
  }

  f64le(v: number) {
    this.grow(8);
    new DataView(this.buf.buffer).setFloat64(this.len, v, true);
    this.len += 8;
    return this;
  }

  u64le(v: bigint) {
    this.grow(8);
    new DataView(this.buf.buffer).setBigUint64(this.len, BigInt.asUintN(64, v), true);
    this.len += 8;
    return this;
  }

  varint(v: number) {
    let n = v >>> 0;
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n) b |= 0x80;
      this.u8(b);
    } while (n);
    return this;
  }

  zigzag(v: number) {
    return this.varint(((v << 1) ^ (v >> 31)) >>> 0);
  }

  zigzag64(v: bigint) {
    return this.varint64((BigInt.asUintN(64, v) << 1n) ^ (v < 0n ? -1n : 0n));
  }

  varint64(v: bigint) {
    let n = BigInt.asUintN(64, v);
    do {
      let b = Number(n & 0x7fn);
      n >>= 7n;
      if (n) b |= 0x80;
      this.u8(b);
    } while (n);
    return this;
  }

  str(s: string) {
    const b = textEncoder.encode(s);
    this.varint(b.length);
    this.bytes(b);
    return this;
  }

  bytes(b: Uint8Array) {
    this.grow(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
    return this;
  }

  uuid(u: string) {
    const hex = u.replace(/-/g, '');
    if (hex.length !== 32) throw new RangeError(`bad uuid ${u}`);
    for (let i = 0; i < 32; i += 2) this.u8(parseInt(hex.slice(i, i + 2), 16));
    return this;
  }

  end(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

export const fromHex = (s: string): Uint8Array => {
  const hex = s.replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export const concat = (...parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
