/** What must hold for every web build that is handed out. Used by `web:dist` and the tests. */

export interface SiteFile { path: string; data: Uint8Array }

/** Names that only the importer's code uses; `tests/web-build.test.ts` makes sure they still exist in it. */
export const IMPORTER_MARKERS = ['importerStart', 'importerLogin', 'importerSendSms', 'importerStageBdx', 'onImporterEvent'];

const KNOWN = /\.(html|js|css|json|txt|png|svg)$/;
const TEXT = /\.(html|js|css|json|txt|svg)$/;

/** Problems found, empty when the site may be published. `privateTexts`: this computer's folder, user name and the like. */
export function checkSite(files: SiteFile[], privateTexts: string[] = []): string[] {
  const out: string[] = [];
  const names = new Set(files.map((f) => f.path));
  const text = (f: SiteFile) => new TextDecoder().decode(f.data);
  for (const f of files) {
    if (!KNOWN.test(f.path) || f.path.split('/').some((p) => p.startsWith('.'))) out.push(`${f.path}: unexpected kind of file`);
    if (!TEXT.test(f.path)) continue;
    const s = text(f);
    for (const m of IMPORTER_MARKERS) if (s.includes(m)) out.push(`${f.path}: importer code (${m})`);
    if (/[#@]\s*sourceMappingURL=/.test(s)) out.push(`${f.path}: source map`);
    if (/\/Users\/[\w.-]+\/|\/home\/[\w.-]+\/|[A-Z]:\\\\?Users\\/.test(s)) out.push(`${f.path}: a folder of the computer it was built on`);
    for (const p of privateTexts) if (p.length > 3 && s.includes(p)) out.push(`${f.path}: a private text of the computer it was built on`);
  }
  const index = files.find((f) => f.path === 'index.html');
  if (!index) return [...out, 'index.html is missing'];
  const html = text(index);
  if (!/Content-Security-Policy[^>]*script-src 'self'/.test(html)) out.push('index.html: no content security policy');
  for (const m of html.matchAll(/(?:src|href)="(?!data:)([^"]+)"/g)) {
    if (!m[1].startsWith('./')) out.push(`index.html: ${m[1]} is not relative, so the site works only at the top of a domain`);
    else if (!names.has(m[1].slice(2))) out.push(`index.html: ${m[1]} is missing`);
  }
  for (const n of ['docs/tutorial.html', 'licenses.txt', 'version.json']) if (!names.has(n)) out.push(`${n} is missing`);
  return out;
}
