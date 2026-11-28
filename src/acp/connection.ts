import { applyUpdate, emptyTurn, type Turn } from './transcript.ts';
import { AcpClient, RpcError, sliceLines, startSession, type AgentInfo, type PermissionRequest } from './client.ts';
import { ipcTransport } from './ipcTransport.ts';
import { parseCommands, parseConfigOptions, parseUsage, type AgentCommand, type ConfigOption, type Usage } from './config.ts';
import { desktop } from '../ui/desktop.ts';

export interface AcpConfig {
  command: string;
  args: string[];
  cwd: string;
  /** Changes when the environment variables change. */
  envRev?: number;
}

/** What the interface does for the connection; replaced whenever the pane is drawn again. */
export interface AcpHooks {
  getText(): string;
  onTurn(turn: Turn): void;
  permission(req: PermissionRequest): Promise<{ optionId: string } | 'cancelled'>;
  /** Resolves when the user applied the change, throws when they refused it. */
  write(content: string): Promise<void>;
  onClosed(reason: string): void;
}

const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
const joinPath = (dir: string, name: string) => `${dir}${dir.includes('\\') ? '\\' : '/'}${name}`;
const LOG_LINES = 40;

const connections = new Map<number, AcpConnection>();
const metaListeners = new Map<number, Set<() => void>>();

/**
 * Calls `fn` whenever the options, the usage or the commands of the agent of a tab change. Unlike the hooks, a listener is bound to
 * the tab, not to one drawing of the pane, so it keeps working after the pane was closed and opened again.
 */
export function listenAcp(docKey: number, fn: () => void): () => void {
  const set = metaListeners.get(docKey) ?? new Set();
  set.add(fn);
  metaListeners.set(docKey, set);
  return () => {
    set.delete(fn);
  };
}

/** One agent process and one session, for one script tab. */
export class AcpConnection {
  info!: AgentInfo;
  sessionId = '';
  virtualPath = '';
  cwd = '';
  turn: Turn = emptyTurn();
  /** What the agent offers and reports about the session. */
  config: ConfigOption[] = [];
  usage: Usage | null = null;
  commands: AgentCommand[] = [];
  logs: string[] = [];
  /** The script text the agent was last given, so that it is sent again only when it changed. */
  lastScript: string | null = null;
  prompts = 0;
  /** A turn is running. */
  busy = false;
  closed: string | null = null;
  hooks: AcpHooks;
  private client!: AcpClient;
  private id = '';
  readonly key: string;
  readonly docKey: number;

  private constructor(docKey: number, key: string, hooks: AcpHooks) {
    this.docKey = docKey;
    this.key = key;
    this.hooks = hooks;
  }

  static find(docKey: number): AcpConnection | undefined {
    const c = connections.get(docKey);
    return c && !c.closed ? c : undefined;
  }

  static configKey(cfg: AcpConfig): string {
    return JSON.stringify([cfg.command, cfg.args, cfg.cwd, cfg.envRev ?? 0]);
  }

  /** Starts the agent, initializes the protocol and opens a session. Throws a readable error when any step fails. */
  static async open(docKey: number, docName: string, cfg: AcpConfig, hooks: AcpHooks): Promise<AcpConnection> {
    AcpConnection.close(docKey);
    const c = new AcpConnection(docKey, AcpConnection.configKey(cfg), hooks);
    c.id = `doc-${docKey}-${Date.now()}`;
    const started = await desktop?.acpStart(c.id, { command: cfg.command, args: cfg.args, cwd: cfg.cwd || undefined });
    if (!started || started.error || !started.cwd) throw new Error(started?.error ?? 'The desktop shell is not available');
    c.cwd = started.cwd;
    c.virtualPath = joinPath(c.cwd, docName);
    const off = desktop?.onAcp((kind, p) => {
      if (kind === 'log' && p.id === c.id && p.text) c.logs = [...c.logs, ...p.text.split(/\r?\n/).filter(Boolean)].slice(-LOG_LINES);
    });
    c.client = new AcpClient(ipcTransport(c.id), {
      update: (_s, u) => {
        if (u?.sessionUpdate === 'config_option_update') c.config = parseConfigOptions(u.configOptions);
        else if (u?.sessionUpdate === 'usage_update') c.usage = parseUsage(u) ?? c.usage;
        else if (u?.sessionUpdate === 'available_commands_update') c.commands = parseCommands(u.availableCommands);
        else {
          if (!c.busy) return;
          c.turn = applyUpdate(c.turn, u);
          c.hooks.onTurn(c.turn);
          return;
        }
        c.notifyMeta();
      },
      permission: (req) => c.hooks.permission(req),
      readText: async (path, line, limit) => {
        if (norm(path) !== norm(c.virtualPath)) throw new RpcError('Only the open script can be read', -32602);
        return sliceLines(c.hooks.getText(), line, limit);
      },
      writeText: async (path, content) => {
        if (norm(path) !== norm(c.virtualPath)) throw new RpcError('Only the open script can be changed', -32602);
        await c.hooks.write(content);
      },
      closed: (reason) => {
        c.closed = reason;
        off?.();
        if (connections.get(docKey) === c) connections.delete(docKey);
        c.hooks.onClosed(reason);
      },
    });
    connections.set(docKey, c);
    try {
      const s = await startSession(c.client, c.cwd);
      c.info = s.info;
      c.sessionId = s.sessionId;
      c.config = parseConfigOptions(s.configOptions);
      c.notifyMeta();
      return c;
    } catch (e) {
      const message = (e as Error).message;
      const tail = c.logs.slice(-5).filter((l) => !message.includes(l)).join('\n');
      AcpConnection.close(docKey);
      throw new Error(tail ? `${message}\n${tail}` : message);
    }
  }

  /** Sends one prompt turn and resolves to the stop reason; the turn so far is in `turn`. */
  async ask(blocks: Record<string, unknown>[]): Promise<string> {
    this.turn = emptyTurn();
    this.prompts++;
    this.busy = true;
    try {
      return await this.client.prompt(this.sessionId, blocks);
    } finally {
      this.busy = false;
    }
  }

  /** Changes one option of the agent (model, reasoning level, ...); the agent answers with the complete list. */
  async setConfig(id: string, value: string | boolean): Promise<void> {
    const before = this.config;
    this.config = before.map((o) => (o.id === id ? { ...o, currentValue: value } : o));
    this.notifyMeta();
    try {
      const list = parseConfigOptions(await this.client.setConfigOption(this.sessionId, id, value));
      if (list.length) this.config = list;
    } catch (e) {
      this.config = before;
      this.notifyMeta();
      throw e;
    }
    this.notifyMeta();
  }

  private notifyMeta(): void {
    metaListeners.get(this.docKey)?.forEach((f) => f());
  }

  cancel(): void {
    if (!this.closed) this.client.cancel(this.sessionId);
  }

  static close(docKey: number): void {
    const c = connections.get(docKey);
    connections.delete(docKey);
    if (c && !c.closed) {
      c.closed = 'closed';
      c.client?.dispose();
    }
  }
}

/** Ends the agent of a tab (closing the tab, a new conversation). */
export const closeAcp = (docKey: number) => AcpConnection.close(docKey);