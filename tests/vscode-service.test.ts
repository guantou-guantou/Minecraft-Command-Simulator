import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completions, format, hover, problems, runAll, signatures, tests } from '../vscode/src/service.ts';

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

test('completions offer the entity names declared in the script', () => {
  const { text, offset } = at('zed = ent(type=zombie, pos=(0, 0, 0), name=Zed)\n/kill Z|');
  assert.ok(completions(text, offset).items.some((i) => i.label === 'Zed'));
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
