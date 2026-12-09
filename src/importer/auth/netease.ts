/**
 * NetEase (China) identity for the rental server.
 *
 * Three sources, from cheapest to most invasive:
 *
 * 1. `session` - a captured session file (chain + skin JWT, see `SessionFile`). No login code,
 *    no account risk beyond reuse, expires with the tokens it holds.
 * 2. `oracle` - a subprocess that prints one JSON identity per line. This is the adapter for an
 *    existing importer: whatever already logs in can be used as the login oracle without
 *    reimplementing the SDK.
 * 3. `credentials` - a configurable HTTP flow (endpoint + field + signature steps in JSON).
 *    The steps are data, not code, because the endpoint names and the signing rules are
 *    facts that must come from a capture or from the SDK, not from a guess.
 *
 * Nothing here stores a password on its own: `credentials` reads it from an environment
 * variable or the OS keychain hook the caller passes in.
 */
import { execFile } from 'node:child_process';
import { buildNeteaseChain } from '../netease/chain.ts';
import { b64spki, b64url, signJwt } from '../net/crypto.ts';
import { buildClientDataJwt, generateIdentityKey, type KeyPair } from '../net/crypto.ts';

import { readFile } from 'node:fs/promises';
import { readJwt } from '../net/crypto.ts';
import { AuthError, type AuthProvider, type Identity, type SessionFile } from './types.ts';

export type NeteaseSource = 'session' | 'oracle' | 'credentials' | 'local';

/** Everything a self-signed rental login needs; these are account values, not secrets. */
export interface LocalChainOptions {
  uid: string;
  displayName: string;
  /** Account XUID as 8 hex digits (from a captured chain); derived from the uid otherwise. */
  xuid?: string;
  /** `host:port` the client dials; the client data carries it. */
  serverAddress?: string;
  /** Internal server_id (NOT the 8-digit rental number). */
  serverId?: string;
  env?: string;
  platform?: string;
  key?: KeyPair;
}

export interface NeteaseOptions {
  source: NeteaseSource;
  /** Key used to sign the client data when the session file only carries a chain. */
  key?: KeyPair;
  /** Fields copied from a real client's clientData (skin geometry, device strings). */
  clientDataTemplate?: Record<string, unknown>;
  serverAddress?: string;
  /** Path of the session JSON for `source: 'session'`. */
  sessionPath?: string;
  /** Command plus arguments for `source: 'oracle'`; must print `{"chain":[...],"clientData":...}` on stdout. */
  oracle?: { command: string; args?: string[]; timeoutMs?: number };
  /** Step list for `source: 'credentials'`. */
  credentials?: { steps: HttpStep[]; env?: Record<string, string> };
  /** Refuses a session whose tokens expire within this many minutes. */
  minValidityMinutes?: number;
}

export interface HttpStep {
  name: string;
  method?: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  /** Body template; `${name}` is replaced from earlier steps' `save` values and `env`. */
  body?: unknown;
  /** Where to read the response: dotted path, e.g. `data.token`. */
  save?: Record<string, string>;
  /** Fail the login unless this dotted path is truthy. */
  expect?: string;
}

/**
 * Self-signed chain for a rental server: no account endpoint, no SDK.
 *
 * The server checks the two signatures and that `extraData` matches what it expects, which
 * is why a local key works. `displayName` must be byte-identical to the stored one.
 */
export class LocalChainAuth implements AuthProvider {
  readonly kind = 'netease-local';
  readonly key: KeyPair;
  private readonly o: LocalChainOptions;

  constructor(o: LocalChainOptions) {
    this.o = o;
    this.key = o.key ?? generateIdentityKey();
  }

  async login(): Promise<Identity> {
    const built = buildNeteaseChain(this.key, {
      uid: this.o.uid,
      displayName: this.o.displayName,
      xuid: this.o.xuid,
      serverId: this.o.serverId,
      env: this.o.env,
      platform: this.o.platform,
    });
    return {
      chain: built.chain,
      clientData: buildClientDataJwt(this.key, {
        displayName: this.o.displayName,
        xuid: String(built.extraData.XUID),
        serverAddress: this.o.serverAddress ?? '',
      }),
      displayName: this.o.displayName,
      uuid: String(built.extraData.identity),
      xuid: String(built.extraData.XUID),
    };
  }
}

