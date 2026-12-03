import {
  CompletionItemKind, createConnection, DiagnosticSeverity, MarkupKind, ProposedFeatures, TextDocuments, TextDocumentSyncKind,
  type CompletionItem, type InitializeResult,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { completions, format, hover, problems, runAll, signatures, tests } from './service.ts';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const KINDS: Record<string, CompletionItemKind> = {
  command: CompletionItemKind.Function, keyword: CompletionItemKind.Keyword, value: CompletionItemKind.Value,
  variable: CompletionItemKind.Variable, param: CompletionItemKind.Property,
};

connection.onInitialize((): InitializeResult => ({
  capabilities: {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    completionProvider: { triggerCharacters: ['/', ' ', '@', '[', '(', ',', '='] },
    hoverProvider: true,
    signatureHelpProvider: { triggerCharacters: [' ', '(', ','], retriggerCharacters: [' ', ','] },
    documentFormattingProvider: true,
  },
}));

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function validate(doc: TextDocument): void {
  const text = doc.getText();
  connection.sendDiagnostics({
    uri: doc.uri,
    version: doc.version,
    diagnostics: problems(text).map((p) => ({
      range: { start: doc.positionAt(p.from), end: doc.positionAt(p.to) },
      message: p.message,
      severity: DiagnosticSeverity.Error,
      source: 'mcsim',
    })),
  });
}

documents.onDidChangeContent((e) => {
  clearTimeout(timers.get(e.document.uri));
  timers.set(e.document.uri, setTimeout(() => validate(e.document), 250));
});
documents.onDidClose((e) => {
  clearTimeout(timers.get(e.document.uri));
  timers.delete(e.document.uri);
  connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
});

connection.onCompletion((p) => {
  const doc = documents.get(p.textDocument.uri);
  if (!doc) return [];
  const c = completions(doc.getText(), doc.offsetAt(p.position));
  const range = { start: doc.positionAt(c.from), end: doc.positionAt(c.to) };
  return c.items.map((it, i): CompletionItem => ({
    label: it.label,
    kind: KINDS[it.kind],
    detail: it.detail,
    sortText: String(i).padStart(5, '0'),
    filterText: it.insert,
    textEdit: { range, newText: it.insert },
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

connection.onRequest('mcsim/tests', (p: { text: string }) => tests(p.text));
connection.onRequest('mcsim/runTests', (p: { text: string; only?: string[] }) => runAll(p.text, p.only));

documents.listen(connection);
connection.listen();
