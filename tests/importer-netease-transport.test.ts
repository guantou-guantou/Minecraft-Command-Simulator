// 真实服务端需要"模组初始化"的 5 秒沉降与 12 秒就绪等待；假服务器不发权限表，
// 这里把两个等待关掉，否则每个用例要多花十几秒。
process.env.NC_MOD_SETTLE_MS = '0';
process.env.NC_READY_TIMEOUT_MS = '300';
/**
 * End-to-end against an in-memory rental server: login chain, encryption, resource packs,
 * StartGame, the mandatory join burst, the heartbeat challenge and an AI command.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, diffieHellman, createPublicKey } from 'node:crypto';
import { Writer } from '../src/importer/net/bytes.ts';
import { SessionCipher, b64url, generateIdentityKey, newSalt, signJwt, type KeyPair } from '../src/importer/net/crypto.ts';
import { PacketId } from '../src/importer/net/login.ts';
import type { RawChannel } from '../src/importer/net/link.ts';
import { NeteaseTransport, NeteaseLink, readEntityUniqueId, uidFromChain, clientInfo236 } from '../src/importer/transport/netease.ts';
import { LocalChainAuth } from '../src/importer/auth/netease.ts';
import { decodePyRpc, encodePyRpc } from '../src/importer/netease/frame.ts';
import { joinSequence } from '../src/importer/netease/join.ts';

class MemoryChannel implements RawChannel {
  peer!: MemoryChannel;
  private cb: ((payload: Uint8Array) => void) | null = null;
  closed = false;
  onPayload(cb: (payload: Uint8Array) => void) {
    this.cb = cb;
  }
  send(payload: Uint8Array) {
    if (this.closed) return;
    const peer = this.peer;
    queueMicrotask(() => peer.cb?.(payload));
  }
  close() {
    this.closed = true;
  }
}

class FakeRental {
  readonly key = generateIdentityKey();
  readonly link: NeteaseLink;
  readonly clientChannel: MemoryChannel;
  readonly pyRpc: unknown[] = [];
  readonly json: string[] = [];
  readonly statuses: number[] = [];
  command: string | null = null;
  heartbeats = 0;

  constructor(clientKey: KeyPair) {
    const serverChannel = new MemoryChannel();
    this.clientChannel = new MemoryChannel();
    serverChannel.peer = this.clientChannel;
    this.clientChannel.peer = serverChannel;
    // 服务端侧同样不带校验和，模拟网易租赁服的实际行为。
    this.link = new NeteaseLink(serverChannel, { checksum: false });
    this.link.onPackets((packets) => this.handle(packets, clientKey));
  }

  private handle(packets: Uint8Array[], clientKey: KeyPair) {
    for (const packet of packets) {
      const id = packet[0];
      switch (id) {
        case PacketId.RequestNetworkSettings: {
          this.link.send(new Writer().varint(PacketId.NetworkSettings).u16le(0).u16le(2).bool(false).u8(0).f32le(0).end());
          // From here the NetEase build compresses with one continuous deflate stream.
          this.link.setCompression('deflate');
          break;
        }
        case PacketId.Login: {
          const salt = newSalt();
          const jwt = signJwt({ alg: 'ES384', x5u: b64url(this.key.publicDer) }, { salt: b64url(salt), exp: 9999999999 }, this.key.privateKey);
          const secret = diffieHellman({
            privateKey: this.key.privateKey,
            publicKey: createPublicKey({ key: clientKey.publicDer, format: 'der', type: 'spki' }),
          });
          this.link.send(new Writer().u8(PacketId.ServerToClientHandshake).str(jwt).end());
          this.link.enableEncryption(new SessionCipher(createHash('sha256').update(salt).update(secret).digest()));
          break;
        }
        case PacketId.ClientToServerHandshake:
          this.link.send(new Writer().u8(PacketId.ResourcePacksInfo).end());
          break;
        case PacketId.ResourcePackClientResponse: {
          const status = packet[1];
          this.statuses.push(status);
          if (status === 3) this.link.send(new Writer().u8(PacketId.ResourcePackStack).end());
          if (status === 4) this.link.send(new Writer().u8(PacketId.StartGame).zigzag64(777n).end());
          break;
        }
        case 203: {
          const len = packet[1];
          this.json.push(Buffer.from(packet.subarray(2, 2 + len)).toString('utf8'));
          break;
        }
        case 200: {
          // 包 id 是 varint（200 → c8 01），载荷从第 2 字节开始
          const frame = decodePyRpc(packet.subarray(2));
          this.pyRpc.push(frame.value);
          const value = frame.value as unknown[];
          if (value?.[0] === 'C2SHeartBeat') {
            this.heartbeats++;
          }
          if (value?.[0] === 'ModEventC2S') {
            const inner = value[1] as unknown[];
            if (inner?.[1] === 'aiCommand') {
              const event = inner[3] as { cmd?: string; uuid?: string };
              this.command = event.cmd ?? null;
              // 回执：真实服务端回 [b'c', [14, {uuid, executeResult}], nil]
              this.sendPyRpc(['c', [14, { uuid: event.uuid ?? '', executeResult: true }], null]);
            }
          }
          break;
        }
        default:
          break;
      }
    }
  }

  /** Sends a PyRpc the way the server does: id 200 is a two-byte varint (c8 01). */
  private sendPyRpc(value: unknown, op = 0x0094d408) {
    this.link.send(new Uint8Array([0xc8, 0x01, ...encodePyRpc(value, op)]));
  }

  /** Sends a challenge the way the server does. */
  sendChallenge(value: unknown) {
    this.sendPyRpc(value);
  }
}

