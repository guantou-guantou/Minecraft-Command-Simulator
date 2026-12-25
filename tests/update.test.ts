import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkServer, isInside, makeKey, openKey, publicText, signManifest, signRelease, type Manifest } from '../scripts/release-sign.ts';

interface State { phase: string; enabled: boolean; auto: boolean; version: string; page: string; received: number; total: number; error: string | null }
interface Updater {
  begin(): void; check(o?: { manual?: boolean }): Promise<string>; download(): Promise<boolean>; install(): Promise<boolean>;
  skip(): void; cancel(): void; setAuto(on: boolean): void; state(): State; stop(): void;
}
interface Sources { server: string | null; releases: string; api: string }
const require = createRequire(import.meta.url);
const core = require('../electron/update-core.cjs') as {
  PUBLIC_KEYS: string[]; SOURCES: Sources; INSTALLER_ARGS: string[];
  parseVersion(v: unknown): number[] | null; compareVersions(a: string, b: string): number; setupName(v: string): string;
  readEnvelope(text: string, keys: string[]): Manifest; newestRelease(list: unknown): string | null; setupUrls(s: Sources, m: unknown): string[];
  installKind(o: { platform: string; packaged: boolean; env: Record<string, string>; execPath: string; exists(f: string): boolean }): string;
};
const { createUpdater } = require('../electron/update.cjs') as { createUpdater(o: Record<string, unknown>): Updater };

const pair = generateKeyPairSync('ed25519'), spare = generateKeyPairSync('ed25519'), stranger = generateKeyPairSync('ed25519');
const KEYS = [publicText(pair.publicKey), publicText(spare.publicKey)];
const setup = randomBytes(300_000);
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const manifestOf = (version = '0.13.0', data = setup, change: object = {}): Manifest => ({
  format: 1, app: 'mc-command-sim', version, date: '2026-12-30', notes: { zh: '说明', en: 'Notes' },
  setup: { name: core.setupName(version), size: data.length, sha256: digest(data) }, ...change,
});
const signed = (m = manifestOf(), key: KeyObject = pair.privateKey) => signManifest(m, key);

test('only plain release versions count, and they compare by number', () => {
  assert.deepEqual(core.parseVersion('0.13.10'), [0, 13, 10]);
  for (const v of ['v0.13.0', '0.13', '0.13.0-beta', '0.013.0', '', undefined, 13]) assert.equal(core.parseVersion(v), null, String(v));
  assert.ok(core.compareVersions('0.13.10', '0.13.9') > 0);
  assert.ok(core.compareVersions('0.13.0', '1.0.0') < 0);
  assert.equal(core.compareVersions('0.13.0', '0.13.0'), 0);
});

test('a manifest needs the signature of one of our keys', () => {
  assert.equal(core.readEnvelope(signed(), KEYS).version, '0.13.0');
  assert.equal(core.readEnvelope(signed(manifestOf(), spare.privateKey), KEYS).version, '0.13.0');
  assert.throws(() => core.readEnvelope(signed(manifestOf(), stranger.privateKey), KEYS), /signature/);
  assert.throws(() => core.readEnvelope(signed(), []), /signature/);
  const e = JSON.parse(signed()) as { manifest: string };
  assert.throws(() => core.readEnvelope(JSON.stringify({ ...e, manifest: e.manifest.replace('0.13.0', '0.14.0') }), KEYS), /signature/);
  assert.throws(() => core.readEnvelope('<html>', KEYS), /not JSON/);
  assert.throws(() => core.readEnvelope('null', KEYS), /envelope/);
  assert.throws(() => core.readEnvelope(' '.repeat(70_000), KEYS), /too long/);
});

test('a signed manifest with odd content is refused, too', () => {
  const m = manifestOf();
  const odd: [object, RegExp][] = [
    [{ format: 2 }, /format/], [{ app: 'other' }, /app/], [{ version: '0.13.0-beta' }, /version/], [{ date: 'today' }, /date/],
    [{ setup: { ...m.setup, name: '..\\evil.exe' } }, /file name/], [{ setup: { ...m.setup, size: -1 } }, /size/], [{ setup: { ...m.setup, sha256: 'AB' } }, /sha256/],
  ];
  for (const [change, why] of odd) assert.throws(() => signed(manifestOf('0.13.0', setup, change)), why);
});

