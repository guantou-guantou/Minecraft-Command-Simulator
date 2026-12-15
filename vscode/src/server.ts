import {
  CompletionItemKind, InsertTextFormat, createConnection, DiagnosticSeverity, MarkupKind, ProposedFeatures, SemanticTokensBuilder, SymbolKind, TextDocuments, TextDocumentSyncKind,
  CodeActionKind, type CodeAction, type Diagnostic, type CompletionItem, type DocumentSymbol, type InitializeResult,
} from 'vscode-languageserver/node';
import { openedProject, projectTests } from './projects.ts';
import { definitionAt, includeCompletion } from '../../src/project/project.ts';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { sceneToBdx, sceneToMcstructure, structureToScript, type BdxOptions, type ImportOptions } from './convert.ts';
import { MISSING_SLASH_THRESHOLD, findMissingSlash } from '../../src/language/missing-slash.ts';
import { profileNodes, worldNodes } from './views.ts';
import { Sessions, type SessionAction, type SessionOptions } from './session.ts';
import { chainNames, completions, definition, format, highlightTokens, hover, problems, exportScript, runAll, runScript, signatures, symbols, tests, type ExportOptions, type RunOptions } from './service.ts';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const KINDS: Record<string, CompletionItemKind> = {
  command: CompletionItemKind.Function, keyword: CompletionItemKind.Keyword, value: CompletionItemKind.Value,
  variable: CompletionItemKind.Variable, param: CompletionItemKind.Property,
};

/** Highlight classes of the simulator's editor and the semantic token type each one becomes. */
const TOKEN_TYPES = ['mcsimComment', 'mcsimString', 'mcsimNumber', 'mcsimVariable', 'mcsimName', 'mcsimKeyword', 'mcsimConstant', 'mcsimCommand', 'mcsimSelector', 'mcsimContinuation'];
const TOKEN_OF: Record<string, string> = {
  'hl-cm': 'mcsimComment', 'hl-str': 'mcsimString', 'hl-num': 'mcsimNumber', 'hl-var': 'mcsimVariable', 'hl-prop': 'mcsimVariable', 'hl-fn': 'mcsimName',
  'hl-kw': 'mcsimKeyword', 'hl-const': 'mcsimConstant', 'hl-cmd': 'mcsimCommand', 'hl-sel': 'mcsimSelector', 'hl-cont': 'mcsimContinuation',
};
const SYMBOL_KINDS = { chain: SymbolKind.Class, function: SymbolKind.Function, test: SymbolKind.Method };

connection.onInitialize((): InitializeResult => ({
  capabilities: {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    completionProvider: { triggerCharacters: ['/', ' ', '@', '[', '(', ',', '=', '{', '"', ':'] },
    hoverProvider: true,
    signatureHelpProvider: { triggerCharacters: [' ', '(', ','], retriggerCharacters: [' ', ','] },
    documentFormattingProvider: true,
    codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
    documentSymbolProvider: true,
    definitionProvider: true,
    semanticTokensProvider: { legend: { tokenTypes: TOKEN_TYPES, tokenModifiers: [] }, full: true },
  },
}));

const sessions = new Sessions();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const published = new Set<string>();

function validateAll() {
  const open = documents.all();
  const covered = new Set<string>();
  const previous = new Set(published);
  published.clear();
  for (const doc of open) {
    if (covered.has(doc.uri)) continue;
    try {
      const data = openedProject(doc.uri, doc.getText(), open);
      if (!data) continue;
      for (const [file, text] of data.project.sources) {
        const uri = data.uriOf(file);
        const target = documents.get(uri) ?? TextDocument.create(uri, 'mcsim', 0, text);
        const list = data.project.diagnostics.filter((d) => d.source.file === file ||
          (d.source.file === 'mcsim.json' && file === data.config.entry));
        validate(target, list.map((d) => ({ from: d.source.from, to: d.source.to, message: d.message })));
        covered.add(uri);
        published.add(uri);
      }
    } catch (e) {
      validate(doc, [{ from: 0, to: 1, message: String(e) }]);
      covered.add(doc.uri);
    }
  }
  for (const doc of open) if (!covered.has(doc.uri)) validate(doc);
  for (const uri of previous) if (!published.has(uri) && !documents.get(uri)) connection.sendDiagnostics({ uri, diagnostics: [] });
}

