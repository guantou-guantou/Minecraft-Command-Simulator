import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainNames, commandAt, completions, continueLine, definition, format, highlightTokens, hover, problems, runAll, signatures, exportScript, normalizePick, runScript, symbols, tests, toggleComment } from '../vscode/src/service.ts';

const at = (text: string, marker = '|') => ({ text: text.replace(marker, ''), offset: text.indexOf(marker) });

test('problems underline the exact span, or the whole line when there is none', () => {
  const text = 'A = ent(type=player, pos=(0, 0, 0))\n/say hi\n/ride A dance\n/nosuchcommand 1\n';
  const ps = problems(text);
  assert.ok(ps.length >= 2);
  const dance = ps.find((p) => /dance/.test(text.slice(p.from, p.to)));
  assert.equal(text.slice(dance!.from, dance!.to), 'dance');
  const bad = ps.find((p) => text.slice(p.from, p.to).includes('nosuchcommand'))!;
  assert.ok(bad.to > bad.from);
  assert.deepEqual(problems('/say hi\n'), []);
});

test('problems point at the right physical line after a backslash continuation', () => {
  const text = '/execute as @a \\\n    run ride @s dance\n/say ok\n';
  const ps = problems(text);
  assert.equal(ps.length, 1);
  assert.equal(text.slice(ps[0].from, ps[0].to), 'dance');
});

test('completions offer command names after a slash and replace the typed prefix', () => {
  const { text, offset } = at('/gam|');
  const c = completions(text, offset);
  assert.ok(c.items.some((i) => i.label.startsWith('gamemode')));
  assert.equal(text.slice(c.from, c.to), 'gam');
});

test('completions offer player names as targets, but not the names of other entities', () => {
  // A bare name only ever means a player (probe pack 03, D11).
  const offered = (type: string) => {
    const { text, offset } = at(`zed = ent(type=${type}, pos=(0, 0, 0), name=Zed)\n/kill Z|`);
    return completions(text, offset).items.some((i) => i.label === 'Zed');
  };
  assert.deepEqual([offered('player'), offered('zombie')], [true, false]);
});

test('hover explains a command word', () => {
  const text = '/gamemode creative @a\n';
  const h = hover(text, 3)!;
  assert.equal(text.slice(h.from, h.to), 'gamemode');
  assert.equal(h.lines[0], '/gamemode');
  assert.equal(hover(text, text.length), null);
});

test('signatures list the usages with the active parameter', () => {
  const { text, offset } = at('/gamemode |');
  const s = signatures(text, offset);
  assert.ok(s.length >= 1);
  assert.match(s[0].label, /^\/gamemode <mode>/);
  const [from, to] = s[0].parameters[1];
  assert.equal(s[0].label.slice(from, to), '<mode>');
  assert.equal(s[0].active, 1);
});

