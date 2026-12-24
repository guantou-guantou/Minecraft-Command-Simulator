import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { serverFields } from '../src/plugins/importer/yamlServer.ts';

const require = createRequire(import.meta.url);
const core = require('../electron/importer-core.cjs') as {
  parseImporterYaml: (text: string, yamlFile?: string) => unknown;
  loadImporterYaml: (file: string) => { path: string; name: string; config: Record<string, unknown> };
};

test('importer yaml: parses server, file, and coordinates', () => {
  const cfg = core.parseImporterYaml(`
scene: rental
serverNumber: 12345678
serverId: "998877"
serverPassword: secret
file: build.bdx
at: [1, 64, -2]
signMode: skip
withTerm: true
`, '/tmp/mc-yaml/config.yaml') as Record<string, unknown>;
  assert.deepEqual(cfg, {
    scene: 'rental',
    serverNumber: '12345678',
    serverId: '998877',
    serverPassword: 'secret',
    file: resolve('/tmp/mc-yaml/build.bdx'), // with a drive letter on Windows
    at: [1, 64, -2],
    signMode: 'skip',
    withTerm: true,
  });
});

test('importer yaml: infers a lobby from a long room id', () => {
  const cfg = core.parseImporterYaml('serverNumber: "1234567890123456789"\n', '/tmp/config.yaml') as Record<string, unknown>;
  assert.deepEqual(cfg, { scene: 'lobby', serverNumber: '1234567890123456789' });
});

test('importer yaml: a room id without quotes keeps all its digits', () => {
  assert.deepEqual(core.parseImporterYaml('roomId: 1234567890123456789\n'), { scene: 'lobby', serverNumber: '1234567890123456789' });
  assert.deepEqual(core.parseImporterYaml('server:\n  roomId: 1234567890123456789\n'), { scene: 'lobby', serverNumber: '1234567890123456789' });
});

test('importer yaml: login data is refused without repeating its value', () => {
  for (const text of ['login: password', 'login:\n  password: hunter2', 'account: hunter2', 'password: hunter2', 'mobile: hunter2', 'code: hunter2']) {
    assert.throws(() => core.parseImporterYaml(`serverNumber: 12345678\n${text}\n`), (e: Error) => /登录/.test(e.message) && !e.message.includes('hunter2'));
  }
});

test('importer yaml: another server does not keep the id and password of the one before', () => {
  const before = { serverNumber: '11112222', serverId: '998877', serverPassword: 'old' };
  assert.deepEqual(serverFields(before, { serverNumber: '33334444' }), { serverNumber: '33334444', serverId: '', serverPassword: '' });
  assert.deepEqual(serverFields(before, { serverNumber: '33334444', serverId: '5', serverPassword: 'new' }), { serverNumber: '33334444', serverId: '5', serverPassword: 'new' });
  assert.deepEqual(serverFields(before, { serverNumber: '11112222', at: [1, 2, 3] }), before);
  assert.deepEqual(serverFields(before, { at: [1, 2, 3] }), before);
});

test('importer yaml: rejects invalid values and empty documents', () => {
  assert.throws(() => core.parseImporterYaml('signMode: maybe\n', '/tmp/config.yaml'));
  assert.throws(() => core.parseImporterYaml('at: [1, 2]\n', '/tmp/config.yaml'));
  assert.throws(() => core.parseImporterYaml('at: [1, ~, 2]\n', '/tmp/config.yaml'));
  assert.throws(() => core.parseImporterYaml('scene: unknown\n', '/tmp/config.yaml'));
  assert.throws(() => core.parseImporterYaml('{}', '/tmp/config.yaml'));
  assert.throws(() => core.parseImporterYaml('- one\n- two\n', '/tmp/config.yaml'));
});

test('importer yaml: load checks that the structure file exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcsim-yaml-'));
  try {
    const structure = join(dir, 'build.bdx');
    const yamlFile = join(dir, 'import.yaml');
    writeFileSync(structure, '');
    writeFileSync(yamlFile, 'serverNumber: "12345678"\nfile: build.bdx\nat: [0, 64, 0]\n');
    const loaded = core.loadImporterYaml(yamlFile);
    assert.equal(loaded.name, 'import.yaml');
    assert.equal(loaded.config.file, structure);
    writeFileSync(yamlFile, 'serverNumber: "12345678"\nfile: missing.bdx\n');
    assert.throws(() => core.loadImporterYaml(yamlFile), /不存在/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('importer yaml: the shipped template is valid', () => {
  const template = join(process.cwd(), 'examples', 'importer.yaml');
  const cfg = core.parseImporterYaml(readFileSync(template, 'utf8'), template) as Record<string, unknown>;
  assert.equal(cfg.scene, 'rental');
  assert.equal(cfg.serverNumber, '12345678');
  assert.deepEqual(cfg.at, [0, 64, 0]);
  assert.equal(cfg.signMode, 'write');
});
