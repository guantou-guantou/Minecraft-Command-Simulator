import { PREVIEW_LIMIT, previewBytes } from '../../project/scene-preview.ts';
import { configOf } from '../../project/project.ts';
import type { BuildProgress } from '../../project/generate.ts';
import type { DesktopApi, FileResult } from '../../ui/desktop.ts';
import type { ProjectMethods } from '../../ui/platform.ts';
import { decodeStructureFile } from '../bdx.ts';
import { choose, pick } from '../dialog.ts';
import { decodeText, download, encodeText, pickFolder } from '../files.ts';
import { canPickFolder, folderPicker, type FileHandle } from '../fsa.ts';
import { get, put } from '../store.ts';
import { zip } from '../zip.ts';
import { startBuild, type BuildJob } from './build.ts';
import BuildWorker from './build.worker.ts?worker';
import { CopyFolder, emptyTree, HandleFolder, ignored, join, parentOf, safePath, walk, type DirHandle, type Folder, type Tree } from './folder.ts';
import { change as applyChange, projectFiles, publish, readReceipt, readText, snapshot, textOf } from './ops.ts';
import { sha256 } from './sha256.ts';

/** A known project. `root` is a made-up unique path (`web/p<id>/<folder name>`); without a handle it is a copy kept by the browser. */
interface Rec {
  root: string;
  name: string;
  handle?: DirHandle;
  /** The entry chosen for a folder that has no mcsim.json. */
  entry?: string;
  time: number;
}

const LIST = 'projects';
const MAX_HANDLES = 8;
/** Largest folder that is copied into the browser. */
const COPY_LIMIT = 50 * 1024 * 1024;

export interface Projects extends ProjectMethods {
  recent(): Promise<{ path: string; parent: string; folder: boolean }[]>;
  has(root: string): Promise<boolean>;
  /** Whether the path is a file of a known project (then `write` saves it). */
  owns(path: string): boolean;
  /** Writes a file of a project; false when the browser refused access to the folder. */
  write(path: string, content: string, eol: 'lf' | 'crlf'): Promise<boolean>;
  /** The project path of a file picked on its own, when it lies in a project folder that is open for writing. */
  pathOf(h: FileHandle): Promise<string | null>;
}

const say = (en: string, cn: string) => ((document.documentElement.lang || navigator.language).toLowerCase().startsWith('zh') ? cn : en);
const id = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(36).padStart(2, '0')).join('');

