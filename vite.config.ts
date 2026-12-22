import { build, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

/** Shared with the web build (`vite.web.config.ts`). */
export const csp: Plugin = {
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: (html) => html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
};

export default defineConfig({
  base: './',
  plugins: [react(), csp, {
    name: 'desktop-project-builder',
    async buildStart() {
      await build({ configFile:false, build:{ ssr:'src/project/build.ts', outDir:'dist-project', target:'node22',
        rollupOptions:{output:{entryFileNames:'build.mjs'}} } });
    },
  }],
  server: { watch: { ignored: ['**/dist-project/**', '**/release/**', '**/dist/**'] } },
});
