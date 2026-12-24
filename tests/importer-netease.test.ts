import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { decodeMsgpack, encodeMsgpack } from '../src/importer/net/msgpack.ts';
import { PyRpcOp, decodePyRpc, encodePyRpc } from '../src/importer/netease/frame.ts';
import { encodeAiCommand, aiCommandValue } from '../src/importer/netease/commands.ts';
import { NETEASE_KEYS, handleChallenge, neteaseDec, neteaseStartTypeAnswer } from '../src/importer/netease/challenge.ts';
import { joinSequence } from '../src/importer/netease/join.ts';
import { buildNeteaseChain, neteaseExtraData } from '../src/importer/netease/chain.ts';
import { generateIdentityKey, readJwt, verifyJwt } from '../src/importer/net/crypto.ts';
import { Reader } from '../src/importer/net/bytes.ts';

test('msgpack: nested values survive a round trip', () => {
  const value = ['ModEventC2S', ['Minecraft', 'aiCommand', 'ExecuteCommandEvent', { cmd: 'say 你好', uuid: 'a-b-c', n: -7, big: 300, f: 1.5, yes: true, no: false, none: null }], null, new Uint8Array([1, 2, 3])];
  const back = decodeMsgpack(encodeMsgpack(value)) as unknown[];
  assert.equal(back[0], 'ModEventC2S');
  const map = (back[1] as unknown[])[3] as Record<string, unknown>;
  assert.equal(map.cmd, 'say 你好');
  assert.equal(map.n, -7);
  assert.equal(map.big, 300);
  assert.equal(map.f, 1.5);
  assert.equal(map.yes, true);
  assert.equal(map.none, null);
  assert.deepEqual([...(back[3] as Uint8Array)], [1, 2, 3]);
});

test('frame: PyRpc round trip keeps the operation type and the value', () => {
  const payload = encodePyRpc(['S2CHeartBeat', [{ t: 5 }], null]);
  const back = decodePyRpc(payload);
  assert.equal(back.op, PyRpcOp.send);
  assert.deepEqual(back.value, ['S2CHeartBeat', [{ t: 5 }], null]);
  const recv = decodePyRpc(encodePyRpc(['x', [], null], PyRpcOp.recv));
  assert.equal(recv.op, PyRpcOp.recv);
});

test('commands: the AI command is the shape the rental server accepts', () => {
  // 命令以 `execute run ` 开头（NC_AI_PREFIX=0 可关）：这是否必须要真服确认，离线测试只锁住现在的形状。
  const payload = encodeAiCommand('fill 0 0 0 1 1 1 stone', 'req-1');
  const frame = decodePyRpc(payload);
  assert.deepEqual(frame.value, ['ModEventC2S', ['Minecraft', 'aiCommand', 'ExecuteCommandEvent', { cmd: 'execute run fill 0 0 0 1 1 1 stone', uuid: 'req-1' }], null]);
  // 给 bot 名时，坐标类命令套一层 execute as @a[name=...] at @s run，坐标才落在 bot 身上。
  const dim = decodePyRpc(encodeAiCommand('fill 0 0 0 1 1 1 stone', 'req-2', 'Bot_1'));
  const inner = (dim.value as unknown[])[1] as unknown[];
  assert.equal((inner[3] as { cmd: string }).cmd, 'execute run execute as @a[name="Bot_1"] at @s run fill 0 0 0 1 1 1 stone');
});

test('challenge: the key table is 16 keys of 16 bytes', () => {
  assert.equal(NETEASE_KEYS.length, 16);
  for (const key of NETEASE_KEYS) assert.equal(key.length, 16);
});

test('challenge: GetStartType content decrypts with the indexed key', () => {
  const index = 3;
  const iv = Buffer.from('0102030405060708090a0b0c0d0e0f10', 'hex');
  const plain = Buffer.alloc(16);
  Buffer.from('answer-42').copy(plain);
  const cipher = createCipheriv('aes-128-cbc', NETEASE_KEYS[index], iv);
  cipher.setAutoPadding(false);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tail = Buffer.from([(index << 4) | 0x05]);
  const content = Buffer.concat([iv, ciphertext, tail]).toString('hex');
  assert.equal(neteaseDec(content), 'answer-42');
});

