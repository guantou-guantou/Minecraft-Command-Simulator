import { readFileSync } from 'node:fs';
import { Simulation } from '../../src/engine/simulation.ts';
import { snapshot } from '../../src/engine/snapshot.ts';
import { formatEvent } from '../../src/eventlog.ts';
import { logicalLines } from '../../src/language/lines.ts';
import { physicalLine, programOf } from './service.ts';

/** A minimal Debug Adapter Protocol server for the simulator: breakpoints on command-block lines, continue, step over, variables and a console. */
interface Request {
  seq: number;
  type: 'request';
  command: string;
  arguments?: Record<string, any>;
}

type Send = (message: Record<string, unknown>) => void;
type Variable = { name: string; value: string; variablesReference: number };

const THREAD = 1;
/** Most command blocks one continue may run, so a runaway script cannot hang the adapter. */
const LIMIT = 200_000;

const shorten = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const fmt = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? `(${v.join(', ')})` : JSON.stringify(v));

export class DebugSession {
  private seq = 1;
  private readFile: (path: string) => string;
  private sim: Simulation | null = null;
  private path = '';
  private text = '';
  private ticks = 20;
  private stopOnEntry: boolean | 'auto' = 'auto';
  /** Logical script lines that have a breakpoint. */
  private breakpoints = new Set<number>();
  private bpRequests = new Map<string, number[]>();
  private logged = 0;
  private paused: ReturnType<Simulation['nextStep']> = null;
  private finished = false;
  private refs = new Map<number, () => Variable[]>();
  private nextRef = 1;

  private send: Send;
  private onExit: () => void;

  constructor(send: Send, onExit: () => void = () => {}, readFile?: (path: string) => string) {
    this.send = send;
    this.onExit = onExit;
    this.readFile = readFile ?? ((p) => readFileSync(p, 'utf8'));
  }

  handle(req: Request): void {
    const a = req.arguments ?? {};
    const respond = (body: Record<string, unknown> = {}) => this.send({ seq: this.seq++, type: 'response', request_seq: req.seq, success: true, command: req.command, body });
    const fail = (message: string) => this.send({ seq: this.seq++, type: 'response', request_seq: req.seq, success: false, command: req.command, message });
    try {
      switch (req.command) {
        case 'initialize':
          respond({ supportsConfigurationDoneRequest: true, supportsTerminateRequest: true, supportsEvaluateForHovers: true });
          return this.event('initialized');
        case 'launch':
          return this.launch(a, respond, fail);
        case 'setBreakpoints':
          return respond({ breakpoints: this.setBreakpoints(a.source?.path ?? '', (a.breakpoints ?? []).map((b: { line: number }) => b.line)) });
        case 'setExceptionBreakpoints':
          return respond();
        case 'configurationDone':
          respond();
          return this.begin();
        case 'threads':
          return respond({ threads: [{ id: THREAD, name: 'simulation' }] });
        case 'stackTrace':
          return respond(this.stackTrace());
        case 'scopes':
          return respond({ scopes: this.scopes() });
        case 'variables':
          return respond({ variables: this.refs.get(a.variablesReference)?.() ?? [] });
        case 'continue':
          respond({ allThreadsContinued: true });
          return this.resume('continue');
        case 'next':
        case 'stepIn':
        case 'stepOut':
          respond();
          return this.resume('next');
        case 'pause':
          return respond();
        case 'evaluate': {
          const r = this.evaluate(String(a.expression ?? ''), String(a.context ?? 'repl'));
          return r.error ? fail(r.error) : respond({ result: r.result, variablesReference: 0 });
        }
        case 'terminate':
        case 'disconnect':
          respond();
          this.finished = true;
          return this.onExit();
        default:
          return fail(`Unsupported request: ${req.command}`);
      }
    } catch (e) {
      fail((e as Error).message);
    }
  }

  private event(event: string, body: Record<string, unknown> = {}): void {
    this.send({ seq: this.seq++, type: 'event', event, body });
  }

  private output(text: string, category = 'stdout', line?: number): void {
    const at = line === undefined ? {} : { source: { name: this.path.split(/[\\/]/).pop(), path: this.path }, line, column: 1 };
    this.event('output', { category, output: `${text}\n`, ...at });
  }

