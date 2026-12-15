import * as path from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, TransportKind } from 'vscode-languageclient/node';
import type { TestResult } from '../../src/engine/testrun.ts';
import { commandAt, continueLine, normalizePick, toggleComment, type ExportResult } from './service.ts';
import type { SessionAction, SessionReport } from './session.ts';
import type { ViewNode } from './views.ts';

let client: LanguageClient | undefined;

/** The files the log is about, by name: a log line says only `line 9`, the header line above it (`> test01.mcsim`) says which file. */
const logFiles = new Map<string, vscode.Uri>();
let lastLogged = '';
function logName(doc: vscode.TextDocument): string {
  const name = path.basename(doc.fileName);
  logFiles.set(name, doc.uri);
  return name;
}

interface TestItemInfo {
  name: string;
  line: number;
}

/** Which chains Run, Step, Advance and Debug start. Saved per document in the workspace state; nothing saved means all chains. */
class Chains {
  private state: vscode.Memento;
  private changes = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changes.event;

  constructor(state: vscode.Memento) {
    this.state = state;
  }

  private saved(): Record<string, string[]> {
    return this.state.get<Record<string, string[]>>('mcsim.chains', {});
  }

  private async names(editor: vscode.TextEditor): Promise<string[]> {
    return (await client!.sendRequest('mcsim/chains', { text: editor.document.getText() })) as string[];
  }

  private async store(uri: vscode.Uri, chains: string[] | undefined): Promise<void> {
    const all = { ...this.saved() };
    if (chains?.length) all[uri.toString()] = chains;
    else delete all[uri.toString()];
    await this.state.update('mcsim.chains', all);
    this.changes.fire();
  }

  label(uri: vscode.Uri | undefined): string {
    const chains = uri ? this.saved()[uri.toString()] : undefined;
    if (!chains?.length) return 'All chains';
    const text = chains.join(', ');
    return text.length > 30 ? `${chains.length} chains` : text;
  }

  /** What to start now. Chains that no longer exist are dropped (and said so), so Run never asks and never fails on an old choice. */
  async effective(editor: vscode.TextEditor): Promise<{ all?: boolean; chains?: string[] }> {
    const uri = editor.document.uri;
    const saved = this.saved()[uri.toString()];
    if (!saved?.length) return { all: true };
    const pick = normalizePick(saved, await this.names(editor));
    if (pick.dropped.length) {
      void vscode.window.showWarningMessage(`Chain(s) ${pick.dropped.join(', ')} no longer exist${pick.all ? '; starting all chains' : ''}.`);
      await this.store(uri, pick.all ? undefined : pick.chains);
    }
    return pick.all ? { all: true } : { chains: pick.chains };
  }

  /** The chains of the script and which of them start now, for the side bar (no questions, no warnings). */
  async view(editor: vscode.TextEditor): Promise<{ names: string[]; selected: string[] }> {
    const names = await this.names(editor);
    const pick = normalizePick(this.saved()[editor.document.uri.toString()], names);
    return { names, selected: pick.all ? names : pick.chains };
  }

  /** Sets the choice without asking (for keybindings, tasks and tests). */
  async set(editor: vscode.TextEditor, chosen: string[]): Promise<void> {
    const next = normalizePick(chosen, await this.names(editor));
    await this.store(editor.document.uri, next.all ? undefined : next.chains);
  }

  /** The one place where the chains are chosen. Returns true when the choice changed. */
  async choose(editor: vscode.TextEditor): Promise<boolean> {
    const uri = editor.document.uri;
    const names = await this.names(editor);
    if (names.length <= 1) {
      void vscode.window.showInformationMessage('The script has only one chain, so there is nothing to choose.');
      return false;
    }
    const current = normalizePick(this.saved()[uri.toString()], names);
    const items = names.map((n) => ({ label: n, description: n === 'main' ? 'top-level commands' : undefined, picked: current.all || current.chains.includes(n) }));
    const picked = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: 'Chains that Run, Step, Advance and Debug start (all ticked = every chain)' });
    if (!picked) return false;
    const chosen = picked.map((p) => p.label);
    const next = normalizePick(chosen, names);
    await this.store(uri, next.all ? undefined : next.chains);
    return true;
  }
}

