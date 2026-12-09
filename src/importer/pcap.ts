/**
 * Reads a packet capture of a Bedrock session and reports what is worth knowing without
 * leaking credentials: protocol version, login layout, the shape of the identity chain,
 * packet ids while plaintext, and the real command pacing (the E4 measurement).
 *
 * Classic pcap only (what `tcpdump -w` writes). Link layers: Ethernet, Linux cooked, raw IP.
 */
import { Reader } from './net/bytes.ts';
import { decodeBatch } from './net/batch.ts';
import { MAGIC, decodeDatagram, decodeOpenConnectionReply1, decodeOpenConnectionReply2 } from './net/raknet.ts';
import { readJwt } from './net/crypto.ts';

export interface CaptureEvent {
  t: number;
  dir: 'c2s' | 's2c';
  kind: string;
  id: number | null;
  bytes: number;
  note?: string;
  /** Payload hex, only when the caller asked for it (the handshake diff needs the raw bytes). */
  hex?: string;
}

export interface DetectedFlow {
  server: string;
  client: string;
  frames: number;
  bytes: number;
  /** How sure the detection is: handshake seen (3), RakNet magic (2), decodable datagram (1). */
  score: number;
}

export interface CaptureSummary {
  packets: number;
  datagrams: number;
  bytes: number;
  durationMs: number;
  server: string | null;
  client: string | null;
  protocolVersion: number | null;
  loginLayout: 'modern' | 'legacy' | null;
  mtu: number | null;
  /** Packet ids seen before the handshake turned everything into noise. */
  packetIds: Record<string, number>;
  /** Shape of the identity chain with every secret removed. */
  identity: RedactedIdentity | null;
  encryptedFrom: number | null;
  outbound: Traffic;
  inbound: Traffic;
  /** Datagrams per second, so the pacing of the real importer is visible. */
  peakOutboundPerSecond: number;
  pcapng: boolean;
  /** Every Bedrock-looking flow in the file, best first. Useful when the port is not 19132. */
  flows: DetectedFlow[];
}

export interface Traffic {
  datagrams: number;
  bytes: number;
  perSecond: number;
}

export interface RedactedIdentity {
  chainLength: number;
  /** Header/payload key paths, values replaced by their type. */
  keys: Record<string, string>;
  skinKeys: Record<string, string>;
  expiresAt: string | null;
  protocolVersionClaimed: number | null;
}

export interface Frame {
  t: number;
  src: string;
  dst: string;
  payload: Uint8Array;
}

const LINKTYPE = { ethernet: 1, raw: 101, linuxSll: 113, linuxSll2: 276 } as const;

