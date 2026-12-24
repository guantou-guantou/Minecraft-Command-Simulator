/**
 * Runs an `ImportPlan` over a Transport: one batch at a time, stop on a dead connection,
 * journal every finished batch so a killed run can be resumed.
 */
import { commandCenter, type ImportPlan, type PhaseKind } from './plan.ts';
import type { SignResult, SignTask } from './nbt/sign.ts';
import type { SendResult, Transport } from './transport.ts';
import type { ConsoleContainerResult } from './console-task.ts';
import { CLIENT_PACKET_BUDGET, buildCommandBlockUpdate } from './netease/block-entity.ts';
import { ProgressPanel, type ActionbarPhase } from './progress-panel.ts';

export { formatActionBar, type ActionbarPhase } from './progress-panel.ts';

export interface JournalEntry {
  phase: PhaseKind;
  batch: number;
  commands: number;
  ok: number;
  rejected: number;
  timeouts: number;
}

/**
 * Command-rate pacing. The server counts COMMANDS for its flood detector, so a `fill` of ten
 * thousand blocks costs the same as a `setblock`; 2400/s is ncbuilder's measured default
 * (`cmd/a/cmdspeed.go`), and going over it gets the session dropped with reason 180.
 */
export class CommandPacer {
  private next = 0;
  private readonly intervalMs: number;

  constructor(ratePerSecond: number) {
    this.intervalMs = ratePerSecond > 0 ? 1000 / ratePerSecond : 0;
  }

  async wait(commands: number): Promise<void> {
    if (!this.intervalMs || commands <= 0) return;
    const now = Date.now();
    const start = Math.max(now, this.next);
    this.next = start + commands * this.intervalMs;
    const delay = start - now;
    if (delay > 0) await new Promise<void>((r) => setTimeout(r, delay));
  }
}

export interface RunOptions {
  /** Wait between batches; the wire limit from E4 decides the real number. */
  batchDelayMs?: number;
  /** Called after every finished batch (the CLI writes JSONL; tests collect). */
  journal?: (entry: JournalEntry) => void;
  /** Called before each batch, for a progress line. */
  onProgress?: (done: number, total: number, phase: PhaseKind | 'signs') => void;
  onSign?: (pos: SignTask['pos'], result: SignResult) => void;
  /** Stops the run at the next batch boundary. */
  shouldStop?: () => boolean;
  /** Commands per second, spread over the batches (2400 by default). 0 disables pacing. */
  commandRatePerSecond?: number;
  /** Pause after each phase, which is where tiles end; 400 ms by default. */
  phaseGapMs?: number;
  /**
   * 传送玩家到导入区域再开始下发。**必须**做（GUI 之前漏了）：
   * 服务端只加载玩家附近的区块，离得远的 fill/setblock 会被判无效（executeResult=false）。
   */
  teleport?: { name: string; to: [number, number, number] };
  /**
   * 导入前等机器人拿到管理员权限。租赁服里 `fill`/`setblock` 需要 `build` 权限，
   * 刚进服的机器人默认没有：不等待的话每个命令都 `executeResult=false`，
   * 看起来就像"区块没加载"，非常容易误判。默认开启。
   */
  waitForPermission?: boolean;
  /** 等权限的超时；默认 120 秒。 */
  permissionTimeoutMs?: number;
  /** 探测间隔；默认 4 秒。 */
  permissionPollMs?: number;
  /** 从第几批开始（断线续导用：已经成功的批次不再重发）。 */
  resumeFrom?: number;
  /** 每批成功后回报已完成的批次总数，调用方存下来当游标。 */
  onBatchDone?: (done: number, summary: RunSummary) => void;
  /** Only for the same plan and cursor. Carries completed batches across GUI reconnects. */
  previous?: RunSummary;
  /** 单批超时，超过就当作连接卡死（默认 60 秒）。 */
  batchTimeoutMs?: number;
  /** 权限状态变化时回调（GUI 用它显示"等待中"）。 */
  onPermission?: (state: { state: 'waiting' | 'granted' | 'timeout'; attempts: number; waitedMs: number }) => void;
}

export interface RunSummary {
  signs: number;
  signsSent: number;
  signsMatched: number;
  signFailures: { pos: SignTask['pos']; status: SignResult['status']; detail: string }[];
  itemSlots: number;
  itemSlotsOk: number;
  /** Slots handled by the console-container task (also included in itemSlots). */
  containerSlots: number;
  containerSlotsOk: number;
  commandBlocks: number;
  commandBlocksSent: number;
  /** Structure blocks whose settings were applied and confirmed by a server BlockActorData echo. */
  structureBlocks: number;
  structureBlocksOk: number;
  degradedBlocks: number;
  batches: number;
  commands: number;
  ok: number;
  rejected: number;
  timeouts: number;
  /** True when the run ended early (connection lost or stopped). */
  stopped: boolean;
  reason: string | null;
  ms: number;
  rejectedCommands: { command: string; message?: string }[];
  /** Command blocks whose command was too long for the default packet budget and were sent on their own at the end. */
  longCommandBlocks: { pos: [number, number, number]; chars: number; bytes: number }[];
}

