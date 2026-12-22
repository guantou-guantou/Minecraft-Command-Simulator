import { parseLenientJson } from '../resources/json.ts';
import type { PackStatus } from '../ui/desktop.ts';
import { base64Of, pickFile, pickFolder } from './files.ts';
import { canPickFolder, folderPicker } from './fsa.ts';
import { get, put } from './store.ts';
import { openZip } from './unzip.ts';

/**
 * The user's resource pack in the browser. The files the previews need are copied into the browser's storage once, so the pack is
 * there on the next visit without a new permission and works the same in browsers without folder access. Nothing is sent anywhere.
 */

const KEY = 'pack';
const REQUIRED = ['manifest.json', 'blocks.json', 'textures/terrain_texture.json'];
const FOLDERS = ['animation_controllers', 'animations', 'entity', 'models', 'render_controllers', 'textures'];
export const PACK_LIMIT = 300 * 1024 * 1024;

/** Whether the previews can use the file: sounds, texts, fonts and the like stay out. */
export const wanted = (path: string) => path === 'manifest.json' || path === 'blocks.json' || (FOLDERS.includes(path.split('/')[0]) && /\.(json|png|tga)$/i.test(path));

/** One blob with all files one after the other: thousands of small records would be slow to store and to delete. */
export interface StoredPack {
  folder: string;
  files: { path: string; size: number }[];
  blob: Blob;
}

export function bundle(folder: string, files: { path: string; file: Blob }[]): StoredPack {
  return { folder, files: files.map(({ path, file }) => ({ path, size: file.size })), blob: new Blob(files.map((f) => f.file)) };
}

/** Finds files by path. Case does not matter, as on Windows and macOS, where packs are made. */
export class PackFiles {
  readonly folder: string;
  private blob: Blob;
  private at = new Map<string, { start: number; size: number }>();
  private dirs = new Map<string, string[]>();

  constructor(pack: StoredPack) {
    this.folder = pack.folder;
    this.blob = pack.blob;
    let start = 0;
    for (const { path, size } of pack.files) {
      this.at.set(path.toLowerCase(), { start, size });
      start += size;
      const cut = path.lastIndexOf('/');
      const dir = path.slice(0, Math.max(0, cut)).toLowerCase();
      if (!this.dirs.has(dir)) this.dirs.set(dir, []);
      this.dirs.get(dir)!.push(path.slice(cut + 1));
    }
    if (start !== pack.blob.size) throw new Error('Incomplete resource pack');
  }

  has(path: string): boolean {
    return this.at.has(path.toLowerCase());
  }

  list(dir: string): string[] {
    return this.dirs.get(dir.toLowerCase()) ?? [];
  }

  async read(path: string, kind: 'text' | 'base64' = 'text'): Promise<string | null> {
    const f = this.at.get(path.toLowerCase());
    if (!f) return null;
    const part = this.blob.slice(f.start, f.start + f.size);
    return kind === 'text' ? part.text() : base64Of(new Uint8Array(await part.arrayBuffer()));
  }
}

/** The same checks and messages as `validatePack` in `electron/lib.cjs`. */
export async function checkPack(files: PackFiles): Promise<PackStatus> {
  const path = files.folder;
  const missing = REQUIRED.filter((f) => !files.has(f));
  if (missing.length) return { path, ok: false, error: `Not a Bedrock resource pack: missing ${missing.join(', ')}` };
  type Manifest = { header?: { name?: unknown; version?: unknown; min_engine_version?: unknown }; modules?: unknown } | null;
  let manifest: Manifest;
  try {
    manifest = parseLenientJson((await files.read('manifest.json'))!) as Manifest;
  } catch (e) {
    return { path, ok: false, error: `manifest.json cannot be read: ${(e as Error).message}` };
  }
  const modules = Array.isArray(manifest?.modules) ? (manifest.modules as ({ type?: unknown } | null)[]) : [];
  if (!modules.some((m) => m?.type === 'resources')) return { path, ok: false, error: 'manifest.json has no "resources" module (is this a behaviour pack?)' };
  const h = manifest?.header ?? {};
  const ver = (v: unknown) => (Array.isArray(v) ? v.join('.') : '');
  return { path, ok: true, name: String(h.name || path), version: ver(h.version), minEngine: ver(h.min_engine_version) };
}

/** What `collect` needs of a folder handle. */
export interface PackDir {
  kind: 'directory';
  name: string;
  entries(): AsyncIterable<[string, { kind: 'file' | 'directory' }]>;
}

/** The files of a picked folder that the previews need. Other folders are not even listed, so a wrong folder is refused quickly. */
export async function collect(root: PackDir): Promise<{ path: string; file: Blob }[]> {
  const visit = async (dir: PackDir, prefix: string): Promise<{ path: string; file: Blob }[]> => {
    const jobs: Promise<{ path: string; file: Blob }[]>[] = [];
    for await (const [name, h] of dir.entries()) {
      const path = prefix + name;
      if (h.kind === 'directory') {
        if (prefix || FOLDERS.includes(name)) jobs.push(visit(h as PackDir, `${path}/`));
      } else if (wanted(path)) jobs.push((h as unknown as { getFile(): Promise<Blob> }).getFile().then((file) => [{ path, file }]));
    }
    return (await Promise.all(jobs)).flat();
  };
  return visit(root, '');
}

