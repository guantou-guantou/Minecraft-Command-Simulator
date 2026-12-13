import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearRisk, recordRiskHit, riskMarkerPath, riskRemainingMs, stateDir } from '../src/importer/state.ts';
import { runGui, type GuiEvent } from '../src/importer/gui.ts';

const withState = async (f: (dir: string) => Promise<void> | void) => {
  const dir = mkdtempSync(join(tmpdir(), 'imp-state-'));
  const before = { dir: process.env.NC_STATE_DIR, cool: process.env.NC_RISK_COOLDOWN_MS };
  process.env.NC_STATE_DIR = dir;
  delete process.env.NC_RISK_COOLDOWN_MS;
  try {
    await f(dir);
  } finally {
    if (before.dir === undefined) delete process.env.NC_STATE_DIR; else process.env.NC_STATE_DIR = before.dir;
    if (before.cool !== undefined) process.env.NC_RISK_COOLDOWN_MS = before.cool;
    rmSync(dir, { recursive: true, force: true });
  }
};

test('状态目录：由 NC_STATE_DIR 决定，没有写死的机器路径', () =>
  withState((dir) => {
    assert.equal(stateDir(), dir);
    assert.equal(riskMarkerPath(), join(dir, 'importer-risk-blocked'));
    delete process.env.NC_STATE_DIR;
    assert.doesNotMatch(stateDir(), /^\/root/);
    assert.match(stateDir(), /\.mcsim-importer$/);
  }));

test('风控冷却：命中后在冷却期内剩余时间大于 0，过期或手动解除后为 0', () =>
  withState(() => {
    assert.equal(riskRemainingMs(), 0);
    recordRiskHit('mpay 登录触发风控');
    assert.ok(riskRemainingMs() > 29 * 60 * 1000);
    const old = new Date(Date.now() - 31 * 60 * 1000);
    utimesSync(riskMarkerPath(), old, old);
    assert.equal(riskRemainingMs(), 0, 'cooled down');
    recordRiskHit('again');
    assert.equal(statSync(riskMarkerPath()).isFile(), true);
    clearRisk();
    assert.equal(existsSync(riskMarkerPath()), false);
    assert.equal(riskRemainingMs(), 0);
  }));

test('GUI：冷却期内一开始就拒绝，不联网，并报 risk', () =>
  withState(async () => {
    recordRiskHit('x');
    const events: GuiEvent[] = [];
    const ok = await runGui({ login: { kind: 'password', account: 'a', password: 'b' }, server: { kind: 'rental', number: '12345678' }, import: { file: 'a.bdx', at: [0, 0, 0] } }, (e) => events.push(e));
    assert.equal(ok, false);
    assert.equal(events.length, 1);
    assert.deepEqual([events[0].type, (events[0] as { kind?: string }).kind], ['error', 'risk']);
  }));

test('链接握手私钥：不随程序发布，从环境变量或文件读取，缺失时报清楚的错', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const { loadLinkPrivateKey, LINK_KEY_MISSING } = await import('../src/importer/naccount/link-keys.ts');
  const src = (await import('node:fs')).readFileSync('src/importer/naccount/link-keys.ts', 'utf8');
  assert.doesNotMatch(src, /PRIVATE_KEY_B64|MIIEp/, 'no private key material in the source');
  await withState((dir) => {
    const saved = { a: process.env.NC_LINK_PRIVATE_KEY, b: process.env.NC_LINK_KEY_FILE };
    delete process.env.NC_LINK_PRIVATE_KEY;
    delete process.env.NC_LINK_KEY_FILE;
    try {
      assert.throws(() => loadLinkPrivateKey(), new RegExp(LINK_KEY_MISSING.slice(0, 10)));
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
      process.env.NC_LINK_PRIVATE_KEY = pem;
      assert.equal(loadLinkPrivateKey().asymmetricKeyType, 'rsa');
      process.env.NC_LINK_PRIVATE_KEY = (privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer).toString('base64');
      assert.equal(loadLinkPrivateKey().asymmetricKeyType, 'rsa');
      delete process.env.NC_LINK_PRIVATE_KEY;
      writeFileSync(join(dir, 'link-private-key'), pem);
      assert.equal(loadLinkPrivateKey().asymmetricKeyType, 'rsa');
    } finally {
      if (saved.a !== undefined) process.env.NC_LINK_PRIVATE_KEY = saved.a;
      if (saved.b !== undefined) process.env.NC_LINK_KEY_FILE = saved.b;
    }
  });
});
