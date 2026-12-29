'use strict';

const IDLE_MS = 60_000;

/** `https://host/v1`, `https://host/v1/` and `https://host/v1/chat/completions` all name the same endpoint. */
function endpoint(baseUrl) {
  const u = String(baseUrl || '').trim().replace(/\/+$/, '');
  return /\/chat\/completions$/.test(u) ? u : `${u}/chat/completions`;
}

/** Only https, or http to this computer (a local model server). */
function checkBaseUrl(baseUrl) {
  let u;
  try {
    u = new URL(String(baseUrl || '').trim());
  } catch {
    throw new Error('The base URL is not a valid address');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The base URL must start with https:// (http:// is only allowed for localhost)');
  return u.toString();
}

/**
 * Text of a service or of the network without the key. Every such text that ends up in an error goes through here.
 * Some services (DeepSeek, OpenAI) quote the start or the end of the key themselves, as in ****abcd or sk-ab****abcd.
 * The text is cut only afterwards, so no part of a key is left at the end.
 */
function redact(text, apiKey) {
  let s = String(text);
  for (const k of new Set([apiKey, String(apiKey ?? '').trim()])) if (k) s = s.split(k).join('***');
  return s.replace(/[\w-]*\*{2,}[\w-]*/g, '***').slice(0, 500);
}

/** The message in an error answer, or undefined when it has none. The shapes differ between services. */
function serverMessage(j) {
  const m = j?.error?.message || j?.error || j?.message;
  return typeof m === 'string' ? m : undefined;
}

/** What an error response says, without anything that could carry the key. */
async function errorText(res, apiKey) {
  let body = '';
  try {
    body = await res.text();
  } catch {
    // no body
  }
  try {
    body = serverMessage(JSON.parse(body)) || body;
  } catch {
    // not JSON
  }
  const clean = redact(body, apiKey);
  return `HTTP ${res.status}${clean ? `: ${clean}` : ''}`;
}

/**
 * Sends a chat request with `stream: true` and calls `onDelta(text)` for every piece of the reply, and `onThought(text)` for the
 * reasoning some models send before it (`reasoning_content`, or `reasoning` with other services).
 * Resolves to the whole text. Rejects on a network error, an error status, silence for `idleMs`, or when `signal` aborts.
 * A server that ignores `stream` and answers with plain JSON is handled too.
 */
async function streamChat({ baseUrl, apiKey, model, messages, signal, onDelta = () => {}, onThought = () => {}, idleMs = IDLE_MS, maxTokens }) {
  const url = endpoint(checkBaseUrl(baseUrl));
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abort, { once: true });
  }
  let idle;
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(new Error(`No answer for ${Math.round(idleMs / 1000)} seconds`)), idleMs);
  };
  touch();
  let connected = false;
  const reported = (j) => new Error(redact(serverMessage(j) ?? 'The server reported an error', apiKey));
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages, stream: true, ...(maxTokens ? { max_tokens: maxTokens } : {}) }),
      signal: controller.signal,
    });
    connected = true;
    if (!res.ok) throw new Error(await errorText(res, apiKey));
    const type = res.headers.get('content-type') || '';
    let text = '';
    const push = (piece) => {
      if (!piece) return;
      text += piece;
      onDelta(piece);
    };
    const think = (m) => {
      const piece = m?.reasoning_content ?? m?.reasoning;
      if (typeof piece === 'string' && piece) onThought(piece);
    };
    if (!type.includes('text/event-stream')) {
      const body = await res.text();
      let j;
      try {
        j = JSON.parse(body);
      } catch {
        throw new Error('The server sent an answer that is not JSON');
      }
      if (j?.error) throw reported(j);
      think(j?.choices?.[0]?.message);
      push(j?.choices?.[0]?.message?.content ?? '');
      return text;
    }
    const decoder = new TextDecoder();
    let buffer = '';
    const line = (raw) => {
      const l = raw.trim();
      if (!l.startsWith('data:')) return;
      const data = l.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let j;
      try {
        j = JSON.parse(data);
      } catch {
        return;
      }
      if (j?.error) throw reported(j);
      think(j?.choices?.[0]?.delta);
      push(j?.choices?.[0]?.delta?.content ?? '');
    };
    for await (const chunk of res.body) {
      touch();
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      lines.forEach(line);
    }
    line(buffer);
    return text;
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true });
    if (controller.signal.aborted && controller.signal.reason instanceof Error) throw controller.signal.reason;
    // fetch reports network trouble as a TypeError ("fetch failed", "terminated") and keeps the reason in `cause`.
    if (e instanceof TypeError) {
      const why = redact(e.cause?.code || e.cause?.message || e.message, apiKey);
      throw new Error(connected ? `Connection lost: ${why}` : `Cannot reach ${new URL(url).host}: ${why}`);
    }
    throw e;
  } finally {
    clearTimeout(idle);
    signal?.removeEventListener('abort', abort);
  }
}

