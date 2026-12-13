import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, diffieHellman, createPublicKey } from 'node:crypto';
import { Reader, Writer, toHex } from '../src/importer/net/bytes.ts';
import {
  Reliability,
  decodeAck,
  decodeDatagram,
  decodeEncapsulated,
  encodeAck,
  encodeDatagram,
  encodeEncapsulated,
  writeAddress,
} from '../src/importer/net/raknet.ts';
import { Compression, decodeBatch, encodeBatch } from '../src/importer/net/batch.ts';
import {
  SessionCipher,
  b64url,
  deriveSessionKey,
  buildClientDataJwt,
  generateIdentityKey,
  newSalt,
  readJwt,
  signJwt,
  verifyJwt,
  type KeyPair,
} from '../src/importer/net/crypto.ts';
import { BedrockLink, type RawChannel } from '../src/importer/net/link.ts';
import { LoginClient, LoginError, PacketId } from '../src/importer/net/login.ts';
import { OfflineAuth } from '../src/importer/auth/offline.ts';

test('bytes: varints, zigzag, strings and addresses round-trip', () => {
  const w = new Writer();
  w.varint(0).varint(127).varint(128).varint(300).varint(0xfffffff).zigzag(-1).zigzag(1).str('石头').uuid('01234567-89ab-cdef-0123-456789abcdef');
  w.bytes(writeAddress('127.0.0.1:19132'));
  const r = new Reader(w.end());
  assert.deepEqual([r.varint(), r.varint(), r.varint(), r.varint(), r.varint()], [0, 127, 128, 300, 0xfffffff]);
  assert.deepEqual([r.zigzag(), r.zigzag()], [-1, 1]);
  assert.equal(r.str(), '石头');
  assert.equal(r.uuid(), '01234567-89ab-cdef-0123-456789abcdef');
  assert.equal(r.address(), '127.0.0.1:19132');
  assert.equal(r.remaining, 0);
});

test('bytes: address decoding inverts IPv4 octets', () => {
  const bytes = writeAddress('192.168.1.20:19132');
  assert.equal(bytes[0], 4);
  assert.equal(toHex(bytes.subarray(1, 5)), '3f57feeb');
});

test('raknet: encapsulated packets round-trip, with and without split', () => {
  const plain = encodeEncapsulated({
    reliability: Reliability.ReliableOrdered,
    reliableIndex: 7,
    sequenceIndex: 0,
    orderIndex: 3,
    orderChannel: 0,
    split: null,
    body: new Uint8Array([1, 2, 3, 4, 5]),
  });
  const back = decodeEncapsulated(new Reader(plain));
  assert.equal(back.reliability, Reliability.ReliableOrdered);
  assert.equal(back.reliableIndex, 7);
  assert.equal(back.orderIndex, 3);
  assert.deepEqual([...back.body], [1, 2, 3, 4, 5]);

  const split = encodeEncapsulated({
    reliability: Reliability.ReliableOrdered,
    reliableIndex: 8,
    sequenceIndex: 0,
    orderIndex: 4,
    orderChannel: 0,
    split: { count: 3, id: 4000, index: 2 },
    body: new Uint8Array([9, 9]),
  });
  const splitBack = decodeEncapsulated(new Reader(split));
  assert.deepEqual(splitBack.split, { count: 3, id: 4000, index: 2 });
});

test('raknet: datagrams round-trip and ACKs are read back', () => {
  const datagram = encodeDatagram({
    sequence: 0x1234,
    packets: [
      { reliability: Reliability.ReliableOrdered, reliableIndex: 1, sequenceIndex: 0, orderIndex: 1, orderChannel: 0, split: null, body: new Uint8Array([0xfe]) },
      { reliability: Reliability.Reliable, reliableIndex: 2, sequenceIndex: 0, orderIndex: 0, orderChannel: 0, split: null, body: new Uint8Array([7]) },
    ],
  });
  const back = decodeDatagram(datagram);
  assert.ok(back);
  assert.equal(back!.sequence, 0x1234);
  assert.equal(back!.packets.length, 2);
  assert.equal(back!.packets[1].reliability, Reliability.Reliable);

  const ack = decodeAck(encodeAck([42], false));
  assert.equal(ack.nak, false);
  assert.deepEqual(ack.sequences, [42]);
  const nak = decodeAck(encodeAck([42], true));
  assert.equal(nak.nak, true);
});