test('the kind of copy: only a folder with our uninstaller counts as installed', () => {
  const at = (o: object) => core.installKind({ platform: 'win32', packaged: true, env: {}, execPath: 'C:\\我的 程序\\MC Command Simulator.exe', exists: () => false, ...o });
  assert.equal(at({ exists: (f: string) => f === 'C:\\我的 程序\\Uninstall MC Command Simulator.exe' }), 'installed');
  assert.equal(at({}), 'zip');
  assert.equal(at({ env: { PORTABLE_EXECUTABLE_FILE: 'D:\\p.exe' }, exists: () => true }), 'portable');
  assert.equal(at({ packaged: false }), 'none');
  assert.equal(at({ platform: 'darwin' }), 'none');
});

test('GitHub: Android releases, drafts, previews and releases without update.json are passed over', () => {
  const r = (tag_name: string, more: object = {}) => ({ tag_name, draft: false, prerelease: false, assets: [{ name: 'update.json' }], ...more });
  assert.equal(core.newestRelease([r('Android-v0.20.0'), r('v0.13.2'), r('v0.13.10'), r('v0.19.0', { assets: [] }), r('v0.18.0', { draft: true }), r('v0.17.0', { prerelease: true })]), '0.13.10');
  assert.equal(core.newestRelease([r('Android-v0.20.0')]), null);
  assert.equal(core.newestRelease({ message: 'rate limit' }), null);
});

test('the program as it is has a key for every update it would take, and https addresses', () => {
  for (const k of core.PUBLIC_KEYS) assert.match(k, /^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/);
  assert.equal(core.PUBLIC_KEYS.length, 2);
  assert.match(core.SOURCES.server ?? '', /^https:\/\/.+\/$/);
  assert.match(core.SOURCES.releases, /^https:/);
  assert.match(core.SOURCES.api, /^https:/);
});

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
const send = (body: string | Buffer): Handler => (_req, res) => void res.end(body);
/** Sends the rest of `data` that a Range header asks for. */
const ranged = (data: Buffer): Handler => (req, res) => {
  const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '') ?? [];
  if (from === undefined) return void res.end(data);
  const last = to ? Number(to) : data.length - 1;
  res.writeHead(206, { 'Content-Range': `bytes ${from}-${last}/${data.length}` });
  res.end(data.subarray(Number(from), last + 1));
};
/** Announces everything and breaks off after `n` bytes of what was asked for. */
const breaksAfter = (data: Buffer, n: number): Handler => (req, res) => {
  const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
  res.writeHead(from ? 206 : 200, { 'Content-Length': data.length - from, ...(from ? { 'Content-Range': `bytes ${from}-${data.length - 1}/${data.length}` } : {}) });
  res.write(data.subarray(from, from + n), () => setTimeout(() => res.destroy(), 20));
};

const SETUP = '/our/MC.Command.Simulator.Setup.0.13.0.exe';
const HUB_SETUP = '/hub/download/v0.13.0/MC.Command.Simulator.Setup.0.13.0.exe';

