import type { FileResult } from '../ui/desktop.ts';
import type { Platform } from '../ui/platform.ts';
import { bdxFile, decodeStructureFile } from './bdx.ts';
import { choose } from './dialog.ts';
import { base64Of, bytesOf, decodeText, download, encodeText, pickFile } from './files.ts';
import { FileRegistry } from './files-registry.ts';
import { canOpen, canSave, openPicker, savePicker, writeText } from './fsa.ts';
import { createProjects } from './project/projects.ts';
import { menuAction } from './keys.ts';
import { createPack } from './pack.ts';
import { createSession } from './session.ts';
import { loadLinks, watchForUpdates } from './update.ts';
import { zip } from './zip.ts';
import demo from '../../examples/demo.mcsim?raw';

declare const __MCCS_VERSION__: string;

const zh = () => (document.documentElement.lang || navigator.language).toLowerCase().startsWith('zh');
const say = (en: string, cn: string) => (zh() ? cn : en);

const NOTICE_KEY = 'mccs.web.notice';

/** Told once per browser: where the work is kept and how to keep it safe. */
function firstVisitNotice(): void {
  try {
    if (localStorage.getItem(NOTICE_KEY)) return;
    localStorage.setItem(NOTICE_KEY, '1');
  } catch {
    return;
  }
  const writeBack = canSave();
  void choose(say(
    `The web version keeps your open tabs in this browser only. Clearing the browser's data removes them.\n\n${writeBack
      ? 'Save (Ctrl+S) writes a script back to the file you opened; Save As picks a new file.'
      : 'This browser cannot write files back: Save downloads a copy. Keep your downloads.'}\n\nNothing you write is sent to the server.`,
    `网页版只把打开的标签页暂存在本浏览器里，清除浏览器数据会一并删除。\n\n${writeBack
      ? '保存（Ctrl+S）会写回你打开的那个文件；另存为可以选择新文件。'
      : '这个浏览器不能写回文件：保存会下载一份副本，请保管好下载的文件。'}\n\n你写的内容不会发送到服务器。`,
  ), [say('OK', '知道了')]);
}

/**
 * The browser shell. Files come from the file picker and are written back where the browser allows it (else downloaded);
 * open tabs are kept in IndexedDB; projects are folders the user picks (`project/projects.ts`). Nothing leaves the browser. No AI, no importer.
 */