/** What the extension offers to other code and to its own integration tests. */
export interface McsimApi {
  state(): { tick: string; chains: string; log: string[] };
  /** What the side bar shows right now (call `mcsim.refreshViews` first for the latest). */
  views(): { chains: ViewNode[]; world: ViewNode[]; profile: ViewNode[] };
}

export async function activate(context: vscode.ExtensionContext): Promise<McsimApi> {
  const server = context.asAbsolutePath(path.join('dist', 'server.cjs'));
  const watcher = vscode.workspace.createFileSystemWatcher('**/{*.mcsim,mcsim.json}');
  context.subscriptions.push(watcher);
  client = new LanguageClient(
    'mcsim',
    'MC Command Simulator',
    { run: { module: server, transport: TransportKind.ipc }, debug: { module: server, transport: TransportKind.ipc } },
    { documentSelector: [{ language: 'mcsim' }], synchronize: { fileEvents: watcher } },
  );
  await client.start();
  context.subscriptions.push({ dispose: () => void client?.stop() });
  registerEditing(context);
  const chains = new Chains(context.workspaceState);
  const views = registerViews(context, chains);
  const api = registerSimulation(context, chains, views.refresh);
  registerExport(context);
  registerStructures(context);
  registerDebug(context, chains);
  registerTests(context);
  return { ...api, views: views.data };
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}

function registerEditing(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand('mcsim.continueLine', async (editor) => {
      const doc = editor.document;
      const unit = editor.options.insertSpaces === false ? '\t' : ' '.repeat(Number(editor.options.tabSize) || 4);
      const start = doc.offsetAt(editor.selection.start);
      const e = continueLine(doc.getText(), start, unit);
      await editor.edit((b) => b.replace(editor.selection, e.text));
      const caret = editor.document.positionAt(e.selStart);
      editor.selection = new vscode.Selection(caret, caret);
    }),
    vscode.commands.registerTextEditorCommand('mcsim.toggleComment', async (editor) => {
      const doc = editor.document;
      const e = toggleComment(doc.getText(), doc.offsetAt(editor.selection.start), doc.offsetAt(editor.selection.end));
      if (!e) return;
      await editor.edit((b) => b.replace(new vscode.Range(doc.positionAt(e.from), doc.positionAt(e.to)), e.text));
      editor.selection = new vscode.Selection(editor.document.positionAt(e.selStart), editor.document.positionAt(e.selEnd));
    }),
  );
}

interface TreeNode extends ViewNode {
  id: string;
  children?: TreeNode[];
}

const withIds = (nodes: ViewNode[], prefix = ''): TreeNode[] =>
  nodes.map((n, i) => ({ ...n, id: `${prefix}/${i}:${n.label}`, children: n.children && withIds(n.children, `${prefix}/${i}:${n.label}`) }));

/** A tree of plain nodes. A click on a node that has a line jumps to it; a node that has `checked` shows a check box. */
class NodeTree implements vscode.TreeDataProvider<TreeNode> {
  private changes = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changes.event;
  nodes: TreeNode[] = [];
  private uri: vscode.Uri | undefined;

  set(nodes: ViewNode[], uri?: vscode.Uri): void {
    this.nodes = withIds(nodes);
    this.uri = uri;
    this.changes.fire();
  }

