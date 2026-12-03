import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDoc, lineSpans } from '../src/ui/highlight.ts';

/** `text` -> class of every highlighted piece, for every physical line. */
const classes = (doc: string) => {
  const lines = doc.split('\n');
  const info = analyzeDoc(doc);
  return lines.map((l, i) => Object.fromEntries(lineSpans(l, info[i]).map((s) => [l.slice(s.from, s.to), s.cls])));
};

test('the command after execute run is highlighted as a command', () => {
  const [a] = classes('/execute as @a run say hi');
  assert.equal(a.run, 'hl-kw');
  assert.equal(a.say, 'hl-cmd');
  assert.equal(a.hi, undefined);
});

test('the command after run on a continuation line is highlighted', () => {
  const [, b] = classes('/execute positioned 0 0 0 \\\n    run particle minecraft:basic_flame ~ ~ ~');
  assert.equal(b.run, 'hl-kw');
  assert.equal(b.particle, 'hl-cmd');
  assert.equal(b['minecraft:basic_flame'], undefined);
});

test('a slash after run and nested execute run both work', () => {
  const [a] = classes('/execute as @a run /execute at @s run tp ~ ~ ~');
  assert.equal(a.tp, 'hl-cmd');
  assert.equal(a.at, 'hl-kw');
  const slashed = classes('/execute run /say x')[0];
  assert.equal(slashed.say, 'hl-cmd');
});

test('the word after run is not a command outside an execute command', () => {
  const [a] = classes('/say run away');
  assert.equal(a.away, undefined);
  const [b] = classes('/execute run say run away');
  assert.equal(b.say, 'hl-cmd');
  assert.equal(b.away, undefined);
});
