import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateConfig, errorKind } from '../src/importer/gui.ts';
import { RiskControlError } from '../src/importer/naccount/mpay.ts';

const require = createRequire(import.meta.url);
const bridge = require('../electron/importer-core.cjs') as {
  buildConfig: (p: Record<string, unknown>) => Record<string, unknown>;
  status: (ctx: Record<string, unknown>) => { enabled: boolean; riskRemainingMs: number; cli: string; cliExists: boolean; canEncrypt: boolean; credentials: unknown };
  saveCredentials: (ctx: Record<string, unknown>, payload: Record<string, unknown>) => { saved: boolean };
  loadCredentials: (ctx: Record<string, unknown>) => Record<string, string> | null;
  clearCredentials: (ctx: Record<string, unknown>) => { saved: boolean };
  saveSession: (ctx: Record<string, unknown>, s: { uid: string; token: string; displayName?: string }) => { saved: boolean };
  loadSession: (ctx: Record<string, unknown>) => { uid: string; token: string; displayName: string; savedAt: string } | null;
  clearSession: (ctx: Record<string, unknown>) => { saved: boolean };
  loadDevice: (ctx: Record<string, unknown>) => { deviceId: string } | null;
  saveDevice: (ctx: Record<string, unknown>, d: Record<string, unknown>) => { saved: boolean };
  loadKeyPem: (ctx: Record<string, unknown>) => string | null;
  saveKeyPem: (ctx: Record<string, unknown>, pem: string) => { saved: boolean };
  riskRemainingMs: (ctx: Record<string, unknown>) => number;
  clearRisk: (ctx: Record<string, unknown>) => { riskRemainingMs: number };
  setEnabled: (ctx: Record<string, unknown>, enabled: boolean) => { enabled: boolean };
  acceptConsent: (ctx: Record<string, unknown>) => { consented: boolean };
  requireConsent: (ctx: Record<string, unknown>) => void;
  extractLinkKey: (text: string) => string;
  saveLinkKey: (ctx: Record<string, unknown>, text: string) => { saved: boolean };
  loadLinkKey: (ctx: Record<string, unknown>) => string | null;
};

test('gui 配置校验：缺字段时报得准', () => {
  assert.throws(() => validateConfig(null), /不是对象/);
  assert.throws(() => validateConfig({}), /server/);
  assert.throws(() => validateConfig({ server: { number: '12345678' } }), /import.file/);
  assert.throws(
    () => validateConfig({ server: { number: '12345678' }, import: { file: 'a.bdx', at: [1, 2] } }),
    /三个数字/,
  );
  assert.throws(
    () => validateConfig({ server: { number: '12345678' }, import: { file: 'a.bdx', at: [1, 2, 3] }, keyPath: '/k' }),
    /login.kind/,
  );
});

test('gui 配置校验：合法配置原样通过，数字坐标与字符串服务器号归一化', () => {
  // 19 位的其实是 server_id，填进服号栏会被挡下
  assert.throws(
    () => validateConfig({
      login: { kind: 'sms', mobile: '13800138000', code: '1' },
      server: { number: 1234567890123456789 },
      import: { file: '/tmp/a.bdx', at: [1, 2, 3] },
      keyPath: '/tmp/k.pem',
    }),
    /4-8 位服务器号/,
  );
  // 同一串数字放在 id 栏但用 number 类型传，会丢精度，必须报错
  assert.throws(
    () => validateConfig({
      login: { kind: 'sms', mobile: '13800138000', code: '1' },
      server: { number: '12345678', id: 1234567890123456789 },
      import: { file: '/tmp/a.bdx', at: [1, 2, 3] },
      keyPath: '/tmp/k.pem',
    }),
    /字符串传递/,
  );
  const c = validateConfig({
    login: { kind: 'sms', mobile: '13800138000', code: '123456' },
    server: { number: '12345678', id: '1234567890123456789' },
    import: { file: '/tmp/a.bdx', at: [1, -40, 3] },
    keyPath: '/tmp/key.pem',
  });
  assert.equal(c.login.kind, 'sms');
  const rental = c.server as { kind: string; number: string; id?: string };
  assert.equal(rental.kind, 'rental');
  assert.equal(rental.number, '12345678');
  assert.equal(rental.id, '1234567890123456789');
  assert.deepEqual(c.import?.at, [1, -40, 3]);
});

