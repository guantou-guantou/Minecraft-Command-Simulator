'use strict';

const path = require('node:path');
const { createHash } = require('node:crypto');
const core = require('./update-core.cjs');

const FIRST_CHECK_MS = 10_000;
const EVERY_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 15_000;
/** A source that brings less than `SLOW_BYTES` in `WATCH_MS` is left for the next one; the last one is only left when nothing arrives. */
const WATCH_MS = 20_000;
const SLOW_BYTES = 600 * 1024;
const RETRY_MS = 3_000;
const MAX_ROUNDS = 10;

/** An error with a code the interface can put into words: `network`, `corrupt`, `disk`, `busy`, `launch`. */
const fail = (code, message) => Object.assign(new Error(message), { code });
const messageOf = (e) => (e instanceof Error ? e.message : String(e));

/** Reads a small answer; gives up when it is larger than `max`. */
async function smallText(res, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw new Error('The answer is too long');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function hashFile(fs, file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Looks for, downloads and starts updates. It has no window and no Electron in it: `main.cjs` gives it what it needs.
 *
 * - `kind`: see `installKind`; `current`: the running version; `dir`: a folder of our own for downloads; `settingsFile`: where the choices are kept
 * - `busy()`: why the program must not be closed now (`importer`, `agent`), or null
 * - `confirmClose()`: lets the user save; resolves to false when they cancel
 * - `quit()`: closes the program, called right after the installer started
 * - `onState(state)`: called on every change
 */
function createUpdater({
  fetch, fs, spawn, dir, settingsFile, writeSettings, current, kind, keys = core.PUBLIC_KEYS, sources = core.SOURCES,
  busy = () => null, confirmClose = async () => true, quit = () => {}, onState = () => {}, log = () => {},
  watchMs = WATCH_MS, slowBytes = SLOW_BYTES, retryMs = RETRY_MS, checkTimeoutMs = CHECK_TIMEOUT_MS, firstCheckMs = FIRST_CHECK_MS, everyMs = EVERY_MS,
}) {
  const enabled = kind !== 'none' && keys.length > 0 && !!core.parseVersion(current);
  const readyFile = path.join(dir, 'ready.json');
  let settings = { auto: true, skipped: '' };
  /** phase: idle, checking, available, downloading, ready, installing */
  let state = { phase: 'idle', kind, enabled, auto: true, version: '', notes: { zh: '', en: '' }, page: '', received: 0, total: 0, error: null };
  let manifest = null, envelope = '', download = null, timers = [];

  const set = (change) => {
    state = { ...state, ...change };
    onState(state);
  };
  const setupFile = (m) => path.join(dir, m.setup.name);
  const partFile = (m) => path.join(dir, `${m.setup.sha256.slice(0, 16)}.part`);
  const sizeOf = (file) => {
    try {
      return fs.statSync(file).size;
    } catch {
      return -1;
    }
  };
  const remove = (file) => {
    try {
      fs.rmSync(file, { force: true });
    } catch (e) {
      log(`update: cannot delete ${path.basename(file)}: ${messageOf(e)}`);
    }
  };
  /** Deletes our own old downloads, and only those. */
  const clean = (keep) => {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return; // nothing downloaded yet
    }
    const kept = keep ? [path.basename(setupFile(keep)), path.basename(partFile(keep)), 'ready.json'] : [];
    for (const name of names) {
      if (!kept.includes(name) && (name === 'ready.json' || /^[0-9a-f]{16}\.part$/.test(name) || /^MC\.Command\.Simulator\.Setup\.[\d.]+\.exe$/.test(name))) remove(path.join(dir, name));
    }
  };
  const saveSettings = (change) => {
    settings = { ...settings, ...change };
    try {
      writeSettings(settingsFile, JSON.stringify(settings));
    } catch (e) {
      log(`update: cannot save the settings: ${messageOf(e)}`);
    }
  };
  const isNewer = (m) => core.compareVersions(m.version, current) > 0;
  const show = (m, text, phase) => {
    manifest = m;
    envelope = text;
    set({ phase, version: m.version, notes: m.notes, page: core.releasePage(sources, m.version), received: phase === 'ready' ? m.setup.size : 0, total: m.setup.size, error: null });
  };
  const nothing = () => {
    manifest = null;
    envelope = '';
    set({ phase: 'idle', version: '', notes: { zh: '', en: '' }, page: '', received: 0, total: 0, error: null });
  };

  async function getText(url, max) {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(checkTimeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return smallText(res, max);
  }

  /** The newest signed manifest: our server's word counts, GitHub is only asked when the server gives no valid one. */
  async function newest() {
    if (sources.server) {
      try {
        const text = await getText(`${sources.server}update.json`, core.MAX_ENVELOPE);
        return { text, manifest: core.readEnvelope(text, keys) };
      } catch (e) {
        log(`update: the server gave no valid update information: ${messageOf(e)}`);
      }
    }
    const version = core.newestRelease(JSON.parse(await getText(sources.api, 8 * 1024 * 1024)));
    if (!version) return null;
    const text = await getText(core.releaseFile(sources, version, 'update.json'), core.MAX_ENVELOPE);
    const found = core.readEnvelope(text, keys);
    if (found.version !== version) throw new Error('The update information belongs to another release');
    return { text, manifest: found };
  }

  /** Resolves to `news`, `none`, `failed` or `ignored` (switched off, or something is going on). Only a check by hand shows a skipped version. */
  async function check({ manual = false } = {}) {
    if (!enabled || !['idle', 'available', 'ready'].includes(state.phase)) return 'ignored';
    const before = state;
    set({ phase: 'checking', error: null });
    let found;
    try {
      found = await newest();
    } catch (e) {
      log(`update: check failed: ${messageOf(e)}`);
      set({ ...before, auto: state.auto, error: manual ? 'network' : null });
      return 'failed';
    }
    if (!found || !isNewer(found.manifest)) {
      clean(null); // also drops a downloaded version that was withdrawn
      nothing();
      return 'none';
    }
    if (before.phase === 'ready' && manifest?.setup.sha256 === found.manifest.setup.sha256) {
      set({ ...before, auto: state.auto, error: null });
      return 'news';
    }
    clean(found.manifest);
    if (!manual && settings.skipped === found.manifest.version) {
      nothing();
      return 'none';
    }
    show(found.manifest, found.text, 'available');
    return 'news';
  }

  /** Brings the rest of the installer from one address into the part file. Throws `disk` when the computer is the problem. */
  async function fetchPart(url, m, isLast, signal) {
    const file = partFile(m);
    const disk = (e) => fail('disk', messageOf(e));
    let have = Math.max(0, sizeOf(file));
    if (have > m.setup.size) {
      remove(file);
      have = 0;
    }
    if (have === m.setup.size) return;

    const control = new AbortController();
    const stop = () => control.abort(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    let arrived = 0;
    const watch = setInterval(() => {
      if (arrived < (isLast ? 1 : slowBytes)) control.abort(new Error(arrived ? 'too slow' : 'no data'));
      arrived = 0;
    }, watchMs);
    let out = null;
    try {
      const res = await fetch(url, { cache: 'no-store', headers: have ? { Range: `bytes=${have}-` } : {}, signal: control.signal });
      if (res.status === 416) {
        remove(file);
        throw new Error('HTTP 416');
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const goesOn = res.status === 206 && new RegExp(`^bytes ${have}-`).test(res.headers.get('content-range') ?? '');
      if (res.status === 206 && !goesOn) throw new Error('The server sent another part of the file');
      if (!goesOn) have = 0; // the server sends the whole file again
      try {
        out = await fs.promises.open(file, goesOn ? 'a' : 'w');
      } catch (e) {
        throw disk(e);
      }
      set({ received: have });
      let shown = 0;
      for await (const chunk of res.body) {
        control.signal.throwIfAborted();
        if (have + chunk.length > m.setup.size) {
          await out.close();
          out = null;
          remove(file);
          throw new Error('The file is longer than announced');
        }
        try {
          await out.writeFile(chunk);
        } catch (e) {
          throw disk(e);
        }
        have += chunk.length;
        arrived += chunk.length;
        if (Date.now() - shown > 200) {
          shown = Date.now();
          set({ received: have });
        }
      }
      if (have < m.setup.size) throw new Error('The connection ended early');
      set({ received: have });
    } finally {
      clearInterval(watch);
      signal.removeEventListener('abort', stop);
      control.abort(); // drops the rest of an answer we no longer want
      await out?.close().catch(() => {});
    }
  }

  /** Tries the addresses in turn, and again as long as every round brings something. */
  async function fetchSetup(m, signal) {
    const urls = core.setupUrls(sources, m);
    let last = fail('network', 'No source');
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const start = sizeOf(partFile(m));
      for (const [i, url] of urls.entries()) {
        try {
          await fetchPart(url, m, i === urls.length - 1, signal);
          const good = (await hashFile(fs, partFile(m))) === m.setup.sha256;
          if (good) return;
          remove(partFile(m));
          last = fail('corrupt', 'The checksum of the file is wrong');
        } catch (e) {
          signal.throwIfAborted();
          if (e?.code === 'disk') throw e;
          last = fail('network', messageOf(e));
        }
        log(`update: ${new URL(url).host}: ${last.message}`);
      }
      if (sizeOf(partFile(m)) <= Math.max(0, start)) break;
      await new Promise((done) => {
        const t = setTimeout(done, retryMs);
        signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true });
      });
      signal.throwIfAborted();
    }
    throw last;
  }

  /** Resolves to whether the installer is ready. What was loaded before a break is kept for the next try. */
  async function start() {
    if (!enabled || kind !== 'installed' || state.phase !== 'available') return false;
    const m = manifest, text = envelope;
    const control = (download = new AbortController());
    if (settings.skipped === m.version) saveSettings({ skipped: '' }); // skipped earlier, wanted now
    set({ phase: 'downloading', error: null, received: Math.max(0, sizeOf(partFile(m))) });
    try {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (e) {
        throw fail('disk', messageOf(e));
      }
      await fetchSetup(m, control.signal);
      try {
        fs.renameSync(partFile(m), setupFile(m));
        fs.writeFileSync(readyFile, text);
      } catch (e) {
        throw fail('disk', messageOf(e));
      }
      show(m, text, 'ready');
      return true;
    } catch (e) {
      const cancelled = control.signal.aborted;
      if (!cancelled) log(`update: download failed: ${messageOf(e)}`);
      set({ phase: 'available', error: cancelled ? null : (e?.code ?? 'network') });
      return false;
    } finally {
      download = null;
    }
  }

  /** Starts the installer and closes the program. Resolves to false when it did not get that far; `state.error` says why. */
  async function install() {
    if (!enabled || kind !== 'installed' || state.phase !== 'ready') return false;
    const m = manifest;
    set({ phase: 'installing', error: null });
    const back = (error, phase = 'ready') => {
      set({ phase, error });
      return false;
    };
    try {
      // The installer ends every process of the install folder, so a running import would break off half way.
      if (busy()) return back('busy');
      if (!(await confirmClose())) return back(null);
      if (busy()) return back('busy');
      const file = setupFile(m);
      const good = sizeOf(file) === m.setup.size && (await hashFile(fs, file)) === m.setup.sha256;
      if (!good) {
        remove(file);
        remove(readyFile);
        return back('corrupt', 'available');
      }
      await new Promise((resolve, reject) => {
        const child = spawn(file, core.INSTALLER_ARGS, { detached: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
    } catch (e) {
      log(`update: cannot start the installer: ${messageOf(e)}`);
      return back('launch');
    }
    quit();
    return true;
  }

  function skip() {
    if (!['available', 'ready'].includes(state.phase)) return;
    saveSettings({ skipped: manifest.version });
    clean(null);
    nothing();
  }

  /** Reads what is left from the last time and starts the timers. */
  function begin() {
    if (!enabled) return;
    try {
      const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      settings = { auto: saved?.auto !== false, skipped: typeof saved?.skipped === 'string' ? saved.skipped : '' };
    } catch {
      /* first start */
    }
    set({ auto: settings.auto });
    let left = null;
    try {
      const text = fs.readFileSync(readyFile, 'utf8');
      const m = core.readEnvelope(text, keys);
      if (kind === 'installed' && isNewer(m) && sizeOf(setupFile(m)) === m.setup.size) {
        left = m;
        show(m, text, 'ready');
      }
    } catch {
      /* nothing is ready */
    }
    // A part file has no manifest next to it: it is kept until the next check knows whether it is still wanted.
    if (left) clean(left);
    else {
      remove(readyFile);
      try {
        for (const name of fs.readdirSync(dir)) if (/^MC\.Command\.Simulator\.Setup\.[\d.]+\.exe$/.test(name)) remove(path.join(dir, name));
      } catch {
        /* nothing downloaded yet */
      }
    }
    const auto = () => {
      if (settings.auto) void check();
    };
    timers = [setTimeout(auto, firstCheckMs), setInterval(auto, everyMs)];
    for (const t of timers) t.unref?.();
  }

  return {
    begin, check, download: start, install, skip,
    cancel: () => download?.abort(),
    setAuto: (on) => {
      saveSettings({ auto: !!on });
      set({ auto: !!on });
    },
    state: () => state,
    stop: () => {
      timers.forEach((t) => clearTimeout(t));
      download?.abort();
    },
  };
}

module.exports = { createUpdater, hashFile };
