/**
 * The one seam between the importer (plan, scheduler, verification) and a game.
 *
 * Everything above this interface is testable without a server: the scheduler only sees
 * `send`, and a mock transport replays recorded results. See `docs/导入器实施计划.md`.
 */

import type { SignResult, SignTask } from './nbt/sign.ts';
import type { ConsoleContainerResult, ConsoleContainerTask } from './console-task.ts';
import type { StructureBlockTask } from './plan.ts';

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

export interface TargetTickingAreaOptions {
  bounds: { from: [number, number, number]; to: [number, number, number] };
}

export interface ConsoleSessionOptions {
  bounds: { from: [number, number, number]; to: [number, number, number] };
  floorY: number;
}

export interface Transport {
  readonly kind: string;
  /** The transport already applies `commandRatePerSecond` itself; the runner must not pace a second time. */
  readonly pacesCommands?: boolean;
  /** A match requires a fresh server read. Verify mode cannot send edits. */
  syncSign?(task: SignTask, mode: 'write' | 'verify'): Promise<SignResult>;
  /** Placement-based write (NetEase): place a sign on a temporary workbench, clone it into place, then verify. */
  writeSignPlaced?(task: SignTask, options?: { tempY?: number }): Promise<SignResult>;
  /** Batch placement: prepare several source signs on a fixed console, then clone/verify targets. */
  writeSignsPlaced?(tasks: SignTask[]): Promise<SignResult[]>;
  /** Rebuild a whole chest with display-named items on a temporary workbench, then clone it into place. */
  consoleContainer?(task: ConsoleContainerTask, options?: { floorY?: number }): Promise<ConsoleContainerResult>;
  /** Batch rebuild: prepare up to four source chests on the fixed console, then clone/verify targets. */
  consoleContainers?(tasks: ConsoleContainerTask[]): Promise<ConsoleContainerResult[]>;
  /** Apply structure-block settings with packet 90 and confirm them by the server's BlockActorData echo. */
  writeStructureBlocks?(tasks: StructureBlockTask[]): Promise<{ ok: boolean; detail: string }[]>;
  /** Short-lived ticking area around the import target, used only while placing the initial blocks. */
  beginTargetTickingArea?(bounds: TargetTickingAreaOptions['bounds']): Promise<{ ok: boolean; detail: string; active?: boolean }>;
  endTargetTickingArea?(): Promise<{ ok: boolean; detail: string }>;
  /** Fixed console with its own ticking area. One session covers all containers and signs. */
  beginConsole?(options: ConsoleSessionOptions): Promise<{ ok: boolean; detail: string }>;
  endConsole?(): Promise<{ ok: boolean; detail: string }>;
  /** Switch to creative and keep flight active; the runner calls this after the op check. */
  ensureCreativeFlight?(): Promise<{ ok: boolean; detail: string }>;
  /** 进服时服务端给的权限表（目前只有网易传输层有）；没有就返回 null。 */
  permissions?(): { build: boolean; teleport: boolean; raw: Record<string, unknown> } | null;
  /** Optional in-game action-bar message (NetEase uses titleraw actionbar). May contain newlines and § colours. */
  actionbar?(text: string): Promise<void>;
  /** Optional cumulative counter for HUD retry numbers (container opens/readbacks retried). */
  retryCount?(): number;
  /** Reliable teleport (NetEase waits for the server position); falls back to a raw tp command. */
  moveTo?(pos: [number, number, number]): Promise<boolean>;
  probe(): Promise<{ ok: boolean; detail: string }>;
  send(command: string): Promise<SendResult>;
  /**
   * Sends several commands in one wire packet; the default implementation calls `send` in order.
   * `lingerMs` waits after the batch: only needed when nothing follows (a single command from the
   * CLI), never between import batches — that wait used to cost 1.2 s per batch.
   */
  sendBatch(commands: string[], options?: { lingerMs?: number }): Promise<SendResult[]>;
  readonly stats: TransportStats;
  close(): Promise<void>;
}
