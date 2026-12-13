/** The session extractor, fed a synthetic capture built the way the real client writes one. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Writer } from '../src/importer/net/bytes.ts';
import { encodeDatagram } from '../src/importer/net/raknet.ts';
import { NeteaseDeflate } from '../src/importer/netease/compression.ts';
import { extractLogin, parseLogin } from '../src/importer/netease/extract.ts';
import { generateIdentityKey, signJwt, b64url } from '../src/importer/net/crypto.ts';
import type { Frame } from '../src/importer/pcap.ts';

const buildPcap = (frames: { t: number; payload: Uint8Array }[]): Uint8Array => {
  const parts: Uint8Array[] = [];
  const header = new Writer();
  header.u32le(0xa1b2c3d4).u16le(2).u16le(4).u32le(0).u32le(0).u32le(65535).u32le(1);
  parts.push(header.end());
  for (const f of frames) {
    const udp = new Writer().u16be(40000).u16be(19067).u16be(8 + f.payload.length).u16be(0).bytes(f.payload);
    const ip = new Writer();
    ip.u8(0x45).u8(0).u16be(20 + udp.length).u16be(0).u16be(0).u8(64).u8(17).u16be(0);
    // 测试用文档保留地址（RFC 5737），不要放真机抓包里的地址
    for (const oct of '203.0.113.7'.split('.')) ip.u8(Number(oct));
    for (const oct of '1.95.233.225'.split('.')) ip.u8(Number(oct));
    ip.bytes(udp.end());
    const eth = new Writer().bytes(new Uint8Array(12)).u16be(0x0800).bytes(ip.end());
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

const loginPacket = (chain: string[], clientData: string): Uint8Array => {
  const encoder = new TextEncoder();
  const head = encoder.encode(JSON.stringify({ Certificate: JSON.stringify({ chain }), AuthenticationType: 0, Token: '' }));
  const tail = encoder.encode(clientData);
  const body = new Uint8Array(4 + head.length + 4 + tail.length);
  const view = new DataView(body.buffer);
  view.setInt32(0, head.length, true);
  body.set(head, 4);
  view.setInt32(4 + head.length, tail.length, true);
  body.set(tail, 8 + head.length);
  return new Writer().u8(0x01).u32be(898).varint(body.length).bytes(body).end();
};

test('extract: a split, compressed Login is recovered from a capture', async () => {
  const key = generateIdentityKey();
  const chain = [
    signJwt({ x5u: b64url(key.publicDer), alg: 'ES384' }, { identityPublicKey: b64url(key.publicDer) }, key.privateKey),
    signJwt({ x5u: b64url(key.publicDer), alg: 'ES384' }, { extraData: { displayName: '碳烤大土豆999', identity: '00000000-0000-4000-8000-00004b4797f8' } }, key.privateKey),
  ];
  const clientData = signJwt({ x5u: b64url(key.publicDer) }, { SkinId: 'Standard_Custom' }, key.privateKey);
  const login = loginPacket(chain, clientData);

  const deflate = new NeteaseDeflate();
  const raw = new Writer().varint(login.length).bytes(login).end();
  const compressed = await deflate.compress(raw);
  deflate.close();
  const batch = new Uint8Array(1 + compressed.length);
  batch[0] = 0xfe;
  batch.set(compressed, 1);

  const size = 60;
  const count = Math.ceil(batch.length / size);
  const frames: { t: number; payload: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    frames.push({
      t: 1000 + i,
      payload: encodeDatagram({
        sequence: i + 5,
        packets: [
          {
            reliability: 3,
            reliableIndex: i + 3,
            sequenceIndex: 0,
            orderIndex: 3,
            orderChannel: 0,
            split: { count, id: 9, index: i },
            body: batch.subarray(i * size, Math.min((i + 1) * size, batch.length)),
          },
        ],
      }),
    });
  }

  const pcap = buildPcap(frames);
  const { readPcap } = await import('../src/importer/pcap.ts');
  const { frames: parsed } = readPcap(pcap) as { frames: Frame[] };
  const session = await extractLogin(parsed as Frame[]);
  assert.ok(session, 'a login packet was found');
  assert.equal(session!.chain.length, 2);
  assert.equal(session!.displayName, '碳烤大土豆999');
  assert.equal(session!.uuid, '00000000-0000-4000-8000-00004b4797f8');
  assert.equal(session!.clientData, clientData);
  assert.deepEqual(parseLogin(login)?.chain, chain);
});