function validate(doc: TextDocument, mapped?: { from: number; to: number; message: string }[]): void {
  const text = doc.getText();
  const diagnostics: Diagnostic[] = (mapped ?? problems(text)).map((p) => ({
    range: { start: doc.positionAt(p.from), end: doc.positionAt(p.to) },
    message: p.message,
    severity: DiagnosticSeverity.Error,
    source: 'mcsim',
  }));
  const slashless = findMissingSlash(text);
  if (slashless.length >= MISSING_SLASH_THRESHOLD) {
    const line = text.split('\n')[slashless[0]].replace(/\r$/, '');
    diagnostics.push({
      range: { start: { line: slashless[0], character: line.length - line.trimStart().length }, end: { line: slashless[0], character: line.length } },
      message: `${slashless.length} lines look like commands but have no leading "/" (pasted from the game?). Quick fix: add "/" to all of them.`,
      severity: DiagnosticSeverity.Information,
      source: 'mcsim',
      code: 'missing-slash',
    });
  }
  connection.sendDiagnostics({ uri: doc.uri, version: documents.get(doc.uri)?.version, diagnostics });
}

documents.onDidChangeContent((e) => {
  clearTimeout(timers.get(e.document.uri));
  timers.set(e.document.uri, setTimeout(validateAll, 250));
});
documents.onDidClose((e) => {
  sessions.drop(e.document.uri);
  clearTimeout(timers.get(e.document.uri));
  timers.delete(e.document.uri);
  connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
  validateAll();
});

/** Escapes the characters that mean something in a snippet. */
connection.onDidChangeWatchedFiles(validateAll);
const esc = (t: string) => t.replace(/[\\$}]/g, '\\$&');

connection.onCompletion((p) => {
  const doc = documents.get(p.textDocument.uri);
  if (!doc) return [];
  const offset = doc.offsetAt(p.position);
  if (/^include\s+"/.test(doc.getText().slice(0, offset).split('\n').pop()!)) {
    try {
      const data = openedProject(doc.uri, doc.getText(), documents.all());
      const inc = data && includeCompletion(data.relative, [...data.project.sources.keys()], doc.getText(), offset);
      if (inc) return inc.options.map((label) => ({
        label, kind: CompletionItemKind.File, textEdit: { range: { start: doc.positionAt(inc.from), end: doc.positionAt(inc.to) }, newText: label + '"' },
      }));
    } catch { return []; }
  }
  const c = completions(doc.getText(), offset);
  const range = { start: doc.positionAt(c.from), end: doc.positionAt(c.to) };
  return c.items.map((it, i): CompletionItem => ({
    label: it.label,
    kind: KINDS[it.kind],
    detail: it.detail,
    sortText: String(i).padStart(5, '0'),
    filterText: it.insert,
    ...(it.caret !== undefined && it.caret !== it.insert.length
      ? { insertTextFormat: InsertTextFormat.Snippet, textEdit: { range, newText: `${esc(it.insert.slice(0, it.caret))}$0${esc(it.insert.slice(it.caret))}` } }
      : { textEdit: { range, newText: it.insert } }),
  }));
});

