import * as path from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, TransportKind } from 'vscode-languageclient/node';
import type { TestResult } from '../../src/engine/testrun.ts';
import { commandAt, continueLine, normalizePick, toggleComment, type ExportResult, type RunReport } from './service.ts';
import type { SessionAction, SessionReport } from './session.ts';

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

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const server = context.asAbsolutePath(path.join('dist', 'server.cjs'));
  client = new LanguageClient(
    'mcsim',
    'MC Command Simulator',
    { run: { module: server, transport: TransportKind.ipc }, debug: { module: server, transport: TransportKind.ipc } },
    { documentSelector: [{ language: 'mcsim' }] },
  );
  await client.start();
  context.subscriptions.push({ dispose: () => void client?.stop() });
  registerEditing(context);
  const chains = new Chains(context.workspaceState);
  registerRun(context, chains);
  registerExport(context);
  registerDebug(context, chains);
  registerTests(context);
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

function registerRun(context: vscode.ExtensionContext, chains: Chains): void {
  const log = vscode.window.createOutputChannel('MC Command Simulator Log', 'mcsim-log');
  context.subscriptions.push(log);
  context.subscriptions.push(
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

  const run = async (editor: vscode.TextEditor, extra: { commands?: string[]; chains?: string[]; all?: boolean; noChains?: boolean }) => {
    const config = vscode.workspace.getConfiguration('mcsim.run');
    const doc = editor.document;
    const text = doc.getText();
    const file = logName(doc);
    const options = { file, ticks: config.get<number>('ticks', 0), state: config.get<boolean>('showState', false), ...extra };
    const report = (await client!.sendRequest('mcsim/run', { text, options })) as RunReport;
    if (config.get<boolean>('clearLog', true)) {
      log.clear();
      lastLogged = '';
    }
    log.appendLine(`> ${[file, ...(options.ticks ? [`${options.ticks} tick(s)`] : []), ...(extra.commands ? [extra.commands.join(' ; ')] : [])].join(' | ')}`);
    lastLogged = file;
    report.lines.forEach((l) => log.appendLine(l));
    log.appendLine(report.ok ? '[done]' : `[${report.errors} error(s)]`);
    log.show(true);
  };

  const active = () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'mcsim') void vscode.window.showInformationMessage('Open an .mcsim file first.');
    return editor && editor.document.languageId === 'mcsim' ? editor : undefined;
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('mcsim.run', async () => {
      const editor = active();
      return editor && run(editor, await chains.effective(editor));
    }),
    vscode.commands.registerCommand('mcsim.runAllChains', () => {
      const editor = active();
      return editor && run(editor, { all: true });
    }),
    vscode.commands.registerCommand('mcsim.runCommand', async () => {
      const editor = active();
      if (!editor) return;
      const doc = editor.document;
      const commands = editor.selection.isEmpty
        ? [commandAt(doc.getText(), doc.offsetAt(editor.selection.active))?.command]
        : doc.getText(editor.selection).split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('/'));
      const list = commands.filter((c): c is string => !!c);
      if (!list.length) return void vscode.window.showInformationMessage('Put the cursor on a /command line, or select command lines.');
      return run(editor, { commands: list, noChains: true });
    }),
  );
  registerSession(context, log, active, chains);
}

function registerSession(context: vscode.ExtensionContext, log: vscode.OutputChannel, active: () => vscode.TextEditor | undefined, chains: Chains): void {
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  bar.command = 'mcsim.sessionMenu';
  bar.tooltip = 'MC Command Simulator: step, advance or reset the simulation';
  const mark = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground') });
  const ticks = new Map<string, string>();
  const chainBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
  chainBar.command = 'mcsim.chooseChains';
  chainBar.tooltip = 'MC Command Simulator: choose the chains Run, Step, Advance and Debug start';
  context.subscriptions.push(bar, chainBar, mark, chains.onDidChange(() => show()));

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
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(show));
  show();

  const act = async (action: SessionAction, n = 1) => {
    const editor = active();
    if (!editor) return;
    const doc = editor.document;
    const pick = action === 'reset' ? {} : await chains.effective(editor);
    const file = logName(doc);
    const report = (await client!.sendRequest('mcsim/session', { uri: doc.uri.toString(), text: doc.getText(), action, n, options: { file, ...pick } })) as SessionReport;
    if (report.reset && action !== 'reset') ticks.delete(doc.uri.toString());
    ticks.set(doc.uri.toString(), `t${report.tick}${report.midTick ? '+' : ''}`);
    if (lastLogged !== file) log.appendLine(`> ${file} | session`);
    lastLogged = file;
    report.lines.forEach((l) => log.appendLine(l));
    log.show(true);
    show();
    editor.setDecorations(mark, report.step?.line != null ? [new vscode.Range(report.step.line, 0, report.step.line, 0)] : []);
    if (report.step?.line != null) editor.revealRange(new vscode.Range(report.step.line, 0, report.step.line, 0));
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('mcsim.step', () => act('step')),
    vscode.commands.registerCommand('mcsim.advance', () => act('advance', 1)),
    vscode.commands.registerCommand('mcsim.advance20', () => act('advance', 20)),
    vscode.commands.registerCommand('mcsim.reset', () => {
      const key = vscode.window.activeTextEditor?.document.uri.toString();
      if (key) ticks.set(key, 't0');
      vscode.window.activeTextEditor?.setDecorations(mark, []);
      return act('reset');
    }),
    vscode.commands.registerCommand('mcsim.chooseChains', async () => {
      const editor = active();
      if (editor && (await chains.choose(editor))) await act('reset');
    }),
    vscode.commands.registerCommand('mcsim.sessionMenu', async () => {
      const items = [
        { label: '$(debug-step-over) Step', command: 'mcsim.step' },
        { label: '$(play) Advance 1 Tick', command: 'mcsim.advance' },
        { label: '$(fold-down) Advance 20 Ticks', command: 'mcsim.advance20' },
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

function registerExport(context: vscode.ExtensionContext): void {
  const exportAs = async (format: 'commands' | 'manifest' | 'functions') => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'mcsim') return void vscode.window.showInformationMessage('Open an .mcsim file first.');
    const text = editor.document.getText();
    let pick: { all?: boolean; chains?: string[] } = { all: true };
    if (format !== 'functions') {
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
      const folder = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Export Here' });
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
    vscode.commands.registerCommand('mcsim.exportCommands', () => exportAs('commands')),
    vscode.commands.registerCommand('mcsim.exportManifest', () => exportAs('manifest')),
    vscode.commands.registerCommand('mcsim.exportFunctions', () => exportAs('functions')),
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
        const results = (await client!.sendRequest('mcsim/runTests', { text: await textOf(uri), only: names ? [...names] : undefined })) as TestResult[];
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
