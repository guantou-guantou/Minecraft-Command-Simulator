import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { api, open, sleep as sleepFor, test, until, workspaceUri } from './harness.ts';

const run = <T>(command: string, ...args: unknown[]) => vscode.commands.executeCommand<T>(command, ...args);
const untitled = (content: string, language = 'mcsim') => vscode.workspace.openTextDocument({ language, content });
const text = (c: vscode.MarkdownString | vscode.MarkedString | (vscode.MarkdownString | vscode.MarkedString)[]) =>
  (Array.isArray(c) ? c : [c]).map((x) => (typeof x === 'string' ? x : x.value)).join('\n');

test('the extension activates and .mcsim files get the mcsim language', async () => {
  const editor = await open('a.mcsim');
  assert.equal(editor.document.languageId, 'mcsim');
  assert.ok(await api());
});

test('every command is registered', async () => {
  const all = await vscode.commands.getCommands(true);
  const wanted = [
    'continueLine', 'toggleComment', 'run', 'runAllChains', 'runCommand', 'activate', 'deactivate', 'step', 'advance', 'advance20', 'reset',
    'chooseChains', 'sessionMenu', 'debug', 'exportCommands', 'exportManifest', 'exportFunctions', 'setChains',
  ].map((c) => `mcsim.${c}`);
  assert.deepEqual(wanted.filter((c) => !all.includes(c)), []);
});

test('diagnostics underline the exact words', async () => {
  const editor = await open('bad.mcsim');
  const found = await until('diagnostics', () => {
    const d = vscode.languages.getDiagnostics(editor.document.uri);
    return d.length >= 2 && d;
  });
  const dance = found.find((d) => /dance/.test(d.message))!;
  assert.equal(editor.document.getText(dance.range), 'dance');
  assert.equal(dance.severity, vscode.DiagnosticSeverity.Error);
  assert.equal(editor.document.getText(found.find((d) => /Unknown command/.test(d.message))!.range), 'gam');
});

test('completion offers commands and replaces the typed prefix', async () => {
  const doc = await untitled('/gam');
  await vscode.window.showTextDocument(doc);
  const list = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(0, 4));
  const item = list.items.find((i) => (typeof i.label === 'string' ? i.label : i.label.label).startsWith('gamemode'))!;
  assert.ok(item);
  const range = (item.textEdit as vscode.TextEdit).range;
  assert.equal(doc.getText(range), 'gam');
});

test('hover explains a command, also on the continuation line', async () => {
  const editor = await open('a.mcsim');
  const first = await run<vscode.Hover[]>('vscode.executeHoverProvider', editor.document.uri, new vscode.Position(4, 8));
  assert.match(text(first[0].contents), /execute/);
  const second = await run<vscode.Hover[]>('vscode.executeHoverProvider', editor.document.uri, new vscode.Position(5, 13));
  assert.match(text(second[0].contents), /\/say/);
});

test('signature help names the usage and the active parameter', async () => {
  const doc = await untitled('/gamemode ');
  await vscode.window.showTextDocument(doc);
  const help = await run<vscode.SignatureHelp>('vscode.executeSignatureHelpProvider', doc.uri, new vscode.Position(0, 10));
  assert.match(help.signatures[0].label, /^\/gamemode <mode>/);
  assert.equal(help.activeParameter, 1);
});

test('the outline lists chains, functions and tests, and F12 finds a function', async () => {
  const editor = await open('a.mcsim');
  const symbols = await run<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', editor.document.uri);
  const names = symbols.map((s) => `${s.detail}:${s.name}`);
  for (const n of ['chain:a', 'chain:r', 'function:pack/hi', 'test:t1']) assert.ok(names.includes(n), n);
  const doc = await untitled('function f:\n    /say y\n/function f\n');
  await vscode.window.showTextDocument(doc);
  const def = await run<vscode.Location[]>('vscode.executeDefinitionProvider', doc.uri, new vscode.Position(2, 11));
  assert.equal(def[0].range.start.line, 0);
});

test('semantic tokens colour the script', async () => {
  const editor = await open('a.mcsim');
  const tokens = await run<vscode.SemanticTokens>('vscode.provideDocumentSemanticTokens', editor.document.uri);
  assert.ok(tokens.data.length > 0 && tokens.data.length % 5 === 0);
});

test('format document wraps a long execute command with backslashes', async () => {
  const long = `/execute as @a at @s positioned ~ ~1 ~ if entity @e[type=zombie,r=10] unless entity @e[type=creeper,r=10] run say ${'x'.repeat(40)}\n`;
  const doc = await untitled(long);
  await vscode.window.showTextDocument(doc);
  const edits = await run<vscode.TextEdit[]>('vscode.executeFormatDocumentProvider', doc.uri, { tabSize: 4, insertSpaces: true });
  assert.equal(edits.length, 1);
  assert.match(edits[0].newText, /\\\n/);
});

