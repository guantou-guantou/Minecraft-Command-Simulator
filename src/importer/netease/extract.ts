/**
 * Recovers a working session (chain + client data) from a packet capture of a real client.
 *
 * The Login batch is one continuous deflate stream split over several datagrams; this walks the
 * capture in order, reassembles the fragments, inflates the stream and pulls the two
 * little-endian int32 blobs out of the Login packet.
 */
import { Reader } from '../net/bytes.ts';
import { decodeDatagram } from '../net/raknet.ts';
import type { Frame } from '../pcap.ts';
import { NeteaseDeflate } from './compression.ts';

export interface ExtractedSession {
  chain: string[];
  clientData: string;
  displayName: string;
  uuid: string;
  /** Numeric NetEase uid from the chain's extraData; the handshake needs it. */
  uid: string;
}

/**
 * Picks the client->server flow that carries the login, drops RakNet retransmissions (same
 * reliable index seen twice) and reassembles split batches in reliable-index order.
 */
function clientStreams(frames: Frame[]): Uint8Array[] {
  const client = frames.find((f) => f.payload[0] === 0x05)?.src ?? null;
  const decoded: { start: number; body: Uint8Array; split?: { id: number; index: number; count: number } }[] = [];
  const seen = new Set<number>();
  const splits = new Map<number, { count: number; start: number; parts: Map<number, Uint8Array> }>();

  for (const frame of frames) {
    if (client && frame.src !== client) continue;
    const b = frame.payload;
    if (b[0] !== 0x84) continue;
    let datagram;
    try {
      datagram = decodeDatagram(b);
    } catch {
      continue;
    }
    if (!datagram) continue;
    for (const p of datagram.packets) {
      if (seen.has(p.reliableIndex)) continue; // retransmission of a packet we already have
      seen.add(p.reliableIndex);
      if (p.split) {
        let entry = splits.get(p.split.id);
        if (!entry) {
          entry = { count: p.split.count, start: p.reliableIndex, parts: new Map() };
          splits.set(p.split.id, entry);
        }
        entry.parts.set(p.split.index, p.body);
        continue;
      }
      decoded.push({ start: p.reliableIndex, body: p.body });
    }
  }

  if (process.env.NC_DEBUG && splits.size) {
    for (const [id, e] of splits) process.stderr.write(`[extract] split id=${id} parts=${e.parts.size}/${e.count} sizes=[${[...e.parts.values()].map((p) => p.length).join(',')}]\n`);
  }
  for (const entry of splits.values()) {
    if (entry.parts.size !== entry.count) continue;
    const ordered: Uint8Array[] = [];
    for (let i = 0; i < entry.count; i++) ordered.push(entry.parts.get(i)!);
    const total = ordered.reduce((n, x) => n + x.length, 0);
    const whole = new Uint8Array(total);
    let at = 0;
    for (const part of ordered) {
      whole.set(part, at);
      at += part.length;
    }
    decoded.push({ start: entry.start, body: whole });
  }

  return decoded
    .sort((a, b) => a.start - b.start)
    .map((c) => c.body)
    .filter((body) => body.length > 0 && body[0] === 0xfe && !isPlainBatch(body));
}

/** True for a batch that is NOT compressed (only RequestNetworkSettings goes out that way). */
function isPlainBatch(body: Uint8Array): boolean {
  if (body.length < 6) return false;
  let at = 1;
  let len = 0;
  let shift = 0;
  while (at < body.length) {
    const byte = body[at++];
    len |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) break;
    shift += 7;
  }
  // A plain batch is length-delimited exactly and starts with a known packet id; compressed
  // bytes never satisfy both by accident.
  return at + len === body.length && (body[at] === 0xc1 || body[at] === 0x01);
}

export async function extractLogin(frames: Frame[]): Promise<ExtractedSession | null> {
  const chunks = clientStreams(frames);
  if (process.env.NC_DEBUG) {
    process.stderr.write(`[extract] ${chunks.length} chunks, sizes ${chunks.slice(0, 10).map((c) => c.length).join(',')}\n`);
    for (const [i, c] of chunks.slice(0, 4).entries()) process.stderr.write(`[extract] chunk${i} ${Buffer.from(c.subarray(0, 24)).toString('hex')}\n`);
  }
  if (!chunks.length) return null;
  // Feed the stream one batch at a time and stop as soon as the Login packet appears: after the
  // handshake the payloads are encrypted and would corrupt the inflate.
  const deflate = new NeteaseDeflate();
  const produced: Uint8Array[] = [];
  try {
    for (const chunk of chunks) {
      let out: Uint8Array;
      try {
        out = await deflate.decompress(chunk.subarray(1));
      } catch (err) {
        if (process.env.NC_DEBUG) process.stderr.write(`[extract] inflate failed at chunk ${produced.length}: ${(err as Error).message}\n`);
        break; // encrypted or unrelated tail
      }
      produced.push(out);
      const login = findLogin(Buffer.concat(produced.map((r) => Buffer.from(r))));
      if (login) return parseLogin(login);
    }
  } finally {
    deflate.close();
  }
  const login = findLogin(Buffer.concat(produced.map((r) => Buffer.from(r))));
  return login ? parseLogin(login) : null;
}

/** Walks the batch's length-prefixed packets and returns the Login one (id 0x01). */
function findLogin(inner: Buffer): Uint8Array | null {
  let at = 0;
  while (at < inner.length) {
    const start = at;
    let len = 0;
    let shift = 0;
    let byte = 0;
    do {
      if (at >= inner.length) return null;
      byte = inner[at++];
      len |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    if (len <= 0 || at + len > inner.length) return null;
    if (inner[at] === 0x01) return new Uint8Array(inner.subarray(at, at + len));
    at += len;
    void start;
  }
  return null;
}

export function parseLogin(packet: Uint8Array): ExtractedSession | null {
  const r = new Reader(packet);
  if (r.u8() !== 0x01) return null;
  r.u32be(); // protocol
  const bodyLength = r.varint();
  const body = r.bytes(bodyLength);
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const headLen = view.getInt32(0, true);
  const head = JSON.parse(Buffer.from(body.subarray(4, 4 + headLen)).toString('utf8')) as { Certificate?: string };
  const tailLen = view.getInt32(4 + headLen, true);
  const clientData = Buffer.from(body.subarray(8 + headLen, 8 + headLen + tailLen)).toString('utf8');
  const chainJson = typeof head.Certificate === 'string' ? head.Certificate : JSON.stringify(head.Certificate);
  const parsed = JSON.parse(chainJson) as { chain?: string[] };
  if (!Array.isArray(parsed.chain)) return null;
  const identity = readIdentity(parsed.chain);
  return { chain: parsed.chain, clientData, ...identity };
}

function readIdentity(chain: string[]): { displayName: string; uuid: string; uid: string } {
  for (const token of chain) {
    const parts = token.split('.');
    if (parts.length !== 3) continue;
    try {
      const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as {
        extraData?: { displayName?: string; identity?: string; uid?: number };
      };
      if (payload.extraData?.displayName) {
        const uid = payload.extraData.uid;
        return {
          displayName: payload.extraData.displayName,
          uuid: payload.extraData.identity ?? '',
          uid: typeof uid === 'number' ? String(uid) : '',
        };
      }
    } catch {
      /* skip a token we cannot read */
    }
  }
  return { displayName: '', uuid: '', uid: '' };
}
