import type { FileHandle } from './fsa.ts';

/**
 * Browser files have no paths, so each opened or saved file gets a made-up one (`web/<n>/<name>`, unique, so two files with the same
 * name are never mixed up) and, where the browser allows it, the handle to write it back.
 */
export class FileRegistry {
  private handles = new Map<string, FileHandle>();
  private seq = 0;

  /** Seeds the counter from paths kept from an earlier visit. */
  reserve(paths: (string | null)[]): void {
    for (const p of paths) {
      const n = /^web\/(\d+)\//.exec(p ?? '')?.[1];
      if (n) this.seq = Math.max(this.seq, Number(n));
    }
  }

  fresh(name: string): string {
    return `web/${++this.seq}/${name.replace(/^.*[\\/]/, '') || 'untitled.mcsim'}`;
  }

  /** The path of the file the handle points to: the existing one when it is already open, else a new one. */
  async pathFor(h: FileHandle): Promise<string> {
    for (const [p, other] of this.handles) if (await other.isSameEntry(h).catch(() => false)) return p;
    const p = this.fresh(h.name);
    this.handles.set(p, h);
    return p;
  }

  get(path: string): FileHandle | undefined {
    return this.handles.get(path);
  }

  set(path: string, h: FileHandle): void {
    this.handles.set(path, h);
  }

  /** Handles of the given paths only (closed files are forgotten). */
  entries(keep: Set<string>): [string, FileHandle][] {
    for (const p of [...this.handles.keys()]) if (!keep.has(p)) this.handles.delete(p);
    return [...this.handles];
  }

  load(entries: unknown): void {
    if (!Array.isArray(entries)) return;
    for (const e of entries) if (Array.isArray(e) && typeof e[0] === 'string' && e[1] && typeof e[1] === 'object') this.handles.set(e[0], e[1] as FileHandle);
  }
}
