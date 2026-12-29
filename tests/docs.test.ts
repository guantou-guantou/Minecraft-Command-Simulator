import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activate, activeDoc, addDoc, addScriptDoc, closeDoc, closeWelcome, cycle, dirtyLabel, docName, emptyDocs, initialDocs, isDirty, isPristine, markSaved, moveDoc, openFile, setChat, setText, showWelcome,
} from '../src/ui/docs.ts';

const names = (s: ReturnType<typeof initialDocs>) => s.docs.map(docName);

test('new tabs get increasing Untitled numbers and become active', () => {
  let s = initialDocs('a');
  s = addDoc(s, 'b');
  s = addDoc(s, 'c');
  assert.deepEqual(names(s), ['Untitled-1.mcsim', 'Untitled-2.mcsim', 'Untitled-3.mcsim']);
  assert.equal(activeDoc(s)!.text, 'c');
});

test('openFile replaces an untouched untitled tab, otherwise adds one, and focuses duplicates', () => {
  let s = initialDocs('sample');
  s = openFile(s, { path: 'C:\\x\\a.mcsim', content: 'A' });
  assert.deepEqual(names(s), ['a.mcsim']);
  assert.equal(isDirty(activeDoc(s)!), false);
  s = openFile(s, { path: 'C:\\x\\b.mcsim', content: 'B' });
  assert.deepEqual(names(s), ['a.mcsim', 'b.mcsim']);
  s = openFile(s, { path: 'c:\\X\\A.MCSIM', content: 'ignored' });
  assert.equal(s.docs.length, 2);
  assert.equal(docName(activeDoc(s)!), 'a.mcsim');
  assert.equal(activeDoc(s)!.text, 'A');
  s = addDoc(s, 'blank');
  s = setText(s, s.activeId!, 'edited');
  s = openFile(s, { path: 'C:\\x\\c.mcsim', content: 'C' });
  assert.equal(s.docs.length, 4);
  assert.equal(isPristine(s.docs[2]), false);
});

test('openFile with a browser file name (no path) keeps the name', () => {
  const s = openFile(initialDocs('x'), { path: null, name: 'demo.mcsim', content: 'D' });
  assert.deepEqual(names(s), ['demo.mcsim']);
  assert.equal(isPristine(activeDoc(s)!), false);
});

test('closeDoc activates the neighbour, keeps the active tab otherwise, and the last close leaves no tab', () => {
  let s = initialDocs('a');
  s = addDoc(s, 'b');
  s = addDoc(s, 'c');
  const [a, b, c] = s.docs.map((d) => d.id);
  s = activate(s, b);
  s = closeDoc(s, b);
  assert.equal(s.activeId, c);
  s = closeDoc(s, a);
  assert.equal(s.activeId, c);
  s = closeDoc(s, c);
  assert.equal(s.docs.length, 0);
  assert.equal(s.activeId, null);
  assert.equal(activeDoc(s), undefined);
  assert.deepEqual(dirtyLabel(s), { dirty: false, name: '' });
  assert.equal(cycle(s, 1), s);
  assert.equal(closeDoc(s, 999), s);
});

test('the app starts with no file, and opening or adding a file from there makes the first tab', () => {
  const none = emptyDocs();
  assert.equal(none.docs.length, 0);
  assert.equal(none.activeId, null);
  const opened = openFile(none, { path: 'C:\\x\\a.mcsim', content: 'A' });
  assert.deepEqual(names(opened), ['a.mcsim']);
  assert.equal(activeDoc(opened)!.text, 'A');
  assert.deepEqual(names(addDoc(none, '')), ['Untitled-1.mcsim']);
});

test('dirty tracking, saving and the window label', () => {
  let s = initialDocs('a');
  s = addDoc(s, 'b');
  assert.deepEqual(dirtyLabel(s), { dirty: false, name: 'Untitled-2.mcsim' });
  s = setText(s, s.docs[0].id, 'a2');
  assert.deepEqual(dirtyLabel(s), { dirty: true, name: 'Untitled-1.mcsim' });
  s = setText(s, s.docs[1].id, 'b2');
  assert.deepEqual(dirtyLabel(s), { dirty: true, name: '2 documents' });
  s = markSaved(s, s.docs[0].id, 'C:\\p\\one.mcsim', 'a2');
  assert.equal(docName(s.docs[0]), 'one.mcsim');
  assert.equal(isDirty(s.docs[0]), false);
  assert.deepEqual(dirtyLabel(s), { dirty: true, name: 'Untitled-2.mcsim' });
});

