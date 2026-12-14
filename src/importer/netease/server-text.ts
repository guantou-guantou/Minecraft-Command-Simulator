/**
 * Best-effort readers for the two packets a server uses to tell the player something in words:
 * Text (9: chat, system messages) and CommandOutput (79: what a command printed).
 * Layouts follow the Bedrock protocol; NetEase may differ, so every failure just yields no lines.
 */
import { Reader } from '../net/bytes.ts';

const Texts = { raw: 0, chat: 1, translation: 2, popup: 3, jukebox: 4, tip: 5, system: 6, whisper: 7, announcement: 8, jsonWhisper: 9, json: 10, jsonAnnouncement: 11 };

/** A rawtext json shown as plain text; anything else is returned unchanged. */
export function plainJson(text: string): string {
  try {
    const walk = (v: unknown): string => {
      if (typeof v === 'string') return v;
      if (Array.isArray(v)) return v.map(walk).join('');
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('rawtext' in o) return walk(o.rawtext);
        if (typeof o.text === 'string') return o.text;
        if (typeof o.translate === 'string') return o.translate + (o.with ? `(${walk(o.with)})` : '');
      }
      return '';
    };
    return walk(JSON.parse(text)) || text;
  } catch {
    return text;
  }
}

export function parseText(packet: Uint8Array): string[] {
  try {
    const r = new Reader(packet);
    r.u8();
    const type = r.u8();
    r.bool();
    if (type === Texts.chat || type === Texts.whisper || type === Texts.announcement) {
      const source = r.str();
      return [`<${source}> ${r.str()}`];
    }
    if (type === Texts.translation || type === Texts.popup || type === Texts.jukebox) {
      const message = r.str();
      const params: string[] = [];
      for (let i = r.varint(); i > 0 && i < 64; i--) params.push(r.str());
      return [params.length ? `${message}(${params.join(', ')})` : message];
    }
    const message = r.str();
    return [type >= Texts.jsonWhisper ? plainJson(message) : message];
  } catch {
    return [];
  }
}

export function parseCommandOutput(packet: Uint8Array): string[] {
  try {
    const r = new Reader(packet);
    r.u8();
    const origin = r.varint();
    r.bytes(16);
    r.str();
    if (origin === 3 || origin === 4) r.varint64();
    const outputType = r.u8();
    r.varint();
    const out: string[] = [];
    for (let n = r.varint(); n > 0 && n < 256; n--) {
      const ok = r.bool();
      const message = r.str();
      const params: string[] = [];
      for (let i = r.varint(); i > 0 && i < 64; i--) params.push(r.str());
      out.push(`${ok ? '' : '! '}${message}${params.length ? `(${params.join(', ')})` : ''}`);
    }
    if (outputType === 4 && r.remaining > 0) out.push(r.str());
    return out;
  } catch {
    return [];
  }
}

/** A receipt map's fields other than the command id and the result, as `key=value` text; null when there are none. */
export function receiptOutput(map: Record<string, unknown>): string | null {
  const show = (v: unknown): string => {
    if (v instanceof Uint8Array) return Buffer.from(v).toString('utf8');
    if (typeof v === 'string') return v;
    try {
      return JSON.stringify(v, (_k, x) => (x instanceof Uint8Array ? Buffer.from(x).toString('utf8') : typeof x === 'bigint' ? String(x) : x)) ?? '';
    } catch {
      return String(v);
    }
  };
  const parts: string[] = [];
  for (const [k, v] of Object.entries(map)) {
    const key = String(k);
    if (key === 'uuid' || key === 'executeResult' || v === null || v === undefined || v === '') continue;
    parts.push(`${key}=${show(v)}`);
  }
  const text = parts.join(' ');
  return text ? text.slice(0, 400) : null;
}