/** A folder, a web server with the given pages (404 for the rest) and an updater of version 0.12.0 that uses both. */
async function world(t: TestContext, pages: Record<string, Handler>, options: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'mccs-update-'));
  const requests: { url: string; range?: string }[] = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url!, range: req.headers.range });
    const page = pages[req.url!];
    if (page) page(req, res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const states: State[] = [], started: { file: string; args: string[] }[] = [], made: Updater[] = [];
  let quits = 0;
  const create = (more: Record<string, unknown> = {}) => {
    const u = createUpdater({
      fetch, fs, dir: join(dir, 'updates'), settingsFile: join(dir, 'update.json'), writeSettings: (f: string, s: string) => fs.writeFileSync(f, s),
      current: '0.12.0', kind: 'installed', keys: KEYS, sources: { server: `${base}/our/`, releases: `${base}/hub`, api: `${base}/api` },
      spawn: (file: string, args: string[]) => {
        started.push({ file, args });
        const child = Object.assign(new EventEmitter(), { unref() {} });
        setImmediate(() => child.emit('spawn'));
        return child;
      },
      quit: () => quits++, onState: (s: State) => states.push(s), retryMs: 5, firstCheckMs: 5, everyMs: 1e6, ...options, ...more,
    });
    made.push(u);
    return u;
  };
  t.after(() => {
    made.forEach((u) => u.stop());
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const files = () => (fs.existsSync(join(dir, 'updates')) ? fs.readdirSync(join(dir, 'updates')).sort() : []);
  return { base, u: create(), create, pages, requests, states, started, files, updates: join(dir, 'updates'), quits: () => quits };
}

const hub = (text: string, version = '0.13.0'): Record<string, Handler> => ({
  '/api': send(JSON.stringify([{ tag_name: 'Android-v9.0.0', assets: [{ name: 'update.json' }] }, { tag_name: `v${version}`, assets: [{ name: 'update.json' }] }])),
  [`/hub/download/v${version}/update.json`]: send(text),
});

test('from the check to the installer', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: ranged(setup) });
  assert.equal(await w.u.check(), 'news');
  assert.deepEqual([w.u.state().phase, w.u.state().version, w.u.state().total], ['available', '0.13.0', setup.length]);
  assert.ok(w.u.state().page.endsWith('/hub/tag/v0.13.0'));
  assert.deepEqual(w.files(), [], 'nothing is loaded without a click');
  assert.equal(await w.u.download(), true);
  assert.equal(w.u.state().phase, 'ready');
  assert.deepEqual(w.files(), ['MC.Command.Simulator.Setup.0.13.0.exe', 'ready.json']);
  assert.equal(await w.u.install(), true);
  assert.deepEqual(w.started, [{ file: join(w.updates, 'MC.Command.Simulator.Setup.0.13.0.exe'), args: ['--updated', '/S', '--force-run'] }]);
  assert.equal(w.quits(), 1);
});

test('the same and an older version are no news', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed(manifestOf('0.12.0'))) });
  assert.equal(await w.u.check({ manual: true }), 'none');
  w.pages['/our/update.json'] = send(signed(manifestOf('0.11.9')));
  assert.equal(await w.u.check({ manual: true }), 'none');
  assert.equal(w.u.state().phase, 'idle');
  assert.ok(!w.requests.some((r) => r.url === '/api'), 'an answer of our server is enough');
});

test('GitHub steps in when the server is down or its file is not ours', async (t) => {
  const w = await world(t, hub(signed()));
  assert.equal(await w.u.check(), 'news');
  const bad = await world(t, { ...hub(signed()), '/our/update.json': send(signed(manifestOf('9.9.9'), stranger.privateKey)) });
  assert.equal(await bad.u.check(), 'news');
  assert.equal(bad.u.state().version, '0.13.0');
  const wrongPlace = await world(t, hub(signed(manifestOf('0.14.0')), '0.13.0'));
  assert.equal(await wrongPlace.u.check(), 'failed');
});

test('a failed check is only mentioned when it was made by hand', async (t) => {
  const w = await world(t, {});
  assert.equal(await w.u.check(), 'failed');
  assert.deepEqual([w.u.state().phase, w.u.state().error], ['idle', null]);
  assert.equal(await w.u.check({ manual: true }), 'failed');
  assert.deepEqual([w.u.state().phase, w.u.state().error], ['idle', 'network']);
});

test('a broken connection goes on where it stopped', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: breaksAfter(setup, 120_000) });
  await w.u.check();
  assert.equal(await w.u.download(), true);
  const asked = w.requests.filter((r) => r.url === SETUP).map((r) => r.range);
  assert.deepEqual(asked, [undefined, 'bytes=120000-', 'bytes=240000-']);
  assert.equal(digest(fs.readFileSync(join(w.updates, core.setupName('0.13.0')))), digest(setup));
});