test('challenge: SetStartType reply is a fresh encrypted uid+session+nonce blob', () => {
  const index = 5;
  const iv = Buffer.from('0123456789abcdef', 'utf8');
  const session = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const nonce = 'ABCDEFGHIJKLMNOP';
  const plain = Buffer.from(session + nonce, 'ascii');
  const padded = Buffer.concat([plain, Buffer.alloc(64 - plain.length)]);
  const cipher = createCipheriv('aes-128-cbc', NETEASE_KEYS[index], iv);
  cipher.setAutoPadding(false);
  const ct = Buffer.concat([cipher.update(padded), cipher.final()]);
  const content = Buffer.concat([iv, ct, Buffer.from([(index << 4) | 0x04])]).toString('hex');
  const answer = neteaseStartTypeAnswer(content, '1000000001');
  assert.equal(answer.length, 162);
  const raw = Buffer.from(answer, 'hex');
  assert.equal(raw.length, 81);
  const answerIndex = (raw[raw.length - 1] >> 4) & 0x0f;
  const answerPlain = (() => {
    const d = createDecipheriv('aes-128-cbc', NETEASE_KEYS[answerIndex], raw.subarray(0, 16));
    d.setAutoPadding(false);
    return Buffer.concat([d.update(raw.subarray(16, raw.length - 1)), d.final()]);
  })();
  const text = answerPlain.toString('utf8').replace(/\0+$/, '');
  assert.ok(text.startsWith('1000000001' + session));
  assert.equal(text.length, 10 + 36 + 16);
  assert.match(text.slice(-16), /^[0-9A-Za-z]{16}$/);
  const single = handleChallenge(['GetStartType', [content], null], { uid: '1000000001' });
  assert.equal(single.kind, 'reply');
  assert.equal((single as { value: unknown }).value && ((single as { value: unknown[] }).value[1] as string[])[0].length, 162);
});

test('challenge: heartbeat and GetStartType produce replies, check-num exposes the module and salt', () => {
  const hb = handleChallenge(['S2CHeartBeat', [{ is_64: null, t: 9 }], null]);
  assert.deepEqual(hb, { kind: 'reply', name: 'C2SHeartBeat', value: ['C2SHeartBeat', [{ is_64: null, t: 9 }], null] });

  const index = 0;
  const iv = Buffer.alloc(16, 7);
  const cipher = createCipheriv('aes-128-cbc', NETEASE_KEYS[index], iv);
  cipher.setAutoPadding(false);
  const ct = Buffer.concat([cipher.update(Buffer.concat([Buffer.from('go'), Buffer.alloc(14)])), cipher.final()]);
  const content = Buffer.concat([iv, ct, Buffer.from([index << 4])]).toString('hex');
  const start = handleChallenge(['GetStartType', [content], null]);
  assert.equal(start.kind, 'reply');
  assert.deepEqual((start as { value: unknown }).value, ['SetStartType', ['go'], null]);

  const check = handleChallenge(['GetMCPCheckNum', ['a1', ['b2']], null]);
  assert.deepEqual(check, { kind: 'check-num', first: 'a1', second: 'b2' });
  assert.deepEqual(handleChallenge(['SetOwnerId', [1], null]), { kind: 'none', name: 'SetOwnerId' });
});

