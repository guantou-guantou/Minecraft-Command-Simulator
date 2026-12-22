import { desktop, type DesktopApi } from './desktop.ts';
import type { Snapshot } from './docs.ts';

/**
 * What the interface needs from the shell it runs in, desktop or web. AI, ACP
 * and the importer are not part of it: they stay on `desktop` (undefined in a
 * browser), so the web build never has them. Project folders are separate
 * (`ProjectMethods`).
 */
export const CORE_METHODS = [
  'version', 'openDoc', 'recentFiles', 'openExample', 'launchFile', 'openDialog', 'readFile', 'saveFile', 'saveAsDialog',
  'exportText', 'importStructure', 'exportStructure', 'exportBdx', 'packGet', 'packChoose', 'packList', 'packRead',
  'exportFolder', 'choose', 'confirmDiscard', 'setState', 'forceClose', 'setLanguage',
  'onMenu', 'onOpenRecent', 'onOpenText', 'onSaveAndClose', 'onOpenExternal',
] as const satisfies readonly (keyof DesktopApi)[];

export type CoreApi = Pick<DesktopApi, (typeof CORE_METHODS)[number]>;

/** Project folders: the desktop's are part of the preload API, the web version has its own (`src/web/project`). */
export type ProjectMethods = Pick<DesktopApi, 'openProject' | 'projectFiles' | 'projectCommand' | 'dependency' | 'chooseOutput'
  | 'buildProject' | 'cancelBuild' | 'onBuildProgress' | 'watchProject'>;

/** Features a shell may lack; the interface hides what is false instead of showing a button that does nothing. */
export interface Caps {
  /** Project folders (mcsim.json, build outputs). */
  project: boolean;
  /** The AI page (API and ACP). */
  ai: boolean;
  /** Recently opened files and projects. */
  recent: boolean;
  /** Writing .bdx files. */
  bdxExport: boolean;
  /** Writing several files at once (function files). */
  exportFolder: boolean;
  /** Keyboard shortcuts of a native menu that the browser keeps for itself (Ctrl+N, Ctrl+W). */
  nativeShortcuts: boolean;
  /** The system's file manager and trash. Without them files are downloaded, and deleting is for good. */
  fileManager: boolean;
}

/** Keeps the open tabs between visits (web version). `save` may be called on every change; the store decides when to write. */
export interface SessionStore {
  load(): Promise<Snapshot | null>;
  save(snapshot: Snapshot): void;
}

export interface Platform extends CoreApi {
  kind: 'desktop' | 'web';
  caps: Caps;
  /** Where `desktop` does not provide them. */
  projects?: ProjectMethods;
  /** Links the owner of the web site added (site.json); shown on the start page. */
  links?: () => Promise<{ title: string; url: string }[]>;
  /** Only where nothing else keeps the tabs (the browser); the desktop has files on disk. */
  session?: SessionStore;
}

const ALL: Caps = { project: true, ai: true, recent: true, bdxExport: true, exportFolder: true, nativeShortcuts: true, fileManager: true };

/** The desktop shell: only the core methods of the preload API, each calling through. */
export function fromDesktop(d: DesktopApi): Platform {
  const core = Object.fromEntries(CORE_METHODS.map((k) => [k, (...args: unknown[]) => (d[k] as (...a: unknown[]) => unknown)(...args)])) as unknown as CoreApi;
  return { ...core, kind: 'desktop', caps: ALL };
}

/** The shell the interface runs in. Set by the desktop preload at load time, or by the web entry through `installPlatform` before the app renders. */
export let platform: Platform | undefined = desktop ? fromDesktop(desktop) : undefined;

export function installPlatform(p: Platform): void {
  platform = p;
}

let projects: DesktopApi | undefined;

/**
 * The API the project code (`useWorkspace`, `useLooseProject`) works with. On the desktop it is the preload API;
 * elsewhere the project calls come from `platform.projects` and the dialogs from the platform; anything else fails with a message.
 */
export function projectApi(p: Platform): DesktopApi {
  if (desktop) return desktop;
  projects ??= new Proxy({} as DesktopApi, {
    get: (_, key) => {
      if (typeof key === 'string' && p.projects && key in p.projects) return (p.projects as unknown as Record<string, unknown>)[key];
      if (typeof key === 'string' && key in p) return (p as unknown as Record<string, unknown>)[key];
      if (typeof key === 'string' && /^(on|watch)[A-Z]/.test(key)) return () => () => {};
      return () => Promise.reject(new Error('Only available in the desktop app. / 只能在桌面版中使用。'));
    },
  });
  return projects;
}
