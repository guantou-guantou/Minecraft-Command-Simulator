import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MISSING_SLASH_THRESHOLD, addSlashes, findMissingSlash } from '../src/language/missing-slash.ts';

test('commands pasted without the slash are found, with their line numbers', () => {
  const text = 'say hi\n/say fine\n  tp @s 0 64 0\ngamemode creative @a\n\ngive @s diamond 3\n';
  assert.deepEqual(findMissingSlash(text), [0, 2, 3, 5]);
  assert.equal(MISSING_SLASH_THRESHOLD, 4);
});

test('declarations, headers, comments, continuations and gate words are not commands', () => {
  const text = [
    'a = ent(type=player, pos=(0, 0, 0))',
    'fill(type=stone, from=(0, 0, 0), to=(1, 1, 1))',
    'time = (0, 0, 0)',
    'function f:',
    '    /say y',
    'chain c at (0, 0, 0):',
    '    if:',
    '        /say a',
    '    run:',
    '        say b',
    '# say hidden',
    'test t:',
    '    expect entity @a count == 1',
    '    run c',
    '    tick 5',
    '/execute as @a \\',
    '    run say z',
    'say last # note',
  ].join('\n');
  assert.deepEqual(findMissingSlash(text), [9, 17]);
});

test('addSlashes puts the slash after the indentation, only on the chosen lines, and keeps line endings', () => {
  const text = 'say a\r\n    tp @s 1 2 3\r\n/say b\r\nsay c';
  assert.equal(addSlashes(text, [0, 1]), '/say a\r\n    /tp @s 1 2 3\r\n/say b\r\nsay c');
  assert.deepEqual(findMissingSlash(addSlashes(text, findMissingSlash(text))), []);
});

test('a script with a block of unslashed commands is fixed in one go', () => {
  const text = 'chain a at (0, 0, 0):\n    say 1\n    say 2\n    say 3\n    say 4\n';
  const lines = findMissingSlash(text);
  assert.equal(lines.length >= MISSING_SLASH_THRESHOLD, true);
  assert.equal(addSlashes(text, lines), 'chain a at (0, 0, 0):\n    /say 1\n    /say 2\n    /say 3\n    /say 4\n');
});