test('服务器号：4~8 位都接受，19 位 server_id 填错栏位会被挡下', () => {
  const base = (number: string) => ({
    login: { kind: 'sms', mobile: '13800138000', code: '1' },
    server: { number },
    import: { file: '/tmp/a.bdx', at: [0, 0, 0] },
    keyPath: '/tmp/k.pem',
  });
  for (const ok of ['1234', '12345678', '12345', '1234567']) assert.equal((validateConfig(base(ok)).server as { number: string }).number, ok);
  assert.throws(() => validateConfig(base('1234567890123456789')), /4-8 位服务器号/);
  assert.throws(() => validateConfig(base('123')), /4-8 位服务器号/);
  assert.throws(() => validateConfig(base('abcd1234')), /4-8 位服务器号/);
});

test('gui 错误分类：风控 / 认证 / 网络 各自归位', () => {
  assert.deepEqual(errorKind(new RiskControlError('mpay 登录触发风控')), { type: 'error', kind: 'risk', message: 'mpay 登录触发风控' });
  assert.equal(errorKind(new Error('换链没有返回 chain')).kind, 'auth');
  assert.equal(errorKind(new Error('connect ECONNREFUSED 1.2.3.4:19067')).kind, 'network');
  assert.equal(errorKind(new Error('别的东西')).kind, 'internal');
});

