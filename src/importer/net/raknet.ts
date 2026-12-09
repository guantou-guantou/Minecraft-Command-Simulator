/**
 * RakNet codec: offline handshake messages, datagrams and encapsulated packets.
 *
 * Pure (no sockets): `session.ts` drives it over UDP. Wire format follows RakNet 3.x
 * (the shape PockeTeams and pmmp use); field order is what the Bedrock client uses.
 */
import { Reader, Writer, concat, fromHex } from './bytes.ts';

export const MAGIC = fromHex('00ffff00fefefefefdfdfdfd12345678');
export const DATAGRAM = 0x84;

/** Reliability of an encapsulated packet. Only these are sent in this project; the rest are decoded for logs. */
export const Reliability = {
  Unreliable: 0,
  UnreliableSequenced: 1,
  Reliable: 2,
  ReliableOrdered: 3,
  ReliableSequenced: 4,
} as const;

export interface Encapsulated {
  reliability: number;
  /** 24-bit counter of reliable packets, used by ACKs. */
  reliableIndex: number;
  sequenceIndex: number;
  orderIndex: number;
  orderChannel: number;
  split: { count: number; id: number; index: number } | null;
  body: Uint8Array;
}

export interface Datagram {
  sequence: number;
  packets: Encapsulated[];
}

export function encodeEncapsulated(p: Encapsulated): Uint8Array {
  const w = new Writer();
  let flags = (p.reliability << 5) & 0xe0;
  if (p.split) flags |= 0x10;
  w.u8(flags);
  // The length is written last, so measure the header first.
  const header = new Writer();
  if (p.reliability > 0) header.u24le(p.reliableIndex);
  if (p.reliability === Reliability.UnreliableSequenced || p.reliability === Reliability.ReliableSequenced) header.u24le(p.sequenceIndex);
  if (p.reliability === Reliability.ReliableOrdered || p.reliability === Reliability.ReliableSequenced) {
    header.u24le(p.orderIndex);
    header.u8(p.orderChannel);
  }
  if (p.split) {
    // Split header is big endian in RakNet (go-raknet's writeUint32/16).
    header.u32be(p.split.count);
    header.u16be(p.split.id);
    header.u32be(p.split.index);
  }
  const head = header.end();
  // The length field counts the BODY only, in bits (go-raknet, which is what NetEase servers
  // accept; pmmp-style "header+body" counts make the server drop every encapsulated packet).
  w.u16be(p.body.length << 3);
  w.bytes(head);
  w.bytes(p.body);
  return w.end();
}

export function decodeEncapsulated(r: Reader): Encapsulated {
  const flags = r.u8();
  const reliability = (flags >> 5) & 0x07;
  const hasSplit = (flags & 0x10) !== 0;
  const lenField = r.u16be();
  if (lenField & 0x07) throw new RangeError('encapsulated length is not a whole number of bytes');
  const declared = lenField >> 3;
  const p: Encapsulated = {
    reliability,
    reliableIndex: 0,
    sequenceIndex: 0,
    orderIndex: 0,
    orderChannel: 0,
    split: null,
    body: new Uint8Array(0),
  };
  if (reliability > 0) {
    if (reliability >= 2) p.reliableIndex = r.u24le();
    if (reliability === Reliability.UnreliableSequenced || reliability === Reliability.ReliableSequenced) p.sequenceIndex = r.u24le();
    if (reliability === Reliability.ReliableOrdered || reliability === Reliability.ReliableSequenced) {
      p.orderIndex = r.u24le();
      p.orderChannel = r.u8();
    }
  }
  if (hasSplit) {
    p.split = { count: r.u32be(), id: r.u16be(), index: r.u32be() };
  }
  p.body = r.bytes(declared);
  return p;
}

export function encodeDatagram(d: Datagram): Uint8Array {
  const parts: Uint8Array[] = [new Writer().u8(DATAGRAM).u24le(d.sequence).end()];
  for (const p of d.packets) parts.push(encodeEncapsulated(p));
  return concat(...parts);
}

export function decodeDatagram(buf: Uint8Array): Datagram | null {
  const r = new Reader(buf);
  const id = r.u8();
  if (id & 0x40) return null; // ACK, handled by the caller
  if (id & 0x20) return null; // NAK
  // 高位只要是 1 就是数据报：实测服务端灌世界时用的是 `0x8c`（我们只发 0x84）。
  // 之前这里要求 id === 0x84，于是 226KB 的世界包整段被当垃圾丢掉 —— 现象是
  // "RPCR(status=4) 之后服务端静默"，其实一直在发，是我们没收。
  if ((id & 0x80) === 0) throw new RangeError(`unexpected datagram id ${id}`);
  const sequence = r.u24le();
  const packets: Encapsulated[] = [];
  while (r.remaining > 0) packets.push(decodeEncapsulated(r));
  return { sequence, packets };
}

export function encodeAck(sequences: number[], nak: boolean): Uint8Array {
  const w = new Writer();
  w.u8(nak ? 0xa0 : 0xc0);
  w.u16be(1); // one range; the session groups them, this is only used for single ACKs
  // A single-sequence record carries the flag and ONE 24-bit value, not a range.
  w.u8(1);
  w.u24le(sequences[0] ?? 0);
  return w.end();
}

export function decodeAck(buf: Uint8Array): { nak: boolean; sequences: number[] } {
  const r = new Reader(buf);
  const id = r.u8();
  const nak = (id & 0x20) !== 0;
  const count = r.u16be();
  const sequences: number[] = [];
  for (let i = 0; i < count; i++) {
    const single = r.u8() !== 0;
    const start = r.u24le();
    const end = single ? start : r.u24le();
    for (let s = start; s <= end; s++) sequences.push(s);
  }
  return { nak, sequences };
}

