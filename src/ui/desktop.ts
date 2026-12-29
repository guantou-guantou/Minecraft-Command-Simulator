
/** Shared child state, including an idle terminal held after an import. */
export interface ImporterRun {
  id: number;
  terminal: boolean;
  holding: boolean;
  stopping: boolean;
}

/** 导入器状态：凭据和会话密钥都在主进程，界面只拿到这些。 */
export interface ImporterStatus {
  run: ImporterRun | null;
  cli: string;
  cliExists: boolean;
  canEncrypt: boolean;
  credentials: { account: string; mobile: string; hasPassword: boolean } | null;
  /** 非空表示已经登录过，导入不必再要密码/验证码 */
  session: { uid: string; displayName: string; savedAt: string } | null;
  keyReady: boolean;
  deviceReady: boolean;
  /** 链接握手的私钥是否已导入（它不随程序发布）。 */
  linkKeyReady: boolean;
  /** 面板是否已启用（默认关闭）、是否接受过当前版本的风险说明。 */
  enabled: boolean;
  consented: boolean;
  /** 风控冷却还剩多少毫秒（0 = 没有冷却）。 */
  riskRemainingMs: number;
}

export interface ImporterYamlConfig {
  scene?: 'rental' | 'lobby';
  serverNumber?: string;
  serverId?: string;
  serverPassword?: string;
  file?: string;
  at?: [number, number, number];
  signMode?: 'skip' | 'write' | 'verify';
  withTerm?: boolean;
}

export interface ImporterYamlPick {
  path: string;
  name: string;
  config: ImporterYamlConfig;
}

export interface ImporterRequest {
  /** session = 复用已保存的登录态（不需要密码/验证码） */
  kind: 'session' | 'password' | 'sms';
  /** 短信登录时本次输入的验证码（账号密码走主进程里保存的那份）。 */
  code?: string;
  /** 租赁服号（4-8 位数字），玩家看到的就是这个 */
  serverNumber: string;
  /** 以字符串传递，避免长 ID 丢失精度。 */
  roomId?: string;
  roomPassword?: string;
  /** 内部 server_id（19 位），留空由主进程按服号检索 */
  serverId?: string;
  /** 租赁服密码，没设密码留空 */
  serverPassword?: string;
  signMode?: 'skip' | 'write' | 'verify';
  /** 终端模式：连接后保持，可以输入命令；不给 file / at 就只开终端，给了就导入的同时开终端，导入完不断开。 */
  terminal?: boolean;
  file?: string;
  at?: [number, number, number];
  displayName?: string;
}

/** 导入器按行 JSON 回报的事件（与 src/importer/gui.ts 的 GuiEvent 对应）。 */
export interface ImporterSmsResult {
  type: 'sms';
  ok: boolean;
  needUpstream?: boolean;
  message: string;
  upstreamNumber?: string;
  upstreamContent?: string;
  tips?: string;
}

/** The plan the child computes before anything is sent (mirrors `PlanSummary` in src/importer/gui.ts). */
export interface ImporterPlanSummary {
  name: string;
  format: string;
  blocks: number;
  size: [number, number, number];
  from: [number, number, number];
  to: [number, number, number];
  commands: number;
  fills: number;
  setblocks: number;
  entities: number;
  commandBlocks: number;
  containerSlots: number;
  signs: number;
  signMode: string;
  degraded: { pos: [number, number, number]; block: string; reason: string }[];
  degradedTotal: number;
  warnings: string[];
}

export type ImporterEvent =
  | { type: 'run'; run: ImporterRun }
  | { type: 'stage'; name: string; status: 'start' | 'done'; message?: string }
  | { type: 'progress'; phase: string; done: number; total: number }
  | { type: 'log'; level: 'info' | 'warn'; message: string }
  | { type: 'result'; ok: boolean; summary: Record<string, unknown> }
  | { type: 'error'; kind: 'risk' | 'auth' | 'network' | 'plan' | 'permission' | 'internal'; message: string }
  | { type: 'terminal'; command: string; outcome: string; ms: number; message?: string }
  | { type: 'permission'; state: 'waiting' | 'granted' | 'timeout'; attempts: number; waitedMs: number }
  | { type: 'session'; uid: string; token: string; displayName: string; reused: boolean; sdkuid?: string; mpayToken?: string }
  | { type: 'exit'; code: number | null; terminal: boolean };

export interface FileResult {
  path: string;
  content: string;
  eol: 'lf' | 'crlf';
}

import type { AiMessage } from '../ai/messages.ts';

export interface AiSettings {
  enabled: boolean;
  baseUrl: string;
  model: string;
  includeScript: boolean;
  /** Where answers come from: an OpenAI-format API, or an agent started through the Agent Client Protocol. */
  backend: 'api' | 'acp';
  acpCommand: string;
  acpArgs: string;
  acpCwd: string;
  hasKey: boolean;
  canEncrypt: boolean;
  /** The names (never the values) of the environment variables the agent is started with. */
  acpEnvNames: string[];
  /** Changes whenever those variables change, so a running agent is restarted. */
  acpEnvRev: number;
}