test('netease transport: login, join burst, heartbeat reply and an AI command', async () => {
  const auth = new LocalChainAuth({ uid: '1000000001', displayName: '碳烤大土豆999', serverId: '1234567890123456789' });
  const identity = await auth.login();
  assert.equal(uidFromChain(identity), '1000000001');

  const server = new FakeRental(auth.key);
  const transport = new NeteaseTransport({
    address: '1.95.233.225:19067',
    auth,
    connectRaw: async () => server.clientChannel,
  });
  const connected = await transport.connect();
  assert.equal(connected.encrypted, true);
  assert.equal(connected.entityUniqueId, '777');
  assert.deepEqual(server.statuses, [3, 4]);

  // The join burst arrives in order: NeteaseJson LOGIN_UID first, then the PyRpc messages.
  const expected = joinSequence({ uid: '1000000001', entityUniqueId: '777', uiVariant: 1 }).map((m) => m.name);
  await waitFor(() => server.pyRpc.length >= expected.length - 1, 2000);
  assert.match(server.json[0] ?? '', /"LOGIN_UID"/);

  // Heartbeat challenge -> C2SHeartBeat reply.
  server.sendChallenge(['S2CHeartBeat', [{ t: 3 }], null]);
  await waitFor(() => server.heartbeats === 1, 2000);

  const result = await transport.send('fill 0 64 0 1 65 1 stone');
  assert.equal(result.outcome, 'ok');
  await waitFor(() => server.command !== null, 2000);
  // 坐标类命令会套一层 execute as @a[name=…] at @s run，让坐标落在机器人身上
  assert.equal(server.command, 'execute run execute as @a[name="碳烤大土豆999"] at @s run fill 0 64 0 1 65 1 stone');
  await transport.close();
});

test('netease transport: the AI command frame is the documented shape', async () => {
  const auth = new LocalChainAuth({ uid: '1', displayName: 'robot' });
  const server = new FakeRental(auth.key);
  const transport = new NeteaseTransport({ address: '127.0.0.1:1', auth, connectRaw: async () => server.clientChannel });
  await transport.connect();
  await transport.send('/say hi');
  await waitFor(() => server.command !== null, 2000);
  assert.equal(server.command, 'execute run say hi');
  await transport.close();
});

test('netease transport: StartGame entity id is read as a zigzag64', () => {
  const packet = new Writer().u8(PacketId.StartGame).zigzag64(-42n).end();
  assert.equal(readEntityUniqueId(packet), '-42');
  assert.equal(readEntityUniqueId(new Uint8Array([0x0b])), null);
});

const waitFor = async (predicate: () => boolean, timeoutMs: number) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('netease transport: sendBatch does not wait after a batch unless asked to (it used to cost 1.2 s per batch)', async () => {
  const auth = new LocalChainAuth({ uid: '1', displayName: 'robot' });
  const server = new FakeRental(auth.key);
  const transport = new NeteaseTransport({ address: '127.0.0.1:1', auth, connectRaw: async () => server.clientChannel });
  await transport.connect();
  const t0 = Date.now();
  for (let i = 0; i < 3; i++) await transport.sendBatch(['say hi']);
  assert.ok(Date.now() - t0 < 600, `3 batches took ${Date.now() - t0} ms`);
  const t1 = Date.now();
  await transport.sendBatch(['say hi'], { lingerMs: 300 });
  assert.ok(Date.now() - t1 >= 280);
  await transport.close();
});

test('client info uses the current account and never falls back to a captured UID', () => {
  for (const uid of ['12345', '1000000001', '123456789012']) {
    const bytes = clientInfo236(uid)!;
    assert.equal(bytes[21], uid.length);
    assert.equal(Buffer.from(bytes.slice(22, 22 + uid.length)).toString(), uid);
    assert.equal(bytes.length, 87 + uid.length);
  }
  for (const invalid of ['', 'bad', '1'.repeat(21)]) assert.equal(clientInfo236(invalid), undefined);
});

test('server disconnect releases a held terminal even when stdin is still open', { timeout: 15000 }, async () => {
  const { waitForTerminalEnd } = await import('../src/importer/gui.ts');
  const auth = new LocalChainAuth({ uid: '1', displayName: 'robot' });
  const server = new FakeRental(auth.key);
  const transport = new NeteaseTransport({ address: '127.0.0.1:1', auth, connectRaw: async () => server.clientChannel });
  try {
    await transport.connect();
    assert.equal((await transport.probe()).ok, true);
    server.link.send(Uint8Array.of(0x05, 0));
    const stdinOpen = new Promise<void>(() => {});
    await waitForTerminalEnd(transport.disconnected, stdinOpen, async () => assert.fail('stdin is open'));
    assert.equal((await transport.probe()).ok, false);
  } finally {
    await transport.close();
    server.link.close();
  }
});