/** Open connection request 1: protocol version and padding that probes the MTU. */
export function openConnectionRequest1(protocol: number, mtu: number): Uint8Array {
  if (mtu < 46) throw new RangeError('mtu too small');
  const pad = new Uint8Array(mtu - 46);
  return concat(new Writer().u8(0x05).bytes(MAGIC).u8(protocol).end(), pad);
}

export interface OpenConnectionReply1 {
  serverGuid: bigint;
  mtu: number;
  security: boolean;
  /** Present only when `security` is set; the client must echo it in request 2. */
  cookie: number | null;
}

/**
 * Reply 1 layout (verified against a real NetEase rental server):
 *   id(1) | magic(16) | serverGuid(8) | security(1) | [cookie(4)] | mtu(2, big endian)
 */
export function decodeOpenConnectionReply1(buf: Uint8Array): OpenConnectionReply1 {
  const r = new Reader(buf);
  if (r.u8() !== 0x06) throw new RangeError('not an open connection reply 1');
  r.bytes(16);
  const serverGuid = r.u64be();
  const security = r.bool();
  const cookie = security ? r.u32be() : null;
  const mtu = r.u16be();
  return { serverGuid, mtu, security, cookie };
}

/**
 * Request 2 layout: id(1) | magic(16) | [cookie(4, big endian)] | address | mtu(2, big endian) | clientGuid(8).
 * The cookie must be echoed whenever reply 1 announced security, or the server stays silent.
 */
export function openConnectionRequest2(mtu: number, server: string, clientGuid: bigint, cookie: number | null = null): Uint8Array {
  const w = new Writer().u8(0x07).bytes(MAGIC);
  if (cookie !== null) {
    w.u32be(cookie);
    // go-raknet (and therefore the client that works against these servers) leaves one zero
    // byte between the cookie and the address. Match it byte for byte.
    w.u8(0);
  }
  w.bytes(writeAddress(server)).u16be(mtu).u64le(clientGuid);
  return w.end();
}

export function decodeOpenConnectionReply2(buf: Uint8Array) {
  const r = new Reader(buf);
  if (r.u8() !== 0x08) throw new RangeError('not an open connection reply 2');
  r.bytes(16);
  const serverGuid = r.u64be();
  const address = r.address();
  const mtu = r.u16be();
  const security = r.bool();
  return { serverGuid, address, mtu, security };
}

/** GUID and timestamp are big endian here (RakNet's handshake is mixed endian, verified against go-raknet). */
export function connectionRequest(clientGuid: bigint, time: bigint, security = false): Uint8Array {
  return new Writer().u8(0x09).u64be(clientGuid).u64be(time).bool(security).end();
}

export function newIncomingConnection(server: string, ping: bigint, pong: bigint): Uint8Array {
  const w = new Writer().u8(0x13);
  w.bytes(writeAddress(server));
  // go-raknet writes 255.255.255.255 for the filler system addresses, and the working client
  // matches it byte for byte; the server is strict about this packet.
  for (let i = 0; i < 20; i++) w.u8(4).u8(255).u8(255).u8(255).u8(255).u16be(0);
  w.u64be(ping).u64be(pong);
  return w.end();
}

export interface ConnectionRequestAccepted {
  pongTime: bigint;
}

/** Accepted: clientAddress, system index, 20 system addresses, request time, pong time. */
export function decodeConnectionRequestAccepted(buf: Uint8Array): ConnectionRequestAccepted {
  const r = new Reader(buf);
  if (r.u8() !== 0x10) throw new RangeError('not a connection request accepted');
  r.address();
  r.u16le();
  for (let i = 0; i < 20; i++) r.address();
  r.u64be(); // request time
  const pongTime = r.u64be();
  return { pongTime };
}

export function connectedPong(pingTime: bigint, pongTime: bigint): Uint8Array {
  return new Writer().u8(0x03).u64be(pingTime).u64be(pongTime).end();
}

export function connectedPing(time: bigint): Uint8Array {
  return new Writer().u8(0x00).u64be(time).end();
}

export function decodeConnectedPong(buf: Uint8Array) {
  const r = new Reader(buf);
  if (r.u8() !== 0x03) throw new RangeError('not a connected pong');
  return { ping: r.u64be(), pong: r.u64be() };
}

export function writeAddress(address: string): Uint8Array {
  const w = new Writer();
  if (address.startsWith('[')) {
    const end = address.indexOf(']');
    const host = address.slice(1, end);
    const port = Number(address.slice(end + 2));
    w.u8(6).u16le(23).u16be(port).u32le(0);
    const groups = host.split(':');
    for (let i = 0; i < 8; i++) w.u16be(parseInt(groups[i] ?? '0', 16));
    return w.end();
  }
  const at = address.lastIndexOf(':');
  const host = address.slice(0, at);
  const port = Number(address.slice(at + 1));
  const ip = host.split('.').map(Number);
  if (ip.length !== 4 || ip.some((n) => !Number.isInteger(n))) throw new RangeError(`bad address ${address}`);
  w.u8(4);
  // RakNet writes IPv4 octets bitwise-inverted.
  w.u8(~ip[0] & 0xff).u8(~ip[1] & 0xff).u8(~ip[2] & 0xff).u8(~ip[3] & 0xff);
  w.u16be(port);
  return w.end();
}

/** Pings an address with an unconnected ping; used by `probe()` to tell "server is up" from "auth is wrong". */
export function unconnectedPing(time: bigint, clientGuid: bigint): Uint8Array {
  return new Writer().u8(0x01).u64le(time).bytes(MAGIC).u64le(clientGuid).end();
}
