import type { Dimension } from '../language/dimension.ts';
import { DIRS, DIR_ID, DIR_VEC, type Chain, type ChainNode, type Dir, type FunctionDecl, type Program, type Vec3 } from '../language/types.ts';
import type { StructureTemplate } from './structure.ts';
import { createBuiltinRegistry } from './builtins.ts';
import { tickAnimations } from './molang-commands.ts';
import { tickWorld } from './clock.ts';
import { executeCommand } from './commands.ts';
import { tickInstant } from './health-commands.ts';
import type { Registry } from './registry.ts';
import { resolveTargets } from './selector.ts';
import { CommandError, label, type BlockData, type CommandBlockData, type Entity, type SimEvent } from './types.ts';
import { loopSetup } from '../language/loops.ts';
import { COMMAND_BLOCK_MODE, buildWorld, type World } from './world.ts';

export interface NodeResult {
  line: number;
  success: boolean;
  skipped: boolean;
}

interface ChainState {
  powered: boolean;
  last: boolean[];
}

interface BlockRuntime {
  powered: boolean;
  last: boolean;
}

/** What one step of the simulation ran: a command block (or the end of the tick). */
export interface StepInfo {
  dim: Dimension;
  tick: number;
  kind: 'block' | 'tick';
  line: number;
  chain: string | null;
  index: number;
  pos: Vec3 | null;
  command: string;
  /** The result of the block: true succeeded, false failed, null for the end of a tick. */
  ok: boolean | null;
  /** The block was reached but did not run its command (needs redstone, conditional, already ran in this tick, ...). */
  skipped: boolean;
}

/** What the commands of one script line cost, over every time they ran since the last reset. */
export interface LineStat {
  runs: number;
  fail: number;
  ms: number;
  /** How many times an execute ... run reached its command (selectors and as/at multiply it); 0 for commands without execute. */
  leaves: number;
}

/** `passed` marks a chain block that waits for its delay after the block in front of it triggered it. */
type Job = { tick: number; passed?: boolean } & ({ chain: Chain; idx: number } | { pos: Vec3; dim?: Dimension });

const CHAIN_BLOCK = 'minecraft:chain_command_block';
const key = (p: Vec3) => p.join(',');
/** The key of a command block cell: the overworld ones stay `x,y,z`, the others get their dimension in front. */
const ck = (p: Vec3, dim?: Dimension) => (dim && dim !== 'overworld' ? `${dim}|${key(p)}` : key(p));
const add = (p: Vec3, d: Vec3) => p.map((v, i) => v + d[i]) as Vec3;
/**
 * Ticks from the moment a block gets its signal to its first run: a delay of 0 or 1 runs in that very tick, n runs n - 1 ticks later
 * (verified in game, probe pack 04). Chain blocks and the later runs of a repeating block wait the full delay.
 */
const firstWait = (cb: { delay: number; firstTick?: boolean }, repeating: boolean) => (repeating && cb.firstTick ? 0 : Math.max(0, cb.delay - 1));
const dirOf = (data: BlockData): Dir => DIRS.find((d) => DIR_ID[d] === data.states.facing_direction) ?? 'east';

function cbOf(data: BlockData): CommandBlockData {
  const mode = COMMAND_BLOCK_MODE[data.id];
  return data.cb ?? { command: '', delay: 0, power: mode === 'cha' ? 'always_on' : 'needs_redstone', line: 0, rotation: [0, 0], ...(mode === 'rep' ? { firstTick: true } : {}) };
}

export class Simulation {
  program: Program;
  world: World;
  /** Structures saved in `disk` mode or imported from files; unlike the world they survive Reset. */
  library = new Map<string, StructureTemplate>();
  events: SimEvent[] = [];
  tick = 0;
  commands: Registry = createBuiltinRegistry();
  /** Drops trace and change events entirely (used by analysis tools that only need results). */
  quiet = false;
  /** Maximum trace and change events recorded per command; the rest are counted and dropped. */
  traceBudget = 5000;
  private states = new Map<string, ChainState>();
  /** Command blocks that already ran in this tick (cell -> number of writes when it ran); cleared at every tick. */
  private ran = new Map<string, number>();
  private ranOrder: string[] = [];
  private inTick = false;
  private jobsDone = 0;
  private executed = 0;
  private leafCount = 0;
  private tickStart = 0;
  private tickMs = 0;
  private declared = new Map<string, { chain: string; index: number; generation: number; line: number }>();