  getTreeItem(n: TreeNode): vscode.TreeItem {
    const item = new vscode.TreeItem(n.label, n.children?.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = n.id;
    item.description = n.description;
    if (n.line !== undefined && this.uri) item.command = { command: 'mcsim.revealLine', title: 'Go to line', arguments: [this.uri, n.line] };
    if (n.checked !== undefined) item.checkboxState = n.checked ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
    return item;
  }

  getChildren(n?: TreeNode): TreeNode[] {
    return n ? n.children ?? [] : this.nodes;
  }
}

function registerViews(context: vscode.ExtensionContext, chains: Chains): { refresh: () => Promise<void>; data: McsimApi['views'] } {
  const chainTree = new NodeTree();
  const worldTree = new NodeTree();
  const profileTree = new NodeTree();
  let last: vscode.TextEditor | undefined;

  const editor = () => {
    const e = vscode.window.activeTextEditor;
    if (e?.document.languageId === 'mcsim') last = e;
    return last && !last.document.isClosed ? last : undefined;
  };
  const hint = (label: string): ViewNode[] => [{ label }];

  const refresh = async (): Promise<void> => {
    const e = editor();
    if (!e) {
      chainTree.set(hint('Open an .mcsim file'));
      worldTree.set(hint('Open an .mcsim file'));
      profileTree.set(hint('Open an .mcsim file'));
      return;
    }
    const uri = e.document.uri;
    const { names, selected } = await chains.view(e);
    chainTree.set(names.map((name) => ({ label: name, description: name === 'main' ? 'top-level commands' : undefined, checked: selected.includes(name) })), uri);
    const live = (await client!.sendRequest('mcsim/views', { uri: uri.toString(), text: e.document.getText() })) as { world: ViewNode[]; profile: ViewNode[] } | null;
    worldTree.set(live?.world ?? hint('Run the script to see its world'), uri);
    profileTree.set(live?.profile ?? hint('Run the script to see what it costs'), uri);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), 500);
  };

  const chainsView = vscode.window.createTreeView('mcsim.chains', { treeDataProvider: chainTree, manageCheckboxStateManually: true });
  context.subscriptions.push(
    chainsView,
    vscode.window.createTreeView('mcsim.world', { treeDataProvider: worldTree }),
    vscode.window.createTreeView('mcsim.profile', { treeDataProvider: profileTree }),
    chainsView.onDidChangeCheckboxState(async (change) => {
      const e = editor();
      if (!e) return;
      const states = new Map(change.items.map(([n, state]) => [n.label, state === vscode.TreeItemCheckboxState.Checked]));
      const selected = chainTree.nodes.filter((n) => states.get(n.label) ?? n.checked).map((n) => n.label);
      await chains.set(e, selected);
      await vscode.commands.executeCommand('mcsim.reset');
    }),
    vscode.commands.registerCommand('mcsim.refreshViews', refresh),
    vscode.commands.registerCommand('mcsim.revealLine', async (uri: vscode.Uri, line: number) => {
      const doc = await vscode.workspace.openTextDocument(uri);
      const at = new vscode.Range(line, 0, line, 0);
      await vscode.window.showTextDocument(doc, { selection: at, preserveFocus: false });
    }),
    vscode.window.onDidChangeActiveTextEditor(later),
    vscode.workspace.onDidChangeTextDocument((e) => e.document.languageId === 'mcsim' && later()),
    chains.onDidChange(later),
  );
  void refresh();
  return { refresh, data: () => ({ chains: chainTree.nodes, world: worldTree.nodes, profile: profileTree.nodes }) };
}