test('cycle wraps around and moveDoc reorders', () => {
  let s = initialDocs('a');
  s = addDoc(s, 'b');
  s = addDoc(s, 'c');
  const ids = s.docs.map((d) => d.id);
  assert.equal(cycle(s, 1).activeId, ids[0]);
  assert.equal(cycle(activate(s, ids[0]), -1).activeId, ids[2]);
  assert.deepEqual(moveDoc(s, ids[2], 0).docs.map((d) => d.id), [ids[2], ids[0], ids[1]]);
  assert.deepEqual(moveDoc(s, ids[0], 99).docs.map((d) => d.id), [ids[1], ids[2], ids[0]]);
});
test('the line ending of an opened file is kept per document', () => {
  let s = initialDocs('x');
  s = openFile(s, { path: 'C:\\a.mcsim', content: 'A', eol: 'crlf' });
  assert.equal(activeDoc(s)!.eol, 'crlf');
  s = addDoc(s, 'new');
  assert.equal(activeDoc(s)!.eol, 'lf');
  s = openFile(s, { path: 'C:\\b.mcsim', content: 'B' });
  assert.equal(activeDoc(s)!.eol, 'lf');
});

test('Welcome is a singleton, has no document and does not consume an untitled number', () => {
  const s = showWelcome(emptyDocs());
  assert.equal(showWelcome(s), s);
  assert.equal(activeDoc(s), undefined);
  assert.deepEqual(dirtyLabel(s), { dirty: false, name: '' });
  const script = addDoc(s, '');
  assert.deepEqual(names(script), ['Untitled-1.mcsim']);
  assert.ok(script.welcome);
  assert.deepEqual(closeWelcome(s), emptyDocs());
});

test('opening an example or file from Welcome never overwrites a background blank script', () => {
  const s = showWelcome(initialDocs(''));
  const example = addScriptDoc(s, '/say hello');
  assert.deepEqual(names(example), ['Untitled-1.mcsim', 'Untitled-2.mcsim']);
  assert.equal(isDirty(activeDoc(example)!), true);
  const f = { path: '/work/a.mcsim', content: '/say hi' };
  const opened = openFile(s, f);
  assert.equal(opened.docs.length, 2);
  const edited = setText(opened, opened.activeId!, '/say changed');
  const again = openFile(showWelcome(edited), f);
  assert.equal(again.docs.length, 2);
  assert.equal(activeDoc(again)?.text, '/say changed');
});

test('cycling includes Welcome and closing it returns to the previous script', () => {
  const s = showWelcome(addDoc(initialDocs('a'), 'b'));
  assert.equal(cycle(s, 1).activeId, 1);
  assert.equal(cycle(s, -1).activeId, 2);
  assert.equal(cycle(cycle(s, 1), -1).activeId, null);
  assert.equal(closeWelcome(s).activeId, 2);
  assert.equal(closeWelcome(closeDoc(s, 2)).activeId, 1);
  const active = closeWelcome(activate(s, 1));
  assert.equal(active.activeId, 1);
  assert.equal(cycle(active, -1).activeId, 2);
});

test('closing scripts keeps Welcome only when open and never hides unsaved conversations', () => {
  const s = showWelcome(setChat(initialDocs(''), 1, [{ role: 'user', content: 'hello' }]));
  assert.equal(activeDoc(s), undefined);
  assert.deepEqual(dirtyLabel(s), { dirty: true, name: 'Untitled-1.mcsim', chat: true });
  const remaining = closeDoc(activate(s, 1), 1);
  assert.ok(remaining.welcome);
  assert.equal(remaining.activeId, null);
  assert.equal(closeDoc(closeWelcome(s), 1).welcome, null);
});