export class NeteaseAuth implements AuthProvider {
  readonly kind = 'netease';
  readonly missing: string[] = [];

  private readonly o: NeteaseOptions;

  constructor(options: NeteaseOptions) {
    this.o = options;
    if (options.source === 'session' && !options.sessionPath) this.missing.push('sessionPath');
    if (options.source === 'oracle' && !options.oracle) this.missing.push('oracle.command');
    if (options.source === 'credentials' && !options.credentials) this.missing.push('credentials.steps');
  }

  async login(): Promise<Identity> {
    switch (this.o.source) {
      case 'session':
        return this.fromSession(await this.readSession());
      case 'oracle':
        return this.fromOracle();
      case 'credentials':
        return this.fromCredentials();
      default:
        throw new AuthError(`unknown NetEase source ${String(this.o.source)}`, this.missing);
    }
  }

  private async readSession(): Promise<SessionFile> {
    const path = this.o.sessionPath!;
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (err) {
      throw new AuthError(`could not read the session file ${path}: ${(err as Error).message}`, ['a session file, see docs/导入器-登录层.md']);
    }
    const file = JSON.parse(text) as SessionFile;
    if (!Array.isArray(file.chain)) throw new AuthError(`${path} is not a session file (needs a chain array)`);
    return file;
  }