export async function runPlan(transport: Transport, plan: ImportPlan, o: RunOptions = {}): Promise<RunSummary> {
  const started = Date.now();

  // 先确认有权限再动手。判据两条：进服时的权限表（快、零成本），和原地 tp 探测（能看见中途授权）。
  if (o.waitForPermission !== false && o.teleport?.name) {
    const timeoutMs = Number(process.env.NC_PERM_TIMEOUT_MS ?? o.permissionTimeoutMs ?? 120_000);
    const pollMs = Number(process.env.NC_PERM_POLL_MS ?? o.permissionPollMs ?? 4000);
    const startedWait = Date.now();
    const probeCmd = () => `execute run tp @a[name="${o.teleport!.name}"] ${o.teleport!.to.join(' ')}`;
    const table = transport.permissions?.() ?? null;
    // 权限表只在进服推一次；只有明确说"能建"才直接过，其余一律探测。
    let granted = Boolean(table?.build);
    let attempts = 0;
    while (!granted) {
      attempts += 1;
      const waitedMs = Date.now() - startedWait;
      o.onPermission?.({ state: 'waiting', attempts, waitedMs });
      try {
        const [r] = await transport.sendBatch([probeCmd()]);
        granted = r?.outcome === 'ok';
      } catch {
        granted = false;
      }
      if (granted) break;
      if (Date.now() - startedWait >= timeoutMs) {
        o.onPermission?.({ state: 'timeout', attempts, waitedMs: Date.now() - startedWait });
        throw new Error(
          `等待管理员权限超时（${Math.round(timeoutMs / 1000)} 秒，探测 ${attempts} 次）。` +
            `请在游戏里对机器人执行 /op ${o.teleport.name}，或让服主在控制台授权，然后重试。`,
        );
      }
      await new Promise((res) => setTimeout(res, pollMs));
    }
    o.onPermission?.({ state: 'granted', attempts, waitedMs: Date.now() - startedWait });
  }

  if (transport.ensureCreativeFlight) {
    try {
      const mode = await transport.ensureCreativeFlight();
      if (!mode.ok) process.stderr.write(`[mode] 创造模式飞行设置未确认：${mode.detail}\n`);
      else if (mode.detail) process.stderr.write(`[mode] ${mode.detail}\n`);
    } catch (err) {
      process.stderr.write(`[mode] 创造模式飞行设置异常：${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  const teleportBot = async (pos: [number, number, number], label = 'teleport'): Promise<boolean> => {
    if (!o.teleport?.name) return false;
    if (transport.moveTo) {
      try {
        const ok = await transport.moveTo(pos);
        if (!ok) process.stderr.write(`[${label}] 没传送到 ${pos.join(',')}\n`);
        return ok;
      } catch (err) {
        process.stderr.write(`[${label}] 传送异常：${err instanceof Error ? err.message : String(err)}\n`);
        return false;
      }
    }
    const cmd = `execute run tp @a[name="${o.teleport.name}"] ${pos.join(' ')}`;
    try {
      const [r] = await transport.sendBatch([cmd]);
      if (r && r.outcome !== 'ok') process.stderr.write(`[${label}] ${r.outcome}: ${cmd}\n`);
      return r?.outcome === 'ok';
    } catch (err) {
      process.stderr.write(`[${label}] 失败：${err instanceof Error ? err.message : String(err)}\n`);
      return false;
    }
  };

  // 初始放置阶段用短时目标常加载区；含命令方块时会保留到 78 内容写完、flush 后再拆。
  // 之后固定控制台使用自己的小常加载区，符合“目标不长期 tick”的方案。
  let targetTickStarted = false;
  let targetTickingActive = false;
  const endTargetTick = async (): Promise<void> => {
    if (!targetTickStarted || !transport.endTargetTickingArea) return;
    targetTickStarted = false;
    try {
      const r = await transport.endTargetTickingArea();
      if (!r.ok) process.stderr.write(`[ticking] 目标常加载移除未确认：${r.detail}\n`);
    } catch (err) {
      process.stderr.write(`[ticking] 目标常加载移除异常：${err instanceof Error ? err.message : String(err)}\n`);
    }
    targetTickingActive = false;
  };
  if (plan.signMode !== 'verify' && plan.bounds && transport.beginTargetTickingArea) {
    targetTickStarted = true;
    try {
      const r = await transport.beginTargetTickingArea(plan.bounds);
      targetTickingActive = r.active === true;
      process.stderr.write(`[ticking] ${r.ok ? '' : '跳过：'}${r.detail}\n`);
    } catch (err) {
      process.stderr.write(`[ticking] 目标常加载异常（继续逐批传送）：${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  // 再把机器人挪到导入区域中心：区块没加载时 fill/setblock 一律被拒（实测 6/6 rejected）。
  if (o.teleport?.name && plan.signMode !== 'verify') {
    await teleportBot(o.teleport.to, 'teleport');
    await new Promise((res) => setTimeout(res, Number(process.env.NC_TP_SETTLE_MS ?? 800)));
  }
  const signs = plan.signs ?? [];
  const containers = plan.consoleContainers ?? [];
  const structureBlocks = plan.structureBlocks ?? [];
  const total = plan.phases.reduce((n, p) => n + p.batches.reduce((m, b) => m + b.length, 0), signs.length + containers.length + structureBlocks.length);
  const summary: RunSummary = {
    signs: signs.length, signsSent: 0, signsMatched: 0, signFailures: [],
    itemSlots: plan.phases.filter(p => p.kind === 'items').reduce((sum, p) => sum + p.batches.reduce((n, b) => n + b.length, 0), 0)
      + containers.reduce((sum, task) => sum + task.items.length, 0),
    itemSlotsOk: Math.max(0, (o.previous?.itemSlotsOk ?? 0) - (o.previous?.containerSlotsOk ?? 0)),
    containerSlots: containers.reduce((sum, task) => sum + task.items.length, 0),
    containerSlotsOk: 0,
    commandBlocks: plan.commandBlocks?.length ?? 0,
    commandBlocksSent: 0,
    structureBlocks: structureBlocks.length,
    structureBlocksOk: 0,
    degradedBlocks: plan.degraded?.length ?? 0,
    batches: o.previous?.batches ?? 0,
    commands: o.previous?.commands ?? 0,
    ok: o.previous?.ok ?? 0,
    rejected: o.previous?.rejected ?? 0,
    timeouts: o.previous?.timeouts ?? 0,
    stopped: false,
    reason: null,
    ms: 0,
    rejectedCommands: [...(o.previous?.rejectedCommands ?? [])],
    longCommandBlocks: [],
  };
  const killRaw = process.env.NC_KILL_ITEM_INTERVAL;
  const killParsed = killRaw === undefined || killRaw === '' ? 30 : Number(killRaw);
  const killIntervalSec = plan.signMode === 'verify' || !Number.isFinite(killParsed) || killParsed <= 0
    ? 0
    : Math.min(300, Math.max(1, killParsed));
  let nextItemCleanupAt = Date.now() + killIntervalSec * 1000;
  let itemCleanupWarned = false;
  /** Clear dropped item entities during long imports; checked at batch/group boundaries rather than on a free-running timer. */
  const maybeCleanItems = async (where: string): Promise<void> => {
    if (!killIntervalSec || Date.now() < nextItemCleanupAt) return;
    nextItemCleanupAt = Date.now() + killIntervalSec * 1000;
    try {
      const [r] = await transport.sendBatch(['kill @e[type=item]']);
      if (process.env.NC_DEBUG) {
        process.stderr.write(`[cleanup] ${where}: kill @e[type=item] -> ${r?.outcome ?? 'no result'}${r?.message ? ' ' + r.message : ''}\n`);
      }
      if (r?.outcome === 'rejected' && !itemCleanupWarned) {
        itemCleanupWarned = true;
        process.stderr.write('[cleanup] kill @e[type=item] 被拒；后续继续尝试，但不会中止导入\n');
      }
    } catch (err) {
      if (!itemCleanupWarned) {
        itemCleanupWarned = true;
        process.stderr.write(`[cleanup] 掉落物清理发送失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  };
  const panel = new ProgressPanel(plan, { startedAt: started });
  const retryBase = typeof transport.retryCount === 'function' ? transport.retryCount() : 0;
  // NetEase already paces every command in its transport; pacing again here halved throughput.
  // Keep the old double-paced timing for command-block structures until the 78-content path is verified again.
  const pacer = new CommandPacer(transport.pacesCommands && !plan.commandBlocks?.length ? 0 : (o.commandRatePerSecond ?? 2400));
  // 服务端只加载玩家附近约一两百格：大建筑如果只在开头 tp 一次，远处批次的 fill 会被判无效
  // （实测「另一个大文件没按区块分区」= 整片被拒）。所以按批中心挪人，阈值 NC_TP_RADIUS。
  const tpRadius = Number(process.env.NC_TP_RADIUS ?? 48);
  const tpSettleMs = Number(process.env.NC_TP_BATCH_SETTLE_MS ?? 1000);
  let standing: [number, number, number] | null = o.teleport?.to ?? null;
  const near = (a: [number, number, number], b: [number, number, number]) => Math.hypot(a[0] - b[0], a[2] - b[2]) <= tpRadius;
  const moveTo = async (to: [number, number, number]) => {
    if (!o.teleport?.name) return;
    // 站到结构上方一点，避免 tp 进方块里把机器人卡住
    const stand: [number, number, number] = [to[0], to[1] + 3, to[2]];
    const ok = await teleportBot(stand, 'tile');
    process.stderr.write(`[tile] → ${stand.join(',')} ${ok ? 'ok' : 'failed'}\n`);
    standing = stand;
    if (tpSettleMs > 0) await new Promise((res) => setTimeout(res, tpSettleMs));
  };
  const resumeFrom = Math.max(0, o.resumeFrom ?? 0);
  const batchTimeoutMs = Number(process.env.NC_BATCH_TIMEOUT_MS ?? o.batchTimeoutMs ?? 60_000);
  let doneBatches = 0;
  let progress = 0;
  let lastActionAt = 0;
  let lastActionText = '';
  let currentActionPhase: ActionbarPhase = 'prepare';
  let actionbarBusy = false;
  const showActionBar = async (phase: ActionbarPhase, force = false): Promise<void> => {
    currentActionPhase = phase;
    if (typeof transport.actionbar !== 'function' || process.env.NC_ACTIONBAR === '0' || actionbarBusy) return;
    const now = Date.now();
    const interval = Math.max(0, Number(process.env.NC_ACTIONBAR_INTERVAL_MS ?? 600));
    if (!force && now - lastActionAt < interval) return;
    if (typeof transport.retryCount === 'function') {
      panel.setRetries(Math.max(0, transport.retryCount() - retryBase));
    }
    const text = panel.render(phase, now);
    if (!force && text === lastActionText) return;
    lastActionAt = now;
    lastActionText = text;
    actionbarBusy = true;
    try {
      await pacerCount(pacer, 1);
      await transport.actionbar(text);
    } catch {
      /* The HUD must never abort an import. */
    } finally {
      actionbarBusy = false;
    }
  };
  const finalActionBar = async (phase: ActionbarPhase): Promise<void> => {
    while (actionbarBusy) await new Promise((r) => setTimeout(r, 25));
    await showActionBar(phase, true);
  };
  await showActionBar('prepare', true);
  let phaseLoopDone = false;
  try {
  for (const [phaseIndex, phase] of plan.phases.entries()) {
    if (phaseIndex > 0 && o.phaseGapMs !== 0) await new Promise<void>((r) => setTimeout(r, o.phaseGapMs ?? 400));
    for (let i = 0; i < phase.batches.length; i++) {
      if (doneBatches < resumeFrom) {
        panel.resumeCommandBatch(phase.kind, phase.batches[i]);
        progress += phase.batches[i].length;
        doneBatches += 1;
        continue;
      }
      if (o.shouldStop?.()) return finish(summary, started, 'stopped by the caller');
      const batchStartedAt = Date.now();
      const target = phase.batchCenters?.[i] ?? null;
      if ((!targetTickingActive || plan.commandBlocks?.length) && target && (!standing || !near(standing, target))) await moveTo(target);
      await pacerCount(pacer, phase.batches[i].length);
      // 看门狗：一批卡住超过 batchTimeoutMs 就当作断线，抛出去让上层重连续导。
      let timer: ReturnType<typeof setTimeout> | undefined;
      let results: SendResult[];
      try {
        results = await Promise.race([
          transport.sendBatch(phase.batches[i]),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`第 ${doneBatches + 1} 批超过 ${Math.round(batchTimeoutMs / 1000)} 秒没有回执，按断线处理`)), batchTimeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      const dead = results.find(r => r.outcome === 'disconnected');
      if (dead) return finish(summary, started, `connection lost: ${dead.message ?? 'no detail'}`);
      if (results.length !== phase.batches[i].length) return finish(summary, started, 'incomplete batch receipts');
      summary.batches++;
      summary.commands += results.length;
      const rejected = results.filter((r) => r.outcome === 'rejected');
      const timeouts = results.filter((r) => r.outcome === 'timeout');
      const accepted = results.length - rejected.length - timeouts.length;
      summary.ok += accepted;
      if (phase.kind === 'items') summary.itemSlotsOk += accepted;
      summary.rejected += rejected.length;
      summary.timeouts += timeouts.length;
      for (const r of [...rejected, ...timeouts]) summary.rejectedCommands.push({ command: r.command, message: r.message });
      o.journal?.({
        phase: phase.kind,
        batch: i,
        commands: results.length,
        ok: accepted,
        rejected: rejected.length,
        timeouts: timeouts.length,
      });
      progress += results.length;
      doneBatches++;
      panel.recordCommandBatch(phase.kind, phase.batches[i], results, Date.now() - batchStartedAt);
      o.onBatchDone?.(doneBatches, summary);
      o.onProgress?.(progress, total, phase.kind);
      await showActionBar(phase.kind);
      await maybeCleanItems('phase');
      if (o.batchDelayMs) await new Promise<void>((r) => setTimeout(r, o.batchDelayMs));
    }
  }
  phaseLoopDone = true;
  } finally {
    // Command-block content packets are sent after this loop. Keeping the target loaded until they
    // are flushed avoids silently dropping 78 packets for command blocks in far chunks.
    if (!phaseLoopDone || (!plan.commandBlocks?.length && !structureBlocks.length)) await endTargetTick();
  }
  // 命令方块的内容只能用 78 号包写（命令写不了 NBT）。方块本身在上面的 setblock/fill 里已经放好，
  // 所以在全部阶段结束后统一补发。
  const sender = transport as unknown as { sendRawPacket?: (p: Uint8Array) => void };
  if (plan.commandBlocks?.length) {
    // 给服务端一点时间把最后一批 setblock 落地，再写内容（静默失败的保险）。
    const settle = Number(process.env.NC_CMDBLOCK_SETTLE_MS ?? 400);
    if (settle > 0) await new Promise((r) => setTimeout(r, settle));
    if (typeof sender.sendRawPacket !== 'function') {
      summary.rejectedCommands.push({ command: 'command-block', message: 'the transport cannot send raw packets' });
    } else {
      // 两件实测过的事（scene03.bdx，用绿宝石块和品红釉陶瓦标出写成功和丢失的命令方块，位置和距离完全吻合）：
      //  1. 服务端只接受离机器人约 13 格以内的命令方块写入，更远的静默丢弃。丢失的跟指令长不长无关，
      //     最远的那批（包括很短的）全丢，而离得近的 670B、1433B 长指令都写进去了。
      //     所以按位置分组，机器人逐组走过去（每组控制在 NC_CMDBLOCK_REACH 格以内，默认 6），站稳再写。
      //  2. 一口气发太多会被限流丢掉：每 NC_CMDBLOCK_CHUNK（默认 16）个后等队列清空，再歇 NC_CMDBLOCK_GAP_MS（默认 300）。
      const chunk = Math.max(1, Number(process.env.NC_CMDBLOCK_CHUNK ?? 32));
      const gap = Number(process.env.NC_CMDBLOCK_GAP_MS ?? 150);
      // 实测服务端对 ~13 格内的写入都接受；留 3 格余量（客户端与服务端位置总有一点偏差）。
      const reach = Math.max(1, Number(process.env.NC_CMDBLOCK_REACH ?? 10));
      const moveMs = Number(process.env.NC_CMDBLOCK_MOVE_MS ?? 250);
      const flusher = transport as unknown as { flush?: () => Promise<void> };
      const settleQueue = async () => {
        try {
          await flusher.flush?.();
        } catch {
          /* 最后还会再 flush 一次 */
        }
        if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      };
      type Block = (typeof plan.commandBlocks)[number];
      const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      // 贪心分组：按 x、z、y 排序，取第一个没分的当锚点，把离它不超过 reach 的都收进这一组。
      const pending = [...plan.commandBlocks].sort((p, q) => p.pos[0] - q.pos[0] || p.pos[2] - q.pos[2] || p.pos[1] - q.pos[1]);
      const groups: Block[][] = [];
      while (pending.length) {
        const anchor = pending[0];
        const group = pending.filter((c) => dist(c.pos, anchor.pos) <= reach);
        for (const c of group) pending.splice(pending.indexOf(c), 1);
        groups.push(group);
      }
      const botName = o.teleport?.name;
      // 复用外层 standing：批循环可能已经把机器人挪到结构另一头，从那里算距离才不会白跑一趟。
      let sent = 0;
      let groupNo = 0;
      for (const group of groups) {
        groupNo += 1;
        const xs = group.map((c) => c.pos[0]);
        const zs = group.map((c) => c.pos[2]);
        const stand: [number, number, number] = [Math.round((Math.min(...xs) + Math.max(...xs)) / 2), Math.max(...group.map((c) => c.pos[1])) + 2, Math.round((Math.min(...zs) + Math.max(...zs)) / 2)];
        if (botName) {
          const moved = await teleportBot(stand, 'cmdblock');
          if (!moved) process.stderr.write(`[cmdblock] 第 ${groupNo} 组：传送未确认\n`);
          standing = stand;
          if (moveMs > 0) await new Promise((res) => setTimeout(res, moveMs));
        }
        process.stderr.write(`[cmdblock] 第 ${groupNo}/${groups.length} 组：机器人在 ${standing ? standing.join(',') : '(未知)'}，写 ${group.length} 个\n`);
        for (const cb of group) {
          if (sent > 0 && sent % chunk === 0) await settleQueue();
          sent += 1;
          const where = cb.pos.join(',');
          const long = new TextEncoder().encode(cb.spec.command).length > CLIENT_PACKET_BUDGET - 32;
          if (long && process.env.NC_CMDBLOCK_LONG === '0') {
            summary.rejectedCommands.push({ command: `command-block @${where}`, message: `指令 ${cb.spec.command.length} 字符，已按 NC_CMDBLOCK_LONG=0 跳过` });
            continue;
          }
          try {
            const pkt = buildCommandBlockUpdate({ position: cb.pos, ...cb.spec }, { maxPacket: Number.MAX_SAFE_INTEGER });
            sender.sendRawPacket(pkt);
            summary.commandBlocksSent++;
            panel.recordCommandBlock(cb.spec.command.trim().length > 0);
            if (long) summary.longCommandBlocks.push({ pos: cb.pos, chars: cb.spec.command.length, bytes: pkt.length });
            const d = standing ? dist(cb.pos, standing).toFixed(1) : '?';
            process.stderr.write(`[cmdblock] → ${where} 距机器人 ${d} 格 mode=${cb.spec.mode} redstone=${cb.spec.needsRedstone} delay=${cb.spec.tickDelay} cmd=${JSON.stringify(cb.spec.command.slice(0, 80))}${cb.spec.command.length > 80 ? `…(共 ${cb.spec.command.length} 字符)` : ''} 包长=${pkt.length}B\n`);
          } catch (err) {
            summary.rejectedCommands.push({ command: `command-block @${where}`, message: (err as Error).message });
          }
        }
        await settleQueue();
        await showActionBar('restore');
        await maybeCleanItems('command-block');
      }
    }
  }
  // 78 发出去就返回的话，压缩/加密是异步的，进程一退出包就丢了（实测：日志有、服务端没收到）。
  // 先 flush 发送队列，再留一点时间让服务端落地。
  if (plan.commandBlocks?.length) {
    const flusher = transport as unknown as { flush?: () => Promise<void> };
    try {
      await flusher.flush?.();
    } catch (err) {
      await endTargetTick();
      return finish(summary, started, `command-block flush failed: ${String(err)}`);
    }
    await new Promise((r) => setTimeout(r, Number(process.env.NC_CMDBLOCK_LINGER_MS ?? 1200)));
  }
  if (structureBlocks.length) {
    const writer = transport as unknown as {
      writeStructureBlocks?: (tasks: typeof structureBlocks) => Promise<{ ok: boolean; detail: string }[]>;
    };
    if (!writer.writeStructureBlocks) {
      await endTargetTick();
      return finish(summary, started, 'structure-block: transport does not support StructureBlockUpdate');
    }
    try {
      const results = await writer.writeStructureBlocks(structureBlocks);
      summary.structureBlocksOk = results.filter((r) => r.ok).length;
      for (let i = 0; i < results.length; i += 1) {
        progress++;
        o.onProgress?.(progress, total, 'items');
      }
      await showActionBar('items');
      const failed = results.find((r) => !r.ok);
      if (results.length !== structureBlocks.length || failed) {
        const detail = failed?.detail ?? `expected ${structureBlocks.length} results, got ${results.length}`;
        process.stderr.write(`[structure-block] ${detail}\n`);
        await endTargetTick();
        return finish(summary, started, `structure-block: ${detail}`);
      }
      process.stderr.write(`[structure-block] ${results.length} 个结构方块已按配置写入并回读\n`);
      await maybeCleanItems('structure-block');
    } catch (err) {
      await endTargetTick();
      return finish(summary, started, `structure-block: ${String(err)}`);
    }
  }
  await endTargetTick();
  // 方案 A：固定控制台 + 常加载区；先在控制台做一批（最多 4 个），再逐个去目标搬运/回读。
  // 兼容没有这套 API 的传输层，下面仍保留旧的逐任务回退路径。
  const batchConsole = Boolean(transport.beginConsole && transport.endConsole && transport.consoleContainers && transport.writeSignsPlaced);
  const needsConsole = containers.length > 0 || (signs.length > 0 && plan.signMode === 'write');
  if (batchConsole && needsConsole) {
    let bounds = plan.bounds;
    if (!bounds) {
      const pts = [...containers.map((t) => t.pos), ...signs.map((t) => t.pos)];
      if (pts.length) {
        bounds = {
          from: [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.min(...pts.map((p) => p[2]))],
          to: [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[2]))],
        };
      }
    }
    if (!bounds) {
      return finish(summary, started, 'console: 没有结构包围盒，无法建立固定控制台');
    }
    const floorY = Math.min(bounds.to[1] + 16, 300);
    const chunksOf = <T,>(list: T[], n: number): T[][] => {
      const out: T[][] = [];
      for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
      return out;
    };
    let failure: string | null = null;
    let consoleStarted = false;
    let processedSigns = 0;
    let actionTicker: ReturnType<typeof setInterval> | undefined;
    try {
      const begin = await transport.beginConsole!({ bounds, floorY });
      if (!begin.ok) {
        failure = `控制台初始化失败：${begin.detail}`;
        process.stderr.write(`[console] ${failure}\n`);
      } else {
        consoleStarted = true;
        process.stderr.write(`[console] ${begin.detail}\n`);
        if (typeof transport.actionbar === 'function' && process.env.NC_ACTIONBAR !== '0') {
          await showActionBar('items', true);
          const tickMs = Math.max(250, Number(process.env.NC_ACTIONBAR_HEARTBEAT_MS ?? 1500));
          actionTicker = setInterval(() => { void showActionBar(currentActionPhase, true); }, tickMs);
        }
        for (const group of chunksOf(containers, 4)) {
          if (o.shouldStop?.()) { failure = 'stopped by the caller'; break; }
          const groupStartedAt = Date.now();
          let results: ConsoleContainerResult[];
          try {
            results = await transport.consoleContainers!(group);
          } catch (error) {
            const detail = `控制台容器批次异常：${error instanceof Error ? error.message : String(error)}`;
            results = group.map(() => ({ ok: false, detail }));
            process.stderr.write(`[console] ${detail}\n`);
          }
          const perTaskMs = (Date.now() - groupStartedAt) / Math.max(1, group.length);
          for (let i = 0; i < group.length; i++) {
            const task = group[i];
            const r = results[i] ?? { ok: false, detail: '控制台没有返回结果' };
            panel.recordContainerTask(task, r.ok, perTaskMs);
            if (r.ok) {
              summary.itemSlotsOk += task.items.length;
              summary.containerSlotsOk += task.items.length;
            } else {
              process.stderr.write(`[console] ${task.pos.join(',')} ${r.detail}\n`);
              if (!failure) failure = r.detail;
            }
            progress++;
            o.onProgress?.(progress, total, 'items');
            await showActionBar('items');
          }
          await maybeCleanItems('console');
          if (results.length !== group.length || results.some((r) => !r.ok)) {
            if (!failure) failure = '控制台容器批次失败';
            break;
          }
        }
        if (!failure && signs.length && plan.signMode === 'write') {
          for (const group of chunksOf(signs, 4)) {
            if (o.shouldStop?.()) { failure = 'stopped by the caller'; break; }
            const groupStartedAt = Date.now();
            let results: SignResult[];
            try {
              results = await transport.writeSignsPlaced!(group);
            } catch (error) {
              const detail = `控制台告示牌批次异常：${error instanceof Error ? error.message : String(error)}`;
              results = group.map(() => ({ sent: false, status: 'error' as const, detail }));
              process.stderr.write(`[console] ${detail}\n`);
            }
            const perSignMs = (Date.now() - groupStartedAt) / Math.max(1, group.length);
            for (let i = 0; i < group.length; i++) {
              const task = group[i];
              const r = results[i] ?? { sent: false, status: 'error' as const, detail: '控制台没有返回结果' };
              panel.recordSignTask(r.status === 'match', perSignMs);
              if (r.sent) summary.signsSent++;
              if (r.status === 'match') summary.signsMatched++;
              else summary.signFailures.push({ pos: task.pos, status: r.status, detail: r.detail });
              o.onSign?.(task.pos, r);
              processedSigns++;
              progress++;
              o.onProgress?.(progress, total, 'signs');
              await showActionBar('signs');
            }
            await maybeCleanItems('signs');
            if (results.length !== group.length || results.some((r) => r.status !== 'match')) {
              if (!failure) failure = '控制台告示牌批次失败';
              break;
            }
          }
        }
      }
    } catch (error) {
      failure = `控制台会话异常：${error instanceof Error ? error.message : String(error)}`;
      process.stderr.write(`[console] ${failure}\n`);
    } finally {
      if (actionTicker) {
        clearInterval(actionTicker);
        actionTicker = undefined;
      }
      if (consoleStarted) {
        try {
          const end = await transport.endConsole!();
          process.stderr.write(`[console] ${end.ok ? '清理完成：' : '需要处理：'}${end.detail}\n`);
          if (!end.ok) failure = failure ? `${failure}；${end.detail}` : end.detail;
        } catch (error) {
          const detail = `控制台清理异常：${error instanceof Error ? error.message : String(error)}`;
          process.stderr.write(`[console] ${detail}\n`);
          failure = failure ? `${failure}；${detail}` : detail;
        }
      }
    }
    // 容器阶段失败时告示牌不会继续；把没跑到的牌子也记成未确认，UI 不会把它们算成成功。
    if (plan.signMode === 'write') {
      for (let i = processedSigns; i < signs.length; i++) {
        const task = signs[i];
        const r: SignResult = {
          sent: false,
          status: 'skipped',
          detail: failure ? `控制台异常，未处理：${failure}` : '控制台未处理',
        };
        summary.signFailures.push({ pos: task.pos, status: r.status, detail: r.detail });
        o.onSign?.(task.pos, r);
        progress++;
        o.onProgress?.(progress, total, 'signs');
        await showActionBar('signs');
      }
    }
    await finalActionBar(failure ? 'failed' : 'done');
    return finish(summary, started, failure);
  }

  if (containers.length) {
    for (const task of containers) {
      if (o.shouldStop?.()) return finish(summary, started, 'stopped by the caller');
      let taskOk = false;
      let taskMs = 0;
      if (!transport.consoleContainer) {
        process.stderr.write(`[console] ${task.pos.join(',')} 当前传输方式不支持控制台导入\n`);
      } else {
        const taskStartedAt = Date.now();
        try {
          const floorY = plan.bounds ? Math.min(plan.bounds.to[1] + 16, 300) : undefined;
          const result = await transport.consoleContainer(task, floorY === undefined ? undefined : { floorY });
          taskOk = result.ok;
          if (result.ok) {
            summary.itemSlotsOk += task.items.length;
            summary.containerSlotsOk += task.items.length;
          }
          else process.stderr.write(`[console] ${task.pos.join(',')} ${result.detail}\n`);
        } catch (error) {
          process.stderr.write(`[console] ${task.pos.join(',')} ${error instanceof Error ? error.message : String(error)}\n`);
        } finally {
          taskMs = Date.now() - taskStartedAt;
        }
        panel.recordContainerTask(task, taskOk, taskMs);
      }
      progress++;
      o.onProgress?.(progress, total, 'items');
      await showActionBar('items');
      await maybeCleanItems('console');
    }
  }
  if (signs.length) {
    // 旧回退路径没有固定控制台的“从源 clone 重建”能力：放置阶段被拒的目标位置不能直接改。
    const unplaced = new Set(summary.rejectedCommands.filter(r => r.command.startsWith('setblock '))
      .map(r => commandCenter(r.command)?.join(',')));
    const mode = plan.signMode;
    const runSign = async (task: SignTask): Promise<SignResult> => {
      const skip = (detail: string): SignResult => ({ sent: false, status: 'skipped', detail });
      if (!transport.syncSign || (mode !== 'write' && mode !== 'verify')) return skip('当前传输方式不支持告示牌回读');
      if (mode === 'write' && unplaced.has(task.pos.join(','))) return skip('告示牌放置未确认，跳过写入');
      if (mode === 'write' && transport.writeSignPlaced) {
        const tempY = plan.bounds ? Math.min(plan.bounds.to[1] + 16, 318) : undefined;
        return transport.writeSignPlaced(task, tempY === undefined ? undefined : { tempY });
      }
      if (o.teleport?.name) {
        const [x, y, z] = task.pos;
        const [r] = await transport.sendBatch([`execute run tp @a[name="${o.teleport.name}"] ${x} ${y + 1} ${z}`]);
        if (r?.outcome === 'disconnected') return { sent: false, status: 'disconnected', detail: '移动时断线' };
        if (r?.outcome !== 'ok') return skip('未能移动到告示牌附近');
        standing = [x, y + 1, z];
        if (tpSettleMs > 0) await new Promise(resolve => setTimeout(resolve, tpSettleMs));
      }
      return transport.syncSign(task, mode);
    };
    for (const task of signs) {
      if (o.shouldStop?.()) return finish(summary, started, 'stopped by the caller');
      const signStartedAt = Date.now();
      const result = await runSign(task);
      panel.recordSignTask(result.status === 'match', Date.now() - signStartedAt);
      if (result.sent) summary.signsSent++;
      if (result.status === 'match') summary.signsMatched++;
      else summary.signFailures.push({ pos: task.pos, status: result.status, detail: result.detail });
      o.onSign?.(task.pos, result);
      o.onProgress?.(++progress, total, 'signs');
      await showActionBar('signs');
      await maybeCleanItems('signs');
      if (result.status === 'disconnected') return finish(summary, started, '告示牌阶段断线，请重新回读确认');
    }
  }
  await maybeCleanItems('final');
  await finalActionBar('done');
  return finish(summary, started, null);
}

/** A successful command receipt does not confirm persistent block-entity contents. */
export function importComplete(s: RunSummary): boolean {
  return !s.stopped && !s.timeouts && !s.rejected && !s.degradedBlocks
    && s.signsMatched === s.signs
    && s.structureBlocksOk === s.structureBlocks
    && s.commandBlocksSent === s.commandBlocks && s.itemSlotsOk === s.itemSlots;
}

const pacerCount = (pacer: CommandPacer, commands: number) => pacer.wait(commands);

const finish = (summary: RunSummary, started: number, reason: string | null): RunSummary => {
  summary.ms = Date.now() - started;
  summary.stopped = reason !== null;
  summary.reason = reason;
  return summary;
};
