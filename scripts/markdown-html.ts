import { splitReply } from '../src/ai/blocks.ts';
import { parseMarkdown, type Block, type Inline } from '../src/ai/markdown.ts';

/** Markdown to one self-contained HTML page, for the docs that ship inside the installer (no network, no scripts). */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The anchor GitHub gives a heading, so the links of the table of contents work the same here. */
export function slug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\w\s\-\u4e00-\u9fff]/g, '').replace(/ /g, '-');
}

const plain = (inline: Inline[]): string => inline.map((i) => ('text' in i ? i.text : plain(i.children))).join('');

export interface RenderOptions {
  title: string;
  /** Relative links to these files (`AI提示词.md`) go to the page they became (`ai-prompt.html`). */
  links?: Record<string, string>;
}

function inlineHtml(inline: Inline[], o: RenderOptions): string {
  return inline
    .map((i) => {
      if (i.t === 'text') return esc(i.text).replace(/\n/g, ' ');
      if (i.t === 'code') return `<code>${esc(i.text)}</code>`;
      const inner = inlineHtml(i.children, o);
      if (i.t === 'bold') return `<strong>${inner}</strong>`;
      if (i.t === 'italic') return `<em>${inner}</em>`;
      if (i.t === 'strike') return `<del>${inner}</del>`;
      if (/^https?:\/\//.test(i.href)) return `<a href="${esc(i.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
      if (i.href.startsWith('#')) return `<a href="${esc(i.href)}">${inner}</a>`;
      const to = o.links?.[i.href];
      return to ? `<a href="${esc(to)}">${inner}</a>` : inner;
    })
    .join('');
}

function blockHtml(b: Block, o: RenderOptions, used: Map<string, number>): string {
  if (b.t === 'p') return `<p>${inlineHtml(b.inline, o)}</p>`;
  if (b.t === 'h') {
    const base = slug(plain(b.inline));
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return `<h${b.level} id="${esc(n ? `${base}-${n}` : base)}">${inlineHtml(b.inline, o)}</h${b.level}>`;
  }
  if (b.t === 'hr') return '<hr>';
  if (b.t === 'quote') return `<blockquote>${b.blocks.map((x) => blockHtml(x, o, used)).join('')}</blockquote>`;
  if (b.t === 'table') {
    const row = (cells: Inline[][], tag: string) => `<tr>${cells.map((c) => `<${tag}>${inlineHtml(c, o)}</${tag}>`).join('')}</tr>`;
    return `<table><thead>${row(b.head, 'th')}</thead><tbody>${b.rows.map((r) => row(r, 'td')).join('')}</tbody></table>`;
  }
  const tag = b.ordered ? 'ol' : 'ul';
  return `<${tag}>${b.items.map((it) => `<li class="d${it.depth}">${inlineHtml(it.inline, o)}</li>`).join('')}</${tag}>`;
}

const CSS = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1f2328; --muted: #656d76; --line: #d0d7de; --code: #f6f8fa; --link: #0969da; }
@media (prefers-color-scheme: dark) { :root { --bg: #1e1e1e; --fg: #d4d4d4; --muted: #9da5b0; --line: #3c3c3c; --code: #2b2b2b; --link: #4fc1ff; } }
body { background: var(--bg); color: var(--fg); font: 15px/1.7 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; margin: 0; }
main { max-width: 52rem; margin: 0 auto; padding: 1.5rem 1.25rem 4rem; }
h1, h2, h3 { line-height: 1.3; scroll-margin-top: 1rem; }
h1 { font-size: 1.9rem; border-bottom: 1px solid var(--line); padding-bottom: .3rem; }
h2 { font-size: 1.5rem; border-bottom: 1px solid var(--line); padding-bottom: .25rem; margin-top: 2.2rem; }
h3 { font-size: 1.2rem; margin-top: 1.6rem; }
a { color: var(--link); }
code { background: var(--code); border-radius: 4px; padding: .1em .35em; font: 13px/1.5 ui-monospace, Consolas, "Courier New", monospace; }
pre { background: var(--code); border-radius: 6px; padding: .8rem 1rem; overflow-x: auto; }
pre code { background: none; padding: 0; }
blockquote { margin: 1rem 0; padding: .1rem 1rem; border-left: 4px solid var(--line); color: var(--muted); }
table { border-collapse: collapse; margin: 1rem 0; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--line); padding: .35rem .7rem; text-align: left; vertical-align: top; }
th { background: var(--code); }
hr { border: 0; border-top: 1px solid var(--line); margin: 2rem 0; }
li.d1 { margin-left: 1.5rem; list-style-type: circle; } li.d2 { margin-left: 3rem; list-style-type: square; } li.d3 { margin-left: 4.5rem; }
#top { position: fixed; right: 1rem; bottom: 1rem; background: var(--code); border: 1px solid var(--line); border-radius: 6px; padding: .3rem .7rem; text-decoration: none; }
`;

export function markdownToHtml(markdown: string, o: RenderOptions): string {
  const used = new Map<string, number>();
  const body = splitReply(markdown.replace(/\r\n/g, '\n'))
    .map((seg) => (seg.kind === 'code' ? `<pre><code${seg.lang ? ` class="lang-${esc(seg.lang)}"` : ''}>${esc(seg.text)}</code></pre>` : parseMarkdown(seg.text).map((b) => blockHtml(b, o, used)).join('\n')))
    .join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<style>${CSS}</style>
</head>
<body>
<main id="start">
${body}
</main>
<a id="top" href="#start">↑</a>
</body>
</html>
`;
}