test('batch: zlib and plain batches round-trip several packets', () => {
  const packets = [new Uint8Array([PacketId.Login, 1, 2]), new Uint8Array(300).fill(9)];
  const zlib = decodeBatch(encodeBatch(packets));
  assert.equal(zlib.compression, Compression.zlib);
  assert.equal(zlib.packets.length, 2);
  assert.deepEqual([...zlib.packets[1].subarray(0, 3)], [9, 9, 9]);

  const plain = decodeBatch(encodeBatch(packets, { compression: Compression.none }));
  assert.equal(plain.compression, Compression.none);
  assert.equal(plain.packets[0][0], PacketId.Login);
});

test('crypto: handshake key derivation and ciphertext round-trip', () => {
  const server = generateIdentityKey();
  const client = generateIdentityKey();
  const salt = newSalt();
  const jwt = signJwt(
    { alg: 'ES384', x5u: b64url(server.publicDer) },
    { salt: b64url(salt), nbf: 0, exp: 9999999999 },
    server.privateKey,
  );
  const derived = deriveSessionKey(jwt, client.privateKey);
  // The server derives the same key from its own private key and the client's public key.
  const secret = diffieHellman({ privateKey: server.privateKey, publicKey: createPublicKey({ key: client.publicDer, format: 'der', type: 'spki' }) });
  const expected = createHash('sha256').update(salt).update(secret).digest();
  assert.deepEqual(derived.key, expected);

  const clientCipher = new SessionCipher(derived.key);
  const serverCipher = new SessionCipher(expected);
  // NetEase 的批以 0xFE 开头，这个字节保持明文，后面才加密。
  const message = new Uint8Array([0xfe, ...new TextEncoder().encode('{"chain":[]}')]);
  const encrypted = clientCipher.encrypt(message);
  assert.equal(encrypted[0], 0xfe, 'batch header stays clear');
  assert.notDeepEqual(encrypted.subarray(1, message.length), message.subarray(1));
  assert.deepEqual(serverCipher.decrypt(encrypted), message);

  const tampered = encrypted.slice();
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => serverCipher.decrypt(tampered), /checksum/);
});

test('crypto: offline chain is signed and readable', () => {
  const key = generateIdentityKey();
  const auth = new OfflineAuth({ name: 'Importer', key });
  return auth.login().then((identity) => {
    assert.equal(identity.chain.length, 1);
    const outer = verifyJwt(identity.chain[0], key.publicDer);
    assert.ok(outer, 'the chain JWT verifies against its own key');
    const inner = verifyJwt((outer!.payload.chain as string[])[0], key.publicDer);
    assert.ok(inner);
    assert.equal((inner!.payload.extraData as Record<string, unknown>).displayName, 'Importer');
    const skin = readJwt(identity.clientData);
    assert.equal(skin?.payload.SkinImageHeight, 64);
  });
});

