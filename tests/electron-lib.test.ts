import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const lib = createRequire(import.meta.url)('../electron/lib.cjs') as {
  pickFileArg(argv: string[], cwd: string): string | null;
  atomicWrite(fs: unknown, file: string, content: string): void;
  decodeText(raw: string): { content: string; eol: 'lf' | 'crlf' };
  encodeText(content: string, eol: 'lf' | 'crlf'): string;
  windowOptions(saved: unknown, areas: { x: number; y: number; width: number; height: number }[]): { width: number; height: number; x?: number; y?: number; maximized: boolean };
};

test('pickFileArg accepts .mcsim and .txt scripts', () => {
  assert.equal(lib.pickFileArg(['app', '--flag', 'a.TXT'], 'C:\\w'), path.resolve('C:\\w', 'a.TXT'));
  assert.equal(lib.pickFileArg(['app', 'b.mcsim'], 'C:\\w'), path.resolve('C:\\w', 'b.mcsim'));
  assert.equal(lib.pickFileArg(['app', 'c.png', '-x.txt'], 'C:\\w'), null);
});

test('atomicWrite replaces the file and leaves no temporary file behind', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsim-'));
  const file = path.join(dir, 'a.mcsim');
  fs.writeFileSync(file, 'old');
  lib.atomicWrite(fs, file, 'new');
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(dir), ['a.mcsim']);
  assert.throws(() => lib.atomicWrite(fs, path.join(dir, 'missing', 'x.mcsim'), 'x'));
  assert.deepEqual(fs.readdirSync(dir), ['a.mcsim']);
  fs.rmSync(dir, { recursive: true });
});

test('decodeText strips a BOM and normalises line endings; encodeText restores them', () => {
  assert.deepEqual(lib.decodeText('\ufeffa\r\nb\r\n'), { content: 'a\nb\n', eol: 'crlf' });
  assert.deepEqual(lib.decodeText('a\nb'), { content: 'a\nb', eol: 'lf' });
  assert.equal(lib.decodeText('a\rb').content, 'a\nb');
  assert.equal(lib.encodeText('a\nb\n', 'crlf'), 'a\r\nb\r\n');
  assert.equal(lib.encodeText('a\nb', 'lf'), 'a\nb');
  assert.equal(lib.encodeText('a\r\nb', 'crlf'), 'a\r\nb');
});

test('windowOptions keeps a visible window and drops positions outside every display', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  assert.deepEqual(lib.windowOptions(null, screens), { width: 1400, height: 900, maximized: false });
  assert.deepEqual(lib.windowOptions({ x: 100, y: 50, width: 1000, height: 700, maximized: true }, screens), { x: 100, y: 50, width: 1000, height: 700, maximized: true });
  assert.equal(lib.windowOptions({ x: 5000, y: 50, width: 1000, height: 700 }, screens).x, undefined);
  assert.equal(lib.windowOptions({ x: -990, y: 50, width: 1000, height: 700 }, screens).x, undefined);
  assert.equal(lib.windowOptions({ x: -400, y: 50, width: 1000, height: 700 }, screens).x, -400);
  const small = lib.windowOptions({ width: 100, height: 100 }, screens);
  assert.deepEqual([small.width, small.height], [900, 600]);
  const huge = lib.windowOptions({ width: 9000, height: 9000 }, screens);
  assert.deepEqual([huge.width, huge.height], [1920, 1040]);
  assert.equal(lib.windowOptions({ x: 'a', y: 1, width: 1000, height: 700 }, screens).x, undefined);
  assert.equal(lib.windowOptions({ x: 1500, y: 0, width: 1000, height: 700 }, [...screens, { x: 1920, y: 0, width: 1280, height: 1024 }]).x, 1500);
});
test('diagnosticsText lists versions, memory, paths, graphics and problems, and nothing else', () => {
  const text = (lib as unknown as { diagnosticsText(i: Record<string, unknown>): string }).diagnosticsText({
    created: '2026-11-30T00:00:00Z', appVersion: '0.4.3', packaged: true, electron: '45.3.2', chrome: '146', node: '24', v8: '14',
    platform: 'win32', arch: 'x64', osRelease: '10.0.26200', locale: 'zh-CN', totalMem: 8 * 1073741824, freeMem: 536870912, rss: 400 * 1048576,
    execPath: 'C:\\x\\app.exe', appPath: 'C:\\x\\resources\\app', portable: true, portableDir: 'D:\\tools', tmpDir: 'C:\\Temp', userData: 'C:\\u',
    runAsNode: false, gpuStatus: { webgl: 'enabled', gpu_compositing: 'disabled_software' }, gpuDevices: [{ vendorId: 4318, deviceId: 7, driverVersion: '1.2', active: true }],
    problems: [{ time: 't1', kind: 'error', text: 'boom' }], apiKey: 'sk-secret-value', script: '/say private',
  });
  for (const part of ['0.4.3 (packaged)', 'Electron 45.3.2, Chromium 146', 'total 8192 MB, free 512 MB, this program 400 MB', 'portable launcher: yes (folder D:\\tools)', 'webgl: enabled', '(active)', '[error] boom', 'ELECTRON_RUN_AS_NODE is set in this process: no']) assert.ok(text.includes(part), part);
  assert.ok(!text.includes('sk-secret-value') && !text.includes('/say private'));
  assert.ok((lib as unknown as { diagnosticsText(i: Record<string, unknown>): string }).diagnosticsText({}).includes('Latest problems (0):'));
});
