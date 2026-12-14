import { writeFileSync } from 'node:fs';
import { ICONS } from '../src/ui/icons.ts';

const cell = (name: string, d: string) =>
  `<div class="c"><svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg><span>${name}</span></div>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:20px;background:#1e1e1e;color:#d8d8d8;font:13px system-ui,sans-serif}
.g{display:grid;grid-template-columns:repeat(6,150px);gap:14px}
.c{display:flex;align-items:center;gap:10px;background:#252526;border:1px solid #333;border-radius:6px;padding:10px;flex-wrap:wrap}
.c span{width:100%;color:#999;font-size:12px}
</style><div class="g">${Object.entries(ICONS).map(([n, d]) => cell(n, d)).join('')}</div>`;
writeFileSync(process.argv[2] ?? 'design/icons/preview.html', html);
