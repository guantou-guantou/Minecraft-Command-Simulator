/* eslint-disable @typescript-eslint/no-explicit-any */
export type Msg = Record<string, any>;

export interface Transport {
  send(msg: Msg): void;
  onMessage(cb: (msg: Msg) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): void;
}

export interface PermissionRequest {
  sessionId: string;
  toolCall: Msg;
  options: { optionId: string; name: string; kind: string }[];
}

export interface ClientHandlers {
  update(sessionId: string, update: Msg): void;
  permission(req: PermissionRequest): Promise<{ optionId: string } | 'cancelled'>;
  /** Throws to refuse. */
  readText(path: string, line?: number, limit?: number): Promise<string>;
  /** Throws to refuse; resolves once the text has been taken over. */
  writeText(path: string, content: string): Promise<void>;
  log?(text: string): void;
  closed(reason: string): void;
}

export class RpcError extends Error {
  code: number;
  data?: unknown;
  constructor(message: string, code = -32603, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

export interface AgentInfo {
  name?: string;
  title?: string;
  version?: string;
  authMethods: { id: string; name?: string; description?: string; type?: string }[];
  embeddedContext: boolean;
}

/** The lines [line, line + limit) of a text, 1-based, as `fs/read_text_file` asks for them. */
export function sliceLines(text: string, line?: number, limit?: number): string {
  if (line === undefined && limit === undefined) return text;
  const lines = text.split('\n');
  const trailing = text.endsWith('\n');
  if (trailing) lines.pop();
  const start = Math.max(0, (line ?? 1) - 1);
  const part = lines.slice(start, limit === undefined ? undefined : start + Math.max(0, limit));
  return part.join('\n') + (trailing && start + part.length >= lines.length && part.length ? '\n' : '');
}

const TIMEOUT = { initialize: 30_000, session: 60_000 };

/** A client of the Agent Client Protocol (https://agentclientprotocol.com): JSON-RPC over a transport that delivers whole messages. */
export class AcpClient {
  private nextId = 1;
  private pending = new Map<number | string, { resolve: (v: any) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> }>();
  private closed = false;
  private closeReason = '';
  info: AgentInfo | null = null;
  private transport: Transport;
  private handlers: ClientHandlers;
  private timeouts: typeof TIMEOUT;

  constructor(transport: Transport, handlers: ClientHandlers, timeouts = TIMEOUT) {
    this.transport = transport;
    this.handlers = handlers;
    this.timeouts = timeouts;
    transport.onMessage((m) => void this.incoming(m));
    transport.onClose((reason) => this.shutdown(reason));
  }

  private request(method: string, params: Msg, timeoutMs?: number): Promise<any> {
    if (this.closed) return Promise.reject(new Error(this.closeReason && this.closeReason !== 'closed' ? this.closeReason : 'The agent is not running'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry: { resolve: (v: any) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> } = { resolve, reject };
      if (timeoutMs) entry.timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The agent did not answer ${method} within ${Math.round(timeoutMs / 1000)} seconds`));
      }, timeoutMs);
      this.pending.set(id, entry);
      try {
        this.transport.send({ jsonrpc: '2.0', id, method, params });
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        reject(e as Error);
      }
    });
  }

  private notify(method: string, params: Msg): void {
    if (!this.closed) this.transport.send({ jsonrpc: '2.0', method, params });
  }

  async initialize(): Promise<AgentInfo> {
    const r = await this.request(
      'initialize',
      { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false, session: { configOptions: { boolean: {} } } }, clientInfo: { name: 'mc-command-sim', title: 'MC Command Simulator', version: '0.4' } },
      this.timeouts.initialize,
    );
    if (r?.protocolVersion !== 1) throw new Error(`The agent speaks ACP version ${r?.protocolVersion}, this program speaks version 1`);
    this.info = {
      name: r.agentInfo?.title ?? r.agentInfo?.name,
      title: r.agentInfo?.title,
      version: r.agentInfo?.version,
      authMethods: Array.isArray(r.authMethods) ? r.authMethods : [],
      embeddedContext: !!r.agentCapabilities?.promptCapabilities?.embeddedContext,
    };
    return this.info;
  }

  async authenticate(methodId: string): Promise<void> {
    await this.request('authenticate', { methodId }, this.timeouts.session);
  }

  async newSession(cwd: string): Promise<{ sessionId: string; configOptions: unknown }> {
    const r = await this.request('session/new', { cwd, mcpServers: [] }, this.timeouts.session);
    if (typeof r?.sessionId !== 'string') throw new Error('The agent did not return a session id');
    return { sessionId: r.sessionId, configOptions: r.configOptions };
  }

  /** Changes one option of the session; resolves to the complete list of options with their values. */
  async setConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<unknown> {
    const r = await this.request('session/set_config_option', typeof value === 'boolean' ? { sessionId, configId, type: 'boolean', value } : { sessionId, configId, value }, this.timeouts.session);
    return r?.configOptions;
  }

  /** Resolves to the stop reason when the turn ends. No timeout: a turn can take as long as the agent needs. */
  async prompt(sessionId: string, prompt: Msg[]): Promise<string> {
    const r = await this.request('session/prompt', { sessionId, prompt });
    return String(r?.stopReason ?? 'end_turn');
  }

  cancel(sessionId: string): void {
    this.notify('session/cancel', { sessionId });
  }

  dispose(): void {
    this.shutdown('closed');
    this.transport.close();
  }

  private shutdown(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = reason;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason === 'closed' ? 'The connection was closed' : reason));
    }
    this.pending.clear();
    this.handlers.closed(reason);
  }

  private async incoming(m: Msg): Promise<void> {
    if (m.method && m.id !== undefined) return this.serve(m);
    if (m.method) {
      if (m.method === 'session/update' && m.params?.sessionId) {
        try {
          this.handlers.update(m.params.sessionId, m.params.update ?? {});
        } catch (e) {
          this.handlers.log?.(`update handler failed: ${(e as Error).message}`);
        }
      }
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new RpcError(String(m.error.message ?? 'The agent reported an error'), m.error.code, m.error.data));
    else p.resolve(m.result);
  }

  /** A request from the agent. */
  private async serve(m: Msg): Promise<void> {
    const reply = (result: unknown): void => {
      if (!this.closed) this.transport.send({ jsonrpc: '2.0', id: m.id, result });
    };
    const fail = (code: number, message: string): void => {
      if (!this.closed) this.transport.send({ jsonrpc: '2.0', id: m.id, error: { code, message } });
    };
    const p = m.params ?? {};
    try {
      if (m.method === 'session/request_permission') {
        const r = await this.handlers.permission({ sessionId: p.sessionId, toolCall: p.toolCall ?? {}, options: Array.isArray(p.options) ? p.options : [] });
        return reply({ outcome: r === 'cancelled' ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: r.optionId } });
      }
      if (m.method === 'fs/read_text_file') {
        if (typeof p.path !== 'string') return fail(-32602, 'path is required');
        return reply({ content: await this.handlers.readText(p.path, typeof p.line === 'number' ? p.line : undefined, typeof p.limit === 'number' ? p.limit : undefined) });
      }
      if (m.method === 'fs/write_text_file') {
        if (typeof p.path !== 'string' || typeof p.content !== 'string') return fail(-32602, 'path and content are required');
        await this.handlers.writeText(p.path, p.content);
        return reply({});
      }
      return fail(-32601, `Method not found: ${m.method}`);
    } catch (e) {
      return fail(e instanceof RpcError ? e.code : -32603, (e as Error).message);
    }
  }
}

/**
 * Initializes the connection and opens a session. When the agent wants a login first, it tries the agent-handled
 * authentication methods once (the ones that do not need a terminal) and asks again.
 */
export async function startSession(client: AcpClient, cwd: string): Promise<{ info: AgentInfo; sessionId: string; configOptions: unknown }> {
  const info = await client.initialize();
  try {
    return { info, ...(await client.newSession(cwd)) };
  } catch (e) {
    const method = info.authMethods.find((m) => !m.type || m.type === 'agent');
    if (!(e instanceof RpcError) || !method) throw withLoginHint(e as Error, info);
    try {
      await client.authenticate(method.id);
      return { info, ...(await client.newSession(cwd)) };
    } catch (e2) {
      throw withLoginHint(e2 as Error, info);
    }
  }
}

function withLoginHint(e: Error, info: AgentInfo): Error {
  if (!info.authMethods.length) return e;
  const names = info.authMethods.map((m) => m.name ?? m.id).join(', ');
  return new Error(`${e.message} (the agent offers these ways to log in: ${names}; log in with the agent's own command first)`);
}