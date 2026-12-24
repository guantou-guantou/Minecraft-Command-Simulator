#!/usr/bin/env node
/**
 * Verify that a Windows unpacked build actually carries the importer child process.
 * electron-builder's asar is disabled in package.json, so the importer sits directly under
 * resources/app/dist-importer/. Run this immediately after `electron-builder --win dir`.
 *
 * electron-builder names the directory win-unpacked for the host arch, or win-<arch>-unpacked for
 * a cross build (e.g. win-arm64-unpacked on an arm64 Mac). When no explicit directory is given,
 * all such output directories are considered; the packaged app version must match this checkout.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const releaseRoot = path.join(projectRoot, 'release');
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

const explicit = process.env.MCCS_DESKTOP_DIR;
let candidates;
if (explicit) {
  candidates = [path.resolve(explicit)];
} else if (fs.existsSync(releaseRoot)) {
  candidates = fs.readdirSync(releaseRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^win(?:-[a-z0-9]+)?-unpacked$/i.test(e.name))
    .map((e) => path.join(releaseRoot, e.name))
    .sort((a, b) => {
      const mtime = (dir) => {
        try { return fs.statSync(path.join(dir, 'resources', 'app', 'package.json')).mtimeMs; } catch { return 0; }
      };
      return mtime(b) - mtime(a);
    });
} else {
  candidates = [];
}

const failures = [];
for (const unpacked of candidates) {
  const appRoot = path.join(unpacked, 'resources', 'app');
  if (!fs.existsSync(appRoot) && fs.existsSync(path.join(unpacked, 'resources', 'app.asar'))) {
    failures.push([unpacked, 'app.asar found, but this project packages with asar=false; the unpacked check may need updating']);
    continue;
  }
  const problem = (relative) => {
    try {
      const stat = fs.statSync(path.join(appRoot, relative));
      if (!stat.isFile()) return 'not a file';
      if (stat.size === 0) return 'empty';
      return null;
    } catch {
      return 'missing';
    }
  };
  const missing = required.map((file) => [file, problem(file)]).filter(([, why]) => why);
  if (missing.length) {
    failures.push([unpacked, ...missing.map(([file, why]) => `${why}: ${file}`)]);
    continue;
  }
  let version = '';
  try { version = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')).version || ''; } catch {}
  if (version !== project.version) {
    failures.push([unpacked, `packaged app version ${version || '(none)'} does not match project ${project.version}`]);
    continue;
  }
  console.log(`desktop importer check: ok${version ? ` (app ${version})` : ''}`);
  for (const file of required.filter((f) => f.startsWith('dist-importer/'))) {
    console.log(`  ${path.relative(projectRoot, path.join(appRoot, file))}`);
  }
  process.exit(0);
}

console.error('desktop importer check failed');
if (!candidates.length) {
  console.error('  no release/win*-unpacked directory found; run `npm run desktop:dir` or `npm run desktop:dist` first');
} else {
  for (const [unpacked, ...problems] of failures) {
    console.error(`  ${unpacked}`);
    for (const p of problems) console.error(`    ${p}`);
  }
}
console.error('Run `npm run importer:build` and rebuild the desktop package.');
process.exit(1);
