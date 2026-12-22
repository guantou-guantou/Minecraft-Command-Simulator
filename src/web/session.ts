import type { Snapshot } from '../ui/docs.ts';
import type { SessionStore } from '../ui/platform.ts';
import type { FileRegistry } from './files-registry.ts';
import { get, put } from './store.ts';

const KEY = 'session';
const DELAY = 400;

type Locks = { request(name: string, o: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<void>): Promise<void> };

/** True when this page holds the session; a second tab of the app gets false and neither restores nor stores tabs. */
function claim(): Promise<boolean> {
  const locks = (navigator as Navigator & { locks?: Locks }).locks;
  if (!locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    void locks.request('mccs-session', { ifAvailable: true }, async (lock) => {
      resolve(!!lock);
      if (lock) await new Promise(() => {}); // held while the page lives
    }).catch(() => resolve(true));
  });
}

/**
 * Keeps the open tabs in IndexedDB: written a moment after each change and at once when the page is hidden or closed.
 * `onState` reports whether this page keeps the tabs (false: another tab of the app does).
 */
export function createSession(files: FileRegistry, onState: (owner: boolean) => void): SessionStore {
  let owner = false;
  let pending: Snapshot | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const write = async () => {
    clearTimeout(timer);
    timer = undefined;
    const snap = pending;
    pending = null;
    if (!snap || !owner) return;
    const keep = new Set(snap.docs.map((d) => d.path).filter((p): p is string => !!p));
    // File handles can be stored only by some browsers; without them the tabs are still kept.
    if (!(await put(KEY, { snap, handles: files.entries(keep) }).catch(() => false))) await put(KEY, { snap, handles: [] }).catch(() => false);
  };
  const flush = () => { if (pending) void write(); };
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

  return {
    async load() {
      owner = await claim();
      onState(owner);
      if (!owner) return null;
      const rec = await get<{ snap?: Snapshot; handles?: unknown }>(KEY);
      if (!rec?.snap) return null;
      files.load(rec.handles);
      files.reserve(rec.snap.docs?.map((d) => d.path) ?? []);
      return rec.snap;
    },
    save(snap) {
      if (!owner) return;
      pending = snap;
      clearTimeout(timer);
      timer = setTimeout(() => void write(), DELAY);
    },
  };
}
