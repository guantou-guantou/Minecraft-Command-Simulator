/**
 * Mock transport: replays a recorded run, or answers everything with `ok`.
 *
 * This is what the scheduler is developed and tested against (`docs/导入器实施计划.md`, P0),
 * so that pacing, cancellation, journaling and verification never need a live server.
 */
import type { SendOutcome, SendResult, Transport, TransportStats } from '../transport.ts';

export interface MockStep {
  /** Regular expression (or plain prefix when `exact` is false) matched against the command. */
  match: string;
  outcome: SendOutcome;
  message?: string;
  /** Delay before answering, to model a slow server. */
  delayMs?: number;
  exact?: boolean;
}

export interface MockOptions {
  steps?: MockStep[];
  /** What to answer when no step matches. */
  fallback?: SendOutcome;
  /** Every command the transport saw, for assertions and for the verify phase. */
  onSend?: (command: string) => void;
}

export class MockTransport implements Transport {
  readonly kind = 'mock';
  readonly stats: TransportStats = { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 };
  readonly commands: string[] = [];
  private readonly o: MockOptions;

  constructor(options: MockOptions = {}) {
    this.o = options;
  }

  async probe() {
    return { ok: true, detail: `mock with ${this.o.steps?.length ?? 0} steps` };
  }

  async send(command: string): Promise<SendResult> {
    return (await this.sendBatch([command]))[0];
  }

  async sendBatch(commands: string[], _options: { lingerMs?: number } = {}): Promise<SendResult[]> {
    const out: SendResult[] = [];
    for (const command of commands) {
      const at = Date.now();
      this.commands.push(command);
      this.o.onSend?.(command);
      const step = this.find(command);
      if (step?.delayMs) await new Promise<void>((r) => setTimeout(r, step.delayMs));
      const outcome = step?.outcome ?? this.o.fallback ?? 'ok';
      this.stats.sent++;
      if (outcome === 'rejected') this.stats.rejected++;
      if (outcome === 'timeout') this.stats.timeouts++;
      if (outcome === 'disconnected') this.stats.disconnected++;
      out.push({ outcome, command, message: step?.message, at, ms: Date.now() - at });
    }
    return out;
  }

  async close() {
    /* nothing to close */
  }

  private find(command: string): MockStep | undefined {
    return this.o.steps?.find((s) => (s.exact ? command === s.match : new RegExp(s.match).test(command)));
  }
}

/** Parses the `.jsonl` replay format: one `{ "match": "...", "outcome": "ok" }` object per line. */
export function parseReplay(text: string): MockStep[] {
  const steps: MockStep[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    let parsed: MockStep;
    try {
      parsed = JSON.parse(trimmed) as MockStep;
    } catch (err) {
      throw new Error(`replay line ${index + 1}: ${(err as Error).message}`);
    }
    if (typeof parsed.match !== 'string') throw new Error(`replay line ${index + 1}: match is required`);
    steps.push(parsed);
  }
  return steps;
}
