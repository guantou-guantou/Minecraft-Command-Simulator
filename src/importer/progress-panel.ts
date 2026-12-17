/**
 * In-game import panel. Kept separate from the runner so its progress bars, colour codes and ETA
 * can be unit-tested without a live server.
 */
import type { ImportPlan, PhaseKind } from './plan.ts';
import type { SendResult } from './transport.ts';
import type { ConsoleContainerTask } from './console-task.ts';

export type ActionbarPhase = PhaseKind | 'signs' | 'done' | 'failed';

const ACTIONBAR_PHASE_LABEL: Record<ActionbarPhase, string> = {
  prepare: '准备',
  place: '放置',
  items: '物品',
  restore: '收尾',
  signs: '告示牌',
  done: '完成',
  failed: '中止',
};

/** Legacy compact action bar text, retained for callers and tests of the old display. */
export function formatActionBar(progress: number, total: number, phase: ActionbarPhase): string {
  const ratio = total > 0 ? Math.max(0, Math.min(1, progress / total)) : 1;
  const percent = Math.round(ratio * 100);
  const cells = 16;
  const filled = Math.round(ratio * cells);
  const bar = '#'.repeat(filled) + '-'.repeat(cells - filled);
  const done = total > 0 ? Math.max(0, Math.min(progress, total)) : 0;
  return `导入 ${percent}% [${bar}] ${done}/${total} ${ACTIONBAR_PHASE_LABEL[phase]}`;
}

const BAR_CELLS = 80;
const DEFAULT_COMMAND_MS = 40;
const DEFAULT_CONTAINER_MS = 9_000;
const DEFAULT_SIGN_MS = 3_000;
const DEFAULT_COMMAND_BLOCK_MS = 100;