  /** A cloned command can carry the original line. Only bind original, unique cells. */
  sourceAt(pos: Vec3, dim: Dimension = 'overworld') {
    const source = this.declared.get(ck(pos, dim));
    if (!source || source.generation !== this.world.generation(pos, dim)) return;
    const cb = this.blockAt(pos, dim)?.cb;
    return cb && cb.line === source.line ? source : undefined;
  }

  get pendingJobs() { return this.queue.length > 0 || this.world.scheduled.length > 0 || this.world.builds.length > 0; }
  /** The result of the last call of step(). */
  lastStep: StepInfo | null = null;
  /** Statistics for the profile panel: per script line and per tick; cleared by reset() and resetProfile(). */
  profile: { lines: Map<number, LineStat>; ticks: { tick: number; jobs: number; ms: number }[] } = { lines: new Map(), ticks: [] };
  private blockRt = new Map<string, BlockRuntime>();
  private queue: Job[] = [];
  private functions: Map<string, FunctionDecl>;

  /** library is the structure library to use (the interface shares one between runs); it must be given here, because the loops save their structures into it while the simulation is built. */
  constructor(program: Program, library?: Map<string, StructureTemplate>) {
    this.program = program;
    if (library) this.library = library;
    this.world = buildWorld(program);
    this.functions = new Map(program.functions.map((f) => [f.name, f]));
    this.setupLoops();
    this.initChains();
  }

  reset(): void {
    this.world = buildWorld(this.program);
    this.events = [];
    this.tick = 0;
    this.resetProfile();
    this.setupLoops();
    this.initChains();
  }

  /** Saves the two structures of every while: loop, as the user does once in the game after building the blocks (the events of these commands are not kept). */
  private setupLoops(): void {
    const kept = this.events.length;
    for (const c of this.program.chains) for (const cmd of loopSetup(c)) this.runCommand(`/${cmd}`, null, [0, 0, 0]);
    this.events.length = kept;
  }

  resetProfile(): void {
    this.profile = { lines: new Map(), ticks: [] };
  }

  private initChains(): void {
    this.queue = [];
    this.inTick = false;
    this.lastStep = null;
    this.ranOrder = [];
    this.ran.clear();
    this.declared.clear();
    for (const c of this.program.chains) c.nodes.forEach((n, index) => {
      if (!n.pos) return;
      const cell = ck(n.pos, c.dm);
      const generation = this.declared.has(cell) ? -1 : this.world.generation(n.pos, c.dm);
      this.declared.set(cell, { chain: c.name, index, generation, line: n.line });
    });
    this.states.clear();
    this.blockRt.clear();
    for (const c of this.program.chains) this.states.set(c.name, { powered: false, last: c.nodes.map(() => false) });
    for (const c of this.program.chains) {
      const entry = c.nodes[0];
      if (entry && entry.cb.mode !== 'cha' && entry.cb.power === 'always_on') this.activate(c.name);
    }
  }

  findEntity(name: string): Entity | undefined {
    return this.world.entities.find((e) => e.name === name);
  }

  private chain(name: string): Chain {
    const chain = this.program.chains.find((c) => c.name === name);
    if (!chain) throw new Error(`Unknown chain "${name}"`);
    return chain;
  }

  private rt(p: Vec3, dim?: Dimension): BlockRuntime {
    let r = this.blockRt.get(ck(p, dim));
    if (!r) this.blockRt.set(ck(p, dim), (r = { powered: false, last: false }));
    return r;
  }

  private emit = (e: SimEvent) => void this.events.push(e);

  /** Entities a selector matches when run from the console at the origin. */
  select(selector: string, from: Vec3 = [0, 0, 0]): Entity[] {
    return resolveTargets(selector, { executor: null, pos: from, rot: [0, 0], anchor: 'feet' }, this.world);
  }

  runCommand(text: string, executor: Entity | null, pos: Vec3, line = 0, rotation?: [number, number], source: 'block' | 'console' = 'console', dim?: Dimension): boolean {
    const t0 = performance.now();
    const leaves = this.leafCount;
    const ok = this.runCommandCore(text, executor, pos, line, rotation, source, dim);
    if (line > 0) {
      const s = this.profile.lines.get(line) ?? { runs: 0, fail: 0, ms: 0, leaves: 0 };
      s.runs++;
      if (!ok) s.fail++;
      s.ms += performance.now() - t0;
      s.leaves += this.leafCount - leaves;
      this.profile.lines.set(line, s);
    }
    return ok;
  }