test('crypto: clientData names a skin geometry, so the avatar can be drawn', () => {
  const key = generateIdentityKey();
  // 只引用游戏自带的几何体 id：没有这一项时玩家只有贴图没有几何体映射，
  // 玩家列表画不出头像，服务端也可能不认为这个玩家"进全了"。
  const own = readJwt(buildClientDataJwt(key, { displayName: 'Importer', xuid: '', serverAddress: 'h:1' }));
  const patch = String(own?.payload.SkinResourcePatch ?? '');
  assert.ok(patch.length > 0, 'SkinResourcePatch is not empty');
  assert.deepEqual(JSON.parse(Buffer.from(patch, 'base64').toString('utf8')), {
    geometry: { default: 'geometry.humanoid.custom' },
  });
  assert.equal(own?.payload.SkinGeometryData, '', 'a standard skin sends no geometry file');
  // 模板优先：抓到的真实 clientData 里那套几何体和尺寸不能被默认值盖掉。
  const templated = readJwt(buildClientDataJwt(key, {
    displayName: 'Importer', xuid: '', serverAddress: 'h:1',
    template: { SkinResourcePatch: 'from-template', SkinImageHeight: 128, SkinId: 'Custom_1' },
  }));
  assert.equal(templated?.payload.SkinResourcePatch, 'from-template');
  assert.equal(templated?.payload.SkinImageHeight, 128);
  assert.equal(templated?.payload.SkinId, 'Custom_1');
});

/** An in-memory pair of RakNet payload channels; enough to run the real codecs and the cipher. */
class MemoryChannel implements RawChannel {
  peer!: MemoryChannel;
  private cb: ((payload: Uint8Array) => void) | null = null;
  private closed = false;

  onPayload(cb: (payload: Uint8Array) => void) {
    this.cb = cb;
  }

  send(payload: Uint8Array) {
    if (this.closed || !this.cb) return;
    const peer = this.peer;
    queueMicrotask(() => peer.cb?.(payload));
  }

  close() {
    this.closed = true;
  }
}

interface FakeServerOptions {
  refuse?: boolean;
  skipEncryption?: boolean;
}

class FakeServer {
  readonly key = generateIdentityKey();
  readonly link: BedrockLink;
  readonly received: number[] = [];
  readonly statuses: number[] = [];
  private clientChannel: MemoryChannel;
  private clientKey: KeyPair;

  private readonly o: FakeServerOptions;

  constructor(clientKey: KeyPair, options: FakeServerOptions = {}) {
    this.clientKey = clientKey;
    this.o = options;
    const serverChannel = new MemoryChannel();
    this.clientChannel = new MemoryChannel();
    serverChannel.peer = this.clientChannel;
    this.clientChannel.peer = serverChannel;
    this.link = new BedrockLink(serverChannel);
    this.link.onPackets((packets) => this.handle(packets));
  }

  get client(): RawChannel {
    return this.clientChannel;
  }

  private handle(packets: Uint8Array[]) {
    for (const packet of packets) {
      const id = packet[0];
      this.received.push(id);
      switch (id) {
        case PacketId.RequestNetworkSettings: {
          this.link.send(new Writer().varint(PacketId.NetworkSettings).u16le(0).u16le(2).bool(false).u8(0).f32le(0).end());
          break;
        }
        case PacketId.Login: {
          if (this.o.refuse) {
            const w = new Writer().u8(PacketId.Disconnect).varint(3).str('服务器繁忙，请稍后再试');
            this.link.send(w.end());
            return;
          }
          if (this.o.skipEncryption) {
            this.link.send(new Writer().u8(PacketId.ResourcePacksInfo).end());
            return;
          }
          const salt = newSalt();
          const jwt = signJwt({ alg: 'ES384', x5u: b64url(this.key.publicDer) }, { salt: b64url(salt), nbf: 0, exp: 9999999999 }, this.key.privateKey);
          // Derive the same session key the client will derive.
          const secret = diffieHellman({
            privateKey: this.key.privateKey,
            publicKey: createPublicKey({ key: this.clientKey.publicDer, format: 'der', type: 'spki' }),
          });
          const sessionKey = createHash('sha256').update(salt).update(secret).digest();
          this.link.send(new Writer().u8(PacketId.ServerToClientHandshake).str(jwt).end());
          this.link.enableEncryption(new SessionCipher(sessionKey));
          break;
        }
        case PacketId.ClientToServerHandshake: {
          assert.ok(this.link.encrypted, 'the client answered the handshake with encryption on');
          this.link.send(new Writer().u8(PacketId.ResourcePacksInfo).end());
          break;
        }
        case PacketId.ResourcePackClientResponse: {
          const r = new Reader(packet);
          r.u8();
          this.statuses.push(r.u8());
          const last = this.statuses[this.statuses.length - 1];
          if (last === 3) this.link.send(new Writer().u8(PacketId.ResourcePackStack).end());
          if (last === 4) this.link.send(new Writer().u8(PacketId.StartGame).str('world').end());
          break;
        }
        default:
          break;
      }
    }
  }
}

