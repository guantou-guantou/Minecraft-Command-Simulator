import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import lib from '../electron/lib.cjs';

const { pickFileArg, addRecent, windowTitle, isTemporary } = lib;

test('pickFileArg: finds a .mcsim or .txt argument, ignores flags, the app path and other files', () => {
  const cwd = path.resolve('/work');
  assert.equal(pickFileArg(['app.exe'], cwd), null);
  assert.equal(pickFileArg(['app.exe', '.'], cwd), null);
  assert.equal(pickFileArg(['app.exe', '--flag', 'notes.txt'], cwd), path.resolve(cwd, 'notes.txt'));
  assert.equal(pickFileArg(['app.exe', 'image.png'], cwd), null);
  assert.equal(pickFileArg(['app.exe', 'demo.mcsim'], cwd), path.resolve(cwd, 'demo.mcsim'));
  assert.equal(pickFileArg(['app.exe', '--x=1', 'DEMO.MCSIM'], cwd), path.resolve(cwd, 'DEMO.MCSIM'));
  assert.equal(pickFileArg(['electron', '.', path.resolve('/a/b.mcsim')], cwd), path.resolve('/a/b.mcsim'));
});

test('addRecent: newest first, no duplicates (case-insensitive), capped', () => {
  assert.deepEqual(addRecent([], 'a'), ['a']);
  assert.deepEqual(addRecent(['a', 'b'], 'b'), ['b', 'a']);
  assert.deepEqual(addRecent(['C:\\X\\a.mcsim', 'b'], 'c:\\x\\A.MCSIM'), ['c:\\x\\A.MCSIM', 'b']);
  const many = Array.from({ length: 3 }, (_, i) => `f${i}`);
  assert.equal(addRecent(many, 'new').length, 3);
  assert.equal(addRecent(many, 'new')[0], 'new');
  assert.ok(!addRecent(many, 'new').includes('f2'));
});

test('windowTitle marks unsaved documents', () => {
  assert.equal(windowTitle('a.mcsim', false), 'a.mcsim - MC Command Simulator');
  assert.equal(windowTitle('a.mcsim', true), '* a.mcsim - MC Command Simulator');
});

test('isTemporary: files inside a temporary folder are not remembered, other folders with a similar name are', () => {
  const dirs = ['/var/folders/x/T', 'C:\\Users\\me\\AppData\\Local\\Temp'];
  assert.equal(isTemporary('/var/folders/x/T/mcsim-import/scene.bdx', dirs), true);
  assert.equal(isTemporary('/var/folders/x/Tools/a.mcsim', dirs), false);
  assert.equal(isTemporary('c:\\users\\ME\\appdata\\local\\temp\\a.mcsim', dirs), true);
  assert.equal(isTemporary('/home/me/a.mcsim', dirs), false);
});

test('windowTitle with no document is just the app name', () => {
  assert.equal(windowTitle('', false), 'MC Command Simulator');
});