export type { AiMessage };

export interface AiEvent {
  id: string;
  /** `thought` is a piece of the reasoning some models send before the answer. */
  type: 'delta' | 'thought' | 'done' | 'error' | 'cancelled';
  text: string;
}

/** The configured Bedrock resource pack: its folder and whether it passed the checks. */
export type PackStatus = { path: string } & ({ ok: true; name: string; version: string; minEngine: string } | { ok: false; error: string });

export interface ProjectFiles {
  root: string;
  entry?: string;
  raw: string | null;
  directories: string[];
  revision: string;
  outdated?: boolean;
  receipt?: import('../project/output.ts').Receipt;
  files: (FileResult & { name: string })[];
}
export type FileChange = {kind:'mkdir';name:string} | {kind:'trash';names:string[]} |
  {kind:'edit';name:string;before:string;after:string} | { kind: 'create'; name: string } | {
  kind: 'rename'; moves: import('../project/rename.ts').Move[]; copy:boolean; from: string; to: string; edits: { name: string; before: string; after: string }[];
};
/** The state of `electron/update.cjs`. */
export interface UpdateState {
  phase: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'installing';
  kind: 'installed' | 'portable' | 'zip' | 'none';
  enabled: boolean;
  auto: boolean;
  version: string;
  notes: { zh: string; en: string };
  page: string;
  received: number;
  total: number;
  error: 'network' | 'corrupt' | 'disk' | 'busy' | 'launch' | null;
}