test('the second source goes on with the file of the first; a server without ranges starts again', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: breaksAfter(setup, 100_000), [HUB_SETUP]: ranged(setup) });
  await w.u.check();
  assert.equal(await w.u.download(), true);
  assert.equal(w.requests.find((r) => r.url === HUB_SETUP)?.range, 'bytes=100000-');
  const plain = await world(t, { '/our/update.json': send(signed()), [SETUP]: breaksAfter(setup, 100_000), [HUB_SETUP]: send(setup) });
  await plain.u.check();
  assert.equal(await plain.u.download(), true);
});

test('a slow server is left for GitHub, the last source may be slow', async (t) => {
  const drip: Handler = (_req, res) => {
    res.writeHead(200, { 'Content-Length': setup.length });
    const timer = setInterval(() => res.write(setup.subarray(0, 10)), 10);
    res.on('close', () => clearInterval(timer));
  };
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: (_q, res) => { res.writeHead(200, { 'Content-Length': setup.length }); res.write(setup.subarray(0, 10)); }, [HUB_SETUP]: ranged(setup) }, { watchMs: 60, slowBytes: 5000 });
  await w.u.check();
  assert.equal(await w.u.download(), true);
  const last = await world(t, { '/our/update.json': send(signed()), [HUB_SETUP]: drip }, { watchMs: 60, slowBytes: 5000 });
  await last.u.check();
  const run = last.u.download();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(last.u.state().phase, 'downloading');
  assert.equal(last.requests.filter((r) => r.url === HUB_SETUP).length, 1);
  last.u.cancel();
  assert.equal(await run, false);
});

test('a wrong file is thrown away: other bytes, too long, too short', async (t) => {
  for (const [data, error] of [[randomBytes(setup.length), 'corrupt'], [Buffer.concat([setup, Buffer.from('x')]), 'network'], [setup.subarray(0, 0), 'network']] as const) {
    const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: send(data), [HUB_SETUP]: send(data) });
    await w.u.check();
    assert.equal(await w.u.download(), false);
    assert.deepEqual([w.u.state().phase, w.u.state().error], ['available', error]);
    assert.ok(!w.files().some((f) => f.endsWith('.exe')));
    w.pages[SETUP] = ranged(setup);
    assert.equal(await w.u.download(), true, 'the next try starts clean');
  }
});

test('a cancelled download is no error and goes on later', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: (_q, res) => { res.writeHead(200, { 'Content-Length': setup.length }); res.write(setup.subarray(0, 50_000)); } });
  await w.u.check();
  const run = w.u.download();
  while (!w.files().some((f) => f.endsWith('.part')) || fs.statSync(join(w.updates, w.files()[0])).size < 50_000) await new Promise((r) => setTimeout(r, 5));
  w.u.cancel();
  assert.equal(await run, false);
  assert.deepEqual([w.u.state().phase, w.u.state().error], ['available', null]);
  w.pages[SETUP] = ranged(setup);
  assert.equal(await w.u.download(), true);
  assert.equal(w.requests.at(-1)?.range, 'bytes=50000-');
});

test('a full disk stops at once and does not blame the network', async (t) => {
  const full = { ...fs, promises: { ...fs.promises, open: async () => ({ writeFile: async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); }, close: async () => {} }) } };
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: ranged(setup), [HUB_SETUP]: ranged(setup) }, { fs: full });
  await w.u.check();
  assert.equal(await w.u.download(), false);
  assert.equal(w.u.state().error, 'disk');
  assert.ok(!w.requests.some((r) => r.url === HUB_SETUP));
});

