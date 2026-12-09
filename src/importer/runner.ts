/**
 * Runs an `ImportPlan` over a Transport: one batch at a time, stop on a dead connection,
 * journal every finished batch so a killed run can be resumed.
 */
import type { ImportPlan, PhaseKind } from './plan.ts';
import type { SendResult, Transport } from './transport.ts';
import { buildCommandBlockUpdate } from './netease/block-entity.ts';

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
  onProgress?: (done: number, total: number, phase: PhaseKind) => void;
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
  onBatchDone?: (done: number) => void;
  /** 单批超时，超过就当作连接卡死（默认 60 秒）。 */
  batchTimeoutMs?: number;
  /** 权限状态变化时回调（GUI 用它显示"等待中"）。 */
  onPermission?: (state: { state: 'waiting' | 'granted' | 'timeout'; attempts: number; waitedMs: number }) => void;
}

export interface RunSummary {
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

  // 再把机器人挪到导入区域中心：区块没加载时 fill/setblock 一律被拒（实测 6/6 rejected）。
  if (o.teleport?.name) {
    const [tx, ty, tz] = o.teleport.to;
    const cmd = `execute run tp @a[name="${o.teleport.name}"] ${tx} ${ty} ${tz}`;
    try {
      const [r] = await transport.sendBatch([cmd]);
      if (r && r.outcome !== 'ok') {
        // 没权限/昵称对不上时 tp 会失败；继续跑，但要让用户看见
        process.stderr.write(`[teleport] ${r.outcome}: ${cmd}\n`);
      }
      await new Promise((res) => setTimeout(res, Number(process.env.NC_TP_SETTLE_MS ?? 800)));
    } catch (err) {
      process.stderr.write(`[teleport] 失败（继续导入）：${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  const total = plan.phases.reduce((n, p) => n + p.batches.length, 0);
  const summary: RunSummary = {
    batches: 0,
    commands: 0,
    ok: 0,
    rejected: 0,
    timeouts: 0,
    stopped: false,
    reason: null,
    ms: 0,
    rejectedCommands: [],
    longCommandBlocks: [],
  };
  const pacer = new CommandPacer(o.commandRatePerSecond ?? 2400);
  const resumeFrom = Math.max(0, o.resumeFrom ?? 0);
  const batchTimeoutMs = Number(process.env.NC_BATCH_TIMEOUT_MS ?? o.batchTimeoutMs ?? 60_000);
  let doneBatches = 0;
  for (const [phaseIndex, phase] of plan.phases.entries()) {
    if (phaseIndex > 0 && o.phaseGapMs !== 0) await new Promise<void>((r) => setTimeout(r, o.phaseGapMs ?? 400));
    for (let i = 0; i < phase.batches.length; i++) {
      if (doneBatches < resumeFrom) {
        // 上一轮已经发过的批次：跳过，不发也不计数
        doneBatches += 1;
        continue;
      }
      if (o.shouldStop?.()) return finish(summary, started, 'stopped by the caller');
      o.onProgress?.(summary.batches, total, phase.kind);
      await pacerCount(pacer, phase.batches[i].length);
      // 看门狗：一批卡住超过 batchTimeoutMs 就当作断线，抛出去让上层重连续导。
      const results = await Promise.race([
        transport.sendBatch(phase.batches[i]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`第 ${doneBatches + 1} 批超过 ${Math.round(batchTimeoutMs / 1000)} 秒没有回执，按断线处理`)), batchTimeoutMs),
        ),
      ]);
      doneBatches += 1;
      o.onBatchDone?.(doneBatches);
      summary.batches++;
      summary.commands += results.length;
      const rejected = results.filter((r) => r.outcome === 'rejected');
      const timeouts = results.filter((r) => r.outcome === 'timeout');
      summary.ok += results.filter((r) => r.outcome === 'ok').length;
      summary.rejected += rejected.length;
      summary.timeouts += timeouts.length;
      for (const r of [...rejected, ...timeouts]) summary.rejectedCommands.push({ command: r.command, message: r.message });
      o.journal?.({
        phase: phase.kind,
        batch: i,
        commands: results.length,
        ok: results.filter((r) => r.outcome === 'ok').length,
        rejected: rejected.length,
        timeouts: timeouts.length,
      });
      const dead = results.find((r: SendResult) => r.outcome === 'disconnected');
      if (dead) return finish(summary, started, `connection lost: ${dead.message ?? 'no detail'}`);
      if (o.batchDelayMs) await new Promise<void>((r) => setTimeout(r, o.batchDelayMs));
    }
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
      // 不能一口气全发出去：服务端对客户端包有限流，超出的会被静默丢掉（实测：方块都在，大量命令方块里的指令是空的）。
      // 所以分块发，每块之后等发送队列清空再歇一会儿；块大小和间隔可用 NC_CMDBLOCK_CHUNK / NC_CMDBLOCK_GAP_MS 调。
      const chunk = Math.max(1, Number(process.env.NC_CMDBLOCK_CHUNK ?? 16));
      const gap = Number(process.env.NC_CMDBLOCK_GAP_MS ?? 300);
      const flusher = transport as unknown as { flush?: () => Promise<void> };
      const settleQueue = async () => {
        try {
          await flusher.flush?.();
        } catch {
          /* 最后还会再 flush 一次 */
        }
        if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      };
      // 超过默认包长预算（512B）的长指令不是错误的数据：留到最后、一条一条单独发，
      // 它们万一被服务端丢掉，也不会连累前面的。NC_CMDBLOCK_LONG=0 则跳过它们（并在结果里列出）。
      const normal: { cb: (typeof plan.commandBlocks)[number]; pkt: Uint8Array }[] = [];
      const oversize: typeof plan.commandBlocks = [];
      for (const cb of plan.commandBlocks) {
        try {
          normal.push({ cb, pkt: buildCommandBlockUpdate({ position: cb.pos, ...cb.spec }) });
        } catch (err) {
          if (err instanceof RangeError) oversize.push(cb);
          else summary.rejectedCommands.push({ command: `command-block @${cb.pos.join(',')}`, message: (err as Error).message });
        }
      }
      const trace = (cb: (typeof plan.commandBlocks)[number], pkt: Uint8Array, note = '') =>
        process.stderr.write(`[cmdblock] → ${cb.pos.join(',')} mode=${cb.spec.mode} redstone=${cb.spec.needsRedstone} delay=${cb.spec.tickDelay} cmd=${JSON.stringify(cb.spec.command.slice(0, 80))}${cb.spec.command.length > 80 ? `…(共 ${cb.spec.command.length} 字符)` : ''} 包长=${pkt.length}B${note}\n`);
      let sent = 0;
      for (const { cb, pkt } of normal) {
        if (sent > 0 && sent % chunk === 0) await settleQueue();
        sent += 1;
        sender.sendRawPacket(pkt);
        trace(cb, pkt);
      }
      for (const cb of oversize) {
        const where = cb.pos.join(',');
        if (process.env.NC_CMDBLOCK_LONG === '0') {
          summary.rejectedCommands.push({ command: `command-block @${where}`, message: `指令 ${cb.spec.command.length} 字符，超过默认包长预算，已按 NC_CMDBLOCK_LONG=0 跳过` });
          continue;
        }
        await settleQueue();
        try {
          const pkt = buildCommandBlockUpdate({ position: cb.pos, ...cb.spec }, { maxPacket: Number.MAX_SAFE_INTEGER });
          sender.sendRawPacket(pkt);
          trace(cb, pkt, '（长指令，单独发送，服务端是否接受要看游戏里）');
          summary.longCommandBlocks.push({ pos: cb.pos, chars: cb.spec.command.length, bytes: pkt.length });
        } catch (err) {
          summary.rejectedCommands.push({ command: `command-block @${where}`, message: (err as Error).message });
        }
      }
    }
  }
  // 78 发出去就返回的话，压缩/加密是异步的，进程一退出包就丢了（实测：日志有、服务端没收到）。
  // 先 flush 发送队列，再留一点时间让服务端落地。
  if (plan.commandBlocks?.length) {
    const flusher = transport as unknown as { flush?: () => Promise<void> };
    try {
      await flusher.flush?.();
    } catch {
      /* flush 失败也不该让整轮失败 */
    }
    await new Promise((r) => setTimeout(r, Number(process.env.NC_CMDBLOCK_LINGER_MS ?? 1200)));
  }
  return finish(summary, started, null);
}

const pacerCount = (pacer: CommandPacer, commands: number) => pacer.wait(commands);

const finish = (summary: RunSummary, started: number, reason: string | null): RunSummary => {
  summary.ms = Date.now() - started;
  summary.stopped = reason !== null;
  summary.reason = reason;
  return summary;
};