export interface DesktopApi {
  updateGet(): Promise<UpdateState>;
  /** `page` opens the release in the system browser. What comes of the others arrives through `onUpdate`. */
  updateDo(action: 'download' | 'cancel' | 'install' | 'skip' | 'page'): Promise<void>;
  onUpdate(cb: (state: UpdateState) => void): () => void;
  /** The answer to `onSaveAndClose` when something was not saved. */
  cancelClose(): Promise<void>;
  previewStructure(file:string,digest?:string):Promise<import('../project/preview.ts').OutputScene>;
  projectCommand(root:string,action:'handoff',name:string):Promise<import('../project/preview.ts').ImportArtifact>;
  projectCommand(root:string, action:'scene', name:string):Promise<import('../project/preview.ts').OutputScene>;
  projectCommand(root:string, action:'reveal'|'preview'|'clean'|'copyPath'|'copyFile', name:string):Promise<string>;
  cancelBuild(root: string, id: string): Promise<boolean>;
  onBuildProgress(cb: (event: {id: string; progress: import('../project/build.ts').BuildProgress}) => void): () => void;
  buildProject(root:string, expected:{raw:string; files:Record<string,string>}, id: string):Promise<import('../project/build.ts').BuildResult>;
  watchProject(cb:(root:string)=>void):()=>void;
  chooseOutput(root: string): Promise<string | null>;
  openProject(kind: 'new' | 'open', known?: string): Promise<ProjectFiles | null>;
  projectFiles(root: string, entry?: string, change?: FileChange, revision?:string): Promise<ProjectFiles>;
  dependency(owner: string, relative: string): Promise<FileResult & { name: string }>;
  version(): Promise<string>;
  /** Opens the syntax guide or the AI prompt reference in the system browser. */
  openDoc(name: 'tutorial' | 'ai-prompt'): Promise<void>;
  /** The recently opened files, newest first. */
  recentFiles(): Promise<{ path: string; parent: string; folder: boolean }[]>;
  /** Opens the example script as a new, unsaved tab. */
  openExample(): Promise<void>;
  launchFile(): Promise<FileResult | null>;
  openDialog(): Promise<FileResult | null>;
  readFile(path: string): Promise<FileResult | { folder: true; path: string } | null>;
  saveFile(path: string, content: string, eol: 'lf' | 'crlf'): Promise<string | null>;
  saveAsDialog(suggestedName: string, content: string, eol: 'lf' | 'crlf'): Promise<string | null>;
  exportText(suggestedName: string, content: string): Promise<string | null>;
  /** A .bdx comes back already unpacked (kind "bdx"); a .mcstructure is returned as it is. */
  importStructure(): Promise<{ name: string; kind: 'bdx' | 'mcstructure'; base64: string } | null>;
  exportStructure(suggestedName: string, base64: string): Promise<string | null>;
  /** ase64 is the uncompressed BDX content; the main process adds the BD@ header and brotli compression. */
  exportBdx(suggestedName: string, base64: string): Promise<string | null>;
  packGet(): Promise<PackStatus>;
  /** Asks for a resource pack folder; it is saved only when it passes the checks. */
  packChoose(): Promise<PackStatus>;
  /** File names (no folders) in a folder of the configured pack; empty when there is none. */
  packList(dir: string): Promise<string[]>;
  /** A file of the configured pack, as text or base64; null when it is missing or outside the pack. */
  packRead(rel: string, kind?: 'text' | 'base64'): Promise<string | null>;
  aiChooseWorkingFolder(current: string): Promise<string | null>;
  aiGetSettings(): Promise<AiSettings>;
  /** `key`: undefined keeps the saved key, an empty string removes it. */
  aiSetSettings(change: Partial<Omit<AiSettings, 'hasKey' | 'canEncrypt' | 'acpEnvNames' | 'acpEnvRev'>> & { key?: string; envSet?: Record<string, string>; envRemove?: string[] }): Promise<{ settings?: AiSettings; error?: string }>;
  /** Starts a streamed chat; the pieces arrive through onAiEvent. */
  aiChat(id: string, messages: AiMessage[], opts?: { test?: boolean }): Promise<{ started?: boolean; error?: string }>;
  aiCancel(id: string): Promise<void>;
  onAiEvent(cb: (e: AiEvent) => void): () => void;
  /** Asks where to save a conversation (.mcchat); resolves to the path, or null when cancelled. */
  chatSaveAs(suggestedName: string, content: string): Promise<string | null>;
  chatOpen(): Promise<{ path: string; content: string } | null>;
  /** Starts an ACP agent as a subprocess; messages come back through onAcp. cwd empty means a scratch folder, which is returned. */
  acpStart(id: string, cfg: { command: string; args: string[]; cwd?: string }): Promise<{ cwd?: string; error?: string }>;
  acpSend(id: string, msg: Record<string, unknown>): Promise<{ error?: string }>;
  acpStop(id: string): Promise<void>;
  onAcp(cb: (kind: 'message' | 'log' | 'exit', payload: { id: string; msg?: Record<string, unknown>; text?: string; code?: number | null; signal?: string | null; error?: string }) => void): () => void;
  /** Asks for a folder and writes the files (relative paths with slashes) into it; resolves to the folder, or null when cancelled. */
  /** 导入器：凭据存主进程（safeStorage），运行的是打包进来的子进程。 */
  importerStatus(): Promise<ImporterStatus>;
  importerSetEnabled(enabled: boolean): Promise<{ enabled: boolean }>;
  importerAcceptConsent(): Promise<{ consented: boolean }>;
  importerClearRisk(): Promise<{ riskRemainingMs: number }>;
  importerImportLinkKey(): Promise<{ saved: boolean }>;
  importerSaveCredentials(payload: { account?: string; password?: string; mobile?: string }): Promise<{ saved: boolean }>;
  importerClearCredentials(): Promise<{ saved: boolean }>;
  importerStart(req: ImporterRequest): Promise<{ started: boolean }>;
  importerCancel(id: number): Promise<void>;
  importerTerminalSend(id: number, line: string): Promise<void>;
  /** 只登录、不导入：成功后会留下登录态，之后的导入直接复用。 */
  importerLogin(req: { kind: 'password' | 'sms'; code?: string; upstream?: string }): Promise<{ ok: boolean }>;
  /** 忘掉登录态，下次强制重新登录。 */
  importerForgetSession(): Promise<{ saved: boolean }>;
  /** 选一个结构文件，返回绝对路径（子进程要自己读盘）。 */
  importerPickFile(): Promise<string | null>;
  /** Picks a YAML importer config and returns its normalized form. */
  importerPickYaml(): Promise<ImporterYamlPick | null>;
  /** Reads the file and plans the import without logging in or connecting. */
  importerPreview(req: { file: string; at: [number, number, number]; signMode?: 'skip' | 'write' | 'verify' }): Promise<ImporterPlanSummary>;
  /** Writes the BDX content (base64, uncompressed) to a temporary .bdx file and returns its path. */
  importerStageBdx(base64: string): Promise<string>;
  /** 发短信验证码；需要"上行短信"时返回号码与内容。 */
  importerSendSms(mobile: string): Promise<ImporterSmsResult>;
  onImporterEvent(cb: (event: ImporterEvent) => void): () => void;
  exportFolder(files: { path: string; content: string }[]): Promise<string | null>;
  /** A warning box with the given buttons; resolves to the index of the one pressed (the last one is also what closing the box does). */
  choose(message: string, buttons: string[]): Promise<number>;
  confirmDiscard(name: string): Promise<boolean>;
  /** `name` is what closing asks about. With `chat` only conversations are unsaved, so the title shows `title` without a mark. */
  setState(state: { dirty: boolean; name: string; chat?: boolean; title?: string }): Promise<void>;
  forceClose(): Promise<void>;
  setLanguage(lang: string): Promise<void>;
  onMenu(cb: (action: string) => void): () => void;
  onOpenRecent(cb: (path: string) => void): () => void;
  /** A script the menu hands over as text (the example): it opens as a new unsaved tab. */
  onOpenText(cb: (text: string) => void): () => void;
  onSaveAndClose(cb: () => void): () => void;
  onOpenExternal(cb: (path: string) => void): () => void;
}

declare global {
  interface Window {
    desktop?: DesktopApi;
  }
}

/** Defined only inside the Electron app; undefined in a normal browser. */
export const desktop: DesktopApi | undefined = typeof window === 'undefined' ? undefined : window.desktop;

export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