export function createProjects(): Projects {
  const recs = new Map<string, Rec>();
  /** Copies as last seen, for a browser that stores nothing. */
  const trees = new Map<string, Tree>();
  const jobs = new Map<string, { id: string; job: BuildJob }>();
  const queues = new Map<string, Promise<unknown>>();
  const listeners = new Set<(e: { id: string; progress: BuildProgress }) => void>();

  const merge = async () => {
    const kept = await get<Rec[]>(LIST);
    if (Array.isArray(kept)) for (const r of kept) if (typeof r?.root === 'string' && typeof r.name === 'string' && !recs.has(r.root)) recs.set(r.root, r);
  };
  const ready = merge();
  const byTime = () => [...recs.values()].sort((a, b) => b.time - a.time);

  /** Real folders are forgotten after a while (nothing is lost with them); copies never are. */
  const remember = async (rec: Rec) => {
    await merge();
    recs.set(rec.root, { ...rec, time: Date.now() });
    byTime().filter((r) => r.handle).slice(MAX_HANDLES).forEach((r) => recs.delete(r.root));
    await put(LIST, byTime());
  };

  const treeKey = (rec: Rec) => `project:${rec.root}`;
  const folderOf = (rec: Rec): Folder => rec.handle ? new HandleFolder(rec.handle) : new CopyFolder(
    async () => (await get<Tree>(treeKey(rec))) ?? trees.get(rec.root) ?? emptyTree(),
    async (tree) => {
      trees.set(rec.root, tree);
      // Where the browser stores nothing at all the user was told when the project was opened.
      if (!(await put(treeKey(rec), tree)) && (await get<Tree>(treeKey(rec)))) throw Error(say('The browser could not store the project (no space left?)', '浏览器无法保存项目（可能空间不足）'));
    },
  );

  const find = (path: string) => [...recs.values()].find((r) => path.startsWith(`${r.root}/`));
  const recOf = async (root: string) => {
    await ready;
    const rec = recs.get(root);
    if (!rec) throw Error(say('Open the project folder first', '请先打开项目文件夹'));
    return rec;
  };
  const gone = (rec: Rec, e: unknown) => ((e as { name?: string } | null)?.name === 'NotFoundError'
    ? Error(say(`The folder ${rec.name} was moved or deleted.`, `找不到文件夹 ${rec.name}，它可能已被移动或删除。`)) : e);

  /** One operation at a time per project. */
  const queued = <T>(rec: Rec, work: (folder: Folder) => Promise<T>): Promise<T> => {
    const next = (queues.get(rec.root) ?? Promise.resolve()).catch(() => {}).then(() => work(folderOf(rec))).catch((e) => { throw gone(rec, e); });
    queues.set(rec.root, next);
    return next;
  };

  const granted = async (rec: Rec) => !rec.handle?.queryPermission || (await rec.handle.queryPermission({ mode: 'readwrite' })) === 'granted';
  /** Asks the browser for access when needed. It only asks shortly after a click, so without one `askClick` gets one first. */
  const grant = async (rec: Rec, askClick: () => Promise<boolean>): Promise<'yes' | 'refused' | 'cancelled'> => {
    if (await granted(rec)) return 'yes';
    const ask = async () => ((await rec.handle?.requestPermission?.({ mode: 'readwrite' })) === 'granted' ? 'yes' as const : 'refused' as const);
    try {
      return await ask();
    } catch (e) {
      if ((e as { name?: string }).name !== 'SecurityError') throw e;
      return (await askClick()) ? ask() : 'cancelled';
    }
  };

  const newRec = (name: string, handle?: DirHandle): Rec => ({ root: `web/p${id()}/${name.replace(/[\\/]/g, '_')}`, name, handle, time: Date.now() });

  async function pickReal(kind: 'new' | 'open'): Promise<Rec | null> {
    const handle = await folderPicker(async () => (await choose(say('Choose the project folder.', '请选择项目文件夹。'), [say('Choose...', '选择…'), say('Cancel', '取消')])) === 0);
    if (!handle) return null;
    for (const r of recs.values()) if (await r.handle?.isSameEntry?.(handle).catch(() => false)) return { ...r, handle, entry: kind === 'new' ? undefined : r.entry };
    return newRec(handle.name, handle);
  }

  /** Browsers without folder access (Firefox, Safari, plain http pages): the project is kept in the browser and downloaded as a zip. */
  async function pickCopy(kind: 'new' | 'open'): Promise<Rec | null> {
    const picks = 'webkitdirectory' in document.createElement('input');
    const note = say(
      'This browser cannot write to folders on this device, so the project is kept inside the browser. Changes do not reach the original folder: use Download project to get your files, and do so before clearing the browser\'s data. A Chromium-based browser (Chrome, Edge) over https edits the folder directly.',
      '这个浏览器不能直接读写电脑上的文件夹，项目会保存在浏览器里。修改不会写回原文件夹：请用「下载项目」取回文件，清除浏览器数据前务必先下载。用 Chrome、Edge 等 Chromium 内核的浏览器通过 https 访问，可以直接编辑文件夹。',
    );
    if (kind === 'open' && !picks) {
      await choose(say('This browser cannot open folders. You can start a new project instead.', '这个浏览器不能打开文件夹，可以改用「新建项目」。'), ['OK']);
      return null;
    }
    let picking: ReturnType<typeof pickFolder> | undefined;
    if ((await choose(note, [kind === 'new' ? say('Create', '新建') : say('Choose folder...', '选择文件夹…'), say('Cancel', '取消')], (i) => { if (i === 0 && kind === 'open') picking = pickFolder(); })) !== 0) return null;
    const tree = emptyTree();
    let rec = newRec(say('my-project', '我的项目'));
    if (kind === 'open') {
      const list = await picking;
      if (!list) return null;
      rec = newRec(list[0].path.split('/')[0]);
      const wanted = list.map((f) => ({ ...f, path: f.path.slice(f.path.indexOf('/') + 1) })).filter((f) => !f.path.split('/').some((p) => ignored(p) || p === '.DS_Store'));
      if (wanted.reduce((n, f) => n + f.file.size, 0) > COPY_LIMIT) throw Error(say('The folder is larger than 50 MB. Choose the project folder itself.', '文件夹超过 50 MB。请直接选择项目所在的文件夹。'));
      for (const { path, file } of wanted) {
        tree.files.set(path, new Uint8Array(await file.arrayBuffer()));
        for (let d = parentOf(path); d; d = parentOf(d)) tree.directories.add(d);
      }
    }
    trees.set(rec.root, tree);
    if (!(await put(treeKey(rec), tree))) await choose(say('This browser does not store data (private window?). The project is lost when the page is closed: download it before you leave.', '这个浏览器不允许保存数据（可能是无痕窗口）。关闭页面后项目会丢失，离开前请先下载。'), ['OK']);
    return rec;
  }

  /** Makes sure there is an entry: asks when the folder has no mcsim.json. Null when cancelled. */
  async function withEntry(rec: Rec, kind: 'new' | 'open'): Promise<Rec | null> {
    const folder = folderOf(rec);
    if ((await folder.kind('mcsim.json')) === 'file') return { ...rec, entry: undefined };
    if (rec.entry && (await folder.kind(rec.entry)) === 'file') return rec;
    const scripts = (await walk(folder)).files.filter((n) => /\.mcsim$/i.test(n));
    const create = say('Create mcsim.json', '创建配置'), select = say('Select entry without saving', '选择入口（不写入）');
    const buttons = kind === 'new' ? [create, ...(scripts.length ? [select] : [])] : [...(scripts.length ? [select] : []), create];
    const answer = rec.handle || kind === 'open' ? buttons[await choose(`${rec.name}\n\n${say(
      'No mcsim.json. Choose an entry or create a configuration using main.mcsim (created only if missing).',
      '此目录没有 mcsim.json。可临时选择入口，或创建配置并使用 main.mcsim（不存在时新建）。',
    )}`, [...buttons, say('Cancel', '取消')])] : create;
    if (answer === select) {
      const entry = await pick(say('Entry script', '入口脚本'), scripts, [say('Open', '打开'), say('Cancel', '取消')]);
      return entry === null ? null : { ...rec, entry };
    }
    if (answer !== create) return null;
    const text = (s: string) => new TextEncoder().encode(s);
    if (!(await folder.kind('main.mcsim'))) await folder.write('main.mcsim', text(''));
    const build = kind === 'new' ? { targets: ['bdx', 'commands', 'functions'] } : undefined;
    await folder.write('mcsim.json', text(JSON.stringify({ version: 1, name: rec.name, entry: 'main.mcsim', tests: [], build }, null, 2) + '\n'));
    return { ...rec, entry: undefined };
  }

  const reopen = async (root: string): Promise<Rec | null> => {
    const rec = await recOf(root);
    const answer = await grant(rec, async () => (await choose(
      say(`Continue with the project ${rec.name}? The browser asks again for access to the folder.`, `继续编辑项目 ${rec.name}？浏览器会重新询问是否允许访问该文件夹。`),
      [say('Open project', '打开项目'), say('Not now', '暂不')],
    )) === 0);
    if (answer === 'refused') await choose(say(`The browser was not allowed to use the folder ${rec.name}.`, `浏览器没有获得访问文件夹 ${rec.name} 的权限。`), ['OK']);
    return answer === 'yes' ? rec : null;
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      await choose(text, ['OK']); // no clipboard on plain http pages
    }
  };

  /** A file as it is; a directory ('' = the project) as a zip. */
  async function save(rec: Rec, name: string): Promise<void> {
    const folder = folderOf(rec);
    if (name && (await folder.kind(name)) === 'file') return void download(name.slice(name.lastIndexOf('/') + 1), await folder.read(name));
    const list = (await walk(folder)).files.filter((n) => !name || n.startsWith(`${name}/`));
    if (!list.length) throw Error(say('Nothing to download', '没有可下载的文件'));
    const files = [];
    for (const n of list) files.push({ path: join(rec.name, n), content: await folder.read(n) });
    download(`${name ? name.replace(/\//g, '-') : rec.name}.zip`, zip(files), 'application/zip');
  }

  async function command(root: string, op: string, name: string): Promise<unknown> {
    const rec = await recOf(root);
    if (name) safePath(name, true);
    if (op === 'copyPath' || op === 'copyFile') { await copyText(name); return ''; }
    if (op === 'clean' && jobs.has(root)) throw Error('正在构建');
    return queued(rec, async (folder) => {
      if (op === 'reveal') { await save(rec, name); return ''; }
      const out = configOf(await readText(folder, 'mcsim.json')).build?.outDir ?? 'build';
      if (op === 'clean' && out === name) { await publish(folder, out, new Map()); return ''; }
      const receipt = await readReceipt(folder, out);
      const key = name.slice(out.length + 1);
      if (!name.startsWith(`${out}/`) || !receipt || !Object.hasOwn(receipt.files, key)) throw Error('Not a build output');
      const data = await folder.read(name);
      const scene = receipt.scenes.find((s) => key === `scene.${s.target}`);
      if (op === 'scene') {
        if (!scene) throw Error('Unknown structure');
        if (data.length > PREVIEW_LIMIT) throw Error('结构文件超过 32 MiB，无法预览');
        if (sha256(data) !== receipt.files[key]) throw Error('结构文件已在构建后修改，无法按原清单预览');
        const { kind, content } = await decodeStructureFile(data);
        return previewBytes(data, kind === 'bdx' ? content : null, scene);
      }
      if (op !== 'preview') throw Error(`Not available in the web version: ${op}`);
      return textOf(data.subarray(0, 131072)) + (data.length > 131072 ? '\n…' : '');
    });
  }

  return {
    async recent() {
      await merge();
      return byTime().map((r) => ({
        path: r.root, folder: true,
        parent: r.handle ? say('Folder on this device', '本机文件夹') : `${say('Kept in this browser', '保存在浏览器里')} · ${new Date(r.time).toLocaleDateString()}`,
      }));
    },
    async has(root) { await ready; return recs.has(root); },
    owns: (path) => !!find(path),
    async write(path, content, eol) {
      const rec = find(path)!;
      const name = safePath(path.slice(rec.root.length + 1));
      const ok = await grant(rec, async () => (await choose(say(`The browser has to ask for access to ${rec.name} again before saving.`, `保存前浏览器需要重新询问是否允许访问 ${rec.name}。`), [say('Continue', '继续'), say('Cancel', '取消')])) === 0);
      if (ok !== 'yes') return false;
      await queued(rec, (folder) => folder.write(name, new TextEncoder().encode(encodeText(content, eol))));
      return true;
    },
    async pathOf(h) {
      for (const r of recs.values()) {
        if (!r.handle?.resolve || !(await granted(r))) continue;
        const parts = await r.handle.resolve(h).catch(() => null);
        if (parts?.length && /\.mcsim$/i.test(parts.at(-1)!) && !parts.some(ignored)) return `${r.root}/${parts.join('/')}`;
      }
      return null;
    },

    async openProject(kind, known) {
      await ready;
      const picked = known ? await reopen(known) : canPickFolder() ? await pickReal(kind) : await pickCopy(kind);
      if (!picked) return null;
      try {
        const rec = await withEntry(picked, kind);
        if (!rec) return null;
        const data = await snapshot(folderOf(rec), rec.root, rec.entry);
        await remember(rec);
        return data;
      } catch (e) {
        throw gone(picked, e);
      }
    },
    async projectFiles(root, entry, action, revision) {
      const rec = await recOf(root);
      if (action && jobs.has(root)) throw Error('正在构建');
      if (!(await granted(rec))) throw Error(say('The browser no longer allows access to the folder. Open the project again.', '浏览器已收回文件夹的访问权限，请重新打开项目。'));
      return queued(rec, async (folder) => {
        if (action) await applyChange(folder, root, entry, action, revision);
        return projectFiles(folder, root, entry);
      });
    },
    async dependency(owner, relative) {
      await ready;
      const rec = find(owner);
      if (!rec) throw Error(say('A page cannot read the files next to an opened script. Use Open project on the whole folder.', '网页不能读取脚本旁边的文件，请用「打开项目」打开整个文件夹。'));
      if (!(await granted(rec))) throw Error(say('Open the project again to read its files.', '请重新打开项目以读取其中的文件。'));
      if (!/\.mcsim$/i.test(relative)) throw Error('Expected .mcsim');
      const name = safePath(join(parentOf(owner.slice(rec.root.length + 1)), relative));
      const file: FileResult & { name: string } = { name: relative, path: `${rec.root}/${name}`, ...decodeText(await readText(folderOf(rec), name).catch((e) => { throw gone(rec, e); })) };
      return file;
    },
    async chooseOutput(root) {
      const rec = await recOf(root);
      const { directories } = await walk(folderOf(rec));
      if (!directories.length) throw Error(say('The project has no subdirectories yet. Type a name instead.', '项目里还没有子文件夹，可以直接输入目录名。'));
      return pick(say('Output directory', '输出目录'), directories, [say('Choose', '选择'), say('Cancel', '取消')]);
    },
    async buildProject(root, expected, buildId) {
      const rec = await recOf(root);
      if (jobs.has(root)) throw Error('正在构建');
      const job = startBuild(folderOf(rec), expected, (input, on, fail) => {
        const worker = new BuildWorker();
        worker.onmessage = (e: MessageEvent) => {
          on(e.data);
          if ('result' in e.data) worker.terminate();
        };
        worker.onerror = (e) => { worker.terminate(); fail(Error(e.message || 'Build worker failed')); };
        worker.postMessage(input);
        return { stop: () => worker.terminate() };
      }, (progress) => listeners.forEach((cb) => cb({ id: buildId, progress })));
      jobs.set(root, { id: buildId, job });
      try {
        return await job.result;
      } finally {
        jobs.delete(root);
      }
    },
    async cancelBuild(root, buildId) {
      const running = jobs.get(root);
      return running?.id === buildId && running.job.cancel();
    },
    onBuildProgress(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
    // Changes made by other programs are picked up when the page gets the focus back.
    watchProject: () => () => {},
    projectCommand: command as DesktopApi['projectCommand'],
  };
}
