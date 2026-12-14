import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnose } from '../src/diagnose.ts';
import { mergeDiagnostics } from '../src/language/diagnostics.ts';

test('a lone slash is reported once, with its position', () => {
  const { all } = diagnose('/');
  assert.equal(all.length, 1);
  assert.equal(all[0].message, 'Empty command');
  assert.deepEqual(all[0].span, { from: 0, to: 1 });
});

test('a problem without a span is dropped when the same one has a span; different spans stay', () => {
  const merged = mergeDiagnostics(
    [{ line: 2, message: 'x' }, { line: 1, message: 'y' }],
    [{ line: 2, message: 'x', span: { from: 5, to: 6 } }, { line: 2, message: 'x', span: { from: 8, to: 9 } }, { line: 2, message: 'x', span: { from: 8, to: 9 } }],
  );
  assert.deepEqual(merged.map((d) => `${d.line}:${d.message}:${d.span?.from ?? '-'}`), ['1:y:-', '2:x:5', '2:x:8']);
});

test('exact repeats without spans collapse to one', () => {
  assert.equal(mergeDiagnostics([{ line: 1, message: 'a' }], [{ line: 1, message: 'a' }]).length, 1);
});
