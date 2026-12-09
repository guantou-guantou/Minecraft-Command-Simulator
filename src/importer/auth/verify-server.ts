/**
 * Client for the third-party verification server that hands out a chain and the rental
 * address (`POST /api/phoenix/login`), and answers the two challenges that cannot be
 * computed locally.
 *
 * Shape taken from ncbuilder `internal/auth/server.go`. `chainInfo` is a STRING containing
 * JSON, not an object - a common source of confusion.
 */
export interface VerifyLoginResponse {
  success: boolean;
  message?: string;
  username?: string;
  uid?: string;
  /** JSON string: {"chain":["t1","t2"]} */
  chainInfo?: string;
  token?: string;
  /** `host:port` the RakNet session must dial. */
  ip_address?: string;
  respond_to?: string;
  prove?: string;
}

export interface VerifyServerOptions {
  baseUrl: string;
  timeoutMs?: number;
}

export class VerifyServerError extends Error {}

export class VerifyServer {
  private readonly base: string;
  private readonly timeoutMs: number;

  constructor(o: VerifyServerOptions) {
    this.base = o.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = o.timeoutMs ?? 10000;
  }

  get url() {
    return this.base;
  }

  async login(serverCode: string, clientPublicKey?: string): Promise<VerifyLoginResponse> {
    const body = await this.post('/api/phoenix/login', { server_code: serverCode, client_public_key: clientPublicKey });
    const data = body as VerifyLoginResponse;
    if (!data.success) throw new VerifyServerError(`the verification server refused: ${data.message ?? 'no message'}`);
    if (!data.chainInfo) throw new VerifyServerError('the verification server returned no chainInfo');
    if (!data.ip_address) throw new VerifyServerError('the verification server returned no ip_address');
    return data;
  }

  /** Some servers require a bearer secret first (`GET /api/new`). */
  async newSecret(): Promise<string> {
    const res = await this.request('/api/new', { method: 'GET' });
    const text = res.text.trim();
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      const v = json.token ?? json.secret ?? json.data ?? json.key;
      if (typeof v === 'string') return v;
    } catch {
      /* plain text answer */
    }
    return text;
  }

  /** The answer for GetStartType is computed by the server in this mode; it echoes the content. */
  async transferStartType(content: string): Promise<string> {
    const body = (await this.request(`/api/phoenix/transfer_start_type?content=${encodeURIComponent(content)}`, { method: 'POST', json: {} })).json as { success?: boolean; data?: string } | null;
    if (!body || typeof body.data !== 'string') throw new VerifyServerError('transfer_start_type returned no data');
    return body.data;
  }

  /** The answer for GetMCPCheckNum; it cannot be derived from the challenge alone. */
  async transferCheckNum(first?: string, second?: string): Promise<string> {
    const body = (await this.request('/api/phoenix/transfer_check_num', { method: 'POST', json: { first, second } })).json as { success?: boolean; value?: string } | null;
    if (!body || typeof body.value !== 'string') throw new VerifyServerError('transfer_check_num returned no value');
    return body.value;
  }

  async health(): Promise<void> {
    await this.newSecret();
  }

  private async post(path: string, json: unknown) {
    const res = await this.request(path, { method: 'POST', json });
    if (!res.json) throw new VerifyServerError(`${path} returned non-JSON: ${res.text.slice(0, 120)}`);
    return res.json;
  }

  private async request(path: string, o: { method: 'GET' | 'POST'; json?: unknown }): Promise<{ text: string; json: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.base}${path}`, {
        method: o.method,
        headers: o.json === undefined ? undefined : { 'content-type': 'application/json' },
        body: o.json === undefined ? undefined : JSON.stringify(o.json),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new VerifyServerError(`${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { text, json };
    } catch (err) {
      if (err instanceof VerifyServerError) throw err;
      throw new VerifyServerError(`cannot reach ${this.base}: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Splits the chainInfo string into the array the Login packet wants. */
export function parseChainInfo(chainInfo: string): string[] {
  const parsed = JSON.parse(chainInfo) as { chain?: unknown };
  if (!Array.isArray(parsed.chain) || parsed.chain.some((t) => typeof t !== 'string')) {
    throw new VerifyServerError('chainInfo has no chain[] of JWT strings');
  }
  return parsed.chain as string[];
}