export function createWebPlatform(): Platform {
  const menu = new Set<(action: string) => void>();
  const texts = new Set<(text: string) => void>();
  const files = new FileRegistry();
  const projects = createProjects();
  const pack = createPack(choose, say);
  let dirty = false;

  watchForUpdates(say);
  const mac = navigator.platform.startsWith('Mac');
  const openDoc = () => { window.open('docs/tutorial.html', '_blank', 'noopener'); };
  addEventListener('keydown', (e) => {
    const action = menuAction(e, mac);
    if (!action) return;
    e.preventDefault();
    if (action === 'help') return openDoc();
    menu.forEach((cb) => cb(action));
  });
  addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });

  const listen = <T>(set: Set<T>, cb: T) => {
    set.add(cb);
    return () => { set.delete(cb); };
  };
  const never = () => () => {};
  const failed = async (e: unknown) => { await choose((e as Error).message || String(e), ['OK']); return null; };

  const session = createSession(files, (owner) => {
    if (!owner) {
      void choose(say(
        'MC Command Simulator is already open in another tab. This tab does not keep its tabs: save your scripts, or use the other tab.',
        'MC Command Simulator 已在另一个标签页中打开。这个页面不会暂存标签页：请保存脚本，或回到另一个页面使用。',
      ), [say('OK', '知道了')]);
    } else firstVisitNotice();
  });

  const openText = async (): Promise<FileResult | null> => {
    try {
      if (canOpen()) {
        const h = await openPicker();
        if (!h) return null;
        const f = await h.getFile();
        return { path: (await projects.pathOf(h)) ?? (await files.pathFor(h)), ...decodeText(await f.text()) };
      }
      const f = await pickFile('.mcsim,.txt,.mcfunction');
      if (!f) return null;
      return { path: files.fresh(f.name), ...decodeText(await f.text()) };
    } catch (e) {
      return failed(e);
    }
  };

  const askSaveAs = async (message: string) => (await choose(message, [say('Save As...', '另存为…'), say('Cancel', '取消')])) === 0;

  const saveAs = async (name: string, content: string, eol: 'lf' | 'crlf'): Promise<string | null> => {
    const base = name.replace(/^.*[\\/]/, '') || 'untitled.mcsim';
    try {
      if (canSave()) {
        const h = await savePicker(base, () => askSaveAs(say(`Choose where to save ${base}.`, `请选择 ${base} 的保存位置。`)));
        if (!h) return null;
        if (!(await writeText(h, encodeText(content, eol)))) return null;
        const inProject = await projects.pathOf(h);
        if (inProject) return inProject;
        const path = await files.pathFor(h);
        files.set(path, h);
        return path;
      }
      download(base, encodeText(content, eol), 'text/plain;charset=utf-8');
      return files.fresh(base);
    } catch (e) {
      return failed(e);
    }
  };

  return {
    kind: 'web',
    caps: { project: true, ai: false, recent: true, bdxExport: true, exportFolder: true, nativeShortcuts: false, fileManager: false },
    projects,
    links: loadLinks,
    session,
    version: async () => __MCCS_VERSION__,
    openDoc: async () => openDoc(),
    recentFiles: () => projects.recent(),
    openExample: async () => texts.forEach((cb) => cb(demo)),
    launchFile: async () => null,
    openDialog: openText,
    readFile: async (path) => ((await projects.has(path)) ? { folder: true, path } : null),
    saveFile: async (path, content, eol) => {
      if (projects.owns(path)) {
        try {
          return (await projects.write(path, content, eol)) ? path : null;
        } catch (e) {
          return failed(e);
        }
      }
      const h = files.get(path);
      if (!h) {
        // Opened without write access (or kept from a browser that cannot store handles): a download, under the same tab path.
        if (canSave()) return saveAs(path, content, eol);
        download(path.replace(/^.*[\\/]/, ''), encodeText(content, eol), 'text/plain;charset=utf-8');
        return path;
      }
      try {
        if (await writeText(h, encodeText(content, eol))) return path;
        // Refused. The permission prompt used up the key press, so the click on this box is what lets the save picker open.
        const again = await askSaveAs(say(
          `The browser was not allowed to write to ${h.name}, so it is not saved. Press Save again to be asked once more, or save to another file.`,
          `浏览器没有获得写入 ${h.name} 的权限，文件尚未保存。可以再按一次保存重新授权，或另存为其他文件。`,
        ));
        return again ? saveAs(path, content, eol) : null;
      } catch (e) {
        return failed(e);
      }
    },
    saveAsDialog: saveAs,
    exportText: async (name, content) => download(name, content, 'text/plain;charset=utf-8'),
    importStructure: async () => {
      const f = await pickFile('.mcstructure,.bdx');
      if (!f) return null;
      try {
        const { kind, content } = await decodeStructureFile(new Uint8Array(await f.arrayBuffer()));
        return { name: f.name, kind, base64: base64Of(content) };
      } catch (e) {
        await choose(`${f.name}\n\n${(e as Error).message}`, ['OK']);
        return null;
      }
    },
    exportStructure: async (name, b64) => download(name, bytesOf(b64)),
    exportBdx: async (name, b64) => {
      try {
        return download(name, bdxFile(bytesOf(b64)));
      } catch (e) {
        return failed(e);
      }
    },
    packGet: pack.status,
    packChoose: pack.choose,
    packList: pack.list,
    packRead: pack.read,
    exportFolder: async (list) => (list.length ? download('functions.zip', zip(list), 'application/zip') : null),
    choose,
    confirmDiscard: async (name) => (await choose(say(`Discard the changes to ${name}?`, `放弃对 ${name} 的修改？`), [say('Discard', '放弃'), say('Cancel', '取消')])) === 0,
    setState: async (s) => {
      dirty = s.dirty;
      document.title = `${s.dirty ? '● ' : ''}${s.name ? s.name + ' - ' : ''}MC Command Simulator`;
    },
    forceClose: async () => {},
    setLanguage: async (lang) => { document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'; },
    onMenu: (cb) => listen(menu, cb),
    onOpenRecent: never,
    onOpenText: (cb) => listen(texts, cb),
    onSaveAndClose: never,
    onOpenExternal: never,
  };
}
