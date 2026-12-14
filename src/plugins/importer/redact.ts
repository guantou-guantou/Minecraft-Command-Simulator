const HIDDEN = '«已隐藏»';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Hides what identifies the account or the server in a piece of log text: the values the user typed (`secrets`),
 * phone numbers, long ids, tokens, addresses and the user name in file paths. Coordinates and commands stay readable.
 */
export function redactText(text: string, secrets: (string | undefined | null)[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 3) out = out.replace(new RegExp(escape(s), 'g'), HIDDEN);
  }
  return out
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, HIDDEN)
    .replace(/(?<![\w/+-])[A-Za-z0-9+/_-]{32,}={0,2}(?![\w/+-])/g, HIDDEN)
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, HIDDEN)
    .replace(/(?<!\d)\d{15,20}(?!\d)/g, HIDDEN)
    .replace(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?![\d.])/g, HIDDEN)
    .replace(/(\/Users\/|\/home\/)[^/\s]+/g, `$1${HIDDEN}`)
    .replace(/([A-Za-z]:\\Users\\)[^\\\s]+/g, `$1${HIDDEN}`);
}
