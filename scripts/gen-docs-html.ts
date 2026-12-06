import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { markdownToHtml } from './markdown-html.ts';

/** Renders the docs that ship inside the installer into dist-docs/ (the installer's Help menu opens them offline). */
export const DOCS = [
  { source: 'docs/语法教学.md', target: 'tutorial.html', title: 'MC Command Simulator 使用与语法教学' },
  { source: 'docs/AI提示词.md', target: 'ai-prompt.html', title: 'AI 提示词' },
];
export const LINKS = { 'AI提示词.md': 'ai-prompt.html' };

const root = new URL('../', import.meta.url);
mkdirSync(new URL('dist-docs/', root), { recursive: true });
for (const d of DOCS) {
  writeFileSync(new URL(`dist-docs/${d.target}`, root), markdownToHtml(readFileSync(new URL(d.source, root), 'utf8'), { title: d.title, links: LINKS }));
  console.log(`wrote dist-docs/${d.target}`);
}
