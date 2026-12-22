import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { csp } from './vite.config.ts';
import { markdownToHtml } from './scripts/markdown-html.ts';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/** Set by `npm run web:dist` only: names this build, so open pages notice when the site is updated (`src/web/update.ts`). */
const stamp = process.env.MCCS_BUILD ?? '';

/** The tutorial page next to the app (docs/tutorial.html), rendered from the same markdown as the desktop Help menu. */
const tutorial: Plugin = {
  name: 'web-tutorial',
  apply: 'build',
  generateBundle() {
    const md = readFileSync(new URL('./docs/语法教学.md', import.meta.url), 'utf8');
    this.emitFile({ type: 'asset', fileName: 'docs/tutorial.html', source: markdownToHtml(md, { title: 'MC Command Simulator 使用与语法教学', links: {} }) });
    if (stamp) this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version: pkg.version, build: stamp }) + '\n' });
  },
};

/** The web build: `index.web.html` -> `dist-web/index.html`. No Electron, no importer. */
export default defineConfig({
  base: './',
  define: { __MCCS_VERSION__: JSON.stringify(pkg.version), __MCCS_BUILD__: JSON.stringify(stamp) },
  plugins: [react(), csp, tutorial, {
    name: 'web-index',
    enforce: 'post',
    generateBundle(_, bundle) {
      const page = bundle['index.web.html'];
      if (page) { page.fileName = 'index.html'; }
    },
  }],
  build: {
    outDir: 'dist-web',
    emptyOutDir: true,
    rolldownOptions: { input: 'index.web.html' },
  },
  server: { watch: { ignored: ['**/dist-project/**', '**/release/**', '**/dist/**', '**/dist-web/**'] } },
});
