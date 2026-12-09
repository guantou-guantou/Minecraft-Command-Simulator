import test from 'node:test';
import assert from 'node:assert/strict';
import { brotliCompressSync } from 'node:zlib';
import { Writer, toHex } from '../src/importer/net/bytes.ts';
import { encodeBatch } from '../src/importer/net/batch.ts';
import { encodeDatagram, openConnectionRequest1 } from '../src/importer/net/raknet.ts';
import { analyse, inspectLogin, redactIdentity } from '../src/importer/pcap.ts';
import { generateIdentityKey, signJwt, b64url, readJwt } from '../src/importer/net/crypto.ts';

/** Builds a classic pcap with Ethernet + IPv4 + UDP frames. */
const buildPcap = (frames: { t: number; src: string; dst: string; sport: number; dport: number; payload: Uint8Array }[]): Uint8Array => {
  const parts: Uint8Array[] = [];
  const header = new Writer();
  header.u32le(0xa1b2c3d4).u16le(2).u16le(4).u32le(0).u32le(0).u32le(65535).u32le(1);
  parts.push(header.end());
  for (const f of frames) {
    const udp = new Writer();
    udp.u16be(f.sport).u16be(f.dport).u16be(8 + f.payload.length).u16be(0).bytes(f.payload);
    const ip = new Writer();
    ip.u8(0x45).u8(0).u16be(20 + udp.length).u16be(0).u16be(0).u8(64).u8(17).u16be(0);
    for (const oct of f.src.split('.')) ip.u8(Number(oct));
    for (const oct of f.dst.split('.')) ip.u8(Number(oct));
    ip.bytes(udp.end());
    const eth = new Writer();
    eth.bytes(new Uint8Array(12)).u16be(0x0800).bytes(ip.end());
    const frame = eth.end();
    const rec = new Writer();
    rec.u32le(Math.floor(f.t / 1000)).u32le((f.t % 1000) * 1000).u32le(frame.length).u32le(frame.length).bytes(frame);
    parts.push(rec.end());
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const loginPacket = (protocol: number, chain: string[], skin: string, modern = true) => {
  const w = new Writer().u8(0x01);
  const text = new Writer().str(JSON.stringify({ chain })).str(skin).end();
  if (modern) {
    w.varint(protocol);
    w.varint(text.length).bytes(text);
  } else {
    w.u32be(protocol).bytes(text);
  }
  return w.end();
};

test('pcap: protocol version, login layout and pacing come out of a capture', () => {
  const key = generateIdentityKey();
  const now = Math.floor(Date.now() / 1000);
  const chain = [
    signJwt(
      { alg: 'ES384', x5u: b64url(key.publicDer) },
      { identityPublicKey: b64url(key.publicDer), extraData: { displayName: 'robot', identity: 'uuid', XUID: '123', titleId: '896928775' }, nbf: now, exp: now + 3600, certificateAuthority: true },
      key.privateKey,
    ),
  ];
  const skin = signJwt({ alg: 'ES384', x5u: b64url(key.publicDer) }, { SkinId: 'x', SkinData: 'AAAA', SkinImageHeight: 64, SkinImageWidth: 64 }, key.privateKey);
  const login = loginPacket(800, chain, skin);
  const batch = encodeBatch([login]);
  const datagram = encodeDatagram({
    sequence: 0,
    packets: [{ reliability: 3, reliableIndex: 0, sequenceIndex: 0, orderIndex: 0, orderChannel: 0, split: null, body: batch }],
  });
  const pcap = buildPcap([
    { t: 1000, src: '10.0.0.2', dst: '10.0.0.9', sport: 40000, dport: 19132, payload: openConnectionRequest1(800, 1400) },
    { t: 1100, src: '10.0.0.2', dst: '10.0.0.9', sport: 40000, dport: 19132, payload: datagram },
    { t: 1200, src: '10.0.0.2', dst: '10.0.0.9', sport: 40000, dport: 19132, payload: datagram },
  ]);
  const { summary, events } = analyse(pcap);
  assert.equal(summary.protocolVersion, 800);
  assert.equal(summary.loginLayout, 'modern');
  assert.equal(summary.server, '10.0.0.9:19132');
  assert.equal(summary.packetIds['1'], 2);
  assert.ok(summary.identity);
  assert.equal(summary.identity!.chainLength, 1);
  assert.equal(summary.identity!.keys['payload.extraData.displayName'], 'string');
  assert.ok(summary.identity!.expiresAt);
  // No token material survives the redaction.
  const dumped = JSON.stringify(summary);
  assert.ok(!dumped.includes(chain[0].split('.')[1].slice(0, 20)), 'the chain payload must not appear');
  assert.ok(events.some((e) => e.kind === 'packet-0x1'));
});

test('pcap: a capture after login on an unusual port is still detected', () => {
  const payload = encodeDatagram({ sequence: 7, packets: [] });
  const frames = buildPcap([
    { t: 0, src: '192.168.1.5', dst: '203.0.113.7', sport: 50000, dport: 23456, payload },
    { t: 20, src: '192.168.1.5', dst: '203.0.113.7', sport: 50000, dport: 23456, payload },
  ]);
  const { summary } = analyse(frames);
  assert.equal(summary.flows.length, 1);
  assert.equal(summary.flows[0].server, '203.0.113.7:23456');
  assert.equal(summary.flows[0].client, '192.168.1.5:50000');
  assert.equal(summary.server, '203.0.113.7:23456');
});

test('pcap: the legacy layout is recognised too', () => {
  const key = generateIdentityKey();
  const packet = loginPacket(407, ['a.b.c'], 'skin.jwt', false);
  const info = inspectLogin(packet);
  assert.equal(info.layout, 'legacy');
  assert.equal(info.protocolVersion, 407);
});

test('redact: key paths only, no values', () => {
  const key = generateIdentityKey();
  const jwt = signJwt({ alg: 'ES384', x5u: b64url(key.publicDer) }, { extraData: { displayName: 'secret-name', XUID: '999' }, exp: 1700000000 }, key.privateKey);
  const redacted = redactIdentity(JSON.stringify({ chain: [jwt] }), null);
  assert.equal(redacted.chainLength, 1);
  assert.equal(redacted.keys['payload.extraData.displayName'], 'string');
  assert.equal(redacted.expiresAt, new Date(1700000000 * 1000).toISOString());
  assert.ok(!JSON.stringify(redacted).includes('secret-name'));
});

test('pcap: pcapng is refused with an instruction, not a wrong answer', () => {
  const pcapng = new Uint8Array(32);
  pcapng.set([0x0a, 0x0d, 0x0d, 0x0a], 0);
  assert.throws(() => analyse(pcapng), /editcap -F pcap/);
});

test('bdx: brotli wrapper is accepted by the loader path', async () => {
  const { unwrapBdx } = await import('../src/importer/load.ts');
  const content = new Uint8Array([0x42, 0x44, 0x58, 0x00, 1, 2, 3]);
  const wrapped = new Uint8Array([0x42, 0x44, 0x40, ...brotliCompressSync(content)]);
  assert.deepEqual([...unwrapBdx(wrapped)], [...content]);
  void toHex;
  void readJwt;
});
