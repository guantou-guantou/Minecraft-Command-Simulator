const { app, BrowserWindow, Menu, dialog, ipcMain, net, safeStorage, screen, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { RECENT_MAX, isTemporary, validatePack, packPath, diagnosticsText, addRecent, atomicWrite, bdxFile, decodeStructureFile, decodeText, encodeText, pickFileArg, windowOptions, windowTitle } = require('./lib.cjs');
const { tr } = require('./i18n.cjs');
const aiCore = require('./ai-core.cjs');
const importerCore = require('./importer-core.cjs');
const { createImporterRuns } = require('./importer-run.cjs');
const acpProc = require('./acp-process.cjs');
const updateCore = require('./update-core.cjs');
const { registerUpdates, createTurns } = require('./update-main.cjs');

const DEV_URL = process.env.MC_SIM_DEV_URL || '';
const APP_URL = pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href;
const sameApp = (url) => decodeURI(url.split(/[#?]/)[0]).toLowerCase() === decodeURI(APP_URL).toLowerCase();
const SMOKE = process.env.MC_SIM_SMOKE === '1';
const FILTERS = [{ name: 'MC Command Simulator', extensions: ['mcsim', 'txt'] }, { name: 'All files', extensions: ['*'] }];

let win = null;
let lang = 'zh';
const T = (key, vars) => tr(lang, key, vars);
let state = { dirty: false, name: 'Untitled.mcsim' };
let forceClose = false;
let recent = [];
let launchFile = pickFileArg(process.argv, process.cwd());
let launchConsumed = false;
/** Set by `registerIpc`. */
let updates = null;

const recentFile = () => path.join(app.getPath('userData'), 'recent.json');

/** The temporary folders of this machine, as written and as the system resolves them (on macOS /var is /private/var). */
function tempDirs() {
  const dirs = [app.getPath('temp'), os.tmpdir()];
  for (const d of [...dirs]) {
    try {
      dirs.push(fs.realpathSync(d));
    } catch {
      /* the folder is gone; the plain path still counts */
    }
  }
  return dirs;
}

function loadRecent() {
  try {
    const list = JSON.parse(fs.readFileSync(recentFile(), 'utf8'));
    const dirs = tempDirs();
    return Array.isArray(list) ? list.filter((f) => typeof f === 'string' && !isTemporary(f, dirs)).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function remember(file) {
  if (isTemporary(file, tempDirs())) return;
  recent = addRecent(recent, file);
  try {
    atomicWrite(fs, recentFile(), JSON.stringify(recent));
  } catch {
    /* the recent list is a convenience; ignore write failures */
  }
  buildMenu();
}

/** The latest problems of this run (renderer console errors, crashed processes); only these end up in the diagnostics. */
const problems = [];
const noteProblem = (kind, text) => {
  problems.push({ time: new Date().toISOString(), kind, text: String(text) });
  if (problems.length > 40) problems.shift();
};
app.on('child-process-gone', (_e, d) => noteProblem('process-gone', `${d.type} ${d.reason} (exit code ${d.exitCode})`));

async function exportDiagnostics() {
  let gpuDevices = [];
  try {
    const info = await app.getGPUInfo('basic');
    gpuDevices = (info.gpuDevice || []).map((d) => ({ vendorId: d.vendorId, deviceId: d.deviceId, driverVersion: d.driverVersion, active: d.active }));
  } catch {
    /* the graphics information is optional */
  }
  const text = diagnosticsText({
    created: new Date().toISOString(), appVersion: app.getVersion(), packaged: app.isPackaged,
    electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, v8: process.versions.v8,
    platform: process.platform, arch: process.arch, osRelease: os.release(), locale: app.getLocale(),
    totalMem: os.totalmem(), freeMem: os.freemem(), rss: process.memoryUsage().rss,
    execPath: process.execPath, appPath: app.getAppPath(), portable: !!process.env.PORTABLE_EXECUTABLE_FILE, portableDir: process.env.PORTABLE_EXECUTABLE_DIR || '',
    tmpDir: os.tmpdir(), userData: app.getPath('userData'), runAsNode: process.env.ELECTRON_RUN_AS_NODE !== undefined,
    gpuStatus: app.getGPUFeatureStatus(), gpuDevices, problems,
  });
  const r = await dialog.showSaveDialog(win, { defaultPath: 'mcsim-diagnostics.txt', filters: [{ name: 'Text', extensions: ['txt'] }] });
  if (r.canceled || !r.filePath) return;
  try {
    atomicWrite(fs, r.filePath, text);
    dialog.showMessageBox(win, { type: 'info', title: T('diagnostics').replace(/\(&\w\)/g, '').replace(/&/g, ''), message: T('diagSaved', { file: r.filePath }) });
  } catch (e) {
    dialog.showErrorBox(T('diagFailed'), String(e && e.message ? e.message : e));
  }
}

const send = (channel, payload) => win && !win.isDestroyed() && win.webContents.send(channel, payload);

/** The offline docs the installer carries (dist-docs/, made by `npm run docs:html`): they open in the system browser, where the table of contents and search work. */
function openDoc(name) {
  const file = path.join(app.getAppPath(), 'dist-docs', name);
  if (!fs.existsSync(file)) {
    dialog.showMessageBox(win, { type: 'warning', title: T('docMissing'), message: T('docMissing'), detail: T('docMissingDetail', { file: path.join('dist-docs', name) }) });
    return;
  }
  shell.openPath(file).then((err) => err && dialog.showMessageBox(win, { type: 'warning', title: T('docMissing'), message: err }));
}

/** The example script opens as a new, unsaved tab, so editing it can never touch the installed copy. */
function openExample() {
  const file = path.join(app.getAppPath(), 'examples', 'demo.mcsim');
  try {
    send('menu:open-text', fs.readFileSync(file, 'utf8'));
  } catch {
    dialog.showMessageBox(win, { type: 'warning', title: T('docMissing'), message: T('docMissing'), detail: T('docMissingDetail', { file: path.join('examples', 'demo.mcsim') }) });
  }
}

function buildMenu() {
  const action = (name) => () => send('menu:action', name);
  const template = [
    {
      label: T('file'),
      submenu: [
        { label: T('newProject'), click: action('newProject') },
        { label: T('openProject'), click: action('openProject') },
        { type: 'separator' },
        { label: T('newTab'), accelerator: 'CmdOrCtrl+N', click: action('new') },
        { label: T('open'), accelerator: 'CmdOrCtrl+O', click: action('open') },
        {
          label: T('recent'),
          enabled: recent.length > 0,
          submenu: recent.map((file) => ({ label: file, click: () => send('menu:open-recent', file) })),
        },
        { type: 'separator' },
        { label: T('save'), accelerator: 'CmdOrCtrl+S', click: action('save') },
        { label: T('saveAs'), accelerator: 'CmdOrCtrl+Shift+S', click: action('saveAs') },
        { label: T('closeTab'), accelerator: 'CmdOrCtrl+W', click: action('closeTab') },
        { type: 'separator' },
        { role: 'quit', label: T('exit') },
      ],
    },
    { label: T('edit'), submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: T('run'),
      submenu: [
        { label: T('runOnce'), accelerator: 'F5', click: action('run') },
        { label: T('tick1'), accelerator: 'F6', click: action('tick') },
        { label: T('tick20'), accelerator: 'Shift+F6', click: action('tick20') },
        { label: T('reset'), accelerator: 'Shift+F5', click: action('reset') },
        { label: T('debug'), accelerator: 'F8', click: action('debug') },
        { label: T('debugStep'), accelerator: 'F10', click: action('debugStep') },
        { label: T('debugStop'), accelerator: 'Shift+F8', click: action('debugStop') },
        { label: T('breakpoint'), accelerator: 'F9', click: action('breakpoint') },
        { type: 'separator' },
        { label: T('buildProject'), accelerator: 'CmdOrCtrl+Shift+B', click: action('buildProject') },
      ],
    },
    {
      label: T('tabs'),
      submenu: [
        { label: T('nextTab'), accelerator: 'Ctrl+Tab', click: action('nextTab') },
        { label: T('prevTab'), accelerator: 'Ctrl+Shift+Tab', click: action('prevTab') },
      ],
    },
    {
      label: T('view'),
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { label: T('resetLayout'), click: action('resetLayout') },
        { label: T('language'), submenu: [
          { label: '中文', type: 'radio', checked: lang === 'zh', click: action('lang:zh') },
          { label: 'English', type: 'radio', checked: lang === 'en', click: action('lang:en') },
        ] },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: T('help'),
      submenu: [
        { label: T('welcome'), click: action('welcome') },
        { label: T('tutorial'), accelerator: 'F1', click: () => openDoc('tutorial.html') },
        { label: T('aiPromptDoc'), click: () => openDoc('ai-prompt.html') },
        { label: T('exampleScript'), click: openExample },
        { type: 'separator' },
        {
          label: T('about'),
          click: () =>
            dialog.showMessageBox(win, {
              type: 'info',
              title: T('about'),
              message: 'MC Command Simulator',
              detail: T('aboutDetail', { v: app.getVersion() }),
            }),
        },
        { label: T('diagnostics'), click: exportDiagnostics },
        ...(updates?.menuItems() ?? []),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function readText(file) {
  return { path: file, ...decodeText(fs.readFileSync(file, 'utf8')) };
}

/** Reports a failed open; a missing file that is in the recent list can be removed from it. */
function openFailed(file, e) {
  if (e && e.code === 'ENOENT' && recent.some((f) => f.toLowerCase() === file.toLowerCase())) {
    const r = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: [T('removeRecent'), T('cancel')],
      defaultId: 0,
      cancelId: 1,
      title: T('notFound'),
      message: `${T('notFound')}: ${file}`,
    });
    if (r === 0) {
      recent = recent.filter((f) => f.toLowerCase() !== file.toLowerCase());
      try {
        atomicWrite(fs, recentFile(), JSON.stringify(recent));
      } catch {
        /* the list is only a convenience */
      }
      buildMenu();
    }
    return;
  }
  dialog.showErrorBox(T('cannotOpen'), `${file}\n\n${e.message}`);
}

function registerIpc() {
  require('./project.cjs').register({ ipcMain, dialog, window: () => win, tr: T, remember, recent: () => recent });
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('app:open-example', () => openExample());
  ipcMain.handle('app:open-doc', (_e, name) => openDoc(name === 'ai-prompt' ? 'ai-prompt.html' : 'tutorial.html'));
  ipcMain.handle('recent:list', () => {
    const home = app.getPath('home');
    return recent.map((file) => {
      const dir = path.dirname(file);
      const parent = dir === home ? '~' : dir.startsWith(home + path.sep) ? '~' + dir.slice(home.length) : dir;
      return { path: file, parent, folder: !!fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() };
    });
  });
  ipcMain.handle('file:launch', () => {
    launchConsumed = true;
    const file = launchFile;
    launchFile = null;
    if (!file) return null;
    try {
      const r = readText(file);
      remember(file);
      return r;
    } catch (e) {
      openFailed(file, e);
      return null;
    }
  });
  ipcMain.handle('file:open-dialog', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: FILTERS });
    if (r.canceled || !r.filePaths[0]) return null;
    try {
      const out = readText(r.filePaths[0]);
      remember(out.path);
      return out;
    } catch (e) {
      dialog.showErrorBox(T('cannotOpen'), e.message);
      return null;
    }
  });
  ipcMain.handle('file:read', (_e, file) => {
    if (typeof file !== 'string') return null;
    try {
      if (recent.includes(file) && fs.statSync(file).isDirectory()) return { folder: true, path: file };
      const out = readText(file);
      remember(file);
      return out;
    } catch (e) {
      openFailed(file, e);
      return null;
    }
  });
  ipcMain.handle('file:save', (_e, file, content, eol) => {
    if (typeof file !== 'string' || typeof content !== 'string') return null;
    try {
      atomicWrite(fs, file, encodeText(content, eol));
      remember(file);
      return file;
    } catch (e) {
      dialog.showErrorBox(T('cannotSave'), `${file}\n\n${e.message}`);
      return null;
    }
  });
  const saveDialog = async (suggested, content, filters, rememberIt, eol) => {
    if (typeof content !== 'string') return null;
    const r = await dialog.showSaveDialog(win, { defaultPath: String(suggested || 'untitled.mcsim'), filters });
    if (r.canceled || !r.filePath) return null;
    try {
      atomicWrite(fs, r.filePath, encodeText(content, eol));
      if (rememberIt) remember(r.filePath);
      return r.filePath;
    } catch (e) {
      dialog.showErrorBox(T('cannotSave'), `${r.filePath}\n\n${e.message}`);
      return null;
    }
  };
  ipcMain.handle('file:save-as', (_e, suggested, content, eol) => saveDialog(suggested, content, FILTERS, true, eol));
  ipcMain.handle('file:export', (_e, suggested, content) =>
    saveDialog(suggested, content, [{ name: 'Text', extensions: ['txt'] }, { name: 'All files', extensions: ['*'] }], false, 'lf'),
  );
  ipcMain.handle('structure:import', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Structure', extensions: ['mcstructure', 'bdx'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    try {
      const { kind, content } = decodeStructureFile(fs.readFileSync(r.filePaths[0]));
      return { name: path.basename(r.filePaths[0]), kind, base64: content.toString('base64') };
    } catch (e) {
      dialog.showErrorBox(T('cannotOpen'), e.message);
      return null;
    }
  });
  ipcMain.handle('structure:export', async (_e, suggested, base64) => {
    if (typeof base64 !== 'string') return null;
    const r = await dialog.showSaveDialog(win, { defaultPath: String(suggested || 'structure.mcstructure'), filters: [{ name: 'Structure', extensions: ['mcstructure'] }] });
    if (r.canceled || !r.filePath) return null;
    try {
      atomicWrite(fs, r.filePath, Buffer.from(base64, 'base64'));
      return r.filePath;
    } catch (e) {
      dialog.showErrorBox(T('cannotSave'), `${r.filePath}\n\n${e.message}`);
      return null;
    }
  });
  // 导入面板的"保存并导入"：把当前场景写成临时 BDX（只有结构，不含任何账号信息），返回路径交给导入器
  ipcMain.handle('importer:stage-bdx', (_e, base64) => {
    if (typeof base64 !== 'string') throw new Error('缺少结构内容');
    const dir = path.join(app.getPath('temp'), 'mcsim-import');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'scene.bdx');
    atomicWrite(fs, file, bdxFile(Buffer.from(base64, 'base64')));
    return file;
  });
  ipcMain.handle('structure:export-bdx', async (_e, suggested, base64) => {
    if (typeof base64 !== 'string') return null;
    const r = await dialog.showSaveDialog(win, { defaultPath: String(suggested || 'structure.bdx'), filters: [{ name: 'BDX', extensions: ['bdx'] }] });
    if (r.canceled || !r.filePath) return null;
    try {
      atomicWrite(fs, r.filePath, bdxFile(Buffer.from(base64, 'base64')));
      return r.filePath;
    } catch (e) {
      dialog.showErrorBox(T('cannotSave'), `${r.filePath}\n\n${e.message}`);
      return null;
    }
  });
  ipcMain.handle('file:export-folder', async (_e, files) => {
    if (!Array.isArray(files) || !files.length) return null;
    const bad = files.find((f) => typeof f?.path !== 'string' || typeof f?.content !== 'string' || path.isAbsolute(f.path) || f.path.split(/[\\/]/).some((p) => !p || p === '.' || p === '..'));
    if (bad) {
      dialog.showErrorBox(T('cannotSave'), String(bad?.path));
      return null;
    }
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    try {
      for (const f of files) {
        const target = path.join(r.filePaths[0], ...f.path.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        atomicWrite(fs, target, f.content);
      }
      return r.filePaths[0];
    } catch (e) {
      dialog.showErrorBox(T('cannotSave'), `${r.filePaths[0]}\n\n${e.message}`);
      return null;
    }
  });
  ipcMain.handle('app:choose', (_e, message, buttons) => {
    if (typeof message !== 'string' || !Array.isArray(buttons) || !buttons.length || !buttons.every((b) => typeof b === 'string')) return -1;
    return dialog.showMessageBoxSync(win, { type: 'warning', message, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true });
  });
  const aiFile = () => path.join(app.getPath('userData'), 'ai-settings.json');
  const aiCrypto = { isAvailable: () => safeStorage.isEncryptionAvailable(), encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(b) };
  const aiView = () => {
    const { settings, hasStoredKey, env, envRev } = aiCore.loadSettings(fs, aiFile(), aiCrypto);
    return { ...settings, hasKey: hasStoredKey, canEncrypt: aiCrypto.isAvailable(), acpEnvNames: Object.keys(env).sort(), acpEnvRev: envRev };
  };
  const aiRuns = new Map();
  const aiSend = (payload) => {
    if (win && !win.isDestroyed()) win.webContents.send('ai:event', payload);
  };
  const validMessages = (m) =>
    Array.isArray(m) && m.length > 0 && m.length <= 200 && m.every((x) => x && ['system', 'user', 'assistant'].includes(x.role) && typeof x.content === 'string') && m.reduce((n, x) => n + x.content.length, 0) <= 2_000_000;
  const packFile = () => path.join(app.getPath('userData'), 'resource-pack.json');
  const packRoot = () => {
    try {
      const p = JSON.parse(fs.readFileSync(packFile(), 'utf8')).path;
      return typeof p === 'string' ? p : '';
    } catch {
      return '';
    }
  };
  const packView = () => {
    const root = packRoot();
    return root ? { path: root, ...validatePack(fs, root) } : { path: '', ok: false, error: 'No resource pack chosen' };
  };
  ipcMain.handle('pack:get', () => packView());
  ipcMain.handle('pack:choose', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: packRoot() || undefined });
    if (r.canceled || !r.filePaths[0]) return packView();
    const v = validatePack(fs, r.filePaths[0]);
    if (v.ok) atomicWrite(fs, packFile(), JSON.stringify({ path: r.filePaths[0] }));
    return { path: r.filePaths[0], ...v };
  });
  const packRead = (rel) => {
    const v = packView();
    if (!v.ok) return null;
    const full = packPath(v.path, rel);
    return full && fs.existsSync(full) ? full : null;
  };
  ipcMain.handle('pack:list', (_e, dir) => {
    const full = packRead(dir);
    try {
      return full ? fs.readdirSync(full, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name) : [];
    } catch {
      return [];
    }
  });
  ipcMain.handle('pack:read', (_e, rel, kind) => {
    const full = packRead(rel);
    try {
      return full ? fs.readFileSync(full).toString(kind === 'base64' ? 'base64' : 'utf8') : null;
    } catch {
      return null;
    }
  });
  ipcMain.handle('ai:get-settings', () => aiView());
  ipcMain.handle('ai:choose-working-folder', async (_e, current) => {
    const defaultPath = typeof current === 'string' && path.isAbsolute(current) ? current : undefined;
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('ai:set-settings', (_e, change) => {
    if (!change || typeof change !== 'object') return { error: 'Bad settings' };
    try {
      aiCore.saveSettings(fs, aiFile(), aiCrypto, atomicWrite, change);
      return { settings: aiView() };
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('ai:chat', (_e, id, messages, opts) => {
    if (typeof id !== 'string' || !validMessages(messages)) return { error: 'Bad request' };
    const { settings, apiKey } = aiCore.loadSettings(fs, aiFile(), aiCrypto);
    if (!settings.enabled) return { error: 'The AI assistant is switched off in the settings' };
    if (!apiKey || !settings.model.trim()) return { error: 'Enter the model name and the API key in the settings first' };
    const controller = new AbortController();
    aiRuns.set(id, controller);
    const test = !!opts?.test;
    aiCore
      .streamChat({ baseUrl: settings.baseUrl, apiKey, model: settings.model.trim(), messages, signal: controller.signal, maxTokens: test ? 8 : undefined, onDelta: (text) => aiSend({ id, type: 'delta', text }), onThought: (text) => aiSend({ id, type: 'thought', text }) })
      .then((text) => aiSend({ id, type: 'done', text }))
      .catch((e) => aiSend({ id, type: e.cancelled ? 'cancelled' : 'error', text: String(e.message || e) }))
      .finally(() => aiRuns.delete(id));
    return { started: true };
  });
  ipcMain.handle('ai:cancel', (_e, id) => {
    aiRuns.get(id)?.abort();
  });
  // ---- 导入器：凭据留在主进程，渲染层只拿状态和进度 ----
  const importerCtx = () => ({ appRoot: app.getAppPath(), userData: app.getPath('userData'), crypto: aiCrypto, env: process.env, execPath: process.execPath });
  const importerSend = (payload) => {
    if (win && !win.isDestroyed()) win.webContents.send('importer:event', payload);
  };
  const importerRuns = createImporterRuns(importerCore.run, importerSend);
  app.on('before-quit', () => importerRuns.cancel(importerRuns.state()?.id));
  ipcMain.handle('importer:status', () => ({ ...importerCore.status(importerCtx()), run: importerRuns.state() }));
  ipcMain.handle('importer:set-enabled', (_e, enabled) => importerCore.setEnabled(importerCtx(), enabled));
  ipcMain.handle('importer:accept-consent', () => importerCore.acceptConsent(importerCtx()));
  ipcMain.handle('importer:import-link-key', async () => {
    const ctx = importerCtx();
    importerCore.requireConsent(ctx);
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Key or Go source', extensions: ['pem', 'key', 'txt', 'b64', 'go'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths[0]) return { saved: false };
    return importerCore.saveLinkKey(ctx, fs.readFileSync(r.filePaths[0], 'utf8'));
  });
  ipcMain.handle('importer:clear-risk', () => importerCore.clearRisk(importerCtx()));
  ipcMain.handle('importer:save-credentials', (_e, payload) => {
    importerCore.requireConsent(importerCtx());
    return importerCore.saveCredentials(importerCtx(), payload);
  });
  /** What the child sends back that belongs to this install: kept encrypted here. Returns what the window may see (never a token, a key or a device). */
  const importerKeep = (ctx, event) => {
    if (event?.type === 'session' && event.uid && event.token) {
      importerCore.saveSession(ctx, {
        uid: event.uid,
        token: event.token,
        displayName: event.displayName,
        sdkuid: event.sdkuid,
        mpayToken: event.mpayToken,
      });
      return { ...event, token: '', mpayToken: '' };
    }
    if (event?.type === 'device' && event.device) importerCore.saveDevice(ctx, event.device);
    if (event?.type === 'key' && event.pem) importerCore.saveKeyPem(ctx, event.pem);
    return event?.type === 'device' || event?.type === 'key' ? null : event;
  };
  ipcMain.handle('importer:start', (_e, req) => {
    importerRuns.requireIdle();
    const ctx = importerCtx();
    importerCore.requireConsent(ctx);
    if (importerCore.riskRemainingMs(ctx) > 0) throw new Error(`账号不久前触发过风控，冷却中（还剩约 ${Math.ceil(importerCore.riskRemainingMs(ctx) / 60000)} 分钟）`);
    const stored = importerCore.loadCredentials(ctx) || {};
    // 有登录态就直接复用：这正是"已经保存了却还要再登录"的修法。
    const session = req?.kind === 'session' ? importerCore.loadSession(ctx) : null;
    if (req?.kind === 'session' && !session) throw new Error('登录态已过期，请重新登录一次');
    const kind = session ? 'session' : req?.kind === 'sms' ? 'sms' : 'password';
    const login =
      kind === 'session'
        ? { kind: 'session', uid: session.uid, token: session.token, displayName: session.displayName || '', ...(session.sdkuid ? { sdkuid: session.sdkuid } : {}), ...(session.mpayToken ? { mpayToken: session.mpayToken } : {}) }
        : kind === 'sms'
          ? { kind: 'sms', mobile: stored.mobile || '', code: String(req?.code || ''), ...(req?.upstream ? { upstream: String(req.upstream) } : {}) }
          : { kind: 'password', account: stored.account || '', password: stored.password || '' };
    if (kind === 'sms' && !login.mobile) throw new Error('还没有保存手机号');
    if (kind === 'sms' && !login.code && !login.upstream) throw new Error('这一轮需要验证码（或先登录一次，之后会复用登录态）');
    if (kind === 'password' && (!login.account || !login.password)) throw new Error('还没有保存账号密码');
    if ((!req?.terminal || req?.file) && (!req?.file || !Array.isArray(req?.at))) throw new Error('缺少结构文件或目标坐标');
    if (!req?.serverNumber && !req?.roomId) throw new Error('缺少租赁服号或联机大厅房间 ID');
    const config = importerCore.buildConfig({
      key: importerCore.loadKeyPem(ctx),
      device: importerCore.loadDevice(ctx),
      login,
      serverNumber: String(req.serverNumber ?? ''),
      roomId: req.roomId,
      roomPassword: req.roomPassword,
      serverId: req.serverId ? String(req.serverId) : undefined,
      serverPassword: req.serverPassword ? String(req.serverPassword) : '',
      file: req.file || undefined,
      at: req.at,
      signMode: req.signMode,
      terminal: Boolean(req.terminal),
      displayName: req.displayName,
    });
    importerRuns.start(ctx, config, (event) => {
      const shown = importerKeep(ctx, event);
      if (shown) importerSend(shown);
    });
    return { started: true };
  });
  ipcMain.handle('importer:terminal-send', (_e, id, line) => importerRuns.write(id, line));
  ipcMain.handle('importer:preview', (_e, req) => new Promise((resolve, reject) => {
    if (!req?.file || !Array.isArray(req?.at)) return reject(new Error('缺少结构文件或目标坐标'));
    let done = false;
    const lines = [];
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      fn(value);
    };
    const child = importerCore.run({
      ...importerCtx(),
      onEvent: (event) => {
        if (event?.type === 'plan') finish(resolve, event.summary);
        else if (event?.type === 'error') finish(reject, new Error(event.message));
        else if (event?.type === 'log') lines.push(event.message);
      },
      onExit: () => finish(reject, new Error(importerCore.previewFailure(lines))),
    });
    child.stdin.write(`${JSON.stringify({ previewOnly: true, import: { file: req.file, at: req.at, ...(req.signMode ? { signMode: req.signMode } : {}) } })}\n`);
    child.stdin.end();
  }));
  ipcMain.handle('importer:pick-file', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Structure or script', extensions: ['bdx', 'mcstructure', 'mcsim'] }, { name: 'All files', extensions: ['*'] }] });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  ipcMain.handle('importer:pick-yaml', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'YAML config', extensions: ['yaml', 'yml'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return importerCore.loadImporterYaml(r.filePaths[0]);
  });
  // 发验证码单独跑一个短命子进程：不启动整轮导入，失败也不污染会话
  ipcMain.handle('importer:send-sms', (_e, mobile) => {
    const ctx = importerCtx();
    importerCore.requireConsent(ctx);
    const stored = importerCore.loadCredentials(ctx) || {};
    const target = String(mobile || stored.mobile || '');
    if (!/^\d{6,15}$/.test(target)) throw new Error('手机号格式不对');
    return new Promise((resolve) => {
      const child = importerCore.runCommand({
        ...ctx,
        command: 'sms',
        onEvent: (event) => {
          if (event?.device) importerCore.saveDevice(ctx, event.device);
          const { device: _kept, ...visible } = event || {};
          resolve(visible);
        },
        onExit: (code) => resolve({ type: 'sms', ok: false, message: `子进程退出 ${code}` }),
      });
      child.stdin.write(JSON.stringify({ mobile: target, device: importerCore.loadDevice(ctx) }));
      child.stdin.end();
    });
  });
  ipcMain.handle('importer:forget-session', () => importerCore.clearSession(importerCtx()));
  ipcMain.handle('importer:login', (_e, req) => {
    importerRuns.requireIdle();
    const ctx = importerCtx();
    importerCore.requireConsent(ctx);
    if (importerCore.riskRemainingMs(ctx) > 0) throw new Error(`账号不久前触发过风控，冷却中（还剩约 ${Math.ceil(importerCore.riskRemainingMs(ctx) / 60000)} 分钟）`);
    const stored = importerCore.loadCredentials(ctx) || {};
    const kind = req?.kind === 'sms' ? 'sms' : 'password';
    const login =
      kind === 'sms'
        ? { kind: 'sms', mobile: stored.mobile || '', code: String(req?.code || ''), ...(req?.upstream ? { upstream: String(req.upstream) } : {}) }
        : { kind: 'password', account: stored.account || '', password: stored.password || '' };
    if (kind === 'sms' && !login.mobile) throw new Error('还没有保存手机号');
    if (kind === 'sms' && !login.code && !login.upstream) throw new Error('请填验证码（要求上行短信时，先发短信再点“我已发送”）');
    if (kind === 'password' && (!login.account || !login.password)) throw new Error('还没有保存账号密码');
    const config = { login, loginOnly: true, device: importerCore.loadDevice(ctx), key: importerCore.loadKeyPem(ctx) || undefined };
    return new Promise((resolve, reject) => {
      importerRuns.start(ctx, config, (event) => {
        const shown = importerKeep(ctx, event);
        if (shown) importerSend(shown);
        if (event?.type === 'error') reject(new Error(event.message));
      }, (code) => resolve({ ok: code === 0 }));
    });
  });
  ipcMain.handle('importer:cancel', (_e, id) => importerRuns.cancel(id));
  ipcMain.handle('chat:save-as', (_e, suggested, content) => saveDialog(suggested, content, [{ name: 'AI conversation', extensions: ['mcchat'] }, { name: 'All files', extensions: ['*'] }], false, 'lf'));
  ipcMain.handle('chat:open', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'AI conversation', extensions: ['mcchat'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    try {
      return { path: r.filePaths[0], content: fs.readFileSync(r.filePaths[0], 'utf8') };
    } catch (e) {
      dialog.showErrorBox(T('cannotOpen'), e.message);
      return null;
    }
  });  const acpAgents = new Map();
  const acpTurns = createTurns();
  const acpSend = (channel, payload) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };
  const stopAcp = (id) => {
    const a = acpAgents.get(id);
    acpAgents.delete(id);
    acpTurns.ended(id);
    a?.agent.kill();
  };
  const aliveAgents = () => [...acpAgents.values()].filter((a) => !a.exited).length;
  app.on('before-quit', () => [...acpAgents.keys()].forEach(stopAcp));
  ipcMain.handle('acp:start', (_e, id, cfg) => {
    if (typeof id !== 'string' || !id || id.length > 64 || !cfg || typeof cfg.command !== 'string' || !cfg.command.trim() || cfg.command.length > 500) return { error: 'Enter the agent command in the settings first' };
    const args = Array.isArray(cfg.args) && cfg.args.length <= 50 && cfg.args.every((a) => typeof a === 'string' && a.length <= 2000) ? cfg.args : null;
    if (!args) return { error: 'Bad agent arguments' };
    stopAcp(id);
    if (aliveAgents() >= 8) return { error: 'Too many agents are running; close a tab first' };
    let cwd = typeof cfg.cwd === 'string' ? cfg.cwd.trim() : '';
    try {
      if (cwd) {
        if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) return { error: `The working folder does not exist: ${cwd}` };
      } else {
        cwd = path.join(app.getPath('userData'), 'acp-scratch', id.replace(/[^\w-]/g, '_'));
        fs.mkdirSync(cwd, { recursive: true });
      }
      const agent = acpProc.startAgent(
        { command: cfg.command.trim(), args, cwd, env: aiCore.loadSettings(fs, aiFile(), aiCrypto).env },
        {
          onMessage: (msg) => {
            if (acpAgents.get(id)?.agent === agent) acpTurns.received(id, msg);
            acpSend('acp:message', { id, msg });
          },
          onLog: (text) => acpSend('acp:log', { id, text: String(text).slice(0, 4000) }),
          onExit: (e) => {
            const entry = acpAgents.get(id);
            if (entry?.agent === agent) {
              entry.exited = true;
              acpTurns.ended(id);
            }
            acpSend('acp:exit', { id, ...e });
          },
        },
      );
      acpAgents.set(id, { agent, cwd, exited: false });
      return { cwd };
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('acp:send', (_e, id, msg) => {
    const a = acpAgents.get(id);
    if (!a || !msg || typeof msg !== 'object') return { error: 'The agent is not running' };
    try {
      a.agent.send(msg);
      acpTurns.sent(id, msg);
      return {};
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('acp:stop', (_e, id) => stopAcp(id));  ipcMain.handle('app:confirm-discard', (_e, name) => {
    const r = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: [T('discard'), T('cancel')],
      defaultId: 1,
      cancelId: 1,
      message: T('unsaved', { name: name || T('thisDoc') }),
    });
    return r === 0;
  });
  ipcMain.handle('app:set-state', (_e, s) => {
    if (s && typeof s.name === 'string') state = { dirty: !!s.dirty, name: s.name, title: typeof s.title === 'string' ? s.title : s.name, chat: !!s.chat };
    if (win && !win.isDestroyed()) win.setTitle(windowTitle(state.title, state.dirty && !state.chat));
  });
  ipcMain.handle('app:set-language', (_e, l) => {
    if (l === 'en' || l === 'zh') {
      lang = l;
      buildMenu();
    }
  });
  ipcMain.handle('app:force-close', () => {
    if (updates.saved(true)) return; // the update closes the program itself, once the installer runs
    forceClose = true;
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.handle('app:cancel-close', () => void updates.saved(false));
  updates = registerUpdates({
    ipcMain, dialog, shell, window: () => win, send, t: T,
    unsaved: () => (state.dirty ? state.name : null),
    updater: {
      fetch: (url, options) => net.fetch(url, options), fs, spawn,
      dir: path.join(app.getPath('userData'), 'updates'), settingsFile: path.join(app.getPath('userData'), 'update-settings.json'),
      writeSettings: (file, text) => atomicWrite(fs, file, text),
      current: app.getVersion(), keys: updateCore.PUBLIC_KEYS, sources: updateCore.SOURCES,
      kind: SMOKE ? 'none' : updateCore.installKind({ platform: process.platform, packaged: app.isPackaged, env: process.env, execPath: process.execPath, exists: fs.existsSync }),
      busy: () => (importerRuns.state() ? 'importer' : acpTurns.any() || aiRuns.size ? 'agent' : null),
      quit: () => {
        forceClose = true;
        app.quit();
      },
      log: (text) => noteProblem('update', text),
    },
  });
  updates.begin();
}

const windowFile = () => path.join(app.getPath('userData'), 'window.json');

function savedWindow() {
  try {
    return windowOptions(JSON.parse(fs.readFileSync(windowFile(), 'utf8')), screen.getAllDisplays().map((d) => d.workArea));
  } catch {
    return windowOptions(null, []);
  }
}

function createWindow() {
  const { maximized, ...bounds } = savedWindow();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#1e1e1e',
    icon: path.join(__dirname, 'icon.png'),
    title: windowTitle(state.name, false),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (maximized && !SMOKE) win.maximize();
  win.once('ready-to-show', () => (SMOKE ? win.showInactive() : win.show()));
  win.on('close', () => {
    if (SMOKE || !win || win.isDestroyed()) return;
    try {
      atomicWrite(fs, windowFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
    } catch {
      /* remembering the window is optional */
    }
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!(DEV_URL && url.startsWith(DEV_URL)) && !sameApp(url)) e.preventDefault();
  });
  win.on('close', (e) => {
    if (forceClose || !state.dirty) return;
    e.preventDefault();
    const r = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: [T('saveBtn'), T('dontSave'), T('cancel')],
      defaultId: 0,
      cancelId: 2,
      message: T('saveChanges', { name: state.name }),
    });
    if (r === 0) send('app:save-and-close');
    else if (r === 1) {
      forceClose = true;
      win.close();
    }
  });
  win.on('closed', () => {
    win = null;
  });
  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error') noteProblem(event.level, event.message);
  });
  win.webContents.on('render-process-gone', (_e, d) => noteProblem('render-process-gone', d.reason + ' (exit code ' + d.exitCode + ')'));
  if (SMOKE) runSmoke();
}

function runSmoke() {
  const problems = [];
  win.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error') problems.push(event.message);
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    console.log('SMOKE_FAIL render-process-gone ' + d.reason);
    app.exit(1);
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.log(`SMOKE_FAIL did-fail-load ${code} ${desc}`);
    app.exit(1);
  });
  win.webContents.on('did-finish-load', async () => {
    try {
      await new Promise((r) => setTimeout(r, 800));
      const result = await win.webContents.executeJavaScript(`(async () => ({
        app: !!document.querySelector('.app'),
        api: typeof window.desktop,
        version: window.desktop ? await window.desktop.version() : null,
        node: typeof window.require + '/' + typeof window.process,
      }))()`);
      const ui = await win.webContents.executeJavaScript(`(async () => {
        try {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const welcomeTab = () => document.querySelector('.tab[data-kind="welcome"]');
        const scripts = () => document.querySelectorAll('.tab[data-kind="script"]');
        const startPage = !!document.querySelector('.startpage') && !document.querySelector('.docview') &&
          welcomeTab()?.ariaSelected === 'true' && document.querySelectorAll('.tab').length === 1;
        document.querySelector('.startinner footer input').click();
        await wait(80);
        const prefOff = localStorage.getItem('mcsim:showWelcome') === 'false';
        document.querySelector('.startinner footer input').click();
        welcomeTab().querySelector('.tabclose').click();
        await wait(100);
        const empty = !!document.querySelector('.emptyworkspace') && !document.querySelector('.tab');
        document.querySelector('.emptyworkspace .startlink:last-child').click();
        await wait(100);
        document.querySelector('.startpage .startlist button').click();
        await wait(300);
        const firstEditor = document.querySelector('.cm-editor').cmView;
        const focused = document.activeElement === firstEditor.contentDOM;
        welcomeTab().click();
        await wait(100);
        const alongside = !!document.querySelector('.startpage') && !document.querySelector('.docview[style*="flex"]') && scripts().length === 1;
        scripts()[0].click();
        await wait(100);
        const welcomeFlow = prefOff && empty && focused && alongside && !document.querySelector('.startpage') &&
          document.querySelector('.cm-editor').cmView === firstEditor && document.querySelectorAll('.tab[data-kind="welcome"]').length === 1;
        const grid = () => getComputedStyle(document.querySelector('.docview[style*="flex"] .sidepanel')).width;
        const before = grid();
        const sp = document.querySelector('.docview[style*="flex"] .splitter.col');
        sp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        await wait(100);
        const gridChanged = grid() !== before;
        document.querySelector('.tabnew').click();
        await wait(200);
        const tabs = scripts().length;
        document.querySelector('.docview[style*="flex"] .activitybar [data-cat="tools"]').click();
        await wait(200);
        const fmbe = [...document.querySelectorAll('.docview[style*="flex"] .sidetabs button')].find((b) => b.textContent === 'FMBE');
        fmbe && fmbe.click();
        await wait(200);
        const drawer = /Prerequisite|前置/.test(document.querySelector('.docview[style*="flex"] .sidebody')?.innerText ?? '');
        document.querySelector('.docview[style*="flex"] .bottomtabs [data-tab="tests"]').click();
        await wait(200);
        const testsPanel = /Run all tests|运行全部测试/.test(document.querySelector('.docview[style*="flex"] .bottombody')?.innerText ?? '');
        const rect = (el) => el.getBoundingClientRect();
        const view = () => document.querySelector('.docview[style*="flex"]');
        const layoutOk = () => {
          const bench = rect(view().querySelector('.workbench'));
          const parts = ['.activitybar', '.sidepanel', '.centercol', '.inspectorpane'].map((q) => view().querySelector(q)).filter(Boolean).map(rect);
          const inside = parts.every((p) => p.left >= bench.left - 1 && p.right <= bench.right + 1);
          const ordered = parts.every((p, i) => i === 0 || p.left >= parts[i - 1].right - 1);
          return inside && ordered;
        };
        const layoutBefore = layoutOk();
        const cm = view().querySelector('.cm-editor').cmView;
        const setDoc = (t, pos) => cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: t }, selection: { anchor: pos === undefined ? t.length : pos } });
        const key = (k, mods) => cm.contentDOM.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, mods || {})));
        setDoc(Array.from({ length: 200 }, (_, i) => 'line ' + i).join('\\n'), 0);
        await wait(200);
        const longDoc = cm.state.doc.lines === 200 && view().querySelectorAll('.cm-line').length > 0;
        setDoc(['/nosuchcommand x'].concat(Array.from({ length: 4000 }, (_, i) => '# padding line number ' + i + ' of a long script')).join('\\n'), 0);
        await wait(1500);
        const bigLint = !!view().querySelector('.cm-errline');
        view().querySelector('.activitybar [data-cat="ai"]')?.click();
        await wait(400);
        const aiPane = !!view().querySelector('.activitybar [data-cat="ai"][aria-pressed="true"]') && !!view().querySelector('.aipane')?.offsetWidth;
        const aiSettings = await window.desktop.aiGetSettings();
        const aiIpc = typeof aiSettings.baseUrl === 'string' && aiSettings.hasKey !== undefined && typeof aiSettings.canEncrypt === 'boolean';
        setDoc(['/say a \\\\', '    b', '/say c'].join('\\n'));
        await wait(150);
        const nums = [...view().querySelectorAll('.cm-lineNumbers .cm-gutterElement')].map((e) => e.textContent).slice(-3);
        setDoc('/gamemode ');
        cm.focus();
        await wait(300);
        const hintShown = !!document.querySelector('.cm-hintbar .cm-hint-active') && !document.querySelector('.cm-tooltip .cm-hint-active');
        setDoc('/gam');
        cm.focus();
        key(' ', { ctrlKey: true });
        await wait(500);
        const popupLabels = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.textContent);
        key('Tab');
        await wait(300);
        const accepted = /^\\/(gamerule|gamemode) /.test(cm.state.doc.toString());
        setDoc(['/say a', '/say b'].join('\\n'), 0);
        cm.dispatch({ selection: { anchor: 0, head: cm.state.doc.length } });
        const mod = navigator.platform.startsWith('Mac') ? { metaKey: true } : { ctrlKey: true };
        key('/', mod);
        const commented = cm.state.doc.toString() === ['# /say a', '# /say b'].join('\\n');
        key('f', mod);
        await wait(200);
        const searchOpen = !!view().querySelector('.cm-search');
        key('Escape');
        setDoc(['/say m', 'chain a:', '    /say a', 'chain b:', '    /say b'].join('\\n'));
        await wait(300);
        const pickBtn = () => view().querySelector('.chainpicker > button');
        pickBtn().click();
        await wait(150);
        const chainItems = view().querySelectorAll('.chainitem').length;
        const chainBtns = [...view().querySelectorAll('.chainbtns button')];
        chainBtns[1].click();
        await wait(100);
        const afterInvert = pickBtn().textContent;
        chainBtns[0].click();
        await wait(100);
        const afterAll = pickBtn().textContent;
        const chainPicker = chainItems === 3 && afterInvert.includes('0/3') && afterAll.includes('3/3');
        setDoc(['say 1', 'say 2', 'say 3'].join('\\n'));
        await wait(300);
        const slashQuiet = !view().querySelector('.slashbar');
        setDoc(['chain a at (0, 0, 0):', '    say 1', '    say 2', '    say 3', '    say 4'].join('\\n'));
        await wait(300);
        const slashBar = !!view().querySelector('.slashbar');
        view().querySelector('.slashbar button')?.click();
        await wait(300);
        const slashFixed = cm.state.doc.toString() === ['chain a at (0, 0, 0):', '    /say 1', '    /say 2', '    /say 3', '    /say 4'].join('\\n') && !view().querySelector('.slashbar');
        setDoc('/tellraw @a {"rawtext":[{');
        cm.focus();
        cm.dispatch({ selection: { anchor: cm.state.doc.length } });
        key(' ', { ctrlKey: true });
        await wait(500);
        const rawLabels = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.textContent);
        key('Tab');
        await wait(300);
        const rawDoc = cm.state.doc.toString();
        const rawCaret = cm.state.selection.main.head === rawDoc.length - 1 && rawDoc.endsWith('"text":""');
        const rawtext = rawLabels.some((t) => t.startsWith('text')) && rawLabels.some((t) => t.startsWith('selector')) && rawCaret;
        setDoc('/setblock 0 0 0 wooden_door [');
        cm.focus();
        cm.dispatch({ selection: { anchor: cm.state.doc.length } });
        key(' ', { ctrlKey: true });
        await wait(500);
        const stateLabels = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.textContent);
        key('Tab');
        await wait(300);
        const stateDoc = cm.state.doc.toString();
        const states = stateLabels.some((t) => t.startsWith('open_bit')) && stateLabels.some((t) => t.startsWith('door_hinge_bit')) && stateDoc.endsWith('["door_hinge_bit"=');
        setDoc('/give @s stick 1 0 {');
        cm.focus();
        cm.dispatch({ selection: { anchor: cm.state.doc.length } });
        key(' ', { ctrlKey: true });
        await wait(500);
        const compLabels = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.textContent);
        key('Tab');
        await wait(300);
        const compDoc = cm.state.doc.toString();
        const components = compLabels.some((t) => t.startsWith('minecraft:can_place_on')) && compLabels.some((t) => t.startsWith('minecraft:keep_on_death')) && compDoc.endsWith('"minecraft:can_place_on":{"blocks":[""]}') && cm.state.selection.main.head === compDoc.length - 3;
        setDoc('block(type=command_block, pos=(0, 0, 0), nbt={');
        cm.focus();
        cm.dispatch({ selection: { anchor: cm.state.doc.length } });
        key(' ', { ctrlKey: true });
        await wait(500);
        const nbtLabels = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.textContent);
        key('Tab');
        await wait(300);
        const nbtDoc = cm.state.doc.toString();
        const nbt = nbtLabels.some((t) => t.startsWith('Command')) && nbtLabels.some((t) => t.startsWith('TickDelay')) && /nbt=\{[A-Za-z]+:/.test(nbtDoc);
        const press = (k) => view().querySelector('.panetoggle').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        const editorShown = () => getComputedStyle(view().querySelector('.editorarea')).display !== 'none';
        cm.dispatch({ selection: { anchor: 3 } });
        press('End');
        await wait(600);
        const sceneOnly = !!view().querySelector('.sceneslot') && !editorShown();
        press('ArrowLeft');
        await wait(600);
        const debugBoth = !!view().querySelector('.sceneslot') && editorShown();
        press('Home');
        await wait(600);
        const writeOnly = !view().querySelector('.sceneslot') && editorShown();
        const presets = sceneOnly && debugBoth && writeOnly && cm.state.selection.main.head === 3 && view().querySelector('.cm-editor').cmView === cm;
        setDoc('say hi\\n\\ntest bad:\\n    expect chat contains "never"\\n');
        await wait(300);
        view().querySelector('.bottomtabs [data-tab="tests"]').click();
        await wait(200);
        [...view().querySelectorAll('.bottombody button')].find((b) => /Run all tests|运行全部测试/.test(b.textContent))?.click();
        await wait(300);
        view().querySelector('.bottomtabs [data-tab="console"]').click();
        await wait(200);
        const failBadge = !!view().querySelector('.bottomtabs [data-tab="tests"] .badge');
        view().querySelector('.bottomtabs [data-tab="tests"]').click();
        await wait(200);
        const testsKept = !!view().querySelector('.bottombody .test-row.bad') && failBadge;
        press('End');
        await wait(600);
        view().querySelector('.activitybar [data-cat="script"]').click();
        await wait(200);
        view().querySelector('.outlineitem')?.click();
        await wait(700);
        const jumpBack = editorShown() && cm.state.selection.main.from > 0;
        press('Home');
        await wait(600);
        const planFile = ${JSON.stringify(path.join(__dirname, '..', 'tests', 'fixtures', 'test_structure.mcstructure'))};
        let previewOk = false;
        try {
          const pv = await window.desktop.importerPreview({ file: planFile, at: [0, 64, 0] });
          previewOk = pv.blocks === 12 && pv.from[1] === 64 && pv.commands > 0 && Array.isArray(pv.degraded);
        } catch (e) { previewOk = String(e); }
        view().querySelector('.activitybar [data-cat="settings"]').click();
        await wait(250);
        const setLang = async (l) => {
          view().querySelector('.sidepanel [data-lang="' + l + '"]').click();
          await wait(300);
        };
        await setLang('zh');
        const zhText = view().querySelector('.toolbar')?.innerText ?? '';
        const zh = zhText.includes('运行一次') && zhText.includes('重置') && !zhText.includes('Run once');
        await setLang('en');
        const en = (view().querySelector('.toolbar')?.innerText ?? '').includes('Run once');
        return { gridChanged, tabs, drawer, layoutBefore, layoutAfter: layoutOk(), editor: !!document.querySelector('.cm-editor'), zh, en, startPage, welcomeFlow, presets, testsKept, jumpBack, previewOk, popupLabels, accepted, longDoc, bigLint, aiPane, aiIpc, nums, commented, searchOpen, hintShown, testsPanel, chainPicker, slashQuiet, slashBar, slashFixed, rawtext, rawLabels, rawDoc, states, stateLabels, stateDoc, components, compLabels, compDoc, nbt, nbtLabels, nbtDoc };
        } catch (e) {
          return { error: String((e && e.stack) || e) };
        }
      })()`);
      ui.brackets = await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.cm-editor').cmView; const c = v.state.languageDataAt('closeBrackets', 0)[0]; return !!c && c.brackets.join('') === '([{"'; })()`);
      console.log('SMOKE_RESULT ' + JSON.stringify({ ...result, ui, consoleProblems: problems }));
      const ok =
        result.app && ui.editor && result.api === 'object' && !problems.length && !ui.error && ui.gridChanged && ui.tabs === 2 &&
        ui.zh && ui.en && ui.accepted && ui.popupLabels.some((t) => t.startsWith('gamemode')) && ui.drawer && ui.startPage && ui.welcomeFlow && ui.presets && ui.testsKept && ui.jumpBack && ui.previewOk === true && ui.layoutBefore && ui.layoutAfter &&
        ui.longDoc && ui.bigLint && ui.aiPane && ui.aiIpc && ui.nums.join('|') === '1||2' && ui.commented && ui.searchOpen && ui.hintShown && ui.testsPanel && ui.chainPicker && ui.slashQuiet && ui.slashBar && ui.slashFixed && ui.brackets && ui.rawtext && ui.states && ui.components && ui.nbt;
      app.exit(ok ? 0 : 1);
    } catch (e) {
      console.log('SMOKE_FAIL ' + e.message);
      app.exit(1);
    }
  });
  setTimeout(() => {
    console.log('SMOKE_FAIL timeout');
    app.exit(2);
  }, 45000);
}

if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // macOS sends Finder opens as events, sometimes before the renderer asks for its launch file.
  app.on('open-file', (event, file) => {
    if (!/\.(mcsim|txt)$/i.test(file)) return;
    event.preventDefault();
    if (!launchConsumed) launchFile = file;
    else send('file:open-external', file);
  });
  app.on('second-instance', (_e, argv, cwd) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      const file = pickFileArg(argv, cwd);
      if (file) send('file:open-external', file);
    }
  });
  app.whenReady().then(() => {
    recent = loadRecent();
    registerIpc();
    buildMenu();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