export function readPcap(bytes: Uint8Array, headFrames?: number): { frames: Frame[]; pcapng: boolean } {
  if (bytes.length < 24) throw new Error('the file is too short to be a pcap');
  const magicBE = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  const magicLE = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  // pcapng starts with the Section Header Block type 0x0A0D0D0A.
  if (magicBE === 0x0a0d0d0a) return { frames: [], pcapng: true };
  let little = false;
  let nanos = false;
  if (magicLE === 0xa1b2c3d4) little = true;
  else if (magicLE === 0xa1b23c4d) {
    little = true;
    nanos = true;
  } else if (magicBE === 0xa1b2c3d4) little = false;
  else if (magicBE === 0xa1b23c4d) {
    little = false;
    nanos = true;
  } else throw new Error(`unknown pcap magic 0x${magicBE.toString(16)}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (off: number) => view.getUint32(off, little);
  const linkType = u32(20);
  const frames: Frame[] = [];
  let at = 24;
  while (at + 16 <= bytes.length) {
    if (headFrames !== undefined && frames.length >= headFrames) break;
    const sec = u32(at);
    const frac = u32(at + 4);
    const incl = u32(at + 8);
    at += 16;
    if (at + incl > bytes.length) break;
    const t = sec * 1000 + (nanos ? frac / 1e6 : frac / 1e3);
    const link = linkType as number;
    const frame = decodeLink(link, bytes.subarray(at, at + incl));
    if (frame) frames.push({ t, ...frame });
    at += incl;
  }
  return { frames, pcapng: false };
}

function decodeLink(link: number, buf: Uint8Array): { src: string; dst: string; payload: Uint8Array } | null {
  if (link === LINKTYPE.ethernet) {
    if (buf.length < 14) return null;
    let off = 14;
    let ether = (buf[12] << 8) | buf[13];
    while (ether === 0x8100 || ether === 0x88a8) {
      ether = (buf[off + 2] << 8) | buf[off + 3];
      off += 4;
    }
    if (ether !== 0x0800) return null;
    return decodeIp(buf.subarray(off));
  }
  if (link === LINKTYPE.raw) return decodeIp(buf);
  if (link === LINKTYPE.linuxSll) return decodeIp(buf.subarray(16));
  if (link === LINKTYPE.linuxSll2) return decodeIp(buf.subarray(20));
  return null;
}

function decodeIp(buf: Uint8Array): { src: string; dst: string; payload: Uint8Array } | null {
  if (buf.length < 20) return null;
  const version = buf[0] >> 4;
  if (version !== 4) return null;
  const ihl = (buf[0] & 0x0f) * 4;
  const proto = buf[9];
  if (proto !== 17) return null;
  const fragOffset = ((buf[6] & 0x1f) << 8) | buf[7];
  if (fragOffset !== 0) return null;
  const src = `${buf[12]}.${buf[13]}.${buf[14]}.${buf[15]}`;
  const dst = `${buf[16]}.${buf[17]}.${buf[18]}.${buf[19]}`;
  const udp = buf.subarray(ihl);
  if (udp.length < 8) return null;
  const udpLen = (udp[4] << 8) | udp[5];
  const payload = udp.subarray(8, Math.min(udp.length, udpLen || udp.length));
  const sport = (udp[0] << 8) | udp[1];
  const dport = (udp[2] << 8) | udp[3];
  return { src: `${src}:${sport}`, dst: `${dst}:${dport}`, payload };
}

/** Decides the direction of a frame once the server address is known. */
export interface AnalyseOptions {
  /** How many events get their payload hex attached (the handshake diff needs the first few only). */
  hexLimit?: number;
  /** Stop after this many frames; the handshake sits in the first handful, so the rest of a big file is skipped. */
  headFrames?: number;
}

export function analyse(bytes: Uint8Array, o: AnalyseOptions = {}): { summary: CaptureSummary; events: CaptureEvent[] } {
  const read = readPcap(bytes, o.headFrames);
  const frames = read.frames;
  if (read.pcapng) throw new Error('this is a pcapng file; convert it first: `editcap -F pcap in.pcapng out.pcap`');
  const events: CaptureEvent[] = [];
  const summary: CaptureSummary = {
    packets: frames.length,
    datagrams: 0,
    bytes: 0,
    durationMs: 0,
    server: null,
    client: null,
    protocolVersion: null,
    loginLayout: null,
    mtu: null,
    packetIds: {},
    identity: null,
    encryptedFrom: null,
    outbound: { datagrams: 0, bytes: 0, perSecond: 0 },
    inbound: { datagrams: 0, bytes: 0, perSecond: 0 },
    peakOutboundPerSecond: 0,
    pcapng: false,
    flows: [],
  };
  if (!frames.length) return { summary, events };
  const started = frames[0].t;
  summary.durationMs = frames[frames.length - 1].t - started;
  summary.flows = detectFlows(frames);
  const best = summary.flows[0] ?? null;
  const handshake = frames.find((f) => f.payload.length > 0 && f.payload[0] === 0x06);
  const probe = frames.find((f) => f.payload.length > 0 && f.payload[0] === 0x05 || (f.payload.length > 0 && f.payload[0] === 0x07));
  const serverPort = handshake?.src ?? probe?.dst ?? best?.server ?? null;
  if (serverPort) summary.server = serverPort;
  const clientPort = probe?.src ?? best?.client ?? null;
  if (clientPort) summary.client = clientPort;
  const isOutbound = (f: Frame) => (serverPort ? f.dst === serverPort : clientPort ? f.src === clientPort : false);

  const outPerSecond = new Map<number, number>();
  for (const f of frames) {
    const payload = f.payload;
    if (!payload.length) continue;
    summary.bytes += payload.length;
    const dir: 'c2s' | 's2c' = isOutbound(f) ? 'c2s' : 's2c';
    const bucket = Math.floor((f.t - started) / 1000);
    if (dir === 'c2s') {
      summary.outbound.datagrams++;
      summary.outbound.bytes += payload.length;
      outPerSecond.set(bucket, (outPerSecond.get(bucket) ?? 0) + 1);
    } else {
      summary.inbound.datagrams++;
      summary.inbound.bytes += payload.length;
    }
    inspect(payload, dir, f.t - started, summary, events, o.hexLimit ?? 0);
  }
  const seconds = Math.max(1, summary.durationMs / 1000);
  summary.outbound.perSecond = Math.round(summary.outbound.datagrams / seconds);
  summary.inbound.perSecond = Math.round(summary.inbound.datagrams / seconds);
  summary.peakOutboundPerSecond = Math.max(0, ...outPerSecond.values());
  return { summary, events };
}

/**
 * Finds Bedrock flows without trusting the port: RakNet's magic, a decodable datagram or a
 * batch header. A capture taken after login has no handshake, so the port alone is not enough.
 */
export function detectFlows(frames: Frame[]): DetectedFlow[] {
  const flows = new Map<string, DetectedFlow>();
  for (const f of frames) {
    const payload = f.payload;
    if (payload.length < 4) continue;
    let score = 0;
    if (payload[0] === 0x06 || payload[0] === 0x08 || payload[0] === 0x10) score = 3;
    else if (payload[0] === 0x05 || payload[0] === 0x07 || payload[0] === 0x09) score = 3;
    else if (hasMagic(payload)) score = 2;
    else if (payload[0] === 0x84) {
      try {
        score = decodeDatagram(payload) ? 1 : 0;
      } catch {
        score = 0;
      }
    }
    if (!score) continue;
    const client = score === 3 && (payload[0] === 0x06 || payload[0] === 0x08 || payload[0] === 0x10) ? f.dst : f.src;
    const server = client === f.src ? f.dst : f.src;
    const id = `${client}|${server}`;
    const flow = flows.get(id) ?? { server, client, frames: 0, bytes: 0, score: 0 };
    flow.frames++;
    flow.bytes += payload.length;
    flow.score = Math.max(flow.score, score);
    flows.set(id, flow);
  }
  return [...flows.values()].sort((a, b) => b.score - a.score || b.bytes - a.bytes);
}

const hasMagic = (payload: Uint8Array): boolean => {
  for (let at = 1; at + 16 <= Math.min(payload.length, 32); at++) {
    let match = true;
    for (let i = 0; i < 16; i++) {
      if (payload[at + i] !== MAGIC[i]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
};

function inspect(payload: Uint8Array, dir: 'c2s' | 's2c', t: number, summary: CaptureSummary, events: CaptureEvent[], hexLimit: number) {
  const withHex = (e: CaptureEvent): CaptureEvent => {
    if (events.length < hexLimit) e.hex = Buffer.from(payload.subarray(0, 256)).toString('hex');
    return e;
  };
  const id = payload[0];
  switch (id) {
    case 0x05:
      events.push(withHex({ t, dir, kind: 'openConnectionRequest1', id, bytes: payload.length, note: `probed mtu ${payload.length}` }));
      return;
    case 0x06: {
      const r = decodeOpenConnectionReply1(payload);
      summary.mtu = r.mtu;
      events.push(withHex({ t, dir, kind: 'openConnectionReply1', id, bytes: payload.length, note: `mtu ${r.mtu} cookie ${r.cookie ?? '-'}` }));
      return;
    }
    case 0x08: {
      const r = decodeOpenConnectionReply2(payload);
      summary.mtu = r.mtu;
      events.push(withHex({ t, dir, kind: 'openConnectionReply2', id, bytes: payload.length, note: `mtu ${r.mtu}` }));
      return;
    }
    case 0x1c:
      events.push(withHex({ t, dir, kind: 'unconnectedPong', id, bytes: payload.length }));
      return;
    case 0x84: {
      summary.datagrams++;
      let datagram;
      try {
        datagram = decodeDatagram(payload);
      } catch {
        // Not a well formed datagram (a truncated capture, or noise on the same port).
        return;
      }
      if (!datagram) return;
      for (const p of datagram.packets) {
        if (p.body.length && p.body[0] === 0xfe) inspectBatch(p.body, dir, t, summary, events);
        else if (summary.encryptedFrom !== null) {
          events.push({ t, dir, kind: 'encrypted', id: null, bytes: p.body.length });
        }
      }
      return;
    }
    default:
      if (id >= 0x80) return; // ACK / NAK
      events.push(withHex({ t, dir, kind: `offline-0x${id.toString(16)}`, id, bytes: payload.length }));
  }
}

function inspectBatch(batch: Uint8Array, dir: 'c2s' | 's2c', t: number, summary: CaptureSummary, events: CaptureEvent[]) {
  let packets: Uint8Array[];
  try {
    packets = decodeBatch(batch).packets;
  } catch {
    return;
  }
  for (const packet of packets) {
    const id = packet[0];
    summary.packetIds[id] = (summary.packetIds[id] ?? 0) + 1;
    events.push({ t, dir, kind: `packet-0x${id.toString(16)}`, id, bytes: packet.length });
    if (id === 0x01 && !summary.identity) {
      const info = inspectLogin(packet);
      summary.protocolVersion = info.protocolVersion;
      summary.loginLayout = info.layout;
      summary.identity = info.identity;
    }
    if (id === 0x03) {
      summary.encryptedFrom = t;
      events.push({ t, dir, kind: 'serverToClientHandshake', id, bytes: packet.length });
    }
  }
}

export function inspectLogin(packet: Uint8Array): { protocolVersion: number | null; layout: 'modern' | 'legacy' | null; identity: RedactedIdentity | null } {
  const r = new Reader(packet);
  r.u8(); // 0x01
  let protocolVersion: number | null = null;
  let layout: 'modern' | 'legacy' | null = null;
  let chainText: string | null = null;
  let skinText: string | null = null;
  const before = r.off;
  try {
    const v = r.varint();
    const len = r.varint();
    if (len > 0 && len <= r.remaining) {
      const body = new Reader(r.bytes(len));
      chainText = body.str();
      skinText = body.str();
      protocolVersion = v;
      layout = 'modern';
    }
  } catch {
    /* fall through to the legacy layout */
  }
  if (!chainText) {
    r.off = before;
    try {
      protocolVersion = r.u32be();
      chainText = r.str();
      skinText = r.str();
      layout = 'legacy';
    } catch {
      return { protocolVersion, layout, identity: null };
    }
  }
  return { protocolVersion, layout, identity: redactIdentity(chainText, skinText) };
}

/** Keeps key paths and expiry, drops every token. This is what can be shared safely. */
export function redactIdentity(chainText: string, skinText: string | null): RedactedIdentity {
  const keys: Record<string, string> = {};
  const skinKeys: Record<string, string> = {};
  let chainLength = 0;
  let expiresAt: string | null = null;
  let protocolVersionClaimed: number | null = null;
  const walk = (value: unknown, prefix: string, into: Record<string, string>) => {
    if (value === null || typeof value !== 'object') {
      into[prefix] = typeof value;
      return;
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (k === 'exp' && typeof v === 'number') expiresAt = new Date(v * 1000).toISOString();
      if (k === 'ProtocolVersion' && typeof v === 'number') protocolVersionClaimed = v;
      walk(v, path, into);
    }
  };
  try {
    const parsed = JSON.parse(chainText) as { chain?: string[] };
    chainLength = parsed.chain?.length ?? 0;
    for (const token of parsed.chain ?? []) {
      const jwt = readJwt(token);
      if (jwt) {
        walk(jwt.header, 'header', keys);
        walk(jwt.payload, 'payload', keys);
      }
    }
    // Note which extra fields the NetEase chain carries; the values are dropped above.
    for (const [k, v] of Object.entries(keys)) if (k.startsWith('payload.extraData')) keys[k] = v;
  } catch {
    /* not JSON: leave the identity empty */
  }
  if (skinText) {
    const jwt = readJwt(skinText);
    if (jwt) {
      walk(jwt.header, 'header', skinKeys);
      walk(jwt.payload, 'payload', skinKeys);
    }
  }
  return { chainLength, keys, skinKeys, expiresAt, protocolVersionClaimed };
}