test('主进程桥：凭据经 encrypt/decrypt 存回，清除后为空', () => {
  const { mkdtempSync, rmSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'importer-'));
  // 用可逆的假加密模拟 safeStorage
  const cryptoStub = { isAvailable: () => true, encrypt: (s: string) => Buffer.from(`enc:${s}`), decrypt: (b: Buffer) => String(b).replace(/^enc:/, '') };
  const ctx = { userData: dir, crypto: cryptoStub, appRoot: '/app' };
  try {
    assert.equal(bridge.loadCredentials(ctx), null);
    assert.deepEqual(bridge.saveCredentials(ctx, { account: 'a@b.c', password: 'p' }), { saved: true });
    assert.deepEqual(bridge.loadCredentials(ctx), { account: 'a@b.c', password: 'p' });
    // saving the phone number keeps the account, and a new number replaces the old one
    bridge.saveCredentials(ctx, { mobile: '13800138000' });
    assert.deepEqual(bridge.loadCredentials(ctx), { account: 'a@b.c', password: 'p', mobile: '13800138000' });
    bridge.saveCredentials(ctx, { mobile: '13900139000' });
    assert.equal(bridge.loadCredentials(ctx)?.mobile, '13900139000');
    assert.deepEqual(bridge.clearCredentials(ctx), { saved: false });
    assert.equal(bridge.loadCredentials(ctx), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('配置：短信登录可以只带 upstream（上行短信场景没有验证码）', () => {
  const cfg = validateConfig({ login: { kind: 'sms', mobile: '133', code: '', upstream: '登录验证-abc' }, loginOnly: true });
  assert.equal((cfg.login as { upstream?: string }).upstream, '登录验证-abc');
  assert.throws(() => validateConfig({ login: { kind: 'sms', mobile: '133', code: '' }, loginOnly: true }), /code/);
});

test('主进程桥：buildConfig 把登录方式拼成子进程要的形状', () => {
  const cfg = bridge.buildConfig({
    key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
    device: { deviceId: 'd', udid: 'u', deviceKey: 'k', uniqueId: 'q' },
    login: { kind: 'sms', mobile: '133', code: '1' },
    serverNumber: '12345678',
    serverId: '1234567890123456789',
    file: '/tmp/a.bdx',
    at: [10, -40, 20],
  });
  assert.deepEqual(cfg.server, { number: '12345678', id: '1234567890123456789' });
  assert.deepEqual(cfg.import, { file: '/tmp/a.bdx', at: [10, -40, 20] });
  assert.equal(String(cfg.key).includes('PRIVATE KEY'), true);
  assert.equal(cfg.keyPath, undefined, 'the key travels in the config, not as a path to a plain file');
  assert.equal((cfg.device as { deviceId: string }).deviceId, 'd');
});

const fakeCrypto = { isAvailable: () => true, encrypt: (t: string) => Buffer.from(`enc:${t}`), decrypt: (b: Buffer) => b.toString().replace(/^enc:/, '') };

test('主进程桥：设备和会话密钥加密存放，旧的明文密钥文件会被迁移并删除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'imp-'));
  try {
    const ctx = { userData: dir, crypto: fakeCrypto };
    assert.equal(bridge.loadDevice(ctx), null);
    bridge.saveDevice(ctx, { deviceId: 'd1', udid: 'u', deviceKey: 'k', uniqueId: 'q' });
    assert.equal(bridge.loadDevice(ctx)?.deviceId, 'd1');
    assert.equal(readFileSync(join(dir, 'importer-device.bin'), 'utf8').startsWith('enc:'), true, 'not plain JSON on disk');
    writeFileSync(join(dir, 'importer-key.pem'), '-----BEGIN PRIVATE KEY-----\nold\n-----END PRIVATE KEY-----\n');
    assert.match(String(bridge.loadKeyPem(ctx)), /old/);
    assert.equal(existsSync(join(dir, 'importer-key.pem')), false);
    assert.equal(readFileSync(join(dir, 'importer-key.bin'), 'utf8').startsWith('enc:'), true);
    assert.throws(() => bridge.saveKeyPem({ userData: dir, crypto: { isAvailable: () => false } }, 'x'), /safeStorage/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('主进程桥：默认关闭，接受当前版本的说明后才放行，风控冷却能读也能解除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'imp-'));
  try {
    const ctx = { appRoot: dir, userData: dir, crypto: fakeCrypto };
    assert.equal(bridge.status(ctx).enabled, false);
    assert.throws(() => bridge.requireConsent(ctx), /风险说明/);
    bridge.acceptConsent(ctx);
    bridge.setEnabled(ctx, true);
    assert.doesNotThrow(() => bridge.requireConsent(ctx));
    assert.equal(bridge.status(ctx).enabled, true);
    assert.equal(bridge.riskRemainingMs(ctx), 0);
    writeFileSync(join(dir, 'importer-risk-blocked'), 'x');
    assert.ok(bridge.riskRemainingMs(ctx) > 25 * 60 * 1000);
    assert.equal(bridge.status(ctx).riskRemainingMs > 0, true);
    bridge.clearRisk(ctx);
    assert.equal(bridge.riskRemainingMs(ctx), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('短信发送：HTTP 200 但响应为空时按成功处理，不再误报风控', async () => {
  const { sendSms } = await import('../src/importer/naccount/mpay-sms.ts');
  const DEVICE_PHONE = { deviceId: 'test-device-id-d', udid: '0'.repeat(40), deviceKey: '1'.repeat(32), uniqueId: '2'.repeat(32) };
  const real = globalThis.fetch;
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new TextEncoder().encode('').buffer,
      text: async () => '',
    }) as unknown as Response) as typeof fetch;
  try {
    const r = await sendSms('13800138000', DEVICE_PHONE);
    assert.equal(r.ok, true);
    assert.doesNotMatch(r.message, /风控/);
  } finally {
    globalThis.fetch = real;
  }
});

test('登录态可以复用：validateConfig 接受 session，不必带密码', () => {
  const c = validateConfig({
    login: { kind: 'session', uid: '1000000001', token: 'TOKEN' },
    server: { number: '12345678' },
    import: { file: '/tmp/a.bdx', at: [0, -40, 0] },
    keyPath: '/tmp/k.pem',
  });
  assert.equal(c.login.kind, 'session');
  assert.throws(
    () => validateConfig({ login: { kind: 'session', uid: 'x' }, server: { number: '12345678' }, import: { file: 'a', at: [0, 0, 0] }, keyPath: '/k' }),
    /uid \/ token/,
  );
});

test('登录态存盘：写入后能读回，过期（>1 小时）读回 null，清除后为空', () => {
  const { mkdtempSync, rmSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'importer-session-'));
  const cryptoStub = { isAvailable: () => true, encrypt: (s: string) => Buffer.from(`enc:${s}`), decrypt: (b: Buffer) => String(b).replace(/^enc:/, '') };
  const ctx = { userData: dir, crypto: cryptoStub, appRoot: '/app' };
  try {
    assert.equal(bridge.loadSession(ctx), null);
    bridge.saveSession(ctx, { uid: '1000000001', token: 'T', displayName: '土豆' });
    const got = bridge.loadSession(ctx);
    assert.equal(got?.uid, '1000000001');
    assert.equal(got?.displayName, '土豆');
    // 状态里能看出"已登录"
    assert.equal((bridge.status(ctx) as { session?: { uid: string } | null }).session?.uid, '1000000001');
    bridge.clearSession(ctx);
    assert.equal(bridge.loadSession(ctx), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('旧的 user-token 只要带 mpay 会话就仍可读回，供子进程静默续期', () => {
  const { mkdtempSync, rmSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'importer-session-stale-'));
  const cryptoStub = { isAvailable: () => true, encrypt: (s: string) => Buffer.from(`enc:${s}`), decrypt: (b: Buffer) => String(b).replace(/^enc:/, '') };
  const ctx = { userData: dir, crypto: cryptoStub, appRoot: '/app' };
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const write = (extra: Record<string, unknown>) => writeFileSync(join(dir, 'importer-session.bin'), cryptoStub.encrypt(JSON.stringify({
    uid: '1000000001', token: 'OLD', displayName: '土豆', savedAt: old, ...extra,
  })));
  try {
    write({});
    assert.equal(bridge.loadSession(ctx), null);
    write({ sdkuid: 'sdk', mpayToken: 'mpay' });
    const got = bridge.loadSession(ctx) as { uid?: string; sdkuid?: string; mpayToken?: string } | null;
    assert.equal(got?.uid, '1000000001');
    assert.equal(got?.sdkuid, 'sdk');
    assert.equal(got?.mpayToken, 'mpay');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loginOnly：只登录时不必提供 import，缺 import 的普通导入仍报错', () => {
  const base = { login: { kind: 'sms', mobile: '13800138000', code: '123456' }, server: { number: '12345678' }, keyPath: '/tmp/k.pem' };
  const cfg = validateConfig({ ...base, loginOnly: true });
  assert.equal(cfg.loginOnly, true);
  assert.equal(cfg.import, undefined);
  assert.throws(() => validateConfig(base), /import.file/);
});

test('loginOnly 不要求 server：只有登录信息也能通过校验', () => {
  const cfg = validateConfig({
    loginOnly: true,
    login: { kind: 'sms', mobile: '13800138000', code: '123456' },
    keyPath: '/tmp/k.pem',
  });
  assert.equal(cfg.loginOnly, true);
  assert.equal(cfg.server, undefined);
});

test('链接密钥：可以从 PEM、base64，或 ncbuilder 那种带 Go 常量的源码里取出来，并且先校验是不是真的 RSA 私钥', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = (privateKey.export({ type: 'pkcs1', format: 'der' }) as Buffer).toString('base64');
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
  const pieces = der.match(/.{1,70}/g)!.map((p) => `\t"${p}"`).join(' +\n');
  const goSource = `package naccount\n\nconst linkServerPub = "AAAA"\n\nconst linkServerPriv = ${pieces.trimStart()}\n\nfunc other() {}\n`;
  const dir = mkdtempSync(join(tmpdir(), 'imp-'));
  try {
    const ctx = { userData: dir, crypto: fakeCrypto };
    assert.equal(bridge.extractLinkKey(goSource), der, 'the quoted pieces of the constant are joined');
    for (const text of [pem, der, goSource, `${der.slice(0, 60)}\n${der.slice(60)}`]) {
      assert.deepEqual(bridge.saveLinkKey(ctx, text), { saved: true });
      assert.ok(bridge.loadLinkKey(ctx));
    }
    assert.equal(readFileSync(join(dir, 'importer-link-key.bin'), 'utf8').startsWith('enc:'), true, 'encrypted on disk');
    assert.throws(() => bridge.saveLinkKey(ctx, 'package x\nconst a = "short"'), /没有在这个文件里找到密钥/);
    assert.throws(() => bridge.saveLinkKey(ctx, 'A'.repeat(300)), /不是一把有效的 RSA 私钥/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('联机大厅：主进程打包后仍按房间处理，长 ID 全程为字符串', () => {
  const roomId = '1234567890123456789';
  const cfg = bridge.buildConfig({ login: { kind: 'session', uid: 'test', token: 'test' },
    serverNumber: roomId, roomId, roomPassword: 'example', file: 'demo.bdx', at: [0, 64, 0] });
  assert.deepEqual(validateConfig(cfg).server, { kind: 'lobby', roomId, password: 'example' });
});

test('告示牌模式在租赁服和大厅完整传递，非法值不会回落为普通导入', () => {
  for (const target of [{ serverNumber: '12345678' }, { roomId: '1234567890123456789' }]) {
    const config = (signMode?: string) => bridge.buildConfig({ ...target, login: { kind: 'session', uid: 'test', token: 'test' },
      file: 'sample.bdx', at: [0, 64, 0], signMode });
    assert.equal(validateConfig(config()).import?.signMode, 'write');
    for (const mode of ['write', 'verify', 'skip']) assert.equal(validateConfig(config(mode)).import?.signMode, mode);
    assert.throws(() => validateConfig(config('wrong')), /告示牌模式/);
  }
});

test('终端模式：配置不需要结构文件，main 进程的配置带 terminal 标记', () => {
  const login = { kind: 'session', uid: '1', token: 't' };
  const cfg = validateConfig({ terminal: true, login, server: { kind: 'rental', number: '12345678' } });
  assert.equal(cfg.terminal, true);
  assert.equal(cfg.import, undefined);
  assert.throws(() => validateConfig({ login, server: { kind: 'rental', number: '12345678' } }), /import\.file/);
  const built = bridge.buildConfig({ login, serverNumber: '12345678', terminal: true });
  assert.equal(built.terminal, true);
  assert.equal('import' in built, false);
});

test('预览模式：不登录也能统计控制台 NBT 容器的物品槽位', async () => {
  const { runGui } = await import('../src/importer/gui.ts');
  const cfg = validateConfig({ previewOnly: true, import: { file: 'tests/fixtures/enchant-trim-test.bdx', at: [0, 0, 0] } });
  const events: { type: string; summary?: Record<string, unknown> }[] = [];
  assert.equal(await runGui(cfg, (e) => events.push(e as never)), true);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'plan');
  assert.equal(events[0].summary?.containerSlots, 3, 'all three items in the NBT chest must count, including the plain apple');
  assert.equal(events[0].summary?.blocks, 10);
});

test('预览模式：不需要登录和服务器，读文件出计划就结束', async () => {
  const { runGui } = await import('../src/importer/gui.ts');
  const cfg = validateConfig({ previewOnly: true, import: { file: 'tests/fixtures/test_structure.mcstructure', at: [0, 64, 0] } });
  assert.equal(cfg.previewOnly, true);
  const events: { type: string; summary?: Record<string, unknown> }[] = [];
  const ok = await runGui(cfg, (e) => events.push(e as never));
  assert.equal(ok, true);
  assert.deepEqual(events.map((e) => e.type), ['plan']);
  const s = events[0].summary as { blocks: number; from: number[]; to: number[]; size: number[]; containerSlots: number };
  assert.equal(s.blocks, 12);
  assert.equal(s.from[1], 64);
  assert.equal(s.size.every((n) => n >= 1), true);
  assert.equal(s.containerSlots, 1, 'plain container item from the items phase');
  const bad = await runGui(validateConfig({ previewOnly: true, import: { file: 'tests/fixtures/nope.bdx', at: [0, 0, 0] } }), (e) => events.push(e as never));
  assert.equal(bad, false);
  assert.equal(events[events.length - 1].type, 'error');
});
