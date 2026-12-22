/** Tells a page that stayed open that the site was updated, and reads the links the site's owner may add. */

declare const __MCCS_BUILD__: string;
const EVERY = 30 * 60 * 1000;

/** Whether `data` (version.json) names another build than this one. Anything unreadable is no news. */
export const isUpdate = (data: unknown, build: string): boolean => {
  const b = (data as { build?: unknown } | null)?.build;
  return !!build && typeof b === 'string' && b !== '' && b !== build;
};

export interface SiteLink { title: string; url: string }

/** The links of site.json; only complete http(s) addresses are taken. */
export function siteLinks(data: unknown): SiteLink[] {
  const list = (data as { links?: unknown } | null)?.links;
  return (Array.isArray(list) ? list : []).flatMap((l: { title?: unknown; url?: unknown } | null) =>
    (typeof l?.title === 'string' && l.title.trim() && typeof l.url === 'string' && /^https?:\/\/[^\s/]/i.test(l.url) ? [{ title: l.title.trim().slice(0, 60), url: l.url }] : [])).slice(0, 5);
}

async function json(name: string): Promise<unknown> {
  try {
    const r = await fetch(name, { cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export const loadLinks = async (): Promise<SiteLink[]> => (__MCCS_BUILD__ ? siteLinks(await json('site.json')) : []);

/** Looks for a new version now and then and when the page comes to the front; shows a bar once. */
export function watchForUpdates(say: (en: string, cn: string) => string): void {
  if (!__MCCS_BUILD__) return; // not a packed build
  let last = Date.now(), shown = false;
  const look = async () => {
    if (shown || document.visibilityState !== 'visible' || Date.now() - last < EVERY) return;
    last = Date.now();
    if (!isUpdate(await json('version.json'), __MCCS_BUILD__) || shown) return;
    shown = true;
    const bar = document.createElement('div');
    bar.className = 'updatebar';
    bar.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = say('A new version is available. Your open tabs are kept.', '网页有新版本。刷新后会保留打开的标签页。');
    const button = (label: string, run: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = run;
      return b;
    };
    bar.append(text, button(say('Reload', '刷新'), () => location.reload()), button(say('Later', '稍后'), () => bar.remove()));
    document.body.append(bar);
  };
  setInterval(() => void look(), 60_000);
  document.addEventListener('visibilitychange', () => void look());
}