test('join: the burst follows the known order and starts with LOGIN_UID', () => {
  // 顺序对照 2026-12-18 的官方 1.21.130 抓包：权限/鞘翅请求 → addons finished →
  // 七参数 SyncUsingMod → 后续 UI/RPC。ClientLoadAddonsFinishedFromGac 默认发送。
  const msgs = joinSequence({ uid: '123456', entityUniqueId: '999', uiVariant: 1, skinId: 'Standard_Custom' });
  assert.deepEqual(
    msgs.map((m) => m.name),
    ['e', 'LOGIN_UID', 'RequestElytraInitState', 'RequestPermissionState', 'ClientLoadAddonsFinishedFromGac', 'SyncUsingMod', 'SyncVipSkinUuid', 'AiCommandSwitchChanged', 'OnPing', 'C2SHeartBeat', 'GetLoadedInstances', 'arenaGamePlayerFinishLoad', 'PlayerUiInit'],
  );
  // MCP 校验默认开（NBT/命令方块那一路的前置），skipMcp 仍然能把它拿掉
  const withMcp = joinSequence({ uid: '1', entityUniqueId: '2', uiVariant: 0, skipMcp: false });
  assert.ok(withMcp.some((m) => m.name === 'ClientLoadAddonsFinishedFromGac'));
  const json = msgs[1].json!;
  const r = new Reader(json);
  assert.equal(r.u8(), 203);
  const text = Buffer.from(r.bytes(r.varint())).toString('utf8');
  assert.deepEqual(JSON.parse(text), { eventName: 'LOGIN_UID', resid: '', uid: '123456' });
  const synced = decodePyRpc(msgs.find((m) => m.name === 'SyncUsingMod')!.pyRpc!).value as unknown[];
  assert.deepEqual(synced, ['SyncUsingMod', [[], 'Standard_Custom', null, false, {}, '-1', {}], null]);
  const loaded = decodePyRpc(msgs.find((m) => m.name === 'GetLoadedInstances')!.pyRpc!).value as unknown[];
  assert.deepEqual(loaded, ['ModEventC2S', ['Minecraft', 'Preset', 'GetLoadedInstances', { playerId: '999' }], null]);
});

test('join: skipping the MCP message drops it, and uiVariant 0 sends no PlayerUiInit', () => {
  const msgs = joinSequence({ uid: '1', entityUniqueId: '2', skipMcp: true, uiVariant: 0 });
  assert.ok(!msgs.some((m) => m.name === 'ClientLoadAddonsFinishedFromGac'));
  assert.ok(!msgs.some((m) => m.name === 'PlayerUiInit'));
});

test('chain: two JWTs, numeric uid, rental sid and a verifiable signature', () => {
  const key = generateIdentityKey();
  const built = buildNeteaseChain(key, { uid: '424242', displayName: 'robot', serverId: '98765' });
  // [client token, t1, t2] - the client prepends one, like gophertunnel's login.Encode.
  assert.equal(built.chain.length, 3);
  const t2 = verifyJwt(built.chain[2], key.publicDer);
  assert.ok(t2, 'the second chain token verifies against its own key');
  const extra = t2!.payload.extraData as Record<string, unknown>;
  assert.equal(extra.uid, 424242);
  assert.equal(extra.netease_sid, '98765');
  assert.equal(extra.game_type, 'RentalGame');
  assert.equal(extra.XUID, (10000000n + 424242n).toString(16).padStart(8, '0'));
  assert.equal(extra.identity, `00000000-0000-4000-8000-0000${extra.XUID}`);
  assert.equal(extra.env, 'obt');
  assert.equal(extra.platform, 'pe');
  assert.equal(extra.version, 2);
  assert.ok(!('titleId' in extra));
  assert.equal(readJwt(built.chain[0])?.header.alg, 'ES384');
  assert.equal((readJwt(built.chain[0])!.payload as Record<string, unknown>).identityPublicKey, built.publicKey);
  assert.equal((readJwt(built.chain[0])!.payload as Record<string, unknown>).certificateAuthority, true);
});

test('chain: the captured XUID wins when supplied', () => {
  const extra = neteaseExtraData({ uid: '1000000001', displayName: 'x', xuid: '4b4797f8', serverId: '1234567890123456789' });
  assert.equal(extra.XUID, '4b4797f8');
  assert.equal(extra.identity, '00000000-0000-4000-8000-00004b4797f8');
  assert.equal(extra.netease_sid, '1234567890123456789');
  assert.equal(extra.game_type, 'RentalGame');
  assert.equal(extra.engineVersion, '3.10.5.301327');
});

test('chain: meta fields can be dropped and a non-numeric uid is refused', () => {
  const dropped = neteaseExtraData({ uid: '7', displayName: 'x', omitMeta: true });
  assert.ok(!('env' in dropped) && !('platform' in dropped));
  const custom = neteaseExtraData({ uid: '7', displayName: 'x', env: 'production', platform: 'ios' });
  assert.equal(custom.env, 'production');
  assert.equal(custom.platform, 'ios');
  assert.throws(() => buildNeteaseChain(generateIdentityKey(), { uid: 'abc', displayName: 'x' }), /numeric/);
  assert.equal(neteaseExtraData({ uid: '7', displayName: 'x' }).netease_sid, '7:NetworkGame');
});
