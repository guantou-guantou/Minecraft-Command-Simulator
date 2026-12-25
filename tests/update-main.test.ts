import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publicText, signManifest } from '../scripts/release-sign.ts';
import type { UpdateState } from '../src/ui/desktop.ts';

const require = createRequire(import.meta.url);
interface Item { label: string; checked?: boolean; click(item?: { checked: boolean }): void }
interface Turns { sent(a: string, m: object): void; received(a: string, m: object): void; ended(a: string): void; any(): boolean }
const { registerUpdates, createTurns } = require('../electron/update-main.cjs') as {
  registerUpdates(o: Record<string, unknown>): { begin(): void; stop(): void; menuItems(): Item[]; saved(ok: boolean): boolean };
  createTurns(): Turns;
};
const { tr } = require('../electron/i18n.cjs') as { tr(lang: string, key: string, vars?: object): string };

const pair = generateKeyPairSync('ed25519');
const setup = Buffer.from('an installer');
const envelope = (version: string) => signManifest({
  format: 1, app: 'mc-command-sim', version, date: '2026-12-30', notes: { zh: '说明', en: 'Notes' },
  setup: { name: `MC.Command.Simulator.Setup.${version}.exe`, size: setup.length, sha256: createHash('sha256').update(setup).digest('hex') },
}, pair.privateKey);