connection.onHover((p) => {
  const doc = documents.get(p.textDocument.uri);
  const h = doc && hover(doc.getText(), doc.offsetAt(p.position));
  if (!doc || !h) return null;
  const [title, ...rest] = h.lines;
  return {
    contents: { kind: MarkupKind.Markdown, value: [`**${title}**`, ...rest.map((r) => r.replace(/[\\`*_{}[\]<>]/g, '\\$&'))].join('\n\n') },
    range: { start: doc.positionAt(h.from), end: doc.positionAt(h.to) },
  };
});

connection.onSignatureHelp((p) => {
  const doc = documents.get(p.textDocument.uri);
  const sigs = doc ? signatures(doc.getText(), doc.offsetAt(p.position)) : [];
  if (!sigs.length) return null;
  return {
    signatures: sigs.map((s) => ({ label: s.label, parameters: s.parameters.map((label) => ({ label })) })),
    activeSignature: 0,
    activeParameter: sigs[0].active >= 0 ? sigs[0].active : undefined,
  };
});

connection.onDocumentFormatting((p) => {
  const doc = documents.get(p.textDocument.uri);
  if (!doc) return [];
  const text = doc.getText();
  const out = format(text);
  return out === text ? [] : [{ range: { start: doc.positionAt(0), end: doc.positionAt(text.length) }, newText: out }];
});

connection.onDocumentSymbol((p): DocumentSymbol[] => {
  const doc = documents.get(p.textDocument.uri);
  if (!doc) return [];
  const lines = doc.getText().split('\n');
  return symbols(doc.getText()).map((s) => ({
    name: s.name,
    detail: s.kind,
    kind: SYMBOL_KINDS[s.kind],
    range: { start: { line: s.line, character: 0 }, end: { line: s.end, character: (lines[s.end] ?? '').replace(/\r$/, '').length } },
    selectionRange: { start: { line: s.line, character: 0 }, end: { line: s.line, character: (lines[s.line] ?? '').replace(/\r$/, '').length } },
  }));
});

connection.onDefinition((p) => {
  const doc = documents.get(p.textDocument.uri);
  if (doc) {
    try {
      const data = openedProject(doc.uri, doc.getText(), documents.all());
      const loc = data && definitionAt(data.project, data.relative, doc.getText(), doc.offsetAt(p.position));
      if (data && loc && data.project.sources.has(loc.file)) {
        const uri = data.uriOf(loc.file);
        const target = TextDocument.create(uri, 'mcsim', 0, data.project.sources.get(loc.file)!);
        return { uri, range: { start: target.positionAt(loc.from), end: target.positionAt(loc.to) } };
      }
    } catch { return null; }
  }
  const d = doc && definition(doc.getText(), doc.offsetAt(p.position));
  if (!doc || !d) return null;
  const line = doc.getText().split('\n')[d.line] ?? '';
  return { uri: doc.uri, range: { start: { line: d.line, character: 0 }, end: { line: d.line, character: line.replace(/\r$/, '').length } } };
});

connection.languages.semanticTokens.on((p) => {
  const doc = documents.get(p.textDocument.uri);
  const builder = new SemanticTokensBuilder();
  if (doc) for (const t of highlightTokens(doc.getText())) builder.push(t.line, t.from, t.to - t.from, TOKEN_TYPES.indexOf(TOKEN_OF[t.cls] ?? 'mcsimComment'), 0);
  return builder.build();
});

connection.onCodeAction((p) => {
  const doc = documents.get(p.textDocument.uri);
  if (!doc) return [];
  const lines = findMissingSlash(doc.getText());
  const text = doc.getText().split('\n');
  const edit = (ls: number[]) => ({ changes: { [doc.uri]: ls.map((l) => ({ range: { start: { line: l, character: text[l].length - text[l].trimStart().length }, end: { line: l, character: text[l].length - text[l].trimStart().length } }, newText: '/' })) } });
  const actions: CodeAction[] = [];
  const here = lines.filter((l) => l >= p.range.start.line && l <= p.range.end.line);
  if (here.length) actions.push({ title: here.length === 1 ? 'Add "/" to this line' : `Add "/" to these ${here.length} lines`, kind: CodeActionKind.QuickFix, edit: edit(here) });
  if (lines.length >= MISSING_SLASH_THRESHOLD) actions.push({ title: `Add "/" to all ${lines.length} command lines`, kind: CodeActionKind.QuickFix, isPreferred: true, edit: edit(lines) });
  return actions;
});

connection.onRequest('mcsim/chains', (p: { text: string }) => chainNames(p.text));
connection.onRequest('mcsim/run', (p: { text: string; options: RunOptions }) => runScript(p.text, p.options));
connection.onRequest('mcsim/session', (p: { uri: string; text: string; action: SessionAction; options: SessionOptions; n?: number }) => sessions.act(p.uri, p.text, p.action, p.options, p.n));
connection.onRequest('mcsim/export', (p: { text: string; options: ExportOptions }) => exportScript(p.text, p.options));
const packed = (r: { ok: boolean }): unknown => ('bytes' in r ? { ...r, bytes: Buffer.from(r.bytes as Uint8Array).toString('base64') } : r);
connection.onRequest('mcsim/structureToScript', (p: { base64: string; options: ImportOptions }): unknown => structureToScript(new Uint8Array(Buffer.from(p.base64, 'base64')), p.options));
connection.onRequest('mcsim/sceneToMcstructure', (p: { text: string }) => packed(sceneToMcstructure(p.text)));
connection.onRequest('mcsim/sceneToBdx', (p: { text: string; options: BdxOptions }) => packed(sceneToBdx(p.text, p.options)));
connection.onRequest('mcsim/views', (p: { uri: string; text: string }) => {
  const sim = sessions.get(p.uri)?.world;
  const session = sessions.get(p.uri);
  return sim && session ? { world: worldNodes(sim), profile: profileNodes(sim, session.text) } : null;
});
connection.onRequest('mcsim/tests', (p: { text: string }) => tests(p.text));
connection.onRequest('mcsim/runTests', (p: { uri?: string; text: string; only?: string[] }) => {
  const data = p.uri && openedProject(p.uri, p.text, documents.all());
  return data ? projectTests(data, p.only) : runAll(p.text, p.only);
});

documents.listen(connection);
connection.listen();
