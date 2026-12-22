import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, zip } from '../src/web/zip.ts';
import { FileRegistry } from '../src/web/files-registry.ts';
import { savePicker, type FileHandle } from '../src/web/fsa.ts';
import { addDoc, emptyDocs, isDirty, restoreDocs, setText, snapshot, type Docs } from '../src/ui/docs.ts';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

/** Reads a stored zip back with its own directory: names, sizes, offsets and checksums. */
function readZip(bytes: Uint8Array): { name: string; text: string }[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(v.getUint32(end, true), 0x06054b50);
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const out: { name: string; text: string }[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    assert.equal(v.getUint32(at, true), 0x02014b50);
    const size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    const name = dec.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    assert.equal(v.getUint32(local, true), 0x04034b50);
    const data = bytes.subarray(local + 30 + nameLen, local + 30 + nameLen + size);
    assert.equal(crc32(data), v.getUint32(at + 16, true));
    out.push({ name, text: dec.decode(data) });
    at += 46 + nameLen;
  }
  return out;
}

test('zip stores text files with UTF-8 names that read back unchanged', () => {
  const files = [{ path: 'a.mcfunction', content: 'say hi\n' }, { path: 'sub/函数.mcfunction', content: 'say 你好\n' }];
  assert.deepEqual(readZip(zip(files)), files.map((f) => ({ name: f.path, text: f.content })));
  assert.deepEqual(readZip(zip([])), []);
});

test('zip output opens with the system unzip tool when there is one', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mccs-zip-'));
  try {
    writeFileSync(join(dir, 'f.zip'), zip([{ path: 'x/y.mcfunction', content: 'say ok\n' }]));
    try {
      execFileSync('unzip', ['-q', join(dir, 'f.zip'), '-d', join(dir, 'out')], { stdio: 'ignore' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return t.skip('no unzip on this system');
      throw e;
    }
    assert.equal(readFileSync(join(dir, 'out/x/y.mcfunction'), 'utf8'), 'say ok\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('kept tabs come back with their text, unsaved state, names and active tab', () => {
  let s: Docs = addDoc(emptyDocs(), 'a', 'web/1/a.mcsim');
  s = addDoc(s, 'b');
  s = setText(s, 2, 'b changed');
  s = addDoc(s, 'c', null, null, 'crlf');
  s = { ...s, activeId: 2 };
  const back = restoreDocs(JSON.parse(JSON.stringify(snapshot(s))));
  assert.deepEqual(back.docs.map((d) => [d.path, d.text, isDirty(d), d.untitled, d.eol]), [
    ['web/1/a.mcsim', 'a', false, 0, 'lf'],
    [null, 'b changed', true, 1, 'lf'],
    [null, 'c', false, 2, 'crlf'],
  ]);
  assert.equal(back.activeId, back.docs[1].id);
  assert.equal(back.nextId, 4);
  assert.equal(back.nextUntitled, 3);
});

test('a damaged store gives an empty start instead of an error', () => {
  for (const bad of [null, undefined, 1, 'x', {}, { version: 2, docs: [] }, { version: 1, docs: 'no' }]) assert.deepEqual(restoreDocs(bad), emptyDocs());
  const mixed = restoreDocs({ version: 1, active: 1, docs: [{ path: 1 }, { path: null, fileName: null, text: 't', savedText: 't', eol: 'lf', untitled: 4 }] });
  assert.deepEqual(mixed.docs.map((d) => d.text), ['t']);
  assert.equal(mixed.activeId, mixed.docs[0].id);
});

test('browser files get unique paths that survive a reload', () => {
  const r = new FileRegistry();
  r.reserve(['web/7/a.mcsim', null, 'other']);
  assert.equal(r.fresh('dir/b.mcsim'), 'web/8/b.mcsim');
  assert.equal(r.fresh('b.mcsim'), 'web/9/b.mcsim');
  assert.equal(r.fresh(''), 'web/10/untitled.mcsim');
});

test('the save picker asks for a new click when the browser says the user gesture has run out', async () => {
  const g = globalThis as { window?: unknown };
  const before = g.window;
  const handle = { kind: 'file', name: 'a.mcsim' } as FileHandle;
  /** Runs savePicker against a browser whose picker gives these results in turn (a string is the name of the error thrown). */
  const run = async (results: (string | FileHandle)[], click: boolean) => {
    let asked = 0;
    const left = [...results];
    g.window = { showSaveFilePicker: async () => {
      const r = left.shift()!;
      if (typeof r === 'string') throw new DOMException('no', r);
      return r;
    } };
    const got = await savePicker('a.mcsim', async () => { asked++; return click; });
    return { got, asked, left: left.length };
  };
  try {
    assert.deepEqual(await run([handle], true), { got: handle, asked: 0, left: 0 });
    assert.deepEqual(await run(['SecurityError', handle], true), { got: handle, asked: 1, left: 0 });
    assert.deepEqual(await run(['SecurityError', handle], false), { got: null, asked: 1, left: 1 });
    assert.deepEqual(await run(['AbortError'], true), { got: null, asked: 0, left: 0 });
    assert.deepEqual(await run(['SecurityError', 'AbortError'], true), { got: null, asked: 1, left: 0 });
    await assert.rejects(run(['SecurityError', 'SecurityError'], true), { name: 'SecurityError' });
  } finally {
    if (before === undefined) delete g.window;
    else g.window = before;
  }
});
