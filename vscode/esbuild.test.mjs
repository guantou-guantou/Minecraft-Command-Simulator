import { build } from 'esbuild';

await build({ entryPoints: { index: 'test/index.ts' }, bundle: true, platform: 'node', target: 'node20', format: 'cjs', outdir: 'dist-test', outExtension: { '.js': '.cjs' }, external: ['vscode'], logLevel: 'info' });