test('signatures describe a declaration being typed', () => {
  const { text, offset } = at('a = ent(type=zombie, |');
  const s = signatures(text, offset);
  assert.equal(s.length, 1);
  assert.match(s[0].label, /^ent\(/);
  assert.equal(s[0].parameters.length > 2, true);
});

test('tests are found with their header line and can be run', () => {
  const text = 'A = ent(type=player, pos=(0.5, 4.0, 0.5), name=A)\n\ntest first:\n    expect entity @a count == 1\n\ntest second:\n    expect entity @a count == 5\n';
  assert.deepEqual(tests(text), [{ name: 'first', line: 2 }, { name: 'second', line: 5 }]);
  const all = runAll(text);
  assert.deepEqual(all.map((r) => [r.name, r.passed]), [['first', true], ['second', false]]);
  assert.deepEqual(runAll(text, ['second']).map((r) => r.name), ['second']);
});

test('format wraps a long execute command and leaves short lines alone', () => {
  assert.equal(format('/say hi\n'), '/say hi\n');
  const long = `/execute as @a at @s positioned ~ ~1 ~ if entity @e[type=zombie,r=10] unless entity @e[type=creeper,r=10] run say ${'x'.repeat(40)}\n`;
  assert.match(format(long), /\\\n/);
});

const CONT = 'A = ent(type=player, pos=(0.5, 4.0, 0.5), name=A)\n/execute as @a \\\n    run say hi\n\nfunction f:\n    /say y\n\nchain c at (0, 0, 0):\n    /say x\n\ntest t1:\n    expect entity @a count == 1\n    expect entity @a count == 2\n';

test('hover works on the continuation line of a command', () => {
  const text = '/execute as @a \\\n    run gamemode creative @a\n';
  const h = hover(text, text.indexOf('gamemode') + 2)!;
  assert.equal(text.slice(h.from, h.to), 'gamemode');
  assert.equal(h.lines[0], '/gamemode');
  const arg = hover(text, text.indexOf('creative') + 1)!;
  assert.equal(text.slice(arg.from, arg.to), 'creative');
  assert.equal(hover(text, text.indexOf('run') - 2), null);
});

test('block and test lines are the lines shown in the editor, also after a continued command', () => {
  assert.deepEqual(tests(CONT), [{ name: 't1', line: 10 }]);
  const r = runAll(CONT)[0];
  assert.deepEqual(r.failures.map((f) => f.line), [12]);
  assert.equal(r.line, 10);
  assert.deepEqual(symbols(CONT).map((s) => [s.kind, s.name, s.line, s.end]), [['function', 'f', 4, 5], ['chain', 'c', 7, 8], ['test', 't1', 10, 12]]);
});

test('definition jumps from /function and test run to the declaration', () => {
  const text = 'function f:\n    /say y\n\nchain c at (0, 0, 0):\n    /say x\n\n/function f\ntest t:\n    activate c\n';
  assert.equal(definition(text, text.indexOf('/function f\ntest') + 11)?.line, 0);
  assert.equal(definition(text, text.indexOf('activate c') + 10)?.line, 3);
  assert.equal(definition(text, 2), null);
});

test('continueLine adds a backslash and indents once, then keeps the indent', () => {
  const first = continueLine('/execute as @a', 14);
  assert.equal(first.text, ' \\\n    ');
  const text = '/execute as @a \\\n    run say';
  const second = continueLine(text, text.length);
  assert.equal(second.text, ' \\\n    ');
  const spaced = continueLine('/say a ', 7);
  assert.equal(spaced.text, '\\\n    ');
});

test('toggleComment comments a whole continued command', () => {
  const text = '/execute as @a \\\n    run say hi\n/say b\n';
  const e = toggleComment(text, 2, 2)!;
  assert.equal(e.text, '# /execute as @a \\\n#     run say hi');
});

test('highlight tokens: the command after run, the backslash, and no overlaps', () => {
  const text = '/execute positioned 0 0 0 \\\n    run particle minecraft:basic_flame ~ ~ ~\n';
  const t = highlightTokens(text);
  const of = (line: number, word: string) => t.find((x) => x.line === line && text.split('\n')[line].slice(x.from, x.to) === word)?.cls;
  assert.equal(of(1, 'particle'), 'hl-cmd');
  assert.equal(of(0, '\\'), 'hl-cont');
  for (const line of [0, 1]) {
    const row = t.filter((x) => x.line === line);
    row.slice(1).forEach((x, i) => assert.ok(x.from >= row[i].to));
  }
});

const RUN = 'A = ent(type=player, pos=(0.5, 4.0, 0.5), name=A)\n/scoreboard objectives add n dummy\nchain one at (0, 0, 0):\n    /execute as @a \\\n        run say hi\nchain two at (0, 5, 0):\n    /say two\n    /nosuchcommand\n';

test('runScript names every line by its physical line, and runs the first chain when none is named', () => {
  assert.deepEqual(runScript(RUN, { file: 'f' }).lines.filter((l) => l.includes('[chat/say]')), []);
  const r = runScript(RUN, { file: '/p/s.mcsim', chains: ['one'] });
  assert.equal(r.ok, true);
  assert.ok(r.lines.some((l) => l.includes('[chat/say] [A] hi')));
  assert.ok(r.lines.every((l) => !/\btwo\b/.test(l.replace('/p/s.mcsim', ''))));
  assert.ok(r.lines.some((l) => /^t0 line 4: /.test(l)), r.lines.join('\n'));
  assert.ok(r.lines.every((l) => !l.includes('/p/s.mcsim')));
});

test('runScript picks chains, reports command errors with their line, and refuses broken scripts', () => {
  const r = runScript(RUN, { file: 'f', chains: ['two'] });
  assert.equal(r.ok, false);
  assert.equal(r.errors, 1);
  assert.ok(r.lines.some((l) => /\[block\/error\].*\(line 8\)$/.test(l)), r.lines.join('\n'));
  assert.equal(runScript(RUN, { file: 'f', all: true }).errors, 1);
  assert.deepEqual(runScript(RUN, { file: 'f', chains: ['zzz'] }).lines, ['No such chain: zzz']);
  const broken = runScript('chain a at (0, 0, 0):\n    ???\n', { file: 'f' });
  assert.equal(broken.ok, false);
  assert.match(broken.lines[0], /^line \d+: /);
});

test('runScript can advance ticks, run only commands, and print the state', () => {
  const REP = 'chain r at (0, 0, 0):\n    cb(mode=rep, power=always_on)\n    /say tick\n';
  const says = (n: number) => runScript(REP, { file: 'f', ticks: n, chains: ['r'] }).lines.filter((l) => l.includes('[chat/say]')).length;
  assert.deepEqual([says(0), says(3)], [1, 3]);
  const only = runScript(RUN, { file: 'f', noChains: true, commands: ['/say direct'] });
  assert.deepEqual(only.lines.filter((l) => l.includes('[chat/say]')), ['t0 [chat/say] direct']);
  assert.match(runScript(RUN, { file: 'f', noChains: true, commands: ['/say x'], state: true }).lines.at(-1)!, /"entities"/);
});

test('commandAt finds the command on the line, also across a continuation', () => {
  const text = '/say a\n/execute as @a \\\n    run say b\n# note\n';
  assert.deepEqual(commandAt(text, 3), { command: '/say a', line: 0 });
  assert.deepEqual(commandAt(text, text.indexOf('run')), { command: '/execute as @a run say b', line: 1 });
  assert.equal(commandAt(text, text.indexOf('# note')), null);
  assert.deepEqual(chainNames(RUN), ['main', 'one', 'two']);
});

const EXP = 'function pack/hi:\n    /say hi\n\nchain a at (0, 0, 0):\n    /say one\n    /function pack/hi\nchain b at (0, 5, 0):\n    /say two\n';

test('exportScript gives the same text as mcsim export, one chain or many', async () => {
  const { exportAllCommands, exportAllManifest } = await import('../src/export.ts');
  const { parse } = await import('../src/language/parser.ts');
  const program = parse(EXP);
  const a = program.chains.filter((c) => c.name === 'a');
  const r = exportScript(EXP, { format: 'commands', chains: ['a'] });
  assert.equal(r.text, exportAllCommands(a));
  assert.match(r.warning!, /pack\/hi/);
  const all = exportScript(EXP, { format: 'manifest', all: true });
  assert.equal(all.text, exportAllManifest(program.chains));
  assert.equal(exportScript('/say x\n', { format: 'commands' }).warning, undefined);
});

test('exportScript writes function files, and refuses broken scripts, unknown chains and no functions', () => {
  const f = exportScript(EXP, { format: 'functions' });
  assert.deepEqual(f.files, [{ path: 'pack/hi.mcfunction', content: 'say hi\n' }]);
  assert.equal(exportScript('chain a at (0, 0, 0):\n    /say x\n', { format: 'functions' }).ok, false);
  assert.match(exportScript(EXP, { format: 'commands', chains: ['zzz'] }).error!, /No such chain: zzz/);
  assert.equal(exportScript('chain a at (0, 0, 0):\n    ???\n', { format: 'commands' }).ok, false);
});

test('normalizePick keeps the saved chains that exist and falls back to all', () => {
  const names = ['main', 'a', 'b'];
  assert.deepEqual(normalizePick(undefined, names), { all: true, chains: [], dropped: [] });
  assert.deepEqual(normalizePick([], names), { all: true, chains: [], dropped: [] });
  assert.deepEqual(normalizePick(['a'], names), { all: false, chains: ['a'], dropped: [] });
  assert.deepEqual(normalizePick(['b', 'a'], names), { all: false, chains: ['b', 'a'], dropped: [] });
  assert.deepEqual(normalizePick(['a', 'gone'], names), { all: false, chains: ['a'], dropped: ['gone'] });
  assert.deepEqual(normalizePick(['gone'], names), { all: true, chains: [], dropped: ['gone'] });
  assert.deepEqual(normalizePick(['main', 'a', 'b'], names), { all: true, chains: [], dropped: [] });
});
