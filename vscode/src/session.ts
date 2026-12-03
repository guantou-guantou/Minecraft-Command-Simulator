import { Simulation } from '../../src/engine/simulation.ts';
import { formatEvent } from '../../src/eventlog.ts';
import { logicalLines } from '../../src/language/lines.ts';
import { physicalLine, programOf } from './service.ts';

export interface SessionOptions {
  file: string;
  chains?: string[];
  all?: boolean;
}

export type SessionAction = 'advance' | 'step' | 'reset';

export interface SessionReport {
  ok: boolean;
  /** The log lines this action added (or the reasons it did not run). */
  lines: string[];
  tick: number;
  /** A tick is half done: the next step continues it. */
  midTick: boolean;
  /** The world was rebuilt because of this action (reset, or the script changed since the last one). */
  reset: boolean;
  /** For `step`: the block that ran, with its 0-based physical line (null for the end of a tick). */
  step: { line: number | null; chain: string | null; index: number; command: string; ok: boolean | null; skipped: boolean } | null;
}

/** A simulation that stays alive between commands: advance, step and reset act on the same world. */
export class Session {
  readonly text: string;
  private sim: Simulation | null = null;
  private logged = 0;
  private started = false;
  private errorText: string | null = null;

  constructor(text: string) {
    this.text = text;
    const program = programOf(text);
    if (program.diagnostics.length) this.errorText = 'broken';
    else this.sim = new Simulation(program);
  }

  run(action: Exclude<SessionAction, 'reset'>, o: SessionOptions, n = 1, reset = false): SessionReport {
    const physical = new Map(logicalLines(this.text).map((l) => [l.line, l.physical]));
    const where = (line: number) => `${o.file}:${(physical.get(line) ?? Math.max(0, line - 1)) + 1}`;
    const program = programOf(this.text);
    const sim = this.sim;
    if (!sim) {
      return { ok: false, lines: program.diagnostics.map((d) => `${where(d.line)}: ${d.message}`), tick: 0, midTick: false, reset, step: null };
    }
    const lines: string[] = [];
    if (!this.started) {
      const names = o.all || !o.chains?.length ? program.chains.map((c) => c.name) : o.chains;
      const unknown = names.filter((c) => !program.chains.some((x) => x.name === c));
      if (unknown.length) return { ok: false, lines: [`No such chain: ${unknown.join(', ')}`], tick: sim.tick, midTick: sim.midTick, reset, step: null };
      for (const c of names) sim.activate(c);
      this.started = true;
    }
    let step: SessionReport['step'] = null;
    if (action === 'advance') sim.advance(n);
    else {
      const s = sim.step();
      step = { line: s.kind === 'block' ? physicalLine(this.text, s.line) : null, chain: s.chain, index: s.index, command: s.command, ok: s.ok, skipped: s.skipped };
    }
    for (const e of sim.events.slice(this.logged)) lines.push(formatEvent(e, where));
    this.logged = sim.events.length;
    if (step) {
      const what = step.line === null ? `end of tick ${sim.tick - 1}` : `${step.chain}[${step.index}] ${where(sim.lastStep!.line)}: /${step.command} -> ${step.skipped ? 'skipped' : step.ok ? 'ok' : 'failed'}`;
      lines.push(`[step] ${what}`);
    }
    const errors = sim.events.filter((e) => e.type === 'chat' && e.kind === 'error').length;
    return { ok: errors === 0, lines, tick: sim.tick, midTick: sim.midTick, reset, step };
  }
}

/** Sessions by document. A changed script or an explicit reset starts a new one. */
export class Sessions {
  private map = new Map<string, Session>();

  run(uri: string, text: string, action: SessionAction, o: SessionOptions, n = 1): SessionReport {
    let reset = action === 'reset';
    const old = this.map.get(uri);
    if (!old || old.text !== text || action === 'reset') {
      reset = reset || !!old;
      this.map.set(uri, new Session(text));
    }
    if (action === 'reset') return { ok: true, lines: ['[reset]'], tick: 0, midTick: false, reset: true, step: null };
    const report = this.map.get(uri)!.run(action, o, n, reset);
    if (reset) report.lines.unshift('[reset: the script changed]');
    return report;
  }

  drop(uri: string): void {
    this.map.delete(uri);
  }
}
