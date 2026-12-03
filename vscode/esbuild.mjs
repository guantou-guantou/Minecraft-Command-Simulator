import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', sourcemap: true, logLevel: 'info', outExtension: { '.js': '.cjs' } };
await build({ ...common, entryPoints: { extension: 'src/extension.ts' }, outdir: 'dist', external: ['vscode'] });
await build({ ...common, entryPoints: { server: 'src/server.ts' }, outdir: 'dist' });
await build({ ...common, entryPoints: { debug: 'src/debug-main.ts' }, outdir: 'dist' });