  private runCommandCore(text: string, executor: Entity | null, pos: Vec3, line: number, rotation: [number, number] | undefined, source: 'block' | 'console', dim?: Dimension): boolean {
    const rot: [number, number] = rotation ? [...rotation] : executor ? [...executor.rot] : [0, 0];
    const src = text.trim().replace(/^\//, '');
    if (!src) return false;
    let used = 0;
    let dropped = 0;
    const emit = (raw: SimEvent) => {
      let e = raw;
      if (source === 'block' && e.type === 'chat' && e.kind === 'system' && !e.to) {
        if (this.quiet || this.world.gamerules.commandblockoutput === false) return;
        e = { ...e, text: `\u00a77\u00a7o[!: ${e.text}]\u00a7r` };
      }
      if (source === 'console' && executor?.type === 'minecraft:player' && e.type === 'chat' && e.kind === 'system' && !e.to && this.world.gamerules.sendcommandfeedback !== false) {
        const who = executor.name ?? label(executor);
        for (const other of this.world.entities) {
          if (other === executor || other.type !== 'minecraft:player') continue;
          this.emit({ ...e, to: other.name ?? label(other), text: `\u00a77\u00a7o[${who}: ${e.text}]\u00a7r` });
        }
      }
      if (e.type === 'trace' || e.type === 'change') {
        if (this.quiet) return;
        if (++used > this.traceBudget) {
          dropped++;
          return;
        }
      }
      this.emit(e);
    };
    const env = { world: this.world, library: this.library, commands: this.commands, functions: this.functions, source, tick: this.tick, line, emit, leaf: () => void this.leafCount++, cloned: this.cloned, waitingAt: this.waitingAt };
    try {
      const ok = executeCommand(src, { executor, pos, rot, anchor: 'feet' as const, ...(dim ? { dim } : {}) }, env) > 0;
      if (dropped) {
        this.note(line, 'unimplemented', ` further trace/change event(s) were not recorded (budget: ${this.traceBudget} per command)`);
      }
      return ok;
    } catch (e) {
      if (!(e instanceof CommandError)) throw e;
      this.emit({ type: 'trace', tick: this.tick, line, branch: null, status: e.status, message: e.message });
      this.emit({ type: 'chat', kind: 'error', tick: this.tick, line, sender: null, text: e.message, ...(source === 'block' ? { block: true as const } : {}) });
      return false;
    }
  }

  sendChat(text: string, sender: Entity | null): void {
    this.emit({ type: 'chat', kind: 'say', tick: this.tick, line: 0, sender: sender ? (sender.name ?? sender.type) : null, text });
  }

  private origin(node: ChainNode): Vec3 {
    const [x, y, z] = node.pos ?? [0, 0, 0];
    return [x + 0.5, y + 0.5, z + 0.5];
  }

  private note(line: number, status: 'condition_false' | 'unimplemented', message: string): void {
    this.emit({ type: 'trace', tick: this.tick, line, branch: null, status, message });
  }

  private execNode(chain: Chain, idx: number, last: boolean[]): NodeResult {
    const node = chain.nodes[idx];
    if (node.cb.conditional && !last[idx - 1]) {
      this.note(node.line, 'condition_false', 'skipped: conditional block, previous block did not succeed');
      last[idx] = false;
      return { line: node.line, success: false, skipped: true };
    }
    this.executed++;
    last[idx] = this.runCommand(node.command, null, this.origin(node), node.line, chain.rotation, 'block', chain.dm);
    return { line: node.line, success: last[idx], skipped: false };
  }

  /** Runs every block once, in order, ignoring mode, power and delay (debug helper). */
  runChain(name: string): NodeResult[] {
    const chain = this.chain(name);
    const last: boolean[] = [];
    return chain.nodes.map((node, idx) => {
      if (node.cb.mode === 'rep' || node.cb.delay > 0) {
        this.note(node.line, 'unimplemented', 'repeat mode and delay are ignored by an immediate run; use activate() and advance()');
      }
      return this.execNode(chain, idx, last);
    });
  }

  /** Sends a redstone signal to the chain entry. Repeat chains stay active until deactivate(). */
  activate(name: string): void {
    const chain = this.chain(name);
    const entry = chain.nodes[0];
    if (!entry) return;
    if (entry.pos) {
      this.activateAt(entry.pos, chain.nodes.flatMap((n) => (n.pos ? [n.pos] : [])), entry.line, chain.dm);
      return;
    }
    const st = this.states.get(name)!;
    if (entry.cb.mode === 'rep' && st.powered) return;
    st.powered = true;
    if (entry.cb.mode === 'cha') {
      this.note(entry.line, 'condition_false', 'not run: a chain command block is not started by a signal, only by the block in front of it');
      return;
    }
    if (entry.cb.power === 'needs_redstone') this.cancelVirtual(chain);
    this.enqueueOnce({ tick: this.tick + firstWait(entry.cb, entry.cb.mode === 'rep'), chain, idx: 0 });
  }

  /** Powers the command block at a world position (and optionally more blocks) and triggers it. */
  activateAt(pos: Vec3, alsoPower: Vec3[] = [], line = 0, dim?: Dimension): void {
    const data = this.blockAt(pos, dim);
    const mode = data && COMMAND_BLOCK_MODE[data.id];
    if (!data || !mode) {
      this.note(line, 'condition_false', `not activated: (${pos.join(', ')}) is not a command block`);
      return;
    }
    if (mode === 'rep' && this.rt(pos, dim).powered) return;
    this.rt(pos, dim).powered = true;
    for (const p of alsoPower) this.rt(p, dim).powered = true;
    if (mode === 'cha') {
      if (!this.fedBy(pos, dim)) this.note(line || cbOf(data).line, 'condition_false', 'not run: a chain command block is not started by a signal, only by the block in front of it');
      return;
    }
    if (cbOf(data).power === 'needs_redstone') this.cancelAt(pos, dim);
    this.enqueueOnce({ tick: this.tick + firstWait(cbOf(data), mode === 'rep'), pos, dim });
  }

  /** True when a command block next to `pos` points at it (that block triggers it when it runs). */
  private fedBy(pos: Vec3, dim?: Dimension): boolean {
    return DIRS.some((d) => {
      const nb = add(pos, DIR_VEC[d]);
      const data = this.blockAt(nb, dim);
      if (!data || !COMMAND_BLOCK_MODE[data.id]) return false;
      const to = add(nb, DIR_VEC[dirOf(data)]);
      return to[0] === pos[0] && to[1] === pos[1] && to[2] === pos[2];
    });
  }

  /** A block that is triggered twice in the same tick (for example by initChains and an explicit activate) still runs once. */
  private enqueueOnce(job: Job): void {
    const same = (j: Job) =>
      j.tick === job.tick && ('pos' in j && 'pos' in job ? ck(j.pos, j.dim) === ck(job.pos, job.dim) : 'chain' in j && 'chain' in job && j.chain === job.chain && j.idx === job.idx);
    if (!this.queue.some(same)) this.queue.push(job);
  }

  /**
   * Drops the waiting run of an impulse or repeating block: losing the signal cancels it, and a new signal starts the delay again
   * (verified in game, probe pack 04). A waiting chain block was triggered by the block in front of it and does not depend on the signal.
   */
  private cancelAt(pos: Vec3, dim?: Dimension): void {
    if (this.blockAt(pos, dim)?.id === CHAIN_BLOCK) return;
    const cell = ck(pos, dim);
    this.queue = this.queue.filter((j) => !('pos' in j) || ck(j.pos, j.dim) !== cell);
  }

  /**
   * A command block written by clone is a new block. An always active impulse or repeating block gets its signal in the next tick and
   * then waits as usual, also when the same block stood there and had run (verified in game, probe pack 05). A block switched with
   * setblock does not start, although it keeps its always active setting. Structure load works the same way, and it also brings back the
   * runs that were waiting when the structure was saved, with the ticks they had left: a repeating block then has two lines of runs
   * (verified in game, probe packs 06 and 06b). In which order several of them start is open: the game does not follow the order they were placed in.
   */
  private cloned = (pos: Vec3, old: BlockData, dim: Dimension, waiting: number[] = []): void => {
    const data = this.blockAt(pos, dim)!;
    const active = (b: BlockData) => !!b.cb && b.cb.power === 'always_on' && COMMAND_BLOCK_MODE[b.id] !== undefined && b.id !== CHAIN_BLOCK;
    // The structure stores only the ticks left. A chain block can only wait because the block in front of it triggered it, so its run is
    // `passed` like the original one: it takes the same place in its tick and is dropped when the block becomes another kind
    // (verified in game, probe pack 12b, P02 and P03).
    const passed = data.id === CHAIN_BLOCK ? { passed: true } : {};
    const stored = () => waiting.forEach((left) => this.enqueueOnce({ tick: this.tick + left, pos, dim, ...passed }));
    if (!active(old) && !active(data)) return stored();
    const cell = ck(pos, dim);
    this.queue = this.queue.filter((j) => !('pos' in j) || ck(j.pos, j.dim) !== cell);
    this.rt(pos, dim).powered = active(data);
    if (active(data)) this.queue.push({ tick: this.tick + 1 + firstWait(cbOf(data), COMMAND_BLOCK_MODE[data.id] === 'rep'), pos, dim });
    stored();
  };

  /**
   * Without a signal a copied impulse or repeating block does not run, so only always active blocks and chain blocks count. Runs a block
   * was waiting for as a chain block are not stored once it is another kind: the original would drop them (verified in game, probe pack 12b, P05).
   */
  private waitingAt = (pos: Vec3, dim: Dimension): number[] => {
    const data = this.blockAt(pos, dim);
    if (!data || (data.id !== CHAIN_BLOCK && cbOf(data).power !== 'always_on')) return [];
    const cell = ck(pos, dim);
    return this.queue.flatMap((j) => ('pos' in j && ck(j.pos, j.dim) === cell && !(j.passed && data.id !== CHAIN_BLOCK) ? [Math.max(0, j.tick - this.tick)] : []));
  };

  private cancelVirtual(chain: Chain): void {
    if (chain.nodes[0]?.cb.mode === 'cha') return;
    this.queue = this.queue.filter((j) => 'pos' in j || j.chain !== chain || j.idx !== 0);
  }

  deactivateAt(pos: Vec3, dim?: Dimension): void {
    this.rt(pos, dim).powered = false;
    this.cancelAt(pos, dim);
  }

  deactivate(name: string): void {
    const chain = this.chain(name);
    this.states.get(name)!.powered = false;
    this.cancelVirtual(chain);
    for (const n of chain.nodes) if (n.pos) this.deactivateAt(n.pos, chain.dm);
  }

  advance(ticks = 1): void {
    for (let n = 0; n < ticks; n++) {
      if (!this.inTick) this.beginTick();
      for (let job = this.nextJob(); job; job = this.nextJob()) this.runJob(job);
      this.finishTick();
    }
  }

  /**
   * Runs the next command block of the current tick (or ends the tick when none is left) and says what happened. The ticks that
   * advance() and step() make are the same: step() just stops between the blocks.
   */
  step(): StepInfo {
    if (!this.inTick) this.beginTick();
    const job = this.nextJob();
    if (!job) {
      const info: StepInfo = { tick: this.tick, kind: 'tick', dim: 'overworld', line: 0, chain: null, index: -1, pos: null, command: '', ok: null, skipped: false };
      this.finishTick();
      return (this.lastStep = info);
    }
    return (this.lastStep = this.runJob(job));
  }

  /**
   * The command block step() would run next in the current tick, without running it; null when the tick has no block left (step()
   * would end the tick). Starts the tick when none is under way, like step().
   */
  nextStep(): Omit<StepInfo, 'kind' | 'ok' | 'skipped'> | null {
    if (!this.inTick) this.beginTick();
    if (this.jobsDone >= Number(this.world.gamerules.maxcommandchainlength)) return null;
    const job = this.queue[this.dueIndex()];
    if (!job) return null;
    if ('pos' in job) {
      const data = this.blockAt(job.pos, job.dim);
      const cb = data && COMMAND_BLOCK_MODE[data.id] ? cbOf(data) : null;
      const d = this.sourceAt(job.pos, job.dim);
      return { tick: this.tick, dim: job.dim ?? 'overworld', line: d?.line ?? 0, chain: d?.chain ?? null, index: d?.index ?? -1, pos: job.pos, command: cb?.command ?? '' };
    }
    const n = job.chain.nodes[job.idx];
    return { tick: this.tick, dim: job.chain.dm ?? 'overworld', line: n.line, chain: job.chain.name, index: job.idx, pos: null, command: n.command };
  }

  /** True while a tick is half done (after step() ran some of its blocks). */
  get midTick(): boolean {
    return this.inTick;
  }

  private beginTick(): void {
    tickWorld(this.world);
    const due = this.world.builds.filter((b) => b.tick <= this.tick);
    if (due.length) {
      this.world.builds = this.world.builds.filter((b) => b.tick > this.tick);
      for (const b of due.sort((a, b) => a.tick - b.tick)) b.run();
    }
    this.tickEffects();
    tickAnimations(this.world.entities, this.tick + 1, this.emit, this.quiet, this.world.molangTemp);
    this.ran.clear();
    this.ranOrder = [];
    this.jobsDone = 0;
    this.tickMs = 0;
    this.tickStart = performance.now();
    this.inTick = true;
  }

  /**
   * Chain blocks whose delay ends in this tick run after the impulse and repeating blocks of the tick: a repeating block that keeps
   * triggering a delayed chain gets in once more before the end of the chain can stop it (probe pack 12, A03 and A04).
   */
  private dueIndex(): number {
    const i = this.queue.findIndex((j) => j.tick <= this.tick && !j.passed);
    return i >= 0 ? i : this.queue.findIndex((j) => j.tick <= this.tick);
  }

  /** The next job due in this tick, or null when the tick is done (or the chain limit cut it off). */
  private nextJob(): Job | null {
    const cap = Number(this.world.gamerules.maxcommandchainlength);
    const i = this.dueIndex();
    if (i < 0) return null;
    if (++this.jobsDone > cap) {
      this.queue = this.queue.filter((j) => j.tick > this.tick);
      const text = `Command chain limit (maxcommandchainlength = ${cap}) exceeded in one tick; remaining blocks dropped`;
      this.emit({ type: 'chat', kind: 'error', tick: this.tick, line: 0, sender: null, text });
      return null;
    }
    return this.queue.splice(i, 1)[0];
  }

  private finishTick(): void {
    this.tickMs += 0;
    this.profile.ticks.push({ tick: this.tick, jobs: this.jobsDone, ms: this.tickMs });
    if (this.profile.ticks.length > 300) this.profile.ticks.shift();
    this.runScheduled();
    this.tick++;
    this.inTick = false;
  }

  private runJob(job: Job): StepInfo {
    const before = this.executed;
    const t0 = performance.now();
    let line = 0;
    let chain: string | null = null;
    let index = -1;
    let pos: Vec3 | null = null;
    let command = '';
    let ok: boolean | null = null;
    if ('pos' in job) {
      const data = this.blockAt(job.pos, job.dim);
      const cb = data && COMMAND_BLOCK_MODE[data.id] ? cbOf(data) : null;
      const d = this.sourceAt(job.pos, job.dim);
      pos = job.pos;
      line = d?.line ?? 0;
      command = cb?.command ?? '';
      chain = d?.chain ?? null;
      index = d?.index ?? -1;
      this.runBlock(job.pos, job.dim, job.passed);
      ok = this.rt(job.pos, job.dim).last;
    } else {
      this.runVirtual(job.chain, job.idx);
      const n = job.chain.nodes[job.idx];
      line = n.line;
      command = n.command;
      chain = job.chain.name;
      index = job.idx;
      ok = this.states.get(job.chain.name)!.last[job.idx];
    }
    this.tickMs += performance.now() - t0;
    return { tick: this.tick, kind: 'block', dim: ('pos' in job ? job.dim : job.chain.dm) ?? 'overworld', line, chain, index, pos, command, ok, skipped: this.executed === before };
  }

  private runScheduled(): void {
    const due = this.world.scheduled.filter((s) => s.tick <= this.tick);
    if (!due.length) return;
    this.world.scheduled = this.world.scheduled.filter((s) => s.tick > this.tick);
    for (const s of due) this.runCommand(`/function ${s.fn}`, null, s.pos, s.line);
  }

  private tickEffects(): void {
    for (const e of [...this.world.entities]) {
      for (const [id, fx] of Object.entries(e.effects)) {
        if (id === 'instant_health' || id === 'instant_damage') {
          if (this.world.entities.includes(e)) tickInstant({ world: this.world, library: this.library, commands: this.commands, functions: this.functions, source: 'console', tick: this.tick, line: 0, emit: this.emit }, e, id, fx);
        }
        if (fx.ticks === null) continue;
        fx.ticks--;
        if (fx.ticks > 0) continue;
        delete e.effects[id];
        if (!this.quiet) this.emit({ type: 'change', tick: this.tick, line: 0, target: label(e), what: `effect ${id} expired` });
      }
    }
  }

  /** The cells of the command blocks that ran in the tick that was processed last (the set is cleared when the next tick starts). */
  ranLastTick(): Set<string> {
    return new Set(this.ran.keys());
  }

  /** The same cells in the order the blocks ran. */
  ranOrderLastTick(): string[] {
    return [...this.ranOrder];
  }

  private enabled(line: number): boolean {
    if (this.world.gamerules.commandblocksenabled !== false) return true;
    this.note(line, 'condition_false', 'not run: the commandblocksenabled game rule is false');
    return false;
  }

  private blockAt(p: Vec3, dim?: Dimension): BlockData | null {
    try {
      return this.world.getBlockData(p, dim);
    } catch {
      return null;
    }
  }

  /** Triggers the next chain block. Without a delay it runs right away, before any other block that is due: a chain runs to its end before the next one starts (verified in game, probe pack 04). */
  private passSignal(job: Job): void {
    if (job.tick <= this.tick) this.queue.unshift(job);
    else this.queue.push({ ...job, passed: true });
  }

  private runBlock(pos: Vec3, dim?: Dimension, passed = false): void {
    const data = this.blockAt(pos, dim);
    const mode = data && COMMAND_BLOCK_MODE[data.id];
    if (!data || !mode) return;
    // A waiting chain block that setblock turned into another kind forgets the runs it was waiting for (probe pack 12, A05). Only what it is when the delay ends counts: turned back in time, it runs (pack 12b, P04).
    if (passed && mode !== 'cha') return;
    const cb = cbOf(data);
    const rt = this.rt(pos, dim);
    if (!this.enabled(cb.line)) return;
    if (mode === 'rep' && !rt.powered) return;
    const cell = ck(pos, dim);
    const gen = this.world.generation(pos, dim);
    if (this.ran.get(cell) === gen) {
      this.note(cb.line, 'condition_false', 'skipped: this command block already ran in this tick; writing it again (structure load, clone, setblock) makes it run again');
      return;
    }
    this.ran.set(cell, gen);
    this.ranOrder.push(cell);
    const facing = dirOf(data);
    const behind = add(pos, DIR_VEC[facing].map((v) => -v) as Vec3);
    if (mode === 'cha' && cb.power === 'needs_redstone' && !rt.powered) {
      this.note(cb.line, 'condition_false', 'not run: block needs redstone and is not powered; the chain goes on');
      rt.last = false;
    } else if (data.states.conditional_bit === true && !this.blockRt.get(ck(behind, dim))?.last) {
      this.note(cb.line, 'condition_false', 'skipped: conditional block, previous block did not succeed');
      rt.last = false;
    } else if (cb.command) {
      this.executed++;
      rt.last = this.runCommand(cb.command, null, [pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5], cb.line, cb.rotation, 'block', dim);
    } else {
      rt.last = false;
    }
    const target = add(pos, DIR_VEC[facing]);
    const next = this.blockAt(target, dim);
    if (next?.id === CHAIN_BLOCK) this.passSignal({ tick: this.tick + cbOf(next).delay, pos: target, dim });
    // A block that cloned itself is already waiting for its first run as a new block. (A loaded block can have a second line of runs, which does not count.)
    const waiting = this.world.generation(pos, dim) !== gen && this.queue.some((j) => 'pos' in j && ck(j.pos, j.dim) === cell);
    if (mode === 'rep' && rt.powered && !waiting) this.queue.push({ tick: this.tick + Math.max(1, cb.delay), pos, dim });
  }

  private runVirtual(chain: Chain, idx: number): void {
    const st = this.states.get(chain.name)!;
    const node = chain.nodes[idx];
    if (!this.enabled(node.line)) return;
    if (idx === 0 && node.cb.mode === 'rep' && !st.powered) return;
    if (node.cb.mode === 'cha' && node.cb.power === 'needs_redstone' && !st.powered) {
      this.note(node.line, 'condition_false', 'not run: block needs redstone and is not powered; the chain goes on');
      st.last[idx] = false;
    } else {
      this.execNode(chain, idx, st.last);
    }
    if (idx + 1 < chain.nodes.length) this.passSignal({ tick: this.tick + chain.nodes[idx + 1].cb.delay, chain, idx: idx + 1 });
    if (idx === 0 && node.cb.mode === 'rep' && st.powered) this.queue.push({ tick: this.tick + Math.max(1, node.cb.delay), chain, idx: 0 });
  }
}
