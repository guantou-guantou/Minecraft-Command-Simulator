import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node';

const server = fileURLToPath(new URL('./dist/server.cjs', import.meta.url));
const proc = spawn(process.execPath, [server, '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
const conn = createMessageConnection(new StreamMessageReader(proc.stdout), new StreamMessageWriter(proc.stdin));
const diagnostics = new Promise((resolve) => conn.onNotification('textDocument/publishDiagnostics', resolve));
conn.listen();
const uri = 'file:///smoke.mcsim';
const text = 'A = ent(type=player, pos=(0.5, 4.0, 0.5), name=A)\n/ride A dance\n/gam\n\ntest t:\n    expect entity @a count == 1\n';
const fail = (m) => { console.error('SMOKE FAIL:', m); proc.kill(); process.exit(1); };
const init = await conn.sendRequest('initialize', { processId: process.pid, rootUri: null, capabilities: {} });
if (!init.capabilities.completionProvider) fail('no completion capability');
await conn.sendNotification('initialized', {});
await conn.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'mcsim', version: 1, text } });
const d = await Promise.race([diagnostics, new Promise((r) => setTimeout(() => r(null), 5000))]);
if (!d || d.diagnostics.length < 1) fail('no diagnostics');
const dance = d.diagnostics.find((x) => x.message && x.range.start.line === 1);
if (!dance || dance.range.start.character !== 8) fail('wrong diagnostic range ' + JSON.stringify(d.diagnostics));
const comp = await conn.sendRequest('textDocument/completion', { textDocument: { uri }, position: { line: 2, character: 4 } });
if (!comp.some((i) => i.label.startsWith('gamemode'))) fail('no gamemode completion');
if (comp[0].textEdit.range.start.character !== 1) fail('wrong completion range');
const hov = await conn.sendRequest('textDocument/hover', { textDocument: { uri }, position: { line: 2, character: 2 } });
const sig = await conn.sendRequest('textDocument/signatureHelp', { textDocument: { uri }, position: { line: 2, character: 4 } });
const tokens = await conn.sendRequest('textDocument/semanticTokens/full', { textDocument: { uri } });
if (!tokens.data.length || tokens.data.length % 5) fail('no semantic tokens');
const syms = await conn.sendRequest('textDocument/documentSymbol', { textDocument: { uri } });
if (syms.length !== 1 || syms[0].name !== 't' || syms[0].range.start.line !== 4) fail('symbols ' + JSON.stringify(syms));
const ran = await conn.sendRequest('mcsim/run', { text, options: { file: '/smoke.mcsim', noChains: true, commands: ['/say hi'] } });
if (!ran.ok || !ran.lines.includes('t0 [chat/say] hi')) fail('run ' + JSON.stringify(ran));
const chains = await conn.sendRequest('mcsim/chains', { text });
if (!chains.includes('main')) fail('chains ' + JSON.stringify(chains));
const tests = await conn.sendRequest('mcsim/tests', { text });
const res = await conn.sendRequest('mcsim/runTests', { text });
if (tests[0]?.name !== 't' || res[0]?.passed !== true) fail('tests ' + JSON.stringify([tests, res]));
console.log('SMOKE OK', JSON.stringify({ diagnostics: d.diagnostics.length, completions: comp.length, hover: !!hov, signature: sig?.signatures?.[0]?.label, tests: tests.length, tokens: tokens.data.length / 5, symbols: syms.length }));
// Open a project dependency, resolve a symbol in another file, then edit in memory.
const arena = new URL('../examples/arena/', import.meta.url);
const combat = new URL('src/combat.mcsim', arena);
const source = readFileSync(combat, 'utf8');
const testFile = new URL('tests/combat.mcsim', arena);
await conn.sendNotification('textDocument/didOpen', {
  textDocument: { uri: combat.href, languageId: 'mcsim', version: 1, text: source },
});
const location = await conn.sendRequest('textDocument/definition', {
  textDocument: { uri: combat.href }, position: { line: 0, character: 20 },
});
if (location?.uri !== new URL('src/scene.mcsim', arena).href || location.range.start.line !== 0)
  fail('project definition ' + JSON.stringify(location));
const arenaResults = await conn.sendRequest('mcsim/runTests', { uri: testFile.href, text: readFileSync(testFile, 'utf8') });
if (arenaResults.length !== 2 || arenaResults.some((r) => !r.passed)) fail('project tests');
const edited = new Promise((resolve) => conn.onNotification('textDocument/publishDiagnostics', (p) => {
  if (p.uri === combat.href && p.version === 2) resolve(p.diagnostics);
}));
await conn.sendNotification('textDocument/didChange', {
  textDocument: { uri: combat.href, version: 2 }, contentChanges: [{ text: source.replace('gatePos', 'missingPosition') }],
});
const issues = await Promise.race([edited, new Promise((r) => setTimeout(() => r(null), 5000))]);
if (!issues?.some((d) => d.range.start.line === 0 && d.message.includes('missingPosition'))) fail('project overlay ' + JSON.stringify(issues));
console.log('SMOKE PROJECT OK');
await conn.sendRequest('shutdown');
await conn.sendNotification('exit');
await new Promise((resolve) => proc.once('exit', resolve));
conn.dispose();

// the debug adapter, over stdio
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'mcsim-'));
const script = join(dir, 'd.mcsim');
writeFileSync(script, 'chain a at (0, 0, 0):\n    /say one\n    /say two\n');
const dbg = spawn(process.execPath, [fileURLToPath(new URL('./dist/debug.cjs', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = Buffer.alloc(0);
const inbox = [];
dbg.stdout.on('data', (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    const len = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString())[1]);
    if (buf.length < end + 4 + len) return;
    inbox.push(JSON.parse(buf.subarray(end + 4, end + 4 + len).toString()));
    buf = buf.subarray(end + 4 + len);
  }
});
let seq = 1;
const dap = (command, args = {}) => {
  const body = JSON.stringify({ seq: seq++, type: 'request', command, arguments: args });
  dbg.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const until = async (test, what) => {
  for (let i = 0; i < 100; i++) {
    const hit = inbox.find(test);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 50));
  }
  fail('debug adapter: no ' + what + ' ' + JSON.stringify(inbox));
};
dap('initialize');
await until((m) => m.event === 'initialized', 'initialized event');
dap('launch', { program: script });
dap('setBreakpoints', { source: { path: script }, breakpoints: [{ line: 3 }] });
dap('configurationDone');
const stopped = await until((m) => m.event === 'stopped', 'stopped event');
if (stopped.body.reason !== 'breakpoint') fail('debug stop reason ' + stopped.body.reason);
dap('stackTrace', { threadId: 1 });
const trace = await until((m) => m.command === 'stackTrace', 'stack trace');
if (trace.body.stackFrames[0].line !== 3) fail('debug frame ' + JSON.stringify(trace.body));
dap('continue', { threadId: 1 });
await until((m) => m.event === 'terminated', 'terminated event');
dap('disconnect');
await until((m) => m.command === 'disconnect', 'disconnect response');
await new Promise((resolve) => dbg.once('exit', resolve));
console.log('SMOKE DEBUG OK');