test('Run builds a new world, Advance carries on in it, Activate starts a repeat chain', async () => {
  const editor = await open('a.mcsim');
  await run('mcsim.setChains', ['a']);
  await run('mcsim.run');
  let s = (await api()).state();
  assert.equal(s.tick, 't0');
  assert.equal(s.chains, 'a');
  for (const word of ['one', 'two', 'three']) assert.ok(s.log.some((l) => l.includes('[chat/say]') && l.endsWith(word)), word);
  assert.ok(s.log.some((l) => /^> a\.mcsim/.test(l)));
  await run('mcsim.advance');
  s = (await api()).state();
  assert.equal(s.tick, 't1');
  assert.ok(!s.log.some((l) => l.endsWith('tick')));
  await run('mcsim.setChains', ['r']);
  await run('mcsim.activate');
  await run('mcsim.advance20');
  s = (await api()).state();
  assert.equal(s.tick, 't21');
  assert.equal(s.log.filter((l) => l.endsWith('tick')).length, 20);
  await run('mcsim.reset');
  assert.equal((await api()).state().tick, 't0');
  await run('mcsim.setChains', []);
  assert.equal((await api()).state().chains, 'All chains');
  assert.equal(editor.document.isDirty, false);
});

test('Step runs one command block and says which', async () => {
  await open('a.mcsim');
  await run('mcsim.setChains', ['a']);
  await run('mcsim.reset');
  await run('mcsim.step');
  const s = (await api()).state();
  assert.ok(s.log.some((l) => l === '[step] a[0] line 4: /say one -> ok'), s.log.join('\n'));
  assert.equal(s.tick, 't0+');
  await run('mcsim.setChains', []);
  await run('mcsim.reset');
});

test('Run Command runs the command on the cursor line in the current world', async () => {
  const editor = await open('a.mcsim');
  editor.selection = new vscode.Selection(3, 6, 3, 6);
  await run('mcsim.reset');
  await run('mcsim.runCommand');
  const s = (await api()).state();
  assert.ok(s.log.some((l) => l.startsWith('> a.mcsim | /say one')));
  assert.ok(s.log.some((l) => l.includes('[chat/say]') && l.endsWith('one')));
});

