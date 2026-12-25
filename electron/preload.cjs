const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (cb) => {
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('desktop', {
  version: () => ipcRenderer.invoke('app:version'),
  openDoc: (name) => ipcRenderer.invoke('app:open-doc', name),
  chooseOutput: (root) => ipcRenderer.invoke('project:choose-output', root),
  openProject: (kind, known) => ipcRenderer.invoke('project:open', kind, known),
  projectFiles: (root, entry, action, revision) => ipcRenderer.invoke('project:files', root, entry, action, revision),
  projectCommand: (root, action, name) => ipcRenderer.invoke('project:command', root, action, name),
  buildProject: (root, expected, id) => ipcRenderer.invoke('project:build', root, expected, id),
  cancelBuild: (root, id) => ipcRenderer.invoke('project:cancel', root, id),
  onBuildProgress: listen('project:progress'),
  watchProject: listen('project:changed'),
  dependency: (owner, relative) => ipcRenderer.invoke('project:dependency', owner, relative),
  recentFiles: () => ipcRenderer.invoke('recent:list'),
  openExample: () => ipcRenderer.invoke('app:open-example'),
  launchFile: () => ipcRenderer.invoke('file:launch'),
  openDialog: () => ipcRenderer.invoke('file:open-dialog'),
  readFile: (path) => ipcRenderer.invoke('file:read', path),
  saveFile: (path, content, eol) => ipcRenderer.invoke('file:save', path, content, eol),
  saveAsDialog: (suggestedName, content, eol) => ipcRenderer.invoke('file:save-as', suggestedName, content, eol),
  exportText: (suggestedName, content) => ipcRenderer.invoke('file:export', suggestedName, content),
  importStructure: () => ipcRenderer.invoke('structure:import'),
  exportStructure: (suggestedName, base64) => ipcRenderer.invoke('structure:export', suggestedName, base64),
  exportBdx: (suggestedName, base64) => ipcRenderer.invoke('structure:export-bdx', suggestedName, base64),
  packGet: () => ipcRenderer.invoke('pack:get'),
  packChoose: () => ipcRenderer.invoke('pack:choose'),
  packList: (dir) => ipcRenderer.invoke('pack:list', dir),
  packRead: (rel, kind) => ipcRenderer.invoke('pack:read', rel, kind),
  aiChooseWorkingFolder: (current) => ipcRenderer.invoke('ai:choose-working-folder', current),
  aiGetSettings: () => ipcRenderer.invoke('ai:get-settings'),
  aiSetSettings: (change) => ipcRenderer.invoke('ai:set-settings', change),
  aiChat: (id, messages, opts) => ipcRenderer.invoke('ai:chat', id, messages, opts),
  aiCancel: (id) => ipcRenderer.invoke('ai:cancel', id),
  onAiEvent: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('ai:event', listener);
    return () => ipcRenderer.removeListener('ai:event', listener);
  },
  chatSaveAs: (suggestedName, content) => ipcRenderer.invoke('chat:save-as', suggestedName, content),
  chatOpen: () => ipcRenderer.invoke('chat:open'),
  acpStart: (id, cfg) => ipcRenderer.invoke('acp:start', id, cfg),
  acpSend: (id, msg) => ipcRenderer.invoke('acp:send', id, msg),
  acpStop: (id) => ipcRenderer.invoke('acp:stop', id),
  onAcp: (cb) => {
    const subs = ['message', 'log', 'exit'].map((k) => {
      const listener = (_e, payload) => cb(k, payload);
      ipcRenderer.on('acp:' + k, listener);
      return () => ipcRenderer.removeListener('acp:' + k, listener);
    });
    return () => subs.forEach((off) => off());
  },
  // 导入器：渲染层只能看到状态和进度，凭据与密钥都留在主进程
  importerStatus: () => ipcRenderer.invoke('importer:status'),
  importerSetEnabled: (enabled) => ipcRenderer.invoke('importer:set-enabled', enabled),
  importerAcceptConsent: () => ipcRenderer.invoke('importer:accept-consent'),
  importerImportLinkKey: () => ipcRenderer.invoke('importer:import-link-key'),
  importerClearRisk: () => ipcRenderer.invoke('importer:clear-risk'),
  importerSaveCredentials: (payload) => ipcRenderer.invoke('importer:save-credentials', payload),
  importerClearCredentials: () => ipcRenderer.invoke('importer:clear-credentials'),
  importerStart: (req) => ipcRenderer.invoke('importer:start', req),
  importerTerminalSend: (id, line) => ipcRenderer.invoke('importer:terminal-send', id, line),
  importerCancel: (id) => ipcRenderer.invoke('importer:cancel', id),
  importerForgetSession: () => ipcRenderer.invoke('importer:forget-session'),
  importerLogin: (req) => ipcRenderer.invoke('importer:login', req),
  importerPreview: (req) => ipcRenderer.invoke('importer:preview', req),
  previewStructure: (file,digest) => ipcRenderer.invoke('structure:preview',file,digest),
  importerPickFile: () => ipcRenderer.invoke('importer:pick-file'),
  importerPickYaml: () => ipcRenderer.invoke('importer:pick-yaml'),
  importerStageBdx: (base64) => ipcRenderer.invoke('importer:stage-bdx', base64),
  importerSendSms: (mobile) => ipcRenderer.invoke('importer:send-sms', mobile),
  onImporterEvent: listen('importer:event'),
  exportFolder: (files) => ipcRenderer.invoke('file:export-folder', files),
  choose: (message, buttons) => ipcRenderer.invoke('app:choose', message, buttons),
  confirmDiscard: (name) => ipcRenderer.invoke('app:confirm-discard', name),
  setState: (state) => ipcRenderer.invoke('app:set-state', state),
  forceClose: () => ipcRenderer.invoke('app:force-close'),
  cancelClose: () => ipcRenderer.invoke('app:cancel-close'),
  updateGet: () => ipcRenderer.invoke('update:get'),
  updateDo: (action) => ipcRenderer.invoke('update:do', action),
  onUpdate: listen('update:state'),
  setLanguage: (lang) => ipcRenderer.invoke('app:set-language', lang),
  onMenu: listen('menu:action'),
  onOpenRecent: listen('menu:open-recent'),
  onOpenText: listen('menu:open-text'),
  onSaveAndClose: listen('app:save-and-close'),
  onOpenExternal: listen('file:open-external'),
});
