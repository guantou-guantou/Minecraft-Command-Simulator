/**
 * Runtime shims so the compiled importer also runs on old Node (the rental box has PM2's Node,
 * which may be 16.x). Node 18+ needs none of this.
 */
import { webcrypto } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';

type AnyGlobal = typeof globalThis & { crypto?: Crypto; fetch?: typeof fetch };

const g = globalThis as AnyGlobal;

if (!g.crypto?.getRandomValues) {
  Object.defineProperty(g, 'crypto', { value: webcrypto, configurable: true, writable: true });
}

/** Minimal fetch: POST/GET with string or Uint8Array bodies, text/json readout. */
if (typeof g.fetch !== 'function') {
  g.fetch = ((input: string | URL, init: RequestInit = {}) =>
    new Promise((resolve, reject) => {
      const url = new URL(String(input));
      const body = init.body === undefined || init.body === null ? undefined : Buffer.from(init.body as string);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) headers[k] = String(v);
      if (body) headers['content-length'] = String(body.length);
      const send = url.protocol === 'http:' ? httpRequest : httpsRequest;
      const req = send(
        { method: init.method ?? 'GET', hostname: url.hostname, port: url.port || (url.protocol === 'http:' ? 80 : 443), path: `${url.pathname}${url.search}`, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const text = buf.toString('utf8');
            resolve({
              ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
              status: res.statusCode ?? 0,
              headers: { get: (name: string) => (res.headers[name.toLowerCase()] as string) ?? null },
              text: async () => text,
              json: async () => JSON.parse(text),
              arrayBuffer: async () => buf,
            } as unknown as Response);
          });
        },
      );
      req.on('error', reject);
      const signal = init.signal as AbortSignal | undefined;
      signal?.addEventListener?.('abort', () => req.destroy(new Error('aborted')));
      if (body) req.write(body);
      req.end();
    })) as typeof fetch;
}

export {};
