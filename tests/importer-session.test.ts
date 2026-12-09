/**
 * The RakNet session against a mini server on the loopback interface: handshake, ACK,
 * ordered delivery and fragmentation. The mini server is a test fixture, not shipped code.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket, type Socket } from 'node:dgram';
import {
  DATAGRAM,
  MAGIC,
  Reliability,
  decodeAck,
  decodeDatagram,
  encodeDatagram,
  type Encapsulated,
} from '../src/importer/net/raknet.ts';
import { Reader, Writer, concat } from '../src/importer/net/bytes.ts';
import { RaknetSession } from '../src/importer/net/session.ts';

interface MiniServer {
  address: string;
  received: Uint8Array[];
  close: () => void;
  /** Sends a payload to the connected client as a reliable ordered packet. */
  push: (payload: Uint8Array) => void;
}

const startMiniServer = async (o: { fragmentReply?: boolean } = {}): Promise<MiniServer> => new Promise((resolve) => {
  const sock: Socket = createSocket('udp4');
  const received: Uint8Array[] = [];
  let client: { address: string; port: number } | null = null;
  let orderIndex = 0;
  const splits = new Map<number, Uint8Array[]>();

  const reply = (bytes: Uint8Array, port: number, address: string) => sock.send(bytes, port, address);
  const ack = (seq: number, port: number, address: string) => {
    const w = new Writer().u8(0xc0).u16be(1).u8(1).u24le(seq).u24le(seq);
    reply(w.end(), port, address);
  };
  const sendPayload = (payload: Uint8Array, port: number, address: string) => {
    const chunks: Uint8Array[] = [];
    if (o.fragmentReply) {
      const size = 200;
      for (let i = 0; i < payload.length; i += size) chunks.push(payload.subarray(i, i + size));
    } else {
      chunks.push(payload);
    }
    const packets: Encapsulated[] = chunks.map((body, i) => ({
      reliability: Reliability.ReliableOrdered,
      reliableIndex: i,
      sequenceIndex: 0,
      orderIndex: orderIndex,
      orderChannel: 0,
      split: chunks.length > 1 ? { count: chunks.length, id: 7, index: i } : null,
      body,
    }));
    orderIndex++;
    reply(encodeDatagram({ sequence: 100 + orderIndex, packets }), port, address);
  };

  sock.on('message', (msg, rinfo) => {
    const bytes = new Uint8Array(msg);
    const id = bytes[0];
    if (id === 0x05) {
      const mtu = bytes.length;
      const w = new Writer().u8(0x06).bytes(MAGIC).u64be(1234n).bool(false).u16be(Math.min(mtu, 1400));
      reply(w.end(), rinfo.port, rinfo.address);
      return;
    }
    if (id === 0x07) {
      const r = new Reader(bytes);
      r.u8();
      r.bytes(16);
      r.bytes(7);
      const mtu = r.u16be();
      client = { address: rinfo.address, port: rinfo.port };
      const w = new Writer().u8(0x08).bytes(MAGIC).u64be(1234n).u8(4).u8(127).u8(0).u8(0).u8(1).u16be(rinfo.port).u16be(mtu).bool(false);
      reply(w.end(), rinfo.port, rinfo.address);
      return;
    }
    if (id & 0x40) {
      const acked = decodeAck(bytes);
      assert.equal(acked.nak, false);
      return;
    }
    if (id !== DATAGRAM) return;
    ack(bytes[1] | (bytes[2] << 8) | (bytes[3] << 16), rinfo.port, rinfo.address);
    const datagram = decodeDatagram(bytes);
    if (!datagram) return;
    for (const p of datagram.packets) {
      let body = p.body;
      if (p.split) {
        const parts = splits.get(p.split.id) ?? [];
        parts[p.split.index] = p.body;
        splits.set(p.split.id, parts);
        if (parts.filter(Boolean).length < p.split.count) continue;
        body = concat(...parts);
        splits.delete(p.split.id);
      }
      const r = new Reader(body);
      const first = r.u8();
      if (first === 0x09) {
        // ConnectionRequest -> ConnectionRequestAccepted
        const w = new Writer().u8(0x10);
        w.u8(4).u8(127).u8(0).u8(0).u8(1).u16be(rinfo.port);
        w.u16le(0);
        for (let i = 0; i < 20; i++) w.u8(4).u8(0).u8(0).u8(0).u8(0).u16be(0);
        w.u64le(BigInt(Date.now())).u64le(BigInt(Date.now()));
        const enc: Encapsulated = {
          reliability: Reliability.ReliableOrdered,
          reliableIndex: 500,
          sequenceIndex: 0,
          orderIndex: 0,
          orderChannel: 0,
          split: null,
          body: w.end(),
        };
        reply(encodeDatagram({ sequence: 99, packets: [enc] }), rinfo.port, rinfo.address);
        continue;
      }
      if (first !== 0xfe) continue; // RakNet control packets (0x09, 0x13, 0x00...) are not payloads
      received.push(body);
      // Echo every payload back, so the test can check ordered delivery and splitting.
      if (client) sendPayload(body, client.port, client.address);
    }
  });

  sock.bind(0, '127.0.0.1', () => {
    const addr = sock.address();
    resolve({
      address: `127.0.0.1:${addr.port}`,
      received,
      close: () => sock.close(),
      push: (payload) => {
        if (client) sendPayload(payload, client.port, client.address);
      },
    });
  });
});

test('session: handshake, payload delivery and ordered echo', async () => {
  const server = await startMiniServer();
  const got: Uint8Array[] = [];
  const session = new RaknetSession({
    address: server.address,
    protocol: 800,
    onPayload: (payload) => got.push(payload),
    onState: (s) => {
      if (s === 'connected') return;
    },
  });
  try {
    await session.connect(3000);
    assert.equal(session.state, 'connected');
    const payload = new Uint8Array([0xfe, 0x00, 1, 2, 3, 4, 5]);
    session.send(payload);
    await waitFor(() => got.length === 1, 2000);
    assert.deepEqual([...got[0]], [...payload]);
    assert.deepEqual([...server.received[0]], [...payload]);
  } finally {
    session.close();
    server.close();
  }
});

test('session: a payload larger than the MTU is split and reassembled by the server', async () => {
  const server = await startMiniServer();
  const got: Uint8Array[] = [];
  const session = new RaknetSession({
    address: server.address,
    protocol: 800,
    onPayload: (payload) => got.push(payload),
  });
  try {
    await session.connect(3000);
    const big = new Uint8Array(6000);
    for (let i = 0; i < big.length; i++) big[i] = i & 0xff;
    big[0] = 0xfe; // game payloads always start like a batch
    session.send(big);
    await waitFor(() => server.received.length === 1, 3000);
    assert.equal(server.received[0].length, big.length);
    assert.deepEqual([...server.received[0].subarray(5900, 5905)], [...big.subarray(5900, 5905)]);
  } finally {
    session.close();
    server.close();
  }
});

const waitFor = async (predicate: () => boolean, timeoutMs: number) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the condition');
    await new Promise((r) => setTimeout(r, 10));
  }
};
