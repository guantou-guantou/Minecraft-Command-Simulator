/**
 * The one seam between the importer (plan, scheduler, verification) and a game.
 *
 * Everything above this interface is testable without a server: the scheduler only sees
 * `send`, and a mock transport replays recorded results. See `docs/导入器实施计划.md`.
 */

export type SendOutcome =
  | 'ok'
  /** The server answered with a syntax or permission error. */
  | 'rejected'
  /** No answer in time; for a silent-drop server this is indistinguishable from a lost packet. */
  | 'timeout'
  /** The connection died; the scheduler stops instead of hammering a dead socket. */
  | 'disconnected';

export interface SendResult {
  outcome: SendOutcome;
  command: string;
  /** Server text, when the transport could read one. */
  message?: string;
  at: number;
  ms: number;
}

export interface TransportStats {
  sent: number;
  rejected: number;
  timeouts: number;
  disconnected: number;
}

export interface Transport {
  readonly kind: string;
  /** 进服时服务端给的权限表（目前只有网易传输层有）；没有就返回 null。 */
  permissions?(): { build: boolean; teleport: boolean; raw: Record<string, unknown> } | null;
  probe(): Promise<{ ok: boolean; detail: string }>;
  send(command: string): Promise<SendResult>;
  /** Sends several commands in one wire packet; the default implementation calls `send` in order. */
  sendBatch(commands: string[]): Promise<SendResult[]>;
  readonly stats: TransportStats;
  close(): Promise<void>;
}