/** The files of a packed resource pack (.mcpack or .zip). The pack may lie in a folder inside the archive. */
export async function collectZip(archive: Blob): Promise<{ path: string; file: Blob }[]> {
  const entries = await openZip(archive);
  const paths = new Set(entries.map((e) => e.path));
  const roots = entries.filter((e) => /(^|\/)manifest\.json$/.test(e.path)).map((e) => e.path.slice(0, -'manifest.json'.length)).sort((a, b) => a.length - b.length);
  const root = roots.find((r) => REQUIRED.every((f) => paths.has(r + f))) ?? roots[0] ?? '';
  const take = entries.filter((e) => e.path.startsWith(root) && wanted(e.path.slice(root.length)));
  if (take.reduce((n, e) => n + e.size, 0) > PACK_LIMIT) throw new Error('The resource pack is larger than 300 MB. / 资源包超过 300 MB。');
  const out: { path: string; file: Blob }[] = [];
  // A few at a time: a pack has thousands of entries.
  for (let i = 0; i < take.length; i += 64) {
    out.push(...await Promise.all(take.slice(i, i + 64).map(async (e) => ({ path: e.path.slice(root.length), file: await e.read() }))));
  }
  return out;
}

export interface PackStore {
  status(): Promise<PackStatus>;
  choose(): Promise<PackStatus>;
  list(dir: string): Promise<string[]>;
  read(path: string, kind?: 'text' | 'base64'): Promise<string | null>;
}

/** `ask` is `choose` of `dialog.ts`; `say` picks the language. */
export function createPack(ask: (message: string, buttons: string[], inClick?: (index: number) => void) => Promise<number>, say: (en: string, cn: string) => string): PackStore {
  let files: PackFiles | null = null;
  let status: PackStatus = { path: '', ok: false, error: '' };
  const use = async (pack: StoredPack): Promise<PackStatus> => {
    const next = new PackFiles(pack);
    const s = await checkPack(next);
    if (s.ok) { files = next; status = s; }
    return s;
  };
  const ready = (async () => {
    const kept = await get<StoredPack>(KEY);
    if (kept) await use(kept);
  })().catch(() => {});

  type Picked = { folder: string; files: { path: string; file: Blob }[] } | null;
  const pick = async (): Promise<Picked> => {
    const folders = canPickFolder() || 'webkitdirectory' in document.createElement('input');
    const choices = [...(folders ? [say('Folder...', '选择文件夹…')] : []), say('.mcpack or .zip...', '选择 .mcpack / .zip…'), say('Cancel', '取消')];
    let picked: Promise<Picked> | undefined;
    await ask(say(
      'Choose a Bedrock resource pack: an unpacked folder, or a packed .mcpack or .zip file. Encrypted packs cannot be read.',
      '请选择基岩版资源包：已解压的文件夹，或打包的 .mcpack、.zip 文件。加密的资源包无法读取。',
    ), choices, (i) => {
      if (i === choices.length - 2) picked = pickPacked();
      else if (i < choices.length - 2) picked = pickUnpacked();
      picked?.catch(() => {}); // reported by the caller, which waits for it below
    });
    return picked ?? null;
  };
  const pickPacked = async (): Promise<Picked> => {
    const f = await pickFile('.mcpack,.zip');
    return f && { folder: f.name, files: await collectZip(f) };
  };
  const pickUnpacked = async (): Promise<Picked> => {
    if (canPickFolder()) {
      const dir = await folderPicker(async () => (await ask(say('Choose the resource pack folder.', '请选择资源包文件夹。'), [say('Choose...', '选择…'), say('Cancel', '取消')])) === 0, 'pack');
      return dir && { folder: dir.name, files: await collect(dir) };
    }
    const list = await pickFolder();
    return list && {
      folder: list[0].path.split('/')[0],
      files: list.map(({ path, file }) => ({ path: path.slice(path.indexOf('/') + 1), file })).filter((f) => wanted(f.path)),
    };
  };

  return {
    async status() { await ready; return status; },
    async choose() {
      await ready;
      const picked = await pick();
      if (!picked) return status;
      const pack = bundle(picked.folder, picked.files);
      if (pack.blob.size > PACK_LIMIT) return { path: picked.folder, ok: false, error: say('The resource pack is larger than 300 MB.', '资源包超过 300 MB。') };
      const s = await use(pack);
      if (!s.ok) return s;
      if (await put(KEY, pack)) {
        // From here on read the browser's copy, not the picked files: those may change or go away.
        const kept = await get<StoredPack>(KEY);
        if (kept) await use(kept);
      } else await ask(say('The browser could not keep the resource pack (private window, or no space left). It works until the page is closed.', '浏览器没能保存资源包（可能是无痕窗口或空间不足）。关闭页面前可以正常使用，下次需要重新选择。'), ['OK']);
      return s;
    },
    async list(dir) { await ready; return files?.list(dir) ?? []; },
    async read(path, kind) { await ready; return (await files?.read(path, kind).catch(() => null)) ?? null; },
  };
}