  private fromSession(file: SessionFile): Identity {
    // A gateway chain (2 tokens) still needs the client token in front, exactly like the bot
    // client does; the local key signs it.
    if (file.chain.length === 2 && this.o.key) {
      // The prepended token must declare the key that signed the NEXT token (its `x5u`),
      // otherwise the chain does not link up and the server drops the login.
      const first = file.chain[0].split('.');
      const head = JSON.parse(Buffer.from(first[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as { x5u?: string };
      if (!head.x5u) throw new AuthError('the first chain token has no x5u; cannot link the client token');
      const now = Math.floor(Date.now() / 1000);
      const client = signJwt(
        { alg: 'ES384', x5u: b64spki(this.o.key.publicDer) },
        { nbf: now - 6 * 3600, exp: now + 6 * 3600, identityPublicKey: head.x5u, certificateAuthority: true },
        this.o.key.privateKey,
      );
      file = { ...file, chain: [client, ...file.chain] };
    }
    if (!file.clientData) {
      // A chain captured from the bot client has no client data; sign one with the same key the
      // chain ends with (the bot's client_key.pem).
      if (!this.o.key) throw new AuthError('this session has no clientData; pass --key (the bot client key) to sign one', ['client_key.pem']);
      const extra = chainExtra(file.chain);
      return {
        chain: file.chain,
        clientData: buildClientDataJwt(this.o.key, {
          displayName: extra.displayName ?? file.displayName ?? 'Importer',
          xuid: extra.xuid ?? '',
          serverAddress: this.o.serverAddress ?? '',
          template: this.o.clientDataTemplate,
        }),
        displayName: extra.displayName ?? file.displayName ?? 'Importer',
        uuid: extra.uuid ?? file.uuid ?? '',
        xuid: extra.xuid ?? file.xuid ?? '',
      };
    }
    const limit = this.o.minValidityMinutes ?? 5;
    for (const token of limit > 0 ? [...file.chain, file.clientData] : []) {
      const jwt = readJwt(token);
      const exp = jwt?.payload.exp;
      if (typeof exp === 'number' && exp * 1000 < Date.now() + limit * 60000) {
        throw new AuthError(`the session in ${this.o.sessionPath} expires in under ${limit} minutes; capture a fresh one`, ['a fresh session file']);
      }
    }
    return {
      chain: file.chain,
      clientData: file.clientData,
      displayName: file.displayName,
      uuid: file.uuid,
      xuid: file.xuid ?? '',
    };
  }

  private fromOracle(): Promise<Identity> {
    const { command, args = [], timeoutMs = 120000 } = this.o.oracle!;
    return new Promise((resolve, reject) => {
      execFile(command, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          reject(new AuthError(`the login oracle failed: ${err.message}${stderr ? ` (${stderr.trim()})` : ''}`, ['a working oracle command']));
          return;
        }
        const line = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .reverse()
          .find((l) => l.startsWith('{'));
        if (!line) {
          reject(new AuthError('the login oracle printed no JSON identity', ['oracle output as one JSON object per session']));
          return;
        }
        let parsed: Partial<SessionFile>;
        try {
          parsed = JSON.parse(line) as Partial<SessionFile>;
        } catch (e) {
          reject(new AuthError(`the login oracle printed invalid JSON: ${(e as Error).message}`));
          return;
        }
        if (!parsed.chain?.length || !parsed.clientData) {
          reject(new AuthError('the login oracle JSON needs chain and clientData', ['chain[] and clientData in the oracle JSON']));
          return;
        }
        resolve({
          chain: parsed.chain,
          clientData: parsed.clientData,
          displayName: parsed.displayName ?? 'Importer',
          uuid: parsed.uuid ?? '',
          xuid: parsed.xuid ?? '',
        });
      });
    });
  }

  private async fromCredentials(): Promise<Identity> {
    const spec = this.o.credentials!;
    const vars: Record<string, string> = { ...(spec.env ?? {}) };
    let last: unknown = null;
    for (const step of spec.steps) {
      const url = fill(step.url, vars);
      const body = step.body === undefined ? undefined : JSON.parse(fill(JSON.stringify(step.body), vars)) as unknown;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(step.headers ?? {})) headers[k] = fill(v, vars);
      const res = await fetch(url, {
        method: step.method ?? 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      if (!res.ok) throw new AuthError(`step ${step.name} failed: HTTP ${res.status} ${text.slice(0, 200)}`, ['the endpoint names and signing rules of the NetEase login flow']);
      if (step.expect && !truthy(pick(json, step.expect))) {
        throw new AuthError(`step ${step.name}: ${step.expect} is missing from the response`, ['the real response shape of the NetEase login flow']);
      }
      for (const [key, path] of Object.entries(step.save ?? {})) {
        const value = pick(json, path);
        if (value !== undefined) vars[key] = String(value);
      }
      last = json;
    }
    // The final step must end with something that can be turned into an identity. Until the
    // real flow is filled in, say exactly what is missing instead of sending a broken Login.
    for (const need of ['chain', 'clientData']) {
      if (!vars[need] && !(last && typeof last === 'object' && need in (last as object))) {
        throw new AuthError(
          `the credentials flow did not produce ${need}`,
          [
            'the token endpoint of the NetEase account login (mpay / uni_sauth)',
            'the request signature fields and how they are computed',
            'the response field that carries the Bedrock chain and the skin JWT',
          ],
        );
      }
    }
    return {
      chain: JSON.parse(vars.chain ?? JSON.stringify((last as Record<string, unknown>).chain)) as string[],
      clientData: vars.clientData ?? String((last as Record<string, unknown>).clientData),
      displayName: vars.displayName ?? 'Importer',
      uuid: vars.uuid ?? '',
      xuid: vars.xuid ?? '',
    };
  }
}

/** Reads uid/XUID/displayName out of a captured chain's extraData. */
export function chainExtra(chain: string[]): { uid?: number; xuid?: string; displayName?: string; uuid?: string } {
  for (const token of chain) {
    const parts = token.split('.');
    if (parts.length !== 3) continue;
    try {
      const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as {
        extraData?: { uid?: number; XUID?: string; displayName?: string; identity?: string };
      };
      const extra = payload.extraData;
      if (extra?.displayName) {
        return { uid: extra.uid, xuid: extra.XUID, displayName: extra.displayName, uuid: extra.identity };
      }
    } catch {
      /* skip unreadable token */
    }
  }
  return {};
}

const fill = (template: string, vars: Record<string, string>): string => template.replace(/\$\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

const pick = (value: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined), value);

const truthy = (v: unknown) => Boolean(v);