function registerSimulation(context: vscode.ExtensionContext, chains: Chains, onChange: () => Promise<void>): Omit<McsimApi, 'views'> {
  const log = vscode.window.createOutputChannel('MC Command Simulator Log', 'mcsim-log');
  context.subscriptions.push(
    log,
    vscode.languages.registerDocumentLinkProvider({ language: 'mcsim-log' }, {
      provideDocumentLinks(doc) {
        const links: vscode.DocumentLink[] = [];
        let current: vscode.Uri | undefined;
        for (let line = 0; line < doc.lineCount; line++) {
          const text = doc.lineAt(line).text;
          const header = /^> (.+?)(?: \| |$)/.exec(text);
          if (header) current = logFiles.get(header[1]);
          if (!current) continue;
          for (const m of text.matchAll(/\bline (\d+)\b/g)) {
            const from = m.index ?? 0;
            links.push(new vscode.DocumentLink(new vscode.Range(line, from, line, from + m[0].length), current.with({ fragment: `L${m[1]}` })));
          }
        }
        return links;
      },
    }),
  );

  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  bar.command = 'mcsim.sessionMenu';
  bar.tooltip = 'MC Command Simulator: run, step, advance or reset the simulation';
  const chainBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
  chainBar.command = 'mcsim.chooseChains';
  chainBar.tooltip = 'MC Command Simulator: choose the chains Run, Step, Advance and Debug start';
  const mark = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground') });
  const ticks = new Map<string, string>();
  const history: string[] = [];
  const write = (line: string) => {
    log.appendLine(line);
    history.push(line);
    if (history.length > 5000) history.shift();
  };
  context.subscriptions.push(bar, chainBar, mark);

  const show = () => {
    const e = vscode.window.activeTextEditor;
    if (e?.document.languageId !== 'mcsim') {
      bar.hide();
      return chainBar.hide();
    }
    bar.text = `$(debug-step-over) MCSim ${ticks.get(e.document.uri.toString()) ?? 't0'}`;
    chainBar.text = `$(list-selection) ${chains.label(e.document.uri)}`;
    bar.show();
    chainBar.show();
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(show), chains.onDidChange(() => show()));
  show();

  const active = () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'mcsim') void vscode.window.showInformationMessage('Open an .mcsim file first.');
    return editor && editor.document.languageId === 'mcsim' ? editor : undefined;
  };

  /** One action on the document's simulation: the same world for run, activate, advance, step, commands and reset. */
  const act = async (action: SessionAction, o: { n?: number; commands?: string[]; all?: boolean } = {}) => {
    const editor = active();
    if (!editor) return;
    const doc = editor.document;
    const config = vscode.workspace.getConfiguration('mcsim.run');
    const key = doc.uri.toString();
    const file = logName(doc);
    const pick = action === 'reset' || action === 'command' ? {} : o.all ? { all: true } : await chains.effective(editor);
    const n = o.n ?? (action === 'run' ? config.get<number>('ticks', 0) : 1);
    const options = { file, ...pick, ticks: n, state: config.get<boolean>('showState', false), commands: o.commands };
    const report = (await client!.sendRequest('mcsim/session', { uri: key, text: doc.getText(), action, n, options })) as SessionReport;
    const header = [file, ...(action === 'run' && n ? [`${n} tick(s)`] : []), ...(o.commands ? [o.commands.join(' ; ')] : [])].join(' | ');
    if (action === 'run' && config.get<boolean>('clearLog', true)) {
      log.clear();
      history.length = 0;
      lastLogged = '';
    }
    if (action === 'run' || action === 'command' || lastLogged !== file) write(`> ${header}`);
    lastLogged = file;
    report.lines.forEach((l) => write(l));
    if (action === 'run' || action === 'command') write(report.ok ? '[done]' : '[errors]');
    log.show(true);
    ticks.set(key, `t${report.tick}${report.midTick ? '+' : ''}`);
    show();
    void onChange();
    const line = report.step?.line;
    editor.setDecorations(mark, line != null ? [new vscode.Range(line, 0, line, 0)] : []);
    if (line != null) editor.revealRange(new vscode.Range(line, 0, line, 0));
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('mcsim.run', () => act('run')),
    vscode.commands.registerCommand('mcsim.runAllChains', () => act('run', { all: true })),
    vscode.commands.registerCommand('mcsim.runCommand', async () => {
      const editor = active();
      if (!editor) return;
      const doc = editor.document;
      const commands = editor.selection.isEmpty
        ? [commandAt(doc.getText(), doc.offsetAt(editor.selection.active))?.command]
        : doc.getText(editor.selection).split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('/'));
      const list = commands.filter((c): c is string => !!c);
      if (!list.length) return void vscode.window.showInformationMessage('Put the cursor on a /command line, or select command lines.');
      return act('command', { commands: list });
    }),
    vscode.commands.registerCommand('mcsim.activate', () => act('activate')),
    vscode.commands.registerCommand('mcsim.deactivate', () => act('deactivate')),
    vscode.commands.registerCommand('mcsim.step', () => act('step')),
    vscode.commands.registerCommand('mcsim.advance', () => act('advance', { n: 1 })),
    vscode.commands.registerCommand('mcsim.advance20', () => act('advance', { n: 20 })),
    vscode.commands.registerCommand('mcsim.reset', () => act('reset')),
    vscode.commands.registerCommand('mcsim.setChains', async (names: string[]) => {
      const editor = active();
      if (editor) await chains.set(editor, names ?? []);
    }),
    vscode.commands.registerCommand('mcsim.chooseChains', async () => {
      const editor = active();
      if (editor && (await chains.choose(editor))) await act('reset');
    }),
    vscode.commands.registerCommand('mcsim.sessionMenu', async () => {
      const items = [
        { label: '$(play) Run', description: 'reset, then run every chosen chain once', command: 'mcsim.run' },
        { label: '$(debug-continue) Advance 1 Tick', command: 'mcsim.advance' },
        { label: '$(fold-down) Advance 20 Ticks', command: 'mcsim.advance20' },
        { label: '$(debug-step-over) Step', description: 'one command block', command: 'mcsim.step' },
        { label: '$(zap) Activate Chains', description: 'send a redstone signal (repeat chains keep running)', command: 'mcsim.activate' },
        { label: '$(circle-slash) Deactivate Chains', command: 'mcsim.deactivate' },
        { label: '$(debug-restart) Reset Simulation', command: 'mcsim.reset' },
        { label: '$(list-selection) Choose Chains to Run...', command: 'mcsim.chooseChains' },
        { label: '$(debug-alt) Debug Script (breakpoints)', command: 'mcsim.debug' },
      ];
      const pick = await vscode.window.showQuickPick(items, { placeHolder: 'MC Command Simulator' });
      if (pick) await vscode.commands.executeCommand(pick.command);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.languageId !== 'mcsim') return;
      vscode.window.visibleTextEditors.filter((v) => v.document === e.document).forEach((v) => v.setDecorations(mark, []));
    }),
  );
  return {
    state: () => {
      const uri = vscode.window.activeTextEditor?.document.uri;
      return { tick: (uri && ticks.get(uri.toString())) || 't0', chains: chains.label(uri), log: [...history] };
    },
  };
}