test('exports open the same text as mcsim export and write function files', async () => {
  await open('a.mcsim');
  await run('mcsim.exportCommands', { all: true });
  const commands = vscode.window.activeTextEditor!.document.getText();
  assert.match(commands, /# chain a/);
  assert.match(commands, /^say one$/m);
  await open('a.mcsim');
  await run('mcsim.exportManifest', { chains: ['a'] });
  assert.match(vscode.window.activeTextEditor!.document.getText(), /\[1\] imp \| /);
  await open('a.mcsim');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsim-fn-'));
  await run('mcsim.exportFunctions', { folder: dir });
  await until('the function file', () => fs.existsSync(path.join(dir, 'pack', 'hi.mcfunction')));
  assert.equal(fs.readFileSync(path.join(dir, 'pack', 'hi.mcfunction'), 'utf8'), 'say hi\n');
});

test('a structure file is imported as a script, and a scene is exported as .mcstructure and .bdx', async () => {
  await run('mcsim.importStructure', { file: workspaceUri('test_structure.mcstructure').fsPath, offset: [0, 0, 0] });
  const imported = vscode.window.activeTextEditor!.document;
  assert.equal(imported.languageId, 'mcsim');
  assert.match(imported.getText(), /^# Converted from test_structure\.mcstructure/);
  await until('no diagnostics in the imported script', async () => (await sleepFor(400), vscode.languages.getDiagnostics(imported.uri).length === 0));
  await open('a.mcsim');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsim-st-'));
  await run('mcsim.exportStructure', { file: path.join(dir, 'scene.mcstructure') });
  await until('the .mcstructure file', () => fs.existsSync(path.join(dir, 'scene.mcstructure')));
  assert.ok(fs.statSync(path.join(dir, 'scene.mcstructure')).size > 100);
  await run('mcsim.exportBdx', { file: path.join(dir, 'scene.bdx') });
  await until('the .bdx file', () => fs.existsSync(path.join(dir, 'scene.bdx')));
  assert.equal(fs.readFileSync(path.join(dir, 'scene.bdx')).subarray(0, 3).toString(), 'BD@');
});

test('the side bar shows the chains with their check boxes, the world and the profile', async () => {
  await open('a.mcsim');
  await run('mcsim.setChains', ['a', 'r']);
  await run('mcsim.refreshViews');
  let v = (await api()).views();
  assert.deepEqual(v.chains.map((n) => [n.label, n.checked]), [['main', false], ['a', true], ['r', true]]);
  assert.match(v.world[0].label + v.world[0].description, /Clock/);
  await run('mcsim.setChains', []);
  await run('mcsim.run');
  await run('mcsim.refreshViews');
  v = (await api()).views();
  assert.ok(v.chains.every((n) => n.checked));
  assert.deepEqual(v.world.map((n) => n.label), ['Clock', 'Scoreboard', 'Entities', 'Blocks']);
  assert.ok(v.world[1].children!.some((n) => n.label === 'n'));
  assert.ok(v.world[2].children!.some((n) => n.label === 'A'));
  const say = v.profile.find((n) => n.label === '/say one');
  assert.ok(say, JSON.stringify(v.profile.map((n) => n.label)));
  assert.equal(say!.line, 3);
  await run('mcsim.reset');
  await run('mcsim.refreshViews');
  const fresh = (await api()).views();
  assert.equal(fresh.world[0].description, 'tick 0');
  assert.deepEqual(fresh.profile.map((n) => n.label), ['No command has run yet']);
});

test('four commands without a slash raise a hint with a quick fix that adds them all', async () => {
  const doc = await untitled('chain a at (0, 0, 0):\n    say 1\n    say 2\n    say 3\n');
  await vscode.window.showTextDocument(doc);
  const edit = new vscode.WorkspaceEdit();
  edit.insert(doc.uri, new vscode.Position(4, 0), '    say 4\n');
  await vscode.workspace.applyEdit(edit);
  const hint = await until('the hint', () => vscode.languages.getDiagnostics(doc.uri).find((d) => d.code === 'missing-slash'));
  assert.equal(hint.severity, vscode.DiagnosticSeverity.Information);
  assert.match(hint.message, /^4 lines look like commands/);
  const actions = await run<vscode.CodeAction[]>('vscode.executeCodeActionProvider', doc.uri, new vscode.Range(1, 0, 1, 0));
  const titles = actions.map((a) => a.title);
  assert.ok(titles.includes('Add "/" to this line'), titles.join(' | '));
  const all = actions.find((a) => a.title === 'Add "/" to all 4 command lines')!;
  assert.ok(all);
  assert.ok(await vscode.workspace.applyEdit(all.edit!));
  assert.equal(doc.getText(), 'chain a at (0, 0, 0):\n    /say 1\n    /say 2\n    /say 3\n    /say 4\n');
  await until('the hint to go away', () => !vscode.languages.getDiagnostics(doc.uri).some((d) => d.code === 'missing-slash'));
});

test('completion inside the rawtext of tellraw offers keys and puts the caret inside the quotes', async () => {
  const doc = await untitled('/tellraw @a {"rawtext":[{');
  await vscode.window.showTextDocument(doc);
  const list = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(0, doc.getText().length));
  const labels = list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
  assert.deepEqual(labels.slice(0, 5), ['text', 'translate', 'with', 'score', 'selector']);
  const text = list.items.find((i) => (typeof i.label === 'string' ? i.label : i.label.label) === 'text')!;
  const edit = text.textEdit as vscode.TextEdit;
  const snippet = (text.insertText as vscode.SnippetString | undefined)?.value ?? edit?.newText;
  assert.equal(snippet, '"text":"$0"');
  const objective = await untitled('/scoreboard objectives add timer dummy\n/tellraw @a {"rawtext":[{"score":{"name":"@s","objective":"');
  await vscode.window.showTextDocument(objective);
  const at = new vscode.Position(1, objective.lineAt(1).text.length);
  const values = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', objective.uri, at);
  assert.deepEqual(values.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label)), ['timer']);
});

test('completion inside the states of a block offers its state names and values, with the quotes handled', async () => {
  const doc = await untitled('/setblock 0 0 0 wooden_door [');
  await vscode.window.showTextDocument(doc);
  const names = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(0, doc.getText().length));
  const labels = names.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label)).sort();
  assert.deepEqual(labels, ['door_hinge_bit', 'minecraft:cardinal_direction', 'open_bit', 'upper_block_bit']);
  const open = names.items.find((i) => (typeof i.label === 'string' ? i.label : i.label.label) === 'open_bit')!;
  assert.equal((open.textEdit as vscode.TextEdit).newText, '"open_bit"=');
  const values = await untitled('/setblock 0 0 0 command_block ["facing_direction"=');
  await vscode.window.showTextDocument(values);
  const list = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', values.uri, new vscode.Position(0, values.getText().length));
  assert.deepEqual(list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label)), ['0', '1', '2', '3', '4', '5']);
});