const DEFAULTS = { enabled: false, baseUrl: 'https://api.openai.com/v1', model: '', includeScript: true, backend: 'api', acpCommand: '', acpArgs: '', acpCwd: '' };
const BACKENDS = ['api', 'acp'];

/** Settings live in one JSON file; the key is stored only as what `crypto.encrypt` returns (base64). */
function loadSettings(fs, file, crypto) {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // no file yet
  }
  const s = { ...DEFAULTS, ...Object.fromEntries(Object.keys(DEFAULTS).filter((k) => typeof raw[k] === typeof DEFAULTS[k]).map((k) => [k, raw[k]])) };
  let apiKey = '';
  if (typeof raw.key === 'string' && raw.key && crypto.isAvailable()) {
    try {
      apiKey = crypto.decrypt(Buffer.from(raw.key, 'base64'));
    } catch {
      apiKey = '';
    }
  }
  return { settings: s, apiKey, hasStoredKey: typeof raw.key === 'string' && !!raw.key, env: readEnv(raw.env, crypto), envRev: Number(raw.envRev) || 0 };
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** The environment variables of the agent are stored as one encrypted blob (base64) and are only ever read back in the main process. */
function readEnv(blob, crypto) {
  if (typeof blob !== 'string' || !blob || !crypto.isAvailable()) return {};
  try {
    const o = JSON.parse(crypto.decrypt(Buffer.from(blob, 'base64')));
    return Object.fromEntries(Object.entries(o).filter(([k, v]) => ENV_NAME.test(k) && typeof v === 'string'));
  } catch {
    return {};
  }
}

function changeEnv(current, set, remove) {
  const env = { ...current };
  for (const n of Array.isArray(remove) ? remove : []) delete env[n];
  for (const [k, v] of Object.entries(set && typeof set === 'object' ? set : {})) {
    if (!ENV_NAME.test(k)) throw new Error(`Bad variable name: ${k}`);
    if (typeof v !== 'string' || v.length > 4000) throw new Error(`The value of ${k} is too long`);
    env[k] = v;
  }
  if (Object.keys(env).length > 30) throw new Error('At most 30 environment variables');
  return env;
}

/** `change.key`: undefined keeps the stored key, '' removes it, anything else replaces it. */
function saveSettings(fs, file, crypto, write, change) {
  const cur = loadSettings(fs, file, crypto);
  const next = { ...cur.settings };
  for (const k of Object.keys(DEFAULTS)) if (change[k] !== undefined && typeof change[k] === typeof DEFAULTS[k]) next[k] = change[k];
  if (typeof next.baseUrl === 'string' && next.baseUrl.trim()) checkBaseUrl(next.baseUrl);
  if (!BACKENDS.includes(next.backend)) throw new Error('Unknown backend');
  if (next.acpCommand.length > 500 || next.acpArgs.length > 2000 || next.acpCwd.length > 500) throw new Error('The agent command, arguments or folder are too long');
  let key;
  if (change.key === undefined) {
    try {
      key = JSON.parse(fs.readFileSync(file, 'utf8')).key;
    } catch {
      key = undefined;
    }
  } else if (change.key === '') key = undefined;
  else {
    if (!crypto.isAvailable()) throw new Error('This computer cannot encrypt the key, so it is not saved');
    key = crypto.encrypt(change.key).toString('base64');
  }
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // no file yet
  }
  let envBlob = typeof raw.env === 'string' ? raw.env : undefined;
  let envRev = Number(raw.envRev) || 0;
  if (change.envSet !== undefined || change.envRemove !== undefined) {
    const env = changeEnv(cur.env, change.envSet, change.envRemove);
    if (Object.keys(env).length && !crypto.isAvailable()) throw new Error('This computer cannot encrypt the values, so they are not saved');
    envBlob = Object.keys(env).length ? crypto.encrypt(JSON.stringify(env)).toString('base64') : undefined;
    envRev++;
  }
  write(fs, file, JSON.stringify({ ...next, ...(key ? { key } : {}), ...(envBlob ? { env: envBlob } : {}), ...(envRev ? { envRev } : {}) }));
}

module.exports = { endpoint, checkBaseUrl, streamChat, loadSettings, saveSettings, DEFAULTS };