test('no installer starts while an import runs, when the user cancels, or when the file changed', async (t) => {
  let busy: string | null = 'importer', yes = false;
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: ranged(setup) }, { busy: () => busy, confirmClose: async () => yes });
  await w.u.check();
  await w.u.download();
  assert.equal(await w.u.install(), false);
  assert.deepEqual([w.u.state().phase, w.u.state().error], ['ready', 'busy']);
  busy = null;
  assert.equal(await w.u.install(), false);
  assert.deepEqual([w.u.state().phase, w.u.state().error], ['ready', null]);
  yes = true;
  const changed = Buffer.from(setup);
  changed[1000] ^= 1;
  fs.writeFileSync(join(w.updates, core.setupName('0.13.0')), changed);
  assert.equal(await w.u.install(), false);
  assert.deepEqual([w.u.state().phase, w.u.state().error], ['available', 'corrupt']);
  assert.deepEqual([w.started.length, w.quits(), w.files()], [0, 0, []]);
});

test('an import that starts while the user is asked still stops the update; a failed start keeps the program open', async (t) => {
  let busy: string | null = null;
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: ranged(setup) }, { busy: () => busy, confirmClose: async () => { busy = 'importer'; return true; } });
  await w.u.check();
  await w.u.download();
  assert.equal(await w.u.install(), false);
  assert.equal(w.u.state().error, 'busy');
  const broken = await world(t, { '/our/update.json': send(signed()), [SETUP]: ranged(setup) }, {
    spawn: () => { const c = new EventEmitter(); setImmediate(() => c.emit('error', new Error('EACCES'))); return c; },
  });
  await broken.u.check();
  await broken.u.download();
  assert.equal(await broken.u.install(), false);
  assert.deepEqual([broken.u.state().phase, broken.u.state().error, broken.quits()], ['ready', 'launch', 0]);
});

test('portable and zip copies are told, but load nothing; a copy without keys does nothing at all', async (t) => {
  for (const kind of ['portable', 'zip']) {
    const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: ranged(setup) }, { kind });
    assert.equal(await w.u.check(), 'news');
    assert.equal(await w.u.download(), false);
    assert.equal(await w.u.install(), false);
    assert.deepEqual(w.files(), []);
  }
  for (const off of [{ kind: 'none' }, { keys: [] }]) {
    const w = await world(t, { '/our/update.json': send(signed()) }, off);
    w.u.begin();
    assert.equal(await w.u.check({ manual: true }), 'ignored');
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual([w.u.state().enabled, w.requests.length], [false, 0]);
  }
});

test('a skipped version stays away until a check by hand or a newer one', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed()) });
  await w.u.check();
  w.u.skip();
  assert.equal(w.u.state().phase, 'idle');
  const later = w.create({ firstCheckMs: 1e6 });
  later.begin();
  assert.equal(await later.check(), 'none');
  assert.equal(await later.check({ manual: true }), 'news');
  w.pages['/our/update.json'] = send(signed(manifestOf('0.13.1')));
  const next = w.create({ firstCheckMs: 1e6 });
  next.begin();
  assert.equal(await next.check(), 'news');
});

test('downloading a skipped version by hand takes the skip back', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed()) }, { firstCheckMs: 1e6 });
  await w.u.check();
  w.u.skip();
  assert.equal(await w.u.check(), 'none');
  assert.equal(await w.u.check({ manual: true }), 'news');
  assert.equal(await w.u.download(), false); // the installer is missing on both servers
  const later = w.create();
  later.begin();
  assert.equal(await later.check(), 'news');
});

test('the check after the start can be switched off, and stays off', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed()) }, { firstCheckMs: 5 });
  w.u.setAuto(false);
  const off = w.create();
  off.begin();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual([off.state().auto, w.requests.length], [false, 0]);
  off.setAuto(true);
  const on = w.create();
  on.begin();
  while (on.state().phase !== 'available') await new Promise((r) => setTimeout(r, 5));
});

