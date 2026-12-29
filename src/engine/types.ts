import type { Inventory } from '../language/items.ts';
import type { BlockStates, CbPower, Vec3 } from '../language/types.ts';
import type { Nbt } from '../nbt/nbt.ts';

export type Status = 'executed' | 'failed' | 'no_targets' | 'condition_false' | 'syntax_error' | 'unimplemented';

export interface CommandBlockData {
  command: string;
  delay: number;
  power: CbPower;
  line: number;
  rotation: [number, number];
  /** Custom name, "execute on first tick" and "track output" of the command block (the game defaults when missing). */
  name?: string;
  firstTick?: boolean;
  track?: boolean;
}

export interface BlockData {
  id: string;
  states: BlockStates;
  cb?: CommandBlockData;
  items?: Inventory;
  /** The block entity data (signs, banners, skulls, ...) kept as read from a file so nothing is lost on export. */
  entityNbt?: Nbt;
}

import type { MolangValue, Script } from './molang.ts';

export interface AnimState {
  animation: string;
  nextState: string;
  blendOut: number;
  source: string;
  script: Script;
  since: number;
}

export type Weather = 'clear' | 'rain' | 'thunder';
export type Difficulty = 'peaceful' | 'easy' | 'normal' | 'hard';

export interface TickingArea {
  name: string;
  kind: 'box' | 'circle';
  from: Vec3;
  to: Vec3;
  radius: number;
  preload: boolean;
}

export interface EffectState {
  amplifier: number;
  ticks: number | null;
  hideParticles: boolean;
  /** Instant effects given by /effect act every tick; instant_damage can hurt only once every 10 ticks (hit immunity). */
  cooldown?: number;
}

export interface Entity {
  id: number;
  handle: string | null;
  type: string;
  name: string | null;
  /** The dimension the entity is in. */
  dim: Dimension;
  pos: Vec3;
  rot: [number, number];
  tags: Set<string>;
  items: Inventory;
  selected: number;
  effects: Record<string, EffectState>;
  /** Current and maximum health; maxHealth is 0 for things that have no health (items, projectiles, vehicles). */
  health: number;
  maxHealth: number;
  born: number;
  gamemode: string;
  spawn: Vec3 | null;
  xpLevel: number;
  xpPoints: number;
  inputs: Record<string, 'enabled' | 'disabled'>;
  molang: Record<string, MolangValue>;
  anims: Record<string, AnimState>;
  /** Id of the entity this one is riding; a vehicle that no longer exists means it is not riding. */
  vehicle?: number;
}

export type SimEvent =
  | { type: 'chat'; kind: 'say' | 'error' | 'system' | 'plain'; tick: number; line: number; sender: string | null; text: string; to?: string; /** Output of a command block that the game writes to the block's last output only, not to the chat: errors and a few receipts. */ block?: true }
  | { type: 'screen'; tick: number; line: number; to: string; slot: 'title' | 'subtitle' | 'actionbar' | 'clear' | 'reset' | 'times'; text: string }
  | { type: 'effect'; kind: 'particle'; tick: number; line: number; id: string; pos: Vec3 }
  | { type: 'trace'; tick: number; line: number; branch: string | null; status: Status | null; message: string }
  | { type: 'change'; tick: number; line: number; target: string; what: string };

import type { Dimension } from '../language/dimension.ts';
export type { Dimension };

export interface Ctx {
  executor: Entity | null;
  pos: Vec3;
  rot: [number, number];
  anchor: 'feet' | 'eyes';
  /** Set inside an execute command: without an executor, `say` then prints an empty sender instead of `!`. */
  viaExecute?: true;
  /** The execution dimension (the overworld when absent). */
  dim?: Dimension;
}

/** The dimension a command runs in: the one `execute in` set, else the executor's, else the overworld. */
export const ctxDim = (ctx: Ctx): Dimension => ctx.dim ?? ctx.executor?.dim ?? 'overworld';

export interface Env {
  world: import('./world.ts').World;
  /** Structures kept on disk (the project's structure library): they survive a reset. */
  library: Map<string, import('./structure.ts').StructureTemplate>;
  commands: import('./registry.ts').Registry;
  /** The unction name: blocks of the script. */
  functions: Map<string, import('../language/types.ts').FunctionDecl>;
  /** Where the command comes from: a command block (its chat output has the [!] form) or the console/terminal. */
  source?: 'block' | 'console';
  /** How deep function calls are nested, and how many commands the running function calls may still run. */
  fnDepth?: number;
  fnBudget?: { left: number };
  /** Called every time an execute ... run reaches its command (the profile counts these branches). */
  leaf?: () => void;
  /** Called after clone or structure load wrote a command block to a cell: an always active one starts by itself (`old` is the block it replaced, `waiting` the ticks left of the runs a structure stored). */
  cloned?: (pos: Vec3, old: BlockData, dim: import('../language/dimension.ts').Dimension, waiting?: number[]) => void;
  /** The last `if` or `unless` of an execute that did not hold. */
  failedTest?: string;
  /** The ticks left of the runs that wait for a command block (structure save stores them). */
  waitingAt?: (pos: Vec3, dim: import('../language/dimension.ts').Dimension) => number[];
  emit: (e: SimEvent) => void;
  line: number;
  tick: number;
}

export class CommandError extends Error {
  status: 'syntax_error' | 'unimplemented' | 'failed';
  constructor(status: 'syntax_error' | 'unimplemented' | 'failed', message: string) {
    super(message);
    this.status = status;
  }
}

/** The name command feedback uses: the name tag, else the type in words (the game prints the translated type). */
export const shownName = (e: Entity): string => e.name ?? e.type.replace(/^minecraft:/, '').split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

/** Output the chat shows when a player typed the command, while a command block keeps it as its last output (probe pack 10, A and C). */
export function typedFeedback(env: Env, text: string): void {
  if (env.world.gamerules.sendcommandfeedback !== false) env.emit({ type: 'chat', kind: 'system', tick: env.tick, line: env.line, sender: null, text, ...(env.source === 'block' ? { block: true as const } : {}) });
}

/** The output of a command, as the chat shows it. The simulation adds the `[!: ...]` form for command blocks. */
export function feedback(env: Env, text: string): void {
  if (env.world.gamerules.sendcommandfeedback !== false) env.emit({ type: 'chat', kind: 'system', tick: env.tick, line: env.line, sender: null, text });
}

/** Reports a command that did nothing and returns 0. Unlike a thrown error this does not stop the other branches of an execute. */
export function refuse(env: Env, text: string): 0 {
  env.emit({ type: 'trace', tick: env.tick, line: env.line, branch: null, status: 'failed', message: text });
  env.emit({ type: 'chat', kind: 'error', tick: env.tick, line: env.line, sender: null, text, ...(env.source === 'block' ? { block: true as const } : {}) });
  return 0;
}

export function label(e: Entity | null): string {
  if (!e) return '(no executor)';
  const type = e.type.replace(/^minecraft:/, '');
  return e.name ? `${e.name} (${type})` : `${type}#${e.id}`;
}
