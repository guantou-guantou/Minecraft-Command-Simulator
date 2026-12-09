/**
 * Batch framing for a NetEase rental server: `0xfe` followed directly by bytes of the
 * connection-wide deflate stream. No algorithm byte, no per-batch length prefix.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { Reader } from '../net/bytes.ts';
import { NeteaseDeflate, NeteaseDeflateIndependent } from './compression.ts';

export const NETEASE_BATCH_HEADER = 0xfe;

export type CompressionMode = 'none' | 'deflate';

export class NeteaseBatcher {
  private readonly deflate: NeteaseDeflate;
  /**
   * Before the server answers RequestNetworkSettings nothing is compressed; afterwards the
   * NetEase build switches to one continuous deflate stream (algorithm 2).
   */
  private mode: CompressionMode = 'none';
  /** Bytes of a packet that has not fully arrived yet. */
  private leftover = new Uint8Array(0);

  constructor(deflate: NeteaseDeflate = new NeteaseDeflate()) {
    this.deflate = deflate;
  }

  setMode(mode: CompressionMode) {
    this.mode = mode;
  }

  get compressionMode() {
    return this.mode;
  }

  async encode(packets: Uint8Array[]): Promise<Uint8Array> {
    const inner: number[] = [];
    for (const p of packets) {
      const len = varint(p.length);
      inner.push(...len, ...p);
    }
    const raw = new Uint8Array(inner);
    const body = this.mode === 'deflate' ? await this.deflate.compress(raw) : raw;
    const out = new Uint8Array(1 + body.length);
    out[0] = NETEASE_BATCH_HEADER;
    out.set(body, 1);
    return out;
  }

  async decode(payload: Uint8Array): Promise<Uint8Array[]> {
    if (payload[0] !== NETEASE_BATCH_HEADER) throw new RangeError(`not a NetEase batch: first byte 0x${payload[0].toString(16)}`);
    const raw = this.mode === 'deflate' ? await this.deflate.decompress(payload.subarray(1)) : payload.subarray(1);
    const combined = this.leftover.length ? concat(this.leftover, raw) : raw;
    if (process.env.NC_INFLATE_DUMP) {
      const dir = process.env.NC_INFLATE_DUMP;
      mkdirSync(dir, { recursive: true });
      const n = readdirSync(dir).length;
      writeFileSync(`${dir}/inflate-${String(n).padStart(3, '0')}.hex`, Buffer.from(combined).toString('hex'));
    }
    const r = new Reader(combined);
    const packets: Uint8Array[] = [];
    while (r.remaining > 0) {
      const before = r.off;
      let length: number;
      try {
        length = r.varint();
      } catch {
        r.off = before;
        break;
      }
      if (length > r.remaining) {
        r.off = before;
        break;
      }
      packets.push(r.bytes(length));
    }
    this.leftover = new Uint8Array(combined.subarray(r.off));
    return packets;
  }

  close() {
    this.deflate.close();
  }
}

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
};

const varint = (n: number): number[] => {
  const out: number[] = [];
  let v = n;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
};
