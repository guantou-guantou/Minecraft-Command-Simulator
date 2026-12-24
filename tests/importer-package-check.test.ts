import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const projectRoot = path.resolve(import.meta.dirname, '..');
const script = path.join(projectRoot, 'scripts', 'check-desktop-importer.mjs');
const projectVersion = (JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as { version: string }).version;
const required = [
  'package.json',
  'dist-importer/package.json',
  'dist-importer/importer/cli.js',
  'dist-importer/importer/gui.js',
  'dist-importer/importer/load.js',
  'dist-importer/importer/plan.js',
  'dist-importer/importer/transport/netease.js',
  'dist-importer/project/project.js',
  'dist-importer/diagnose.js',
];

function makeUnpacked(dir: string): void {
  const app = path.join(dir, 'resources', 'app');
  for (const relative of required) {
    const file = path.join(app, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, relative === 'package.json' ? JSON.stringify({ version: projectVersion }) : '// packaged test file\n');
  }
}

test('desktop package check fails when dist-importer is absent and passes when it is present', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mccs-desktop-check-'));
  try {
    const missing = spawnSync(process.execPath, [script], {
      cwd: projectRoot,
      env: { ...process.env, MCCS_DESKTOP_DIR: dir },
      encoding: 'utf8',
    });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /missing: dist-importer\/importer\/cli\.js/);

    makeUnpacked(dir);
    const ok = spawnSync(process.execPath, [script], {
      cwd: projectRoot,
      env: { ...process.env, MCCS_DESKTOP_DIR: dir },
      encoding: 'utf8',
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /desktop importer check: ok/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop:dir and desktop:dist run the package check and ship dist-importer', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
    build: { files: string[] };
    scripts: Record<string, string>;
  };
  assert.ok(pkg.build.files.includes('dist-importer/**'));
  assert.match(pkg.scripts['desktop:dir'], /&& npm run desktop:check$/);
  assert.match(pkg.scripts['desktop:dist'], /&& npm run desktop:check$/);
  assert.equal(pkg.scripts['desktop:check'], 'node scripts/check-desktop-importer.mjs');
});