function registerDebug(context: vscode.ExtensionContext, chains: Chains): void {
  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory('mcsim', {
      createDebugAdapterDescriptor: () => new vscode.DebugAdapterExecutable(process.execPath, [context.asAbsolutePath(path.join('dist', 'debug.cjs'))], { env: { ELECTRON_RUN_AS_NODE: '1' } }),
    }),
    vscode.debug.registerDebugConfigurationProvider('mcsim', {
      resolveDebugConfiguration(_folder, config) {
        const editor = vscode.window.activeTextEditor;
        if (!config.type && !config.request && !config.name && editor?.document.languageId === 'mcsim') {
          Object.assign(config, { type: 'mcsim', request: 'launch', name: 'Debug MC Command Simulator script', program: editor.document.uri.fsPath });
        }
        if (!config.program) {
          void vscode.window.showErrorMessage('Open an .mcsim file to debug it (or set "program" in launch.json).');
          return undefined;
        }
        return config;
      },
    }),
    vscode.commands.registerCommand('mcsim.debug', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'mcsim' || editor.document.uri.scheme !== 'file') {
        return void vscode.window.showInformationMessage('Open a saved .mcsim file first.');
      }
      if (editor.document.isDirty) await editor.document.save();
      const pick = await chains.effective(editor);
      await vscode.debug.startDebugging(undefined, { type: 'mcsim', request: 'launch', name: 'Debug MC Command Simulator script', program: editor.document.uri.fsPath, ...(pick.chains ? { chains: pick.chains } : {}) });
    }),
  );
}

type Converted = { ok: false; error: string; line?: number } | { ok: true; bytes: string; origin: [number, number, number]; notes: string[]; warning?: string; [k: string]: unknown };