  private launch(a: Record<string, any>, respond: () => void, fail: (m: string) => void): void {
    this.path = String(a.program ?? '');
    if (!this.path) return fail('launch needs "program": the .mcsim file to debug.');
    this.text = this.readFile(this.path);
    if (a.ticks !== undefined && (!Number.isInteger(a.ticks) || a.ticks < 1)) return fail('"ticks" must be a whole number of at least 1.');
    this.ticks = a.ticks ?? 20;
    this.stopOnEntry = a.stopOnEntry ?? 'auto';
    const program = programOf(this.text);
    const where = this.where();
    if (program.diagnostics.length) {
      program.diagnostics.forEach((d) => this.output(`line ${where(d.line)}: ${d.message}`, 'stderr', where(d.line)));
      return fail(`The script has ${program.diagnostics.length} error(s).`);
    }
    const names: string[] = a.chains?.length ? a.chains : program.chains.map((c) => c.name);
    const unknown = names.filter((n) => !program.chains.some((c) => c.name === n));
    if (unknown.length) return fail(`No such chain: ${unknown.join(', ')}`);
    this.sim = new Simulation(program);
    for (const n of names) this.sim.activate(n);
    const earlier = this.bpRequests.get(this.path);
    if (earlier) this.setBreakpoints(this.path, earlier);
    respond();
  }

  /** The 1-based line shown in the editor for a logical script line. */
  private where(): (line: number) => number {
    const physical = new Map(logicalLines(this.text).map((l) => [l.line, l.physical]));
    return (n) => (physical.get(n) ?? Math.max(0, n - 1)) + 1;
  }

  /** The command blocks of the script live on these logical lines; only they can stop the simulation. */
  private stoppable(text: string): Set<number> {
    return new Set(programOf(text).chains.flatMap((c) => c.nodes.map((n) => n.line)).filter((l) => l > 0));
  }

  private setBreakpoints(path: string, lines: number[]): Record<string, unknown>[] {
    this.bpRequests.set(path, lines);
    let text = this.text;
    if (path !== this.path || !text) {
      try {
        text = this.readFile(path);
      } catch {
        return lines.map((line) => ({ verified: false, line, message: 'Cannot read the file.' }));
      }
    }
    const groups = logicalLines(text);
    const ok = this.stoppable(text);
    if (path === this.path || !this.path) this.breakpoints = new Set();
    return lines.map((line) => {
      const g = groups.find((x) => x.physical <= line - 1 && line - 1 < x.physical + x.count);
      if (!g || !ok.has(g.line)) return { verified: false, line, message: 'No command block of a chain starts on this line.' };
      if (path === this.path || !this.path) this.breakpoints.add(g.line);
      return { verified: true, line: g.physical + 1 };
    });
  }

  private begin(): void {
    if (!this.sim) return;
    const entry = this.stopOnEntry === true || (this.stopOnEntry === 'auto' && !this.breakpoints.size);
    this.resume(entry ? 'entry' : 'continue');
  }

  /** Runs blocks until a stop: a breakpoint (continue), the next block (next, entry), or the end of the run. */
  private resume(mode: 'continue' | 'next' | 'entry'): void {
    const sim = this.sim;
    if (!sim || this.finished) return;
    this.refs.clear();
    this.nextRef = 1;
    let first = mode !== 'entry';
    let stepped = false;
    for (let n = 0; n < LIMIT; n++) {
      const nx = sim.nextStep();
      if (!nx) {
        sim.step();
        this.flush();
        if (sim.tick >= this.ticks) return this.end();
        continue;
      }
      if (!first && (mode === 'entry' || (mode === 'next' && stepped) || (mode === 'continue' && this.breakpoints.has(nx.line)))) {
        this.paused = nx;
        this.flush();
        return this.event('stopped', { reason: mode === 'continue' ? 'breakpoint' : mode === 'entry' ? 'entry' : 'step', threadId: THREAD, allThreadsStopped: true });
      }
      first = false;
      sim.step();
      stepped = true;
    }
    this.paused = sim.nextStep();
    this.flush();
    this.output(`Stopped: ${LIMIT} command blocks ran without reaching a breakpoint.`, 'stderr');
    this.event('stopped', { reason: 'pause', threadId: THREAD, allThreadsStopped: true });
  }

