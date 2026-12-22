/** A project folder in the browser, addressed by paths relative to it (`sub/file.mcsim`). Two kinds: a real folder, or a copy the browser keeps. */

export type Kind = 'file' | 'directory';

export interface Folder {
  kind(name: string): Promise<Kind | null>;
  /** What is directly inside a directory ('' = the folder itself). */
  children(name: string): Promise<{ name: string; kind: Kind }[]>;
  /** The bytes of a file; throws when it is missing. */
  read(name: string): Promise<Uint8Array<ArrayBuffer>>;
  /** Writes a file, making the directories above it. */
  write(name: string, data: Uint8Array): Promise<void>;
  mkdir(name: string): Promise<void>;
  /** Removes a file or a whole directory for good. */
  remove(name: string): Promise<void>;
}

const IGNORED = ['.git', 'node_modules', '.svn'];
export const ignored = (part: string) => IGNORED.includes(part.toLowerCase());
export const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
export const parentOf = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf('/')));

/** The same rules as the desktop: a path stays inside the project and never touches version control or packages. */
export function safePath(name: string, any = false): string {
  if (typeof name !== 'string' || (!any && !/\.mcsim$/i.test(name) && name !== 'mcsim.json') || /[\\:"\r\n\0]/.test(name)) throw Error(`Invalid project file: ${name}`);
  for (const part of name.split('/')) if (!part || part === '.' || part === '..' || ignored(part)) throw Error(`Invalid relative path: ${name}`);
  return name;
}

const missing = (name: string) => Error(`找不到 ${name} / File not found`);

/** Every file and directory below, without version control and packages. */
export async function walk(folder: Folder): Promise<{ files: string[]; directories: string[] }> {
  const files: string[] = [], directories: string[] = [];
  const visit = async (dir: string) => {
    const items = await folder.children(dir);
    items.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const item of items) {
      const name = join(dir, item.name);
      if (item.kind === 'file') files.push(name);
      else if (!ignored(item.name) && !item.name.startsWith('.mcsim-stage-')) {
        directories.push(name);
        await visit(name);
      }
    }
  };
  await visit('');
  return { files, directories };
}

/* ---- a real folder (File System Access API) ---- */

export interface DirHandle {
  kind: 'directory';
  name: string;
  entries(): AsyncIterable<[string, { kind: Kind }]>;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<{
    getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
    createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
  }>;
  removeEntry(name: string, o?: { recursive?: boolean }): Promise<void>;
  isSameEntry?(other: DirHandle): Promise<boolean>;
  resolve?(other: unknown): Promise<string[] | null>;
  queryPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
}

const named = (e: unknown, name: string) => (e as { name?: string } | null)?.name === name;

export class HandleFolder implements Folder {
  private root: DirHandle;

  constructor(root: DirHandle) {
    this.root = root;
  }

  private async dir(name: string, create = false): Promise<DirHandle> {
    let here = this.root;
    if (name) for (const part of name.split('/')) here = await here.getDirectoryHandle(part, { create });
    return here;
  }

  async kind(name: string): Promise<Kind | null> {
    const last = name.slice(name.lastIndexOf('/') + 1);
    try {
      const dir = await this.dir(parentOf(name));
      try {
        await dir.getFileHandle(last);
        return 'file';
      } catch (e) {
        if (!named(e, 'TypeMismatchError')) throw e;
        return 'directory';
      }
    } catch (e) {
      // A file where a parent directory should be: nothing can be there either.
      if (named(e, 'NotFoundError') || named(e, 'TypeMismatchError')) return null;
      throw e;
    }
  }

  async children(name: string) {
    const out: { name: string; kind: Kind }[] = [];
    for await (const [child, h] of (await this.dir(name)).entries()) out.push({ name: child, kind: h.kind });
    return out;
  }

  async read(name: string) {
    try {
      const h = await (await this.dir(parentOf(name))).getFileHandle(name.slice(name.lastIndexOf('/') + 1));
      return new Uint8Array(await (await h.getFile()).arrayBuffer());
    } catch (e) {
      throw named(e, 'NotFoundError') ? missing(name) : e;
    }
  }

  async write(name: string, data: Uint8Array) {
    const h = await (await this.dir(parentOf(name), true)).getFileHandle(name.slice(name.lastIndexOf('/') + 1), { create: true });
    // The browser writes to a temporary file and puts it in place on close, so a failure keeps the old content.
    const w = await h.createWritable();
    try {
      await w.write(data);
    } catch (e) {
      await w.abort?.().catch(() => {});
      throw e;
    }
    await w.close();
  }

  async mkdir(name: string) {
    await this.dir(name, true);
  }

  async remove(name: string) {
    await (await this.dir(parentOf(name))).removeEntry(name.slice(name.lastIndexOf('/') + 1), { recursive: true });
  }
}

/* ---- a copy kept by the browser ---- */

export interface Tree { files: Map<string, Uint8Array>; directories: Set<string> }
export const emptyTree = (): Tree => ({ files: new Map(), directories: new Set() });

/** `load` and `store` reach the browser's storage each time, so two pages with the same project never overwrite each other's files with old ones. */
export class CopyFolder implements Folder {
  private load: () => Promise<Tree>;
  private store: (tree: Tree) => Promise<void>;

  constructor(load: () => Promise<Tree>, store: (tree: Tree) => Promise<void>) {
    this.load = load;
    this.store = store;
  }

  private addParents(tree: Tree, name: string) {
    for (let d = parentOf(name); d; d = parentOf(d)) {
      if (tree.files.has(d)) throw Error(`Not a directory: ${d}`);
      tree.directories.add(d);
    }
  }

  async kind(name: string): Promise<Kind | null> {
    const t = await this.load();
    return t.files.has(name) ? 'file' : t.directories.has(name) ? 'directory' : null;
  }

  async children(name: string) {
    const t = await this.load();
    const inside = (names: Iterable<string>, kind: Kind) => [...names].filter((n) => parentOf(n) === name).map((n) => ({ name: n.slice(name ? name.length + 1 : 0), kind }));
    return [...inside(t.directories, 'directory'), ...inside(t.files.keys(), 'file')];
  }

  async read(name: string) {
    const data = (await this.load()).files.get(name);
    if (!data) throw missing(name);
    return new Uint8Array(data);
  }

  async write(name: string, data: Uint8Array) {
    const t = await this.load();
    if (t.directories.has(name)) throw Error(`Not a file: ${name}`);
    this.addParents(t, name);
    t.files.set(name, new Uint8Array(data));
    await this.store(t);
  }

  async mkdir(name: string) {
    const t = await this.load();
    this.addParents(t, name + '/');
    await this.store(t);
  }

  async remove(name: string) {
    const t = await this.load();
    const inside = (n: string) => n === name || n.startsWith(`${name}/`);
    for (const n of [...t.files.keys()]) if (inside(n)) t.files.delete(n);
    for (const n of [...t.directories]) if (inside(n)) t.directories.delete(n);
    await this.store(t);
  }
}
