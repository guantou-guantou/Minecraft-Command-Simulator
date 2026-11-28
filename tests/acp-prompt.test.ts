import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAcpPrompt, fileUri } from '../src/acp/prompt.ts';

const base = { language: 'en' as const, text: 'make it louder', scriptPath: 'C:\\scratch dir\\Untitled-1.mcsim', embedded: true };

test('the first prompt carries the rules, later ones do not', () => {
  const first = buildAcpPrompt({ ...base, first: true });
  assert.equal(first.length, 1);
  assert.match(first[0].text, /Never use Java Edition syntax/);
  assert.match(first[0].text, /make it louder$/);
  const next = buildAcpPrompt({ ...base, first: false });
  assert.equal(next[0].text, 'make it louder');
});

test('quotes and problems go in front of the question; the script is an embedded resource or plain text', () => {
  const blocks = buildAcpPrompt({ ...base, first: false, quotes: [{ text: '/say hi', fromLine: 2, toLine: 2 }], diagnostics: [{ line: 2, message: 'bad' }], script: '/say hi\n' });
  assert.match(blocks[0].text, /## Quoted lines 2-2\n```\n\/say hi\n```/);
  assert.match(blocks[0].text, /- line 2: bad/);
  assert.deepEqual(blocks[1], { type: 'resource', resource: { uri: 'file:///C:/scratch%20dir/Untitled-1.mcsim', mimeType: 'text/plain', text: '/say hi\n' } });
  const plain = buildAcpPrompt({ ...base, first: false, script: '/say hi\n', embedded: false });
  assert.equal(plain[1].type, 'text');
  assert.match(plain[1].text, /Current script \(C:\\scratch dir\\Untitled-1\.mcsim\)/);
  assert.equal(buildAcpPrompt({ ...base, first: false }).length, 1);
});

test('file URIs for Windows and POSIX paths', () => {
  assert.equal(fileUri('C:\\a b\\c.mcsim'), 'file:///C:/a%20b/c.mcsim');
  assert.equal(fileUri('/home/u/c.mcsim'), 'file:///home/u/c.mcsim');
});