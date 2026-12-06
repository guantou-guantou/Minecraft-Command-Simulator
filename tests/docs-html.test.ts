import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { markdownToHtml, slug } from '../scripts/markdown-html.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const LINKS = { 'AI提示词.md': 'ai-prompt.html' };
const tutorial = markdownToHtml(read('docs/语法教学.md'), { title: 't', links: LINKS });

test('every link of the table of contents lands on a heading of the page', () => {
  const ids = new Set([...tutorial.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  const hrefs = [...tutorial.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length > 90);
  assert.deepEqual(hrefs.filter((h) => !ids.has(h)), []);
});

test('code blocks, tables and headings of the markdown all make it into the page', () => {
  const md = read('docs/语法教学.md');
  assert.equal(tutorial.split('<pre>').length - 1, (md.match(/^```/gm) ?? []).length / 2);
  assert.equal(tutorial.split('<table>').length - 1, (md.match(/^\|[-: |]+\|\s*$/gm) ?? []).length);
  const body = tutorial.replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<code>[\s\S]*?<\/code>/g, '');
  assert.ok(!body.includes('**'), 'no bold markers left over');
  assert.ok(!/<p>[^<]*\|[^<]*\|/.test(body), 'no table rows left in paragraphs');
});

test('text is escaped, the page runs no script, and links go where they should', () => {
  const page = markdownToHtml('# A <b>x</b>\n\n`<mode>` & [site](https://example.com) [doc](Other.md) [gone](Nope.md)\n\n```text\n<script>alert(1)</script>\n```\n', { title: 'x', links: { 'Other.md': 'other.html' } });
  assert.ok(!page.includes('<script>'));
  assert.match(page, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(page, /<code>&lt;mode&gt;<\/code> &amp; /);
  assert.match(page, /href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer"/);
  assert.match(page, /href="other\.html"/);
  assert.ok(!page.includes('Nope.md'), 'a link to a file that is not shipped becomes plain text');
  assert.match(page, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"/);
});

test('headings get the anchors GitHub gives them, and repeated headings are numbered', () => {
  assert.equal(slug('4.8 断链:if 和 run'), '48-断链if-和-run');
  assert.equal(slug('15.7 结构文件转换'), '157-结构文件转换');
  const page = markdownToHtml('## Same\n\n## Same\n', { title: 'x' });
  assert.match(page, /id="same"/);
  assert.match(page, /id="same-1"/);
});

test('the tutorial links to the AI prompt page it ships with', () => {
  assert.match(tutorial, /href="ai-prompt\.html"/);
});

test('the installer carries the rendered docs and the examples, and the Help menu has its texts in both languages', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.build.files.includes('dist-docs/**'));
  assert.ok(pkg.build.files.includes('examples/**'));
  for (const script of ['desktop', 'desktop:dir', 'desktop:dist']) assert.match(pkg.scripts[script], /^npm run docs:html && /, script);
  assert.match(read('.github/workflows/build-windows.yml'), /npm run docs:html\n\s+- run: npx vite build/);
  const { DICT } = createRequire(import.meta.url)('../electron/i18n.cjs') as { DICT: Record<string, Record<string, string>> };
  for (const lang of ['en', 'zh']) for (const key of ['tutorial', 'aiPromptDoc', 'exampleScript', 'docMissing', 'docMissingDetail']) assert.ok(DICT[lang][key], `${lang}.${key}`);
  const main = read('electron/main.cjs');
  assert.match(main, /openDoc\('tutorial\.html'\)/);
  assert.match(main, /'examples', 'demo\.mcsim'/);
});