const FILL = /^fill\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(\S+)/;

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** mm:ss, or h:mm:ss once an import has been running for an hour. */
export function formatPanelDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(seconds)}` : `${pad2(minutes)}:${pad2(seconds)}`;
}

function blockWeight(kind: PhaseKind, command: string): number {
  if (kind !== 'place') return 0;
  if (command.startsWith('setblock ')) return 1;
  const m = FILL.exec(command);
  if (!m) return 0;
  const block = m[7];
  if (block === 'air' || block === 'minecraft:air' || block === 'structure_void' || block === 'minecraft:structure_void') return 0;
  const dx = Math.abs(Number(m[4]) - Number(m[1])) + 1;
  const dy = Math.abs(Number(m[5]) - Number(m[2])) + 1;
  const dz = Math.abs(Number(m[6]) - Number(m[3])) + 1;
  return dx * dy * dz;
}

function itemWeight(kind: PhaseKind, command: string): number {
  return kind === 'items' && command.startsWith('replaceitem ') ? 1 : 0;
}

function nbtItemsInItems(items: ConsoleContainerTask['items']): number {
  return items.reduce((n, item) => n
    + (item.customName !== undefined || item.enchantments !== undefined || item.trim !== undefined || item.nested !== undefined ? 1 : 0)
    + (item.nested ? nbtItemsInItems(item.nested.items) : 0), 0);
}

function nbtItemsIn(task: ConsoleContainerTask): number {
  return nbtItemsInItems(task.items);
}

export interface PanelTotals {
  blocks: number;
  items: number;
  data: number;
  containers: number;
  containerSlots: number;
  signs: number;
  commands: number;
  /** Content-bearing command blocks only; empty command blocks are not data work. */
  commandBlocks: number;
}

/**
 * Tracks the numbers shown in the HUD. It is fed from the same transport results and console
 * tasks the runner already handles; failed work is not counted as completed.
 */
export class ProgressPanel {
  readonly totals: PanelTotals;
  readonly startedAt: number;
  private blocksDone = 0;
  private itemsDone = 0;
  private dataDone = 0;
  private containersDone = 0;
  private containersProcessed = 0;
  private containerSlotsDone = 0;
  private commandBlocksDone = 0;
  private commandBlocksProcessed = 0;
  private signsDone = 0;
  private signsProcessed = 0;
  private commandsDone = 0;
  private commandsProcessed = 0;
  private retries = 0;
  private rejected = 0;
  private commandAvgMs = DEFAULT_COMMAND_MS;
  private commandSamples = 0;
  private containerAvgMs = DEFAULT_CONTAINER_MS;
  private containerSamples = 0;
  private signAvgMs = DEFAULT_SIGN_MS;
  private signSamples = 0;

  constructor(plan: ImportPlan, o: { startedAt?: number } = {}) {
    this.startedAt = o.startedAt ?? Date.now();
    const containers = plan.consoleContainers ?? [];
    const signs = plan.signs ?? [];
    let blocks = 0;
    let itemCommands = 0;
    for (const phase of plan.phases ?? []) {
      for (const batch of phase.batches) {
        for (const command of batch) {
          blocks += blockWeight(phase.kind, command);
          itemCommands += itemWeight(phase.kind, command);
        }
      }
    }
    const containerItems = containers.reduce((n, task) => n + task.items.length, 0);
    const nbtItems = containers.reduce((n, task) => n + nbtItemsIn(task), 0);
    const contentCommandBlocks = (plan.commandBlocks ?? []).filter((cb) => cb.spec.command.trim().length > 0).length;
    this.totals = {
      blocks,
      items: itemCommands + containerItems,
      data: nbtItems + signs.length + contentCommandBlocks,
      containers: containers.length,
      containerSlots: containerItems,
      signs: signs.length,
      commands: plan.stats?.commands ?? 0,
      commandBlocks: contentCommandBlocks,
    };
  }

  setRetries(n: number): void {
    this.retries = Math.max(0, Math.floor(n));
  }

  /** Add one finished plan batch. `results` may contain rejections/timeouts; only ok counts. */
  recordCommandBatch(kind: PhaseKind, commands: readonly string[], results: readonly SendResult[], elapsedMs: number): void {
    if (results.length) this.commandAvgMs = blend(this.commandAvgMs, this.commandSamples++, Math.max(1, elapsedMs), results.length);
    for (let i = 0; i < results.length; i += 1) {
      const result = results[i];
      this.commandsProcessed += 1;
      if (result.outcome !== 'ok') {
        if (result.outcome === 'rejected') this.rejected += 1;
        continue;
      }
      this.commandsDone += 1;
      const command = commands[i] ?? result.command;
      this.blocksDone += blockWeight(kind, command);
      this.itemsDone += itemWeight(kind, command);
    }
  }

  /** Batches skipped by resumeFrom were confirmed in an earlier run; add their counts, not a timing sample. */
  resumeCommandBatch(kind: PhaseKind, commands: readonly string[]): void {
    for (const command of commands) {
      this.commandsDone += 1;
      this.commandsProcessed += 1;
      this.blocksDone += blockWeight(kind, command);
      this.itemsDone += itemWeight(kind, command);
    }
  }

  /** One console workbench container; a successful task confirms all its items, including NBT. */
  recordContainerTask(task: ConsoleContainerTask, ok: boolean, elapsedMs: number): void {
    this.containerAvgMs = blend(this.containerAvgMs, this.containerSamples++, Math.max(1, elapsedMs), 1);
    this.containersProcessed += 1;
    if (!ok) return;
    this.containersDone += 1;
    this.itemsDone += task.items.length;
    this.containerSlotsDone += task.items.length;
    this.dataDone += nbtItemsIn(task);
  }

  /** A command block's 78 update was sent; empty command blocks are not data progress. */
  recordCommandBlock(hasContent: boolean): void {
    if (!hasContent) return;
    this.commandBlocksDone += 1;
    this.commandBlocksProcessed += 1;
    this.dataDone += 1;
  }

  /** One sign task; its text NBT counts toward the data bar only after an exact readback match. */
  recordSignTask(matched: boolean, elapsedMs: number): void {
    this.signAvgMs = blend(this.signAvgMs, this.signSamples++, Math.max(1, elapsedMs), 1);
    this.signsProcessed += 1;
    if (!matched) return;
    this.signsDone += 1;
    this.dataDone += 1;
  }

  /** Remaining time from the measured per-unit rates; future phase defaults cover the initial guess. */
  etaMs(phase: ActionbarPhase): number | null {
    if (phase === 'failed') return null;
    if (this.totals.commands + this.totals.containers + this.totals.signs + this.totals.commandBlocks === 0) return null;
    const commands = Math.max(0, this.totals.commands - this.commandsProcessed);
    const containers = Math.max(0, this.totals.containers - this.containersProcessed);
    const signs = Math.max(0, this.totals.signs - this.signsProcessed);
    const commandBlocks = Math.max(0, this.totals.commandBlocks - this.commandBlocksProcessed);
    return Math.round(commands * this.commandAvgMs + containers * this.containerAvgMs + signs * this.signAvgMs + commandBlocks * DEFAULT_COMMAND_BLOCK_MS);
  }

  render(phase: ActionbarPhase, now = Date.now()): string {
    const lines = [this.titleLine(phase, now)];
    if (this.totals.blocks > 0) lines.push(this.barLine('方块', 'b', this.blocksDone, this.totals.blocks, phase));
    if (this.totals.items > 0) lines.push(this.barLine('物品', 'a', this.itemsDone, this.totals.items, phase));
    if (this.totals.data > 0) lines.push(this.barLine('数据', 'd', this.dataDone, this.totals.data, phase));
    const stats = this.statsLine();
    if (stats) lines.push(stats);
    return lines.join('\n');
  }

  private titleLine(phase: ActionbarPhase, now: number): string {
    const phaseColor = phase === 'done' ? 'a' : phase === 'failed' ? 'c' : 'b';
    const eta = this.etaMs(phase);
    const remaining = eta === null
      ? '§8--:--'
      : eta <= 0
        ? '§a00:00'
        : `§f${formatPanelDuration(Math.ceil(eta / 1000) * 1000)}`;
    const elapsed = formatPanelDuration(Math.max(0, now - this.startedAt));
    return `§6§lＭＣＣＳ§r §f结构导入 §8| §7阶段 §${phaseColor}${ACTIONBAR_PHASE_LABEL[phase]}`
      + ` §8| §7剩余 ${remaining} §8| §7已用 §f${elapsed}`;
  }

  private barLine(label: string, color: string, doneRaw: number, total: number, phase: ActionbarPhase): string {
    const done = Math.max(0, Math.min(doneRaw, total));
    const ratio = total > 0 ? done / total : 0;
    const complete = done >= total;
    let filled = complete ? BAR_CELLS : Math.round(ratio * BAR_CELLS);
    if (done > 0 && filled === 0) filled = 1;
    if (!complete) filled = Math.min(filled, BAR_CELLS - 1);
    const active = phase !== 'done' && phase !== 'failed' && done > 0 && !complete;
    const parts: string[] = [];
    const quiet = filled - (active ? 1 : 0);
    if (quiet > 0) parts.push(`§${color}${'▏'.repeat(quiet)}`);
    if (active) parts.push('§e▏');
    if (BAR_CELLS - filled > 0) parts.push(`§8${'▏'.repeat(BAR_CELLS - filled)}`);
    const bar = parts.join('');
    const percent = Math.round(ratio * 100);
    const percentColor = complete ? '§a' : '§f';
    return `§${color}${label} ${bar} §f${done}/${total} ${percentColor}${percent}%`;
  }

  private statsLine(): string {
    const parts: string[] = [];
    if (this.totals.containers > 0) parts.push(`§7容器 §f${this.containersDone}/${this.totals.containers}`);
    if (this.totals.containerSlots > 0) parts.push(`§7槽位 §f${this.containerSlotsDone}/${this.totals.containerSlots}`);
    if (this.totals.commands > 0) parts.push(`§7命令 §f${this.commandsDone}/${this.totals.commands}`);
    if (this.totals.commandBlocks > 0) parts.push(`§7命令方块 §f${this.commandBlocksDone}/${this.totals.commandBlocks}`);
    if (this.totals.signs > 0) parts.push(`§7告示牌 §f${this.signsDone}/${this.totals.signs}`);
    parts.push(`§7重试 ${this.retries > 0 ? '§e' : '§f'}${this.retries}`);
    parts.push(`§7驳回 ${this.rejected > 0 ? '§c' : '§f'}${this.rejected}`);
    return parts.join(' §8| ');
  }
}

function blend(current: number, samples: number, elapsedMs: number, units: number): number {
  const sample = elapsedMs / Math.max(1, units);
  return samples === 0 ? sample : current * 0.7 + sample * 0.3;
}
