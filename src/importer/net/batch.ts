/**
 * Bedrock batch framing: `0xfe` (or `0x00 0xfe` on some builds), a compression header,
 * then repeated `[varint length][packet]`.
 *
 * Node only (zlib). Snappy is not implemented because the vanilla server accepts zlib and
 * the importer never needs to send it; decoding a Snappy batch throws with a clear message.
 */
import { deflateRawSync, deflateSync, inflateRawSync, inflateSync } from 'node:zlib';
import { Reader, Writer, concat } from './bytes.ts';

export const BATCH_HEADER = 0xfe;

export const Compression = { none: 0xff, zlib: 0x00, snappy: 0x01 } as const;

export interface BatchOptions {
  compression?: number;
  /**
   * `vanilla`：标准 Bedrock（BDS / 公开服，协议 >= 818）的批次形态。
   *   协商前：`0xFE | [varint 长度][包]...`（**没有**压缩字节，也没有总长度）
   *   协商后：`0xFE | alg | deflate([varint 长度][包]...)`（alg 0 = deflate，255 = 不压缩）
   * 网易那条线是 `0xFE | alg | varint 总长度 | ...`，两者不能混。
   */
  batchStyle?: 'netease' | 'vanilla';
  /** 原版服的 alg=0 到底带不带 zlib 头（实测用）：`raw` 用不含头的 deflate。 */
  rawDeflate?: boolean;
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
  if (o.batchStyle === 'vanilla') {
    if ((o.compression ?? Compression.none) === Compression.none) {
      return concat(new Uint8Array([BATCH_HEADER]), raw);
    }
    const packed = new Uint8Array(o.rawDeflate ? deflateRawSync(raw) : deflateSync(raw));
    return concat(new Uint8Array([BATCH_HEADER, o.compression ?? Compression.zlib]), packed);
  }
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
  } else {
    // 原版服（实测 1.21.94）在开始压缩之前发的是 `<0xFE><varint 长度><原始包>`：
    // 头后面**没有压缩算法字节**。按"无压缩、带长度"再解一次，解不通才回到 zlib 分支。
    try {
      const ir = new Reader(payload.subarray(r.off));
      const packets: Uint8Array[] = [];
      while (ir.remaining > 0) packets.push(ir.bytes(ir.varint()));
      return { packets, compression: Compression.none };
    } catch {
      /* 可能是真的压缩批次，走下面的路径 */
    }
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
  // 解压之后的分包必须**恰好**吃完，否则说明长度前缀的位置判断错了（带/不带总长度）。
  // 所以把"解压 + 分包"当成一个整体来试，而不是只看解压是否成功。
  const attempt = (skipVarint: boolean, raw: boolean): DecodedBatch | null => {
    const data = peekRest(payload, afterHeader, skipVarint);
    let plain: Uint8Array;
    try {
      plain = raw ? new Uint8Array(inflateRawSync(data)) : new Uint8Array(inflateSync(data));
    } catch {
      return null;
    }
    try {
      return { packets: splitPackets(plain), compression };
    } catch {
      return null;
    }
  };
  for (const skipVarint of [false, true]) {
    for (const raw of [false, true]) {
      const out = attempt(skipVarint, raw);
      if (out) return out;
    }
  }
  const head16 = Array.from(payload.subarray(0, 24), (b) => b.toString(16).padStart(2, '0')).join(' ');
  throw new RangeError(`the compressed batch could not be unpacked head=${head16} len=${payload.length}`);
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

const tryInflateRaw = (data: Uint8Array): { ok: true; raw: Uint8Array } | { ok: false; error: string } => {
  try {
    return { ok: true, raw: new Uint8Array(inflateRawSync(data)) };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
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