/** The Electron parts as plain objects; `answers` are the buttons the user presses, in order. */
function shell(o: { version?: string | null; answers?: number[]; unsaved?: string | null; busy?: string | null; keys?: string[]; kind?: string }) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'mccs-upmain-'));
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const boxes: { message: string; detail?: string }[] = [], opened: string[] = [], sent: string[] = [], started: string[] = [];
  const now = { unsaved: o.unsaved ?? null, busy: o.busy ?? null, quits: 0 };
  const answers = [...(o.answers ?? [])];
  const box = (_w: unknown, b: { message: string; detail?: string }) => (boxes.push(b), answers.shift() ?? 0);
  const version = o.version === undefined ? '0.13.0' : o.version;
  const updates = registerUpdates({
    ipcMain: { handle: (name: string, f: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, f) },
    dialog: { showMessageBoxSync: box, showMessageBox: async (w: unknown, b: { message: string }) => ({ response: box(w, b) }) },
    shell: { openExternal: async (url: string) => void opened.push(url) },
    window: () => null, send: (channel: string) => sent.push(channel), t: (k: string, v?: object) => tr('zh', k, v), unsaved: () => now.unsaved,
    updater: {
      fetch: async (url: string) => (version === null ? Promise.reject(new Error('offline')) : new Response(url.endsWith('update.json') ? envelope(version) : setup)),
      fs, dir: join(dir, 'updates'), settingsFile: join(dir, 's.json'), writeSettings: (f: string, s: string) => fs.writeFileSync(f, s),
      spawn: (file: string) => {
        started.push(file);
        const c = Object.assign(new EventEmitter(), { unref() {} });
        setImmediate(() => c.emit('spawn'));
        return c;
      },
      current: '0.12.0', kind: o.kind ?? 'installed', keys: o.keys ?? [publicText(pair.publicKey)], sources: { server: 'https://a.test/', releases: 'https://b.test/releases', api: 'https://b.test/api' },
      busy: () => now.busy, quit: () => now.quits++, firstCheckMs: 1e6, everyMs: 1e6, retryMs: 1,
    },
  });
  updates.begin();
  const act = (action: string) => handlers.get('update:do')!({}, action);
  const state = async () => (await handlers.get('update:get')!()) as UpdateState;
  const byHand = async () => {
    updates.menuItems()[0].click();
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  return { updates, act, state, byHand, boxes, opened, sent, started, now, done: () => { updates.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const until = async (f: () => boolean) => {
  while (!f()) await new Promise((r) => setTimeout(r, 2));
};

test('a check by hand answers in every case: news in the bar, else a message', async () => {
  const news = shell({});
  await news.byHand();
  assert.deepEqual([(await news.state()).phase, news.boxes.length], ['available', 0]);
  await news.act('page');
  assert.deepEqual(news.opened, ['https://b.test/releases/tag/v0.13.0']);
  news.done();

  const none = shell({ version: '0.12.0' });
  await none.byHand();
  assert.deepEqual(none.boxes.map((b) => [b.message, b.detail]), [['已经是最新版本。', '版本 0.12.0']]);
  none.done();

  const failed = shell({ version: null, answers: [0] });
  await failed.byHand();
  assert.equal(failed.boxes[0].message, '无法检查更新');
  assert.deepEqual(failed.opened, ['https://b.test/releases']);
  failed.done();
});

test('the menu: nothing without a key or where updates cannot work, and a switch that is kept', () => {
  for (const off of [{ keys: [] }, { kind: 'none' }]) {
    const s = shell(off);
    assert.deepEqual(s.updates.menuItems(), []);
    s.done();
  }
  const s = shell({ kind: 'portable' });
  assert.deepEqual(s.updates.menuItems().map((i) => [i.label, i.checked]), [['检查更新(&U)...', undefined], ['自动检查更新(&O)', true]]);
  s.updates.menuItems()[1].click({ checked: false });
  assert.equal(s.updates.menuItems()[1].checked, false);
  s.done();
});

test('unsaved work: save first, do not save, cancel, and a save that fails', async () => {
  const ready = async (o: Parameters<typeof shell>[0]) => {
    const s = shell(o);
    await s.byHand();
    await s.act('download');
    assert.equal((await s.state()).phase, 'ready');
    return s;
  };
  const clean = await ready({});
  await clean.act('install');
  assert.deepEqual([clean.boxes.length, clean.started.length, clean.now.quits], [0, 1, 1]);
  assert.equal(clean.updates.saved(true), false, 'an ordinary close is not kept waiting');
  clean.done();

  const save = await ready({ unsaved: 'a.mcsim', answers: [0] });
  const run = save.act('install');
  await until(() => save.sent.includes('app:save-and-close'));
  assert.equal(save.boxes[0].message, '要保存对 a.mcsim 的更改吗?');
  assert.equal(save.started.length, 0, 'nothing starts before everything is saved');
  assert.equal(save.updates.saved(true), true);
  await run;
  assert.deepEqual([save.started.length, save.now.quits], [1, 1]);
  save.done();

  const drop = await ready({ unsaved: 'a.mcsim', answers: [1] });
  await drop.act('install');
  assert.equal(drop.now.quits, 1);
  drop.done();

  const cancel = await ready({ unsaved: 'a.mcsim', answers: [2] });
  await cancel.act('install');
  assert.deepEqual([cancel.started.length, cancel.now.quits, (await cancel.state()).phase], [0, 0, 'ready']);
  cancel.done();

  const broken = await ready({ unsaved: 'a.mcsim', answers: [0] });
  const waiting = broken.act('install');
  await until(() => broken.sent.includes('app:save-and-close'));
  broken.updates.saved(false);
  await waiting;
  assert.deepEqual([broken.started.length, broken.now.quits, (await broken.state()).phase], [0, 0, 'ready']);
  broken.done();
});

test('a running import stops the update before anyone is asked', async () => {
  const s = shell({ busy: 'importer', unsaved: 'a.mcsim' });
  await s.byHand();
  await s.act('download');
  await s.act('install');
  assert.deepEqual([(await s.state()).error, s.boxes.length, s.started.length], ['busy', 0, 0]);
  s.done();
});

test('the interface can only ask for the five actions', async () => {
  const s = shell({});
  for (const name of ['constructor', 'begin', '__proto__', 'state']) await s.act(name);
  assert.equal((await s.state()).phase, 'idle');
  s.done();
});

test('an agent counts as busy only between a prompt and its answer', () => {
  const turns = createTurns();
  turns.sent('a', { id: 1, method: 'initialize' });
  assert.equal(turns.any(), false);
  turns.sent('a', { id: 2, method: 'session/prompt' });
  turns.received('a', { method: 'session/update' });
  turns.received('a', { id: 2, method: 'fs/read_text_file' }); // the agent's own request may use the same number
  assert.equal(turns.any(), true);
  turns.received('a', { id: 2, result: {} });
  assert.equal(turns.any(), false);
  turns.sent('b', { id: 1, method: 'session/prompt' });
  turns.ended('b');
  assert.equal(turns.any(), false);
});
