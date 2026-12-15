import type { Simulation, StepInfo } from '../engine/simulation.ts';

export type Action = 'entry' | 'continue' | 'next' | 'tick';
export type Reason = 'entry' | 'breakpoint' | 'step' | 'tick' | 'pause' | 'end' | 'steps' | 'ticks';
export type Candidate = NonNullable<ReturnType<Simulation['nextStep']>>;

/** One cursor per simulation. Only the driver may start a tick, never a view. */
export class DebugController {
  sim: Simulation;
  candidate: Candidate | null = null;
  last: StepInfo | null = null;
  reason: Reason | null = null;
  private action: Action = 'entry';
  private pass = false;
  private steps = 0;
  private startTick = 0;
  private endTick: number;
  private limits: { steps: number; ticks: number };

  constructor(sim: Simulation, endTick = Infinity, limits = { steps: 200000, ticks: 10000 }) {
    this.sim = sim;
    this.endTick = endTick;
    this.limits = limits;
  }

  resume(action: Action) {
    this.pass = !!this.candidate && this.reason !== 'steps' && this.reason !== 'ticks';
    this.action = action;
    this.steps = 0;
    this.startTick = this.sim.tick;
    this.reason = null;
  }

  pause() {
    // Pause between jobs. Never open a fresh tick just to display the cursor.
    this.candidate = this.sim.midTick ? this.sim.nextStep() : null;
    this.reason = 'pause';
  }

  /** Run one scheduler transition. A caller can yield between any two transitions. */
  advance(lines: ReadonlySet<number>): Reason | null {
    if (this.reason) return this.reason;
    const s = this.sim;
    if (s.tick >= this.endTick || (this.endTick === Infinity && !s.midTick && !s.pendingJobs))
      return this.reason = 'end';
    if (s.tick - this.startTick >= this.limits.ticks) return this.reason = 'ticks';
    const next = this.candidate = s.nextStep();
    if (next) {
      if (!this.pass) {
        if (this.action === 'entry') return this.reason = 'entry';
        if (this.action === 'next' && this.steps) return this.reason = 'step';
        if (next.line > 0 && lines.has(next.line)) return this.reason = 'breakpoint';
      }
      if (this.steps >= this.limits.steps) return this.reason = 'steps';
      this.steps++;
    }
    this.pass = false;
    this.candidate = null;
    const result = s.step();
    if (result.kind === 'block') this.last = result;
    else if (this.action === 'tick') return this.reason = 'tick';
    return null;
  }
}
