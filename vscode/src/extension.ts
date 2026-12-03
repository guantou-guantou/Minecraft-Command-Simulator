import * as path from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, TransportKind } from 'vscode-languageclient/node';
import type { TestResult } from '../../src/engine/testrun.ts';
import { commandAt, continueLine, toggleComment, type RunReport } from './service.ts';

let client: LanguageClient | undefined;

interface TestItemInfo {
  name: string;
  line: number;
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
  registerRun(context);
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

function registerRun(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('MC Command Simulator Log');
  context.subscriptions.push(log);

  const run = async (editor: vscode.TextEditor, extra: { commands?: string[]; chains?: string[]; all?: boolean; noChains?: boolean }) => {
    const config = vscode.workspace.getConfiguration('mcsim.run');
    const doc = editor.document;
    const text = doc.getText();
    const file = doc.uri.scheme === 'file' ? doc.uri.fsPath : doc.fileName;
    const options = { file, ticks: config.get<number>('ticks', 0), state: config.get<boolean>('showState', false), ...extra };
    const report = (await client!.sendRequest('mcsim/run', { text, options })) as RunReport;
    if (config.get<boolean>('clearLog', true)) log.clear();
    log.appendLine(`> ${path.basename(file)}${options.ticks ? `, ${options.ticks} tick(s)` : ''}${extra.commands ? `, ${extra.commands.join(' ; ')}` : ''}`);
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
      if (!editor) return;
      const names = (await client!.sendRequest('mcsim/chains', { text: editor.document.getText() })) as string[];
      if (names.length <= 1) return run(editor, { all: true });
      const picked = await vscode.window.showQuickPick(
        [{ label: 'All chains', all: true, picked: false }, ...names.map((n) => ({ label: n, all: false, picked: false }))],
        { canPickMany: true, placeHolder: 'Chains to run (none picked: all chains)' },
      );
      if (!picked) return;
      return run(editor, !picked.length || picked.some((p) => p.all) ? { all: true } : { chains: picked.map((p) => p.label) });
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