const runLogin = async (client: RawChannel, key: KeyPair, layout: 'modern' | 'legacy' = 'modern') =>
  new LoginClient({
    protocolVersion: 800,
    identity: { chain: ['a.b.c'], clientData: 'd.e.f', displayName: 'Importer', uuid: '01234567-89ab-cdef-0123-456789abcdef' },
    key,
    link: new BedrockLink(client),
    layout,
    timeoutMs: 2000,
  }).run();

test('login: handshake, encryption, resource packs and StartGame', async () => {
  const key = generateIdentityKey();
  const server = new FakeServer(key);
  const result = await runLogin(server.client, key);
  assert.equal(result.encrypted, true);
  assert.deepEqual(server.statuses, [3, 4]);
  // 顺序：RequestNetworkSettings → Login → 加密握手 → 资源包 3 → 资源包 4 → 申请区块。
  // （ClientCacheStatus 只在服务端发 PlayStatus 之后才发，这个假服务端不发 PlayStatus。）
  assert.deepEqual(server.received, [
    PacketId.RequestNetworkSettings,
    PacketId.Login,
    PacketId.ClientToServerHandshake,
    PacketId.ResourcePackClientResponse,
    PacketId.ResourcePackClientResponse,
    0x45,   // RequestChunkRadius
  ]);
});

test('login: a server that refuses the login surfaces its own message', async () => {
  const key = generateIdentityKey();
  const server = new FakeServer(key, { refuse: true });
  await assert.rejects(runLogin(server.client, key), (err: unknown) => {
    assert.ok(err instanceof LoginError);
    assert.match(err.message, /服务器繁忙/);
    return true;
  });
});

test('login: a server without encryption still completes the login', async () => {
  const key = generateIdentityKey();
  const server = new FakeServer(key, { skipEncryption: true });
  const result = await runLogin(server.client, key, 'legacy');
  assert.equal(result.encrypted, false);
  assert.deepEqual(server.statuses, [3, 4]);
});

test('login: the modern Login body carries the chain JSON and the skin JWT', () => {
  const key = generateIdentityKey();
  const client = new LoginClient({
    protocolVersion: 800,
    identity: { chain: ['x.y.z'], clientData: 'skin.jwt', displayName: 'A', uuid: 'u' },
    key,
    link: new BedrockLink(new MemoryChannel()),
  });
  const packet = client.buildLogin();
  const r = new Reader(packet);
  assert.equal(r.u8(), PacketId.Login);
  assert.equal(r.u32be(), 800);
  const bodyLength = r.varint();
  const body = r.bytes(bodyLength);
  // Two little-endian int32-prefixed blobs: the request JSON and the client data JWT.
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const headLen = view.getInt32(0, true);
  const head = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + headLen))) as { Certificate: string; AuthenticationType: number; Token: string };
  const tailLen = view.getInt32(4 + headLen, true);
  const tail = new TextDecoder().decode(body.subarray(8 + headLen, 8 + headLen + tailLen));
  assert.deepEqual(JSON.parse(head.Certificate), { chain: ['x.y.z'] });
  assert.equal(head.AuthenticationType, 0); // gophertunnel's Encode leaves it 0
  assert.equal(head.Token, '');
  assert.equal(tail, 'skin.jwt');
  assert.equal(8 + headLen + tailLen, body.length);
});
