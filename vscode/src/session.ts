import { Simulation } from '../../src/engine/simulation.ts';
import { snapshot } from '../../src/engine/snapshot.ts';
import { formatEvent } from '../../src/eventlog.ts';
import { logicalLines } from '../../src/language/lines.ts';
import { physicalLine, programOf } from './service.ts';

export interface SessionOptions {
  file: string;
  chains?: string[];
  all?: boolean;
  /** `run`: 0 runs each chain once; N activates the chains and advances N ticks. */
  ticks?: number;
  /** `run`: add the world state (JSON) to the log. */
  state?: boolean;
  /** `command`: the commands to run, as the console, in the world as it is. */
  commands?: string[];
}

/**
 * The same actions as the simulator's toolbar, on one world that stays between them:
 * run (reset, then every chain once), activate, deactivate, advance, step, command, reset.
 */
export type SessionAction = 'run' | 'activate' | 'deactivate' | 'advance' | 'step' | 'command' | 'reset';

export interface SessionReport {
  ok: boolean;
  /** The log lines this action added (or the reasons it did not run). */
  lines: string[];
  tick: number;
  /** A tick is half done: the next step continues it. */
  midTick: boolean;
  /** The world was rebuilt because of this action (reset, run, or the script changed since the last one). */
  reset: boolean;
  /** For `step`: the block that ran, with its 0-based physical line (null for the end of a tick). */
  step: { line: number | null; chain: string | null; index: number; command: string; ok: boolean | null; skipped: boolean } | null;
}

/** A simulation that stays alive between commands. */
export class Session {
  readonly text: string;
  private sim: Simulation | null = null;
  private logged = 0;
  /** A chain was run or activated: advance and step then leave the chains as they are, otherwise they start every chosen chain first. */
  private touched = false;

  constructor(text: string) {
    this.text = text;
    const program = programOf(text);
    if (!program.diagnostics.length) this.sim = new Simulation(program);
  }

  act(action: Exclude<SessionAction, 'reset'>, o: SessionOptions, n = 1, reset = false): SessionReport {
    const physical = new Map(logicalLines(this.text).map((l) => [l.line, l.physical]));
    const where = (line: number) => `line ${(physical.get(line) ?? Math.max(0, line - 1)) + 1}`;
    const program = programOf(this.text);
    const sim = this.sim;
    const bad = (lines: string[]): SessionReport => ({ ok: false, lines, tick: sim?.tick ?? 0, midTick: sim?.midTick ?? false, reset, step: null });
    if (!sim) return bad(program.diagnostics.map((d) => `${where(d.line)}: ${d.message}`));
    const names = (): string[] => (o.all || !o.chains?.length ? program.chains.map((c) => c.name) : o.chains);
    const unknown = names().filter((c) => !program.chains.some((x) => x.name === c));
    if (unknown.length && action !== 'command' && action !== 'step' && action !== 'advance') return bad([`No such chain: ${unknown.join(', ')}`]);
    const start = () => {
      for (const c of names()) sim.activate(c);
      this.touched = true;
    };
    let step: SessionReport['step'] = null;
    if (action === 'run') {
      if (n > 0) {
        start();
        sim.advance(n);
      } else {
        for (const c of names()) sim.runChain(c);
        this.touched = true;
      }
    } else if (action === 'activate') start();
    else if (action === 'deactivate') names().forEach((c) => sim.deactivate(c));
    else if (action === 'command') for (const c of o.commands ?? []) sim.runCommand(c, null, [0, 0, 0]);
    else {
      if (!this.touched) {
        if (unknown.length) return bad([`No such chain: ${unknown.join(', ')}`]);
        start();
      }
      if (action === 'advance') sim.advance(n);
      else {
        const s = sim.step();
        step = { line: s.kind === 'block' ? physicalLine(this.text, s.line) : null, chain: s.chain, index: s.index, command: s.command, ok: s.ok, skipped: s.skipped };
      }
    }
    const lines = sim.events.slice(this.logged).map((e) => formatEvent(e, where));
    this.logged = sim.events.length;
    if (step) {
      const what = step.line === null ? `end of tick ${sim.tick - 1}` : `${step.chain}[${step.index}] ${where(sim.lastStep!.line)}: /${step.command} -> ${step.skipped ? 'skipped' : step.ok ? 'ok' : 'failed'}`;
      lines.push(`[step] ${what}`);
    }
    if (action === 'activate') lines.push(`[activated: ${names().join(', ')}]`);
    if (action === 'deactivate') lines.push(`[deactivated: ${names().join(', ')}]`);
    if (action === 'run' && o.state) lines.push(JSON.stringify(snapshot(sim), null, 2));
    const errors = sim.events.filter((e) => e.type === 'chat' && e.kind === 'error').length;
    return { ok: errors === 0, lines, tick: sim.tick, midTick: sim.midTick, reset, step };
  }

  /** The live simulation, for views that show the world (null when the script has errors). */
  get world(): Simulation | null {
    return this.sim;
  }
}

/** Sessions by document. A changed script, `run` and `reset` start a new world. */
export class Sessions {
  private map = new Map<string, Session>();

  act(uri: string, text: string, action: SessionAction, o: SessionOptions, n = 1): SessionReport {
    const old = this.map.get(uri);
    const fresh = action === 'reset' || action === 'run' || !old || old.text !== text;
    const rebuilt = fresh && !!old && action !== 'run' && action !== 'reset';
    if (fresh) this.map.set(uri, new Session(text));
    if (action === 'reset') return { ok: true, lines: ['[reset]'], tick: 0, midTick: false, reset: true, step: null };
    const report = this.map.get(uri)!.act(action, o, n, fresh);
    if (rebuilt) report.lines.unshift('[reset: the script changed]');
    return report;
  }

  /** Kept for the callers that only step and advance. */
  run(uri: string, text: string, action: SessionAction, o: SessionOptions, n = 1): SessionReport {
    return this.act(uri, text, action, o, n);
  }

  get(uri: string): Session | undefined {
    return this.map.get(uri);
  }

  drop(uri: string): void {
    this.map.delete(uri);
  }
}