function registerStructures(context: vscode.ExtensionContext): void {
  const config = () => vscode.workspace.getConfiguration('mcsim');

  context.subscriptions.push(
    vscode.commands.registerCommand('mcsim.importStructure', async (preset?: { file?: string; offset?: [number, number, number] }) => {
      const file = preset?.file
        ? vscode.Uri.file(preset.file)
        : (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Structure files': ['mcstructure', 'bdx'] }, openLabel: 'Convert to Script' }))?.[0];
      if (!file) return;
      let offset: [number, number, number] = preset?.offset ?? [0, 0, 0];
      if (!preset) {
        const typed = await vscode.window.showInputBox({
          prompt: 'Where the structure\'s lowest corner goes in the script (x y z)',
          value: '0 0 0',
          validateInput: (v) => (/^\s*-?\d+\s+-?\d+\s+-?\d+\s*$/.test(v) ? undefined : 'Three whole numbers, for example 0 64 0'),
        });
        if (typed === undefined) return;
        offset = typed.trim().split(/\s+/).map(Number) as [number, number, number];
      }
      const bytes = await vscode.workspace.fs.readFile(file);
      const r = (await client!.sendRequest('mcsim/structureToScript', {
        base64: Buffer.from(bytes).toString('base64'),
        options: { name: path.basename(file.fsPath), offset, fills: config().get<boolean>('import.fills', true), entities: config().get<boolean>('import.entities', true) },
      })) as { ok: boolean; error?: string; text?: string; notes?: string[]; stats?: Record<string, number> };
      if (!r.ok) return void vscode.window.showErrorMessage(r.error ?? 'Conversion failed.');
      const doc = await vscode.workspace.openTextDocument({ language: 'mcsim', content: r.text });
      await vscode.window.showTextDocument(doc, { preview: false });
      const s = r.stats!;
      void vscode.window.showInformationMessage(`Converted ${path.basename(file.fsPath)}: ${s.blocks} block(s), ${s.fills} fill(s), ${s.chains} chain(s), ${s.entities} entity(ies)${r.notes?.length ? `; ${r.notes.length} note(s) at the top of the script` : ''}.`);
    }),
    vscode.commands.registerCommand('mcsim.exportStructure', (preset?: { file?: string }) => exportScene('mcsim/sceneToMcstructure', 'mcstructure', preset)),
    vscode.commands.registerCommand('mcsim.exportBdx', (preset?: { file?: string }) => exportScene('mcsim/sceneToBdx', 'bdx', preset)),
  );

  async function exportScene(request: string, ext: 'mcstructure' | 'bdx', preset?: { file?: string }): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'mcsim') return void vscode.window.showInformationMessage('Open an .mcsim file first.');
    const base = path.basename(editor.document.fileName).replace(/\.mcsim$/i, '') || 'scene';
    const target = preset?.file
      ? vscode.Uri.file(preset.file)
      : await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(editor.document.uri, '..', `${base}.${ext}`),
        filters: { [ext === 'bdx' ? 'BDX' : 'Structure']: [ext] },
        saveLabel: 'Export Scene',
      });
    if (!target) return;
    const r = (await client!.sendRequest(request, { text: editor.document.getText(), options: { entityCommands: config().get<boolean>('export.entityCommands', true), selfDestruct: config().get<boolean>('export.selfDestruct', true) } })) as Converted;
    if (!r.ok) {
      if (r.line !== undefined) {
        const at = new vscode.Range(r.line, 0, r.line, 0);
        editor.selection = new vscode.Selection(at.start, at.end);
        editor.revealRange(at);
      }
      return void vscode.window.showErrorMessage(r.line !== undefined ? `${r.error} (line ${r.line + 1})` : r.error);
    }
    await vscode.workspace.fs.writeFile(target, new Uint8Array(Buffer.from(r.bytes, 'base64')));
    if (r.warning) void vscode.window.showWarningMessage(r.warning);
    void vscode.window.showInformationMessage(`Wrote ${path.basename(target.fsPath)}. Import it in the game with the structure's lowest corner at (${r.origin.join(', ')}) of the script.${r.notes.length ? ` ${r.notes.join('. ')}.` : ''}`);
  }
}

function registerExport(context: vscode.ExtensionContext): void {
  const exportAs = async (format: 'commands' | 'manifest' | 'functions', preset?: { all?: boolean; chains?: string[]; folder?: string }) => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'mcsim') return void vscode.window.showInformationMessage('Open an .mcsim file first.');
    const text = editor.document.getText();
    let pick: { all?: boolean; chains?: string[] } = preset?.chains ? { chains: preset.chains } : { all: true };
    if (format !== 'functions' && !preset) {
      const names = (await client!.sendRequest('mcsim/chains', { text })) as string[];
      if (names.length > 1) {
        const picked = await vscode.window.showQuickPick(
          [{ label: 'All chains', all: true }, ...names.map((n) => ({ label: n, all: false }))],
          { canPickMany: true, placeHolder: 'Chains to export (none picked: all chains)' },
        );
        if (!picked) return;
        if (picked.length && !picked.some((p) => p.all)) pick = { chains: picked.map((p) => p.label) };
      }
    }
    const result = (await client!.sendRequest('mcsim/export', { text, options: { format, ...pick } })) as ExportResult;
    if (!result.ok) return void vscode.window.showErrorMessage(result.error ?? 'Export failed.');
    if (result.warning) void vscode.window.showWarningMessage(result.warning);
    if (result.files) {
      const folder = preset?.folder ? [vscode.Uri.file(preset.folder)] : await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Export Here' });
      if (!folder) return;
      for (const f of result.files) {
        const target = vscode.Uri.joinPath(folder[0], ...f.path.split('/'));
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(target, '..'));
        await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(f.content));
      }
      return void vscode.window.showInformationMessage(`Wrote ${result.files.length} function file(s) to ${folder[0].fsPath}.`);
    }
    const doc = await vscode.workspace.openTextDocument({ content: result.text, language: 'plaintext' });
    await vscode.window.showTextDocument(doc, { preview: false });
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('mcsim.exportCommands', (preset?: { all?: boolean; chains?: string[] }) => exportAs('commands', preset)),
    vscode.commands.registerCommand('mcsim.exportManifest', (preset?: { all?: boolean; chains?: string[] }) => exportAs('manifest', preset)),
    vscode.commands.registerCommand('mcsim.exportFunctions', (preset?: { folder?: string }) => exportAs('functions', preset)),
  );
}