  private end(): void {
    this.paused = null;
    this.finished = true;
    this.output(`[done: ${this.ticks} tick(s)]`);
    this.event('terminated');
  }

  private flush(): void {
    const sim = this.sim;
    if (!sim) return;
    const where = this.where();
    for (const e of sim.events.slice(this.logged)) {
      const line = 'line' in e && e.line > 0 ? where(e.line) : undefined;
      this.output(formatEvent(e, (n) => `line ${where(n)}`), e.type === 'chat' && e.kind === 'error' ? 'stderr' : 'stdout', line);
    }
    this.logged = sim.events.length;
  }

  private stackTrace(): Record<string, unknown> {
    const p = this.paused;
    if (!p) return { stackFrames: [], totalFrames: 0 };
    const frame = {
      id: 1,
      name: `${p.chain ?? 'block'}[${p.index + 1}] /${shorten(p.command)}`,
      source: { name: this.path.split(/[\\/]/).pop(), path: this.path },
      line: physicalLine(this.text, p.line) + 1,
      column: 1,
    };
    return { stackFrames: [frame], totalFrames: 1 };
  }

  private scopes(): Record<string, unknown>[] {
    const sim = this.sim;
    if (!sim) return [];
    const snap = snapshot(sim, 500);
    const list = (entries: [string, unknown][]): Variable[] => entries.map(([name, v]) => ({ name, value: fmt(v), variablesReference: 0 }));
    const group = (build: () => Variable[]): number => {
      const ref = this.nextRef++;
      this.refs.set(ref, build);
      return ref;
    };
    const last = sim.lastStep;
    const lastStep = group(() => list(last
      ? [['tick', last.tick], ['chain', last.chain ?? '-'], ['block', last.index + 1], ['command', `/${last.command}`], ['result', last.skipped ? 'skipped' : last.ok ? 'ok' : 'failed']]
      : [['', 'no block has run yet']]));
    const world = group(() => list([['tick', snap.tick], ['gameTime', snap.gameTime], ['timeOfDay', snap.timeOfDay], ['day', snap.day], ['weather', snap.weather], ['difficulty', snap.difficulty], ['spawn', snap.spawn ?? '-']]));
    const scores = group(() => Object.entries(snap.scores).map(([objective, holders]) => ({
      name: objective,
      value: `${Object.keys(holders).length} holder(s)`,
      variablesReference: group(() => list(Object.entries(holders))),
    })));
    const entities = group(() => snap.entities.slice(0, 200).map((e) => ({
      name: e.name ?? `${e.type.replace('minecraft:', '')}#${e.id}`,
      value: e.type.replace('minecraft:', ''),
      variablesReference: group(() => list([['type', e.type], ['position', e.pos], ['rotation', e.rot], ['health', `${e.health}/${e.maxHealth}`], ['tags', e.tags.join(', ') || '-'], ['gamemode', e.gamemode], ['effects', Object.keys(e.effects).join(', ') || '-']])),
    })));
    return [
      { name: 'Last step', variablesReference: lastStep, expensive: false },
      { name: 'World', variablesReference: world, expensive: false },
      { name: 'Scoreboard', variablesReference: scores, expensive: false },
      { name: 'Entities', variablesReference: entities, expensive: false },
    ];
  }

  private evaluate(expression: string, context: string): { result?: string; error?: string } {
    const sim = this.sim;
    if (!sim) return { error: 'The simulation is not running.' };
    const e = expression.trim();
    const score = /^score\s+(\S+)\s+(\S+)$/.exec(e);
    if (score) {
      const holders = snapshot(sim, 0).scores[score[2]];
      if (!holders) return { error: `No objective ${score[2]}.` };
      return holders[score[1]] === undefined ? { error: `${score[1]} has no score in ${score[2]}.` } : { result: String(holders[score[1]]) };
    }
    if (e.startsWith('/')) {
      if (context !== 'repl') return { error: 'Commands run only from the Debug Console.' };
      const ok = sim.runCommand(e, null, [0, 0, 0]);
      this.flush();
      return { result: ok ? 'ok' : 'failed' };
    }
    return { error: 'Type a /command in the Debug Console to run it in the paused world, or "score <holder> <objective>" to read a score.' };
  }
}
