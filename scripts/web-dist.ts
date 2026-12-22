import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { zip } from '../src/web/zip.ts';
import { checkSite, type SiteFile } from './web-check.ts';

/** `npm run web:dist`: builds the web version and packs it with the deployment notes into release/mccs-web-<version>.zip. */
const root = join(import.meta.dirname, '..');
const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;
const git = (...args: string[]) => {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
};

const built = new Date().toISOString();
process.env.MCCS_BUILD = built; // read by vite.web.config.ts
const out = mkdtempSync(join(tmpdir(), 'mccs-web-'));
try {
  await build({ root, configFile: join(root, 'vite.web.config.ts'), logLevel: 'warn', build: { outDir: out, emptyOutDir: true } });
  const site: SiteFile[] = readdirSync(out, { recursive: true, encoding: 'utf8' }).map((p) => p.replace(/\\/g, '/')).sort()
    .filter((p) => statSync(join(out, p)).isFile()).map((path) => ({ path, data: readFileSync(join(out, path)) }));
  const text = (name: string) => readFileSync(join(root, name), 'utf8');
  site.push({ path: 'licenses.txt', data: Buffer.from(`${text('LICENSE').trim()}\n\n${'='.repeat(78)}\n\n${text('THIRD-PARTY-NOTICES.md')}`) });

  const problems = checkSite(site, [root, homedir(), userInfo().username, git('config', 'user.email')]);
  if (problems.length) {
    console.error(`Not packed:\n  ${problems.join('\n  ')}`);
    process.exitCode = 1;
  } else {
    const dirty = git('status', '--porcelain') !== '';
    const commit = git('rev-parse', '--short', 'HEAD');
    const manifest = {
      version, built, commit: commit && commit + (dirty ? '+changes' : ''),
      files: Object.fromEntries(site.map((f) => [f.path, createHash('sha256').update(f.data).digest('hex')])),
    };
    const top = `mccs-web-${version}`;
    const file = join(root, 'release', `${top}.zip`);
    mkdirSync(join(root, 'release'), { recursive: true });
    writeFileSync(file, zip([
      ...['DEPLOY.md', 'nginx.conf.example', 'site.example.json'].map((n) => ({ path: `${top}/${n}`, content: text(`deploy/web/${n}`) })),
      { path: `${top}/MANIFEST.json`, content: JSON.stringify(manifest, null, 2) + '\n' },
      ...site.map((f) => ({ path: `${top}/site/${f.path}`, content: f.data })),
    ]));
    console.log(`${file}\n${site.length} files, ${(statSync(file).size / 1e6).toFixed(1)} MB, commit ${manifest.commit || 'unknown'}`);
    if (dirty) console.log('Note: there are uncommitted changes, so this package does not match any commit.');
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