const textOf = async (uri: vscode.Uri) => (await vscode.workspace.openTextDocument(uri)).getText();

function registerTests(context: vscode.ExtensionContext): void {
  const controller = vscode.tests.createTestController('mcsim', 'MC Command Simulator');
  context.subscriptions.push(controller);

  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const discover = async (uri: vscode.Uri): Promise<void> => {
    if (uri.scheme !== 'file' && uri.scheme !== 'untitled') return;
    const found = (await client!.sendRequest('mcsim/tests', { text: await textOf(uri) })) as TestItemInfo[];
    const file = controller.items.get(uri.toString()) ?? controller.createTestItem(uri.toString(), path.basename(uri.path), uri);
    file.children.replace(
      found.map((t) => {
        const item = controller.createTestItem(`${uri.toString()}#${t.name}`, t.name, uri);
        item.range = new vscode.Range(t.line, 0, t.line, 0);
        return item;
      }),
    );
    if (found.length) controller.items.add(file);
    else controller.items.delete(file.id);
  };

  controller.resolveHandler = async (item) => {
    if (item) return;
    const files = await vscode.workspace.findFiles('**/*.mcsim', '**/node_modules/**');
    await Promise.all(files.map(discover));
  };
  controller.refreshHandler = () => controller.resolveHandler!(undefined);

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((d) => d.languageId === 'mcsim' && void discover(d.uri)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.languageId !== 'mcsim') return;
      const key = e.document.uri.toString();
      clearTimeout(pending.get(key));
      pending.set(key, setTimeout(() => void discover(e.document.uri), 500));
    }),
    vscode.workspace.onDidDeleteFiles((e) => e.files.forEach((f) => controller.items.delete(f.toString()))),
  );
  vscode.workspace.textDocuments.forEach((d) => d.languageId === 'mcsim' && void discover(d.uri));

  controller.createRunProfile('Run', vscode.TestRunProfileKind.Run, async (request, token) => {
    const run = controller.createTestRun(request);
    const files = new Map<string, { uri: vscode.Uri; item: vscode.TestItem; names: Set<string> | null }>();
    const roots: vscode.TestItem[] = [];
    if (request.include) roots.push(...request.include);
    else controller.items.forEach((i) => roots.push(i));
    for (const item of roots) {
      const file = item.parent ?? item;
      const entry = files.get(file.id) ?? { uri: file.uri!, item: file, names: new Set<string>() };
      if (item.parent && entry.names) entry.names.add(item.label);
      else entry.names = null;
      files.set(file.id, entry);
    }
    for (const { uri, item, names } of files.values()) {
      if (token.isCancellationRequested) break;
      const scope: vscode.TestItem[] = [];
      item.children.forEach((c) => (!names || names.has(c.label) ? scope.push(c) : undefined));
      scope.forEach((c) => run.started(c));
      try {
        const results = (await client!.sendRequest('mcsim/runTests', { uri: uri.toString(), text: await textOf(uri), only: names ? [...names] : undefined })) as TestResult[];
        for (const r of results) {
          const child = scope.find((c) => c.label === r.name);
          if (!child) continue;
          if (r.passed) run.passed(child);
          else {
            const messages = r.failures.map((f) => {
              const m = new vscode.TestMessage(f.message);
              m.location = new vscode.Location(uri, new vscode.Position(f.line, 0));
              return m;
            });
            run.failed(child, messages.length ? messages : [new vscode.TestMessage('failed')]);
          }
        }
      } catch (e) {
        scope.forEach((c) => run.errored(c, new vscode.TestMessage(String(e))));
      }
    }
    run.end();
  }, true);
}