test('a loaded installer is still there after a restart, and goes once it is installed or withdrawn', async (t) => {
  const w = await world(t, { '/our/update.json': send(signed()), [SETUP]: ranged(setup) }, { firstCheckMs: 1e6 });
  await w.u.check();
  await w.u.download();
  const again = w.create();
  again.begin();
  assert.deepEqual([again.state().phase, again.state().version], ['ready', '0.13.0']);
  assert.equal(await again.check(), 'news');
  assert.equal(again.state().phase, 'ready');
  w.pages['/our/update.json'] = send(signed(manifestOf('0.12.0')));
  assert.equal(await again.check(), 'none');
  assert.deepEqual([again.state().phase, w.files()], ['idle', []]);

  w.pages['/our/update.json'] = send(signed());
  await again.check();
  await again.download();
  fs.writeFileSync(join(w.updates, 'notes.txt'), 'not ours');
  const installed = w.create({ current: '0.13.0' });
  installed.begin();
  assert.deepEqual([installed.state().phase, w.files()], ['idle', ['notes.txt']]);
});

test('the signing script: sums and update.json for the three files, and what it refuses', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'mccs-sign-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keyFile = join(dir, 'keys', 'update.pem'), password = 'a long test password';
  const pub = makeKey(keyFile, password);
  assert.match(fs.readFileSync(keyFile, 'utf8'), /BEGIN ENCRYPTED PRIVATE KEY/);
  assert.throws(() => makeKey(keyFile, password), /EEXIST/);
  assert.throws(() => makeKey(join(dir, 'b.pem'), 'short'), /12 characters/);
  assert.throws(() => makeKey(join(import.meta.dirname, '..', 'release', 'keys', 'x.pem'), password), /outside the repository/);
  assert.ok(!isInside(join(import.meta.dirname, '..'), join(dir, 'x.pem')));
  assert.throws(() => openKey(keyFile, 'wrong password'));
  const key = openKey(keyFile, password);

  const out = join(dir, 'release');
  fs.mkdirSync(out);
  const options = { dir: out, version: '0.13.0', date: '2026-12-30', notes: { zh: '更新说明', en: 'What is new' }, key, known: [pub] };
  await assert.rejects(signRelease(options), /Missing .*Setup\.0\.13\.0\.exe/);
  fs.writeFileSync(join(out, 'MC Command Simulator Setup 0.13.0.exe'), setup);
  fs.writeFileSync(join(out, 'MC Command Simulator 0.13.0.exe'), 'portable');
  fs.writeFileSync(join(out, 'MC Command Simulator-0.13.0-win.zip'), 'zip');
  await assert.rejects(signRelease({ ...options, known: KEYS }), /not one of the keys/);
  await assert.rejects(signRelease({ ...options, notes: { zh: '只有中文', en: '' } }), /--en/);
  await signRelease(options);
  const m = core.readEnvelope(fs.readFileSync(join(out, 'update.json'), 'utf8'), [pub]);
  assert.deepEqual(m.setup, { name: 'MC.Command.Simulator.Setup.0.13.0.exe', size: setup.length, sha256: digest(setup) });
  assert.equal(m.notes.zh, '更新说明');
  assert.equal(fs.readFileSync(join(out, 'SHA256SUMS.txt'), 'utf8').split('\n')[2], `${digest(setup)}  MC.Command.Simulator.Setup.0.13.0.exe`);
});

test('the check of an uploaded folder: fine, cut off, without ranges, missing', async (t) => {
  const json: Handler = (_q, res) => { res.setHeader('Cache-Control', 'no-cache'); res.end(signed()); };
  const w = await world(t, { '/our/update.json': json, [SETUP]: ranged(setup) });
  const base = `${w.base}/our/`;
  const problems = async () => (await checkServer(base, KEYS)).problems.join();
  assert.deepEqual(await checkServer(base, KEYS), { version: '0.13.0', problems: [] });
  w.pages[SETUP] = ranged(setup.subarray(0, 1000));
  assert.match(await problems(), /1000 bytes instead of 300000/);
  w.pages[SETUP] = send(setup);
  assert.match(await problems(), /does not send parts/);
  delete w.pages[SETUP];
  assert.match(await problems(), /HTTP 404/);
  w.pages[SETUP] = ranged(setup);
  w.pages['/our/update.json'] = send(signed());
  assert.match(await problems(), /cached/);
  await assert.rejects(checkServer(base, [publicText(stranger.publicKey)]), /signature/);
});