test('completion inside the components of give offers the four components and the lock modes', async () => {
  const doc = await untitled('/give @s stick 1 0 {');
  await vscode.window.showTextDocument(doc);
  const list = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(0, doc.getText().length));
  const labels = list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
  assert.deepEqual(labels, ['minecraft:can_place_on', 'minecraft:can_destroy', 'minecraft:item_lock', 'minecraft:keep_on_death']);
  const snippet = (list.items[0].insertText as vscode.SnippetString | undefined)?.value ?? (list.items[0].textEdit as vscode.TextEdit).newText;
  assert.equal(snippet.replace(/\\(.)/g, '$1'), '"minecraft:can_place_on":{"blocks":["$0"]}', 'a } in the template is escaped for the snippet and comes back as one');
  const lock = await untitled('/give @s stick 1 0 {"minecraft:item_lock":{"mode":"');
  await vscode.window.showTextDocument(lock);
  const modes = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', lock.uri, new vscode.Position(0, lock.getText().length));
  assert.deepEqual(modes.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label)), ['lock_in_slot', 'lock_in_inventory']);
});

test('completion inside the nbt of a block offers the block entity keys and item ids', async () => {
  const doc = await untitled('block(type=command_block, pos=(0, 0, 0), nbt={');
  await vscode.window.showTextDocument(doc);
  const list = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(0, doc.getText().length));
  const labels = list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
  assert.ok(labels.includes('Command') && labels.includes('TickDelay') && labels.includes('LPCommandMode'));
  const command = list.items.find((i) => (typeof i.label === 'string' ? i.label : i.label.label) === 'Command')!;
  const snippet = (command.insertText as vscode.SnippetString | undefined)?.value ?? (command.textEdit as vscode.TextEdit).newText;
  assert.equal(snippet, 'Command:"$0"');
  const chest = await untitled('block(type=chest, pos=(0, 0, 0), nbt={Items:[{Name:"minecraft:dia');
  await vscode.window.showTextDocument(chest);
  const names = await run<vscode.CompletionList>('vscode.executeCompletionItemProvider', chest.uri, new vscode.Position(0, chest.getText().length));
  assert.ok(names.items.some((i) => (typeof i.label === 'string' ? i.label : i.label.label) === 'minecraft:diamond'));
});

test('log lines that say "line N" become links to the file named in the header', async () => {
  await open('a.mcsim');
  await run('mcsim.reset');
  await run('mcsim.run');
  const doc = await untitled('> a.mcsim | x\nt0 line 3: y\n', 'mcsim-log');
  const links = await run<vscode.DocumentLink[]>('vscode.executeLinkProvider', doc.uri);
  assert.equal(links.length, 1);
  assert.equal(doc.getText(links[0].range), 'line 3');
  assert.equal(links[0].target!.fragment, 'L3');
  assert.ok(links[0].target!.path.endsWith('a.mcsim'));
});

test('a breakpoint stops the debugger before the command, continue finishes the session', async () => {
  const editor = await open('a.mcsim');
  const messages: any[] = [];
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('mcsim', { createDebugAdapterTracker: () => ({ onDidSendMessage: (m) => messages.push(m) }) });
  const bp = new vscode.SourceBreakpoint(new vscode.Location(editor.document.uri, new vscode.Position(6, 0)), true);
  vscode.debug.addBreakpoints([bp]);
  try {
    const started = await vscode.debug.startDebugging(vscode.workspace.workspaceFolders![0], {
      type: 'mcsim', request: 'launch', name: 'integration', program: editor.document.uri.fsPath, chains: ['a'],
    });
    assert.ok(started);
    const stopped = await until('the stop', () => messages.find((m) => m.event === 'stopped'));
    assert.equal(stopped.body.reason, 'breakpoint');
    const session = vscode.debug.activeDebugSession!;
    const trace = await session.customRequest('stackTrace', { threadId: 1 });
    assert.equal(trace.stackFrames[0].line, 7);
    const said = messages.filter((m) => m.event === 'output').map((m) => m.body.output as string);
    assert.ok(said.some((l) => l.includes('two')) && !said.some((l) => l.includes('three')), said.join(''));
    assert.ok(said.every((l) => !l.includes(editor.document.uri.fsPath)));
    const scopes = await session.customRequest('scopes', { frameId: 1 });
    assert.deepEqual(scopes.scopes.map((s: any) => s.name), ['Last step', 'World', 'Scoreboard', 'Entities']);
    await session.customRequest('continue', { threadId: 1 });
    await until('the end of the session', () => messages.find((m) => m.event === 'terminated'));
  } finally {
    vscode.debug.removeBreakpoints([bp]);
    tracker.dispose();
    await vscode.debug.stopDebugging();
  }
});

test('the workspace file exists where the tests expect it', async () => {
  assert.ok(fs.existsSync(workspaceUri('a.mcsim').fsPath));
});
