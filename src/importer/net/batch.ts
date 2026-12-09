/**
 * Bedrock batch framing: `0xfe` (or `0x00 0xfe` on some builds), a compression header,
 * then repeated `[varint length][packet]`.
 *
 * Node only (zlib). Snappy is not implemented because the vanilla server accepts zlib and
 * the importer never needs to send it; decoding a Snappy batch throws with a clear message.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { Reader, Writer, concat } from './bytes.ts';

export const BATCH_HEADER = 0xfe;

export const Compression = { none: 0xff, zlib: 0x00, snappy: 0x01 } as const;

export interface BatchOptions {
  compression?: number;
  /** How the length after the compression byte is read. Current versions write it; older ones do not. */
  lengthPrefix?: 'varint' | 'none';
}

export function encodeBatch(packets: Uint8Array[], o: BatchOptions = {}): Uint8Array {
  const inner = new Writer();
  for (const p of packets) {
    inner.varint(p.length);
    inner.bytes(p);
  }
  const raw = inner.end();
  const compression = o.compression ?? Compression.zlib;
  if (compression === Compression.none) {
    return concat(new Uint8Array([BATCH_HEADER, Compression.none]), raw);
  }
  if (compression !== Compression.zlib) throw new Error(`compression ${compression} cannot be written (only none and zlib)`);
  const packed = new Uint8Array(deflateSync(raw));
  const w = new Writer().u8(BATCH_HEADER).u8(Compression.zlib);
  if ((o.lengthPrefix ?? 'varint') === 'varint') w.varint(raw.length);
  return concat(w.end(), packed);
}

export interface DecodedBatch {
  packets: Uint8Array[];
  compression: number;
}

export function decodeBatch(payload: Uint8Array): DecodedBatch {
  const r = new Reader(payload);
  let head = r.u8();
  if (head === 0x00) head = r.u8(); // a few console builds prefix 0x00
  if (head !== BATCH_HEADER) throw new RangeError(`not a batch: first byte 0x${head.toString(16)}`);
  let compression: number = Compression.zlib;
  const next = r.buf[r.off];
  if (next === Compression.zlib || next === Compression.snappy || next === Compression.none) {
    compression = r.u8();
  }
  if (compression === Compression.snappy) throw new Error('snappy batches are not supported; the server sent one, so it expects snappy');
  if (compression === Compression.none) {
    const ir = new Reader(r.rest());
    const packets: Uint8Array[] = [];
    while (ir.remaining > 0) packets.push(ir.bytes(ir.varint()));
    return { packets, compression };
  }
  // The length after the compression byte is a hint; some builds omit it. Try in order:
  // with the length, without it, then raw deflate without a zlib wrapper.
  const afterHeader = r.off;
  const withLength = tryInflate(peekRest(payload, afterHeader, true));
  if (withLength.ok) return { packets: splitPackets(withLength.raw), compression };
  const withoutLength = tryInflate(peekRest(payload, afterHeader, false));
  if (withoutLength.ok) return { packets: splitPackets(withoutLength.raw), compression };
  throw new RangeError(`the compressed batch could not be unpacked (${withLength.error})`);
}

const peekRest = (payload: Uint8Array, from: number, skipVarint: boolean): Uint8Array => {
  const r = new Reader(payload.subarray(from));
  if (skipVarint) {
    try {
      r.varint();
    } catch {
      return payload.subarray(from);
    }
  }
  return payload.subarray(from + r.off);
};

const tryInflate = (data: Uint8Array): { ok: true; raw: Uint8Array } | { ok: false; error: string } => {
  try {
    return { ok: true, raw: new Uint8Array(inflateSync(data)) };
  } catch (err) {
    try {
      return { ok: true, raw: new Uint8Array(inflateSync(data, { windowBits: -15 })) };
    } catch {
      return { ok: false, error: (err as Error).message };
    }
  }
};

const splitPackets = (raw: Uint8Array): Uint8Array[] => {
  const ir = new Reader(raw);
  const packets: Uint8Array[] = [];
  while (ir.remaining > 0) packets.push(ir.bytes(ir.varint()));
  return packets;
};
