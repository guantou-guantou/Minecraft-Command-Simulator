/**
 * GUI 侧的导入编排：主进程 spawn 这个进程，配置从 **stdin** 走（密码不落到命令行/进程表），
 * 进度按 **一行一个 JSON** 写到 stdout。
 *
 * 事件协议（`type` 字段）：
 *   {"type":"stage","name":"login|chain|address|connect|plan|import","status":"start|done","message"?:string}
 *   {"type":"progress","phase":string,"done":number,"total":number}
 *   {"type":"log","level":"info|warn","message":string}
 *   {"type":"result","ok":boolean,"summary":{...}}
 *   {"type":"error","kind":"risk|auth|network|plan|internal","message":string}
 */
import './runtime.ts';
import { acquireChain, enterServer, searchServer } from './naccount/api.ts';
import { RiskControlError, type Device } from './naccount/mpay.ts';
import { ensureDevice, isDevice } from './naccount/device.ts';
import { recordRiskHit, riskRemainingMs } from './state.ts';
import { loginWithPassword, loginWithSms } from './naccount/login.ts';
import { inlineIdentity, keyFromPem } from './identity.ts';
import { generateIdentityKey } from './net/crypto.ts';
import { loadStructureFile } from './load.ts';
import { planImport } from './plan.ts';
import { runPlan } from './runner.ts';
import { NeteaseTransport } from './transport/netease.ts';

export interface GuiConfig {
  /** The device kept from an earlier run (the main process stores it encrypted); one is registered when it is missing. */
  device?: Device;
  /**
   * `session` 是"上次登录留下的 uid + token"，走它就不必再要密码/验证码。
   * 主进程把 token 用 safeStorage 存着，启动时探活，失效了才回落到 password / sms。
   */
  login:
    | { kind: 'session'; uid: string; token: string; displayName?: string }
    | { kind: 'password'; account: string; password: string }
    | { kind: 'sms'; mobile: string; code: string; upstream?: string };
  /**
   * `number` 是玩家看到的租赁服号（4-8 位数字）；
   * `id` 是内部 server_id（如 1234567890123456789），留空则由服号检索出来。
   * `password` 是租赁服密码，没设密码就留空。
   */
  server?: { number: string; id?: string; password?: string };
  /** `loginOnly` 为 true 时只登录、不导入（界面上的「登录」按钮走这条）。 */
  loginOnly?: boolean;
  import?: { file: string; at: [number, number, number] };
  /** The session key (PKCS#8 PEM). The main process keeps it encrypted; a new one is made, and sent back as a `key` event, when it is missing. */
  key?: string;
  displayName?: string;
  skinTemplate?: string;
  out?: string;
  commandRatePerSecond?: number;
}

export type GuiEvent =
  | { type: 'stage'; name: string; status: 'start' | 'done'; message?: string }
  | { type: 'progress'; phase: string; done: number; total: number }
  | { type: 'log'; level: 'info' | 'warn'; message: string }
  | { type: 'result'; ok: boolean; summary: Record<string, unknown> }
  | { type: 'error'; kind: 'risk' | 'auth' | 'network' | 'plan' | 'permission' | 'internal'; message: string }
  /** 等管理员权限的过程；`waiting` 会反复出现。 */
  | { type: 'permission'; state: 'waiting' | 'granted' | 'timeout'; attempts: number; waitedMs: number }
  /** 登录成功（或 session 仍有效）时把身份交给主进程保管，下次直接复用。 */
  /** A device was registered just now: the main process keeps it for the next run. */
  | { type: 'device'; device: Device }
  /** A new session key was made: the main process keeps it (encrypted) for the next run. */
  | { type: 'key'; pem: string }
  | { type: 'session'; uid: string; token: string; displayName: string; reused: boolean };

/** 配置校验单独抽出来，好在没有网络的情况下测。 */
export function validateConfig(raw: unknown): GuiConfig {
  if (!raw || typeof raw !== 'object') throw new Error('配置不是对象');
  const c = raw as Record<string, unknown>;
  const loginOnly = c.loginOnly === true;
  const server = c.server as { number?: unknown; id?: unknown; password?: unknown } | undefined;
  // 只登录（界面上的「登录」按钮）用不到服号，别在这里拦人。
  if (!loginOnly || server) {
    if (!server?.number) throw new Error('缺少 server.number（租赁服号，4-8 位数字）');
    // 服号长度并不固定（4~8 位都见过），这里只挡两类明显的手滑：
    // 把 19 位的 server_id 填进服号栏、或者干脆填了别的字。
    if (!/^\d{4,8}$/.test(String(server.number))) {
      throw new Error(`服务器号应为 4-8 位数字，收到 "${String(server.number)}"。19 位的那个是服务器 id，请填到 id 栏（可留空自动检索）。`);
    }
    // 服号位数少、本身安全；19 位 server_id 超过 2^53，用 number 传会被悄悄改掉（…456789 → …068000）。
    for (const [k, v] of [['server.number', server.number], ['server.id', server.id]] as const) {
      if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new Error(`${k} 必须以字符串传递（数字超过安全整数范围会丢精度）`);
    }
  }
  const imp = c.import as { file?: unknown; at?: unknown } | undefined;
  if (!loginOnly || imp) {
    if (!imp?.file || typeof imp.file !== 'string') throw new Error('缺少 import.file');
    const at = imp.at;
    if (!Array.isArray(at) || at.length !== 3 || at.some((v) => typeof v !== 'number')) throw new Error('import.at 必须是三个数字');
  }
  const login = c.login as Record<string, unknown> | undefined;
  if (!login || !['session', 'password', 'sms'].includes(String(login.kind))) throw new Error('login.kind 必须是 session / password / sms');
  if (login.kind === 'session' && (!login.uid || !login.token)) throw new Error('session 登录缺少 uid / token');
  if (login.kind === 'password' && (!login.account || !login.password)) throw new Error('邮箱登录缺少 account / password');
  if (login.kind === 'sms' && (!login.mobile || (!login.code && !login.upstream))) throw new Error('短信登录缺少 mobile / code（上行短信时给 upstream）');
  if (c.key !== undefined && typeof c.key !== 'string') throw new Error('key 必须是 PEM 字符串');
  return {
    login: login as GuiConfig['login'],
    ...(server?.number
      ? {
          server: {
            number: String(server.number),
            ...(server.id ? { id: String(server.id) } : {}),
            ...(server.password ? { password: String(server.password) } : {}),
          },
        }
      : {}),
    ...(loginOnly ? { loginOnly: true } : {}),
    ...(imp ? { import: { file: String(imp.file), at: imp.at as [number, number, number] } } : {}),
    ...(typeof c.key === 'string' && c.key ? { key: c.key } : {}),
    ...(c.device && isDevice(c.device) ? { device: c.device } : {}),
    displayName: typeof c.displayName === 'string' ? c.displayName : undefined,
    skinTemplate: typeof c.skinTemplate === 'string' ? c.skinTemplate : undefined,
    out: typeof c.out === 'string' ? c.out : undefined,
    commandRatePerSecond: typeof c.commandRatePerSecond === 'number' ? c.commandRatePerSecond : undefined,
  };
}

export const errorKind = (err: unknown): GuiEvent & { type: 'error' } => {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof RiskControlError) return { type: 'error', kind: 'risk', message };
  if (/管理员权限|\/op /.test(message)) return { type: 'error', kind: 'permission', message };
  if (/token|登录|链|认证|auth/i.test(message)) return { type: 'error', kind: 'auth', message };
  if (/ECONN|timeout|socket|raknet|连接/i.test(message)) return { type: 'error', kind: 'network', message };
  return { type: 'error', kind: 'internal', message };
};

/** 跑完一轮导入，事件通过 emit 送出去（主进程收到后转给渲染层）。 */
export async function runGui(config: GuiConfig, emit: (e: GuiEvent) => void): Promise<boolean> {
  const stage = (name: string, status: 'start' | 'done', message?: string) => emit({ type: 'stage', name, status, ...(message ? { message } : {}) });
  const cooling = riskRemainingMs();
  if (cooling > 0) {
    emit({ type: 'error', kind: 'risk', message: `账号不久前触发过风控，冷却中（还剩约 ${Math.ceil(cooling / 60000)} 分钟）。请先在网易官方客户端或网页上完成安全验证，再到面板里点“已完成验证，解除冷却”。` });
    return false;
  }
  try {
    stage('login', 'start');
    const reused = config.login.kind === 'session';
    const dev = reused ? null : await ensureDevice(config.device);
    if (dev?.created) emit({ type: 'device', device: dev.device });
    const auth = reused
      ? { uid: (config.login as { uid: string }).uid, token: (config.login as { token: string }).token, displayName: (config.login as { displayName?: string }).displayName ?? '' }
      : config.login.kind === 'password'
        ? await loginWithPassword((config.login as { account: string }).account, (config.login as { password: string }).password, dev!.device)
        : await loginWithSms((config.login as { mobile: string }).mobile, (config.login as { code: string }).code, dev!.device, (config.login as { upstream?: string }).upstream);
    // 把 token 交回主进程（加密保存）；复用的那份也回传，主进程可以刷新时间戳
    emit({ type: 'session', uid: auth.uid, token: auth.token, displayName: auth.displayName || config.displayName || '', reused });
    stage('login', 'done', `${reused ? '复用登录态' : '已登录'} uid ${auth.uid}`);

    if (config.loginOnly) {
      emit({ type: 'result', ok: true, summary: { loginOnly: true, uid: auth.uid } });
      return true;
    }
    const server = config.server;
    if (!server) throw new Error('缺少 server（租赁服号）');

    let key = config.key ? keyFromPem(config.key) : null;
    if (!key) {
      key = generateIdentityKey();
      emit({ type: 'key', pem: key.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string });
      emit({ type: 'log', level: 'info', message: '生成了新的会话密钥' });
    }

    stage('address', 'start');
    let serverId = server.id ?? '';
    if (!serverId) {
      const found = await searchServer(server.number, auth.uid, auth.token);
      serverId = found.entityId;
      emit({ type: 'log', level: 'info', message: `服号 ${server.number} → server_id ${serverId}` });
    }
    const addr = await enterServer(serverId, auth.uid, auth.token, server.password ?? '');
    stage('address', 'done', `${addr.host}:${addr.port}`);

    stage('chain', 'start');
    const chainJson = await acquireChain({
      uid: auth.uid,
      token: auth.token,
      clientPublicKeyB64: Buffer.from(key.publicDer).toString('base64'),
      displayName: auth.displayName || config.displayName || 'importer',
      serverId,
      serverCode: server.number,
    });
    const chain = (JSON.parse(chainJson) as { chain?: string[] }).chain;
    if (!chain) throw new Error('换链没有返回 chain');
    stage('chain', 'done', `${chain.length} tokens`);

    const identity = inlineIdentity(key, chain, auth.displayName || config.displayName || 'importer', `${addr.host}:${addr.port}`);
    stage('connect', 'start');
    const transport = new NeteaseTransport({
      address: `${addr.host}:${addr.port}`,
      serverCode: server.number,
      serverIdForLink: serverId,
      linkToken: auth.token,
      auth: { kind: 'inline', login: async () => identity },
      key,
      commandRatePerSecond: config.commandRatePerSecond ?? 2400,
    });
    await transport.connect();
    stage('connect', 'done');
    try {
      stage('plan', 'start');
      const target = config.import;
      if (!target) throw new Error('缺少导入目标（file / at）');
      const loaded = loadStructureFile(target.file);
      const plan = planImport(loaded.cells, [], { at: target.at });
      // 机器人必须站在导入区附近，否则区块没加载、fill/setblock 全被判无效。
      const [ax, ay, az] = target.at;
      let minX = 0, maxX = 0, minZ = 0, maxZ = 0, maxY = 0;
      for (const cell of loaded.cells) {
        const [cx, cy, cz] = cell.pos;
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx);
        minZ = Math.min(minZ, cz); maxZ = Math.max(maxZ, cz);
        maxY = Math.max(maxY, cy);
      }
      const center: [number, number, number] = [ax + Math.floor((minX + maxX) / 2), ay + maxY + 2, az + Math.floor((minZ + maxZ) / 2)];
      const total = plan.phases.reduce((n, p) => n + p.batches.reduce((m, b) => m + b.length, 0), 0);
      stage('plan', 'done', `${total} 条命令 / 命令方块 ${plan.commandBlocks?.length ?? 0} 个`);
      emit({ type: 'progress', phase: 'import', done: 0, total });
      stage('import', 'start');
      // 断线续导：记住最后完成的批次，掉线后重连并从下一批继续（最多 NC_RESUME_TRIES 次）。
      let done = 0;
      const tries = Number(process.env.NC_RESUME_TRIES ?? 3);
      let summary: Awaited<ReturnType<typeof runPlan>> | null = null;
      let active = transport;
      for (let attempt = 0; attempt <= tries; attempt += 1) {
        try {
          summary = await runPlan(active, plan, {
            onProgress: (_done, all) => emit({ type: 'progress', phase: 'import', done, total: all }),
            teleport: { name: identity.displayName, to: center },
            onPermission: (p) => emit({ type: 'permission', ...p }),
            resumeFrom: done,
            onBatchDone: (n) => {
              done = n;
            },
          });
          break;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (attempt >= tries) throw err;
          emit({ type: 'log', level: 'warn', message: `导入中断（${message}），第 ${attempt + 1}/${tries} 次重连，从第 ${done + 1} 批继续` });
          await active.close().catch(() => undefined);
          await new Promise((r) => setTimeout(r, Number(process.env.NC_RESUME_GAP_MS ?? 3000)));
          active = new NeteaseTransport({
            address: `${addr.host}:${addr.port}`,
            serverCode: server.number,
            serverIdForLink: serverId,
            linkToken: auth.token,
            auth: { kind: 'inline', login: async () => identity },
            key,
            commandRatePerSecond: config.commandRatePerSecond ?? 2400,
          });
          await active.connect();
        }
      }
      if (!summary) throw new Error('导入没有完成（重连次数用尽）');
      stage('import', 'done');
      // 判据：没有超时、没被中断，且没有被拒的命令（"无变化"也会算 rejected，所以只提示不算失败）
      const ok = summary.timeouts === 0 && !summary.stopped;
      emit({ type: 'result', ok, summary: summary as unknown as Record<string, unknown> });
      const longBlocks = summary.longCommandBlocks ?? [];
      if (longBlocks.length) {
        emit({ type: 'log', level: 'warn', message: `${longBlocks.length} 个命令方块的指令很长（${longBlocks.map((b) => `${b.pos.join(',')}:${b.chars}字`).slice(0, 8).join('、')}），已单独发送；服务端是否接受要在游戏里确认` });
      }
      const lostBlocks = summary.rejectedCommands.filter((r) => r.command.startsWith('command-block'));
      if (lostBlocks.length) {
        emit({ type: 'log', level: 'warn', message: `${lostBlocks.length} 个命令方块的内容没有写：${lostBlocks.map((r) => `${r.command.replace('command-block @', '')}（${r.message ?? ''}）`).slice(0, 6).join('；')}` });
      }
      if (summary.rejected > 0) {
        emit({ type: 'log', level: 'warn', message: `${summary.rejected} 条命令被拒（多为"无变化"）` });
      }
      return ok;
    } finally {
      await transport.close().catch(() => undefined);
    }
  } catch (err) {
    if (err instanceof RiskControlError) recordRiskHit(err.message);
    emit(errorKind(err));
    return false;
  }
}

/** CLI 入口：`node importer/cli.js gui` 读 stdin 的 JSON，逐行输出事件。 */
export async function guiMain(stream: NodeJS.ReadableStream = process.stdin): Promise<number> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString('utf8').trim();
  const emit = (e: GuiEvent) => process.stdout.write(`${JSON.stringify(e)}\n`);
  let config: GuiConfig;
  try {
    config = validateConfig(JSON.parse(text || '{}'));
  } catch (err) {
    emit({ type: 'error', kind: 'internal', message: err instanceof Error ? err.message : String(err) });
    return 2;
  }
  const ok = await runGui(config, emit);
  return ok ? 0 : 1;
}

/**
 * CLI 入口：`node importer/cli.js sms` —— 读 stdin 的 `{mobile}`，发一条验证码，
 * 结果以一行 JSON 写 stdout（`{type:'sms', ok, needUpstream, ...}`）。
 * 图形界面用它在登录前单独发码，不必启动整轮导入。
 */
export async function smsMain(stream: NodeJS.ReadableStream = process.stdin): Promise<number> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const emit = (e: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ type: 'sms', ...e })}\n`);
  let mobile = '';
  let kept: unknown;
  try {
    const raw = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { mobile?: unknown; device?: unknown };
    kept = raw.device;
    if (typeof raw.mobile !== 'string' || !/^\d{6,15}$/.test(raw.mobile)) throw new Error('手机号格式不对');
    mobile = raw.mobile;
  } catch (err) {
    emit({ ok: false, message: err instanceof Error ? err.message : String(err) });
    return 2;
  }
  try {
    const cooling = riskRemainingMs();
    if (cooling > 0) {
      emit({ ok: false, message: `账号不久前触发过风控，冷却中（还剩约 ${Math.ceil(cooling / 60000)} 分钟）` });
      return 3;
    }
    const { requestSms } = await import('./naccount/login.ts');
    const dev = await ensureDevice(kept);
    const r = await requestSms(mobile, dev.device);
    emit({
      ...(dev.created ? { device: dev.device } : {}),
      ok: r.ok,
      needUpstream: r.needUpstream,
      message: r.message,
      ...(r.upstreamNumber ? { upstreamNumber: r.upstreamNumber } : {}),
      ...(r.upstreamContent ? { upstreamContent: r.upstreamContent } : {}),
      ...(r.tips ? { tips: r.tips } : {}),
    });
    return r.ok ? 0 : 1;
  } catch (err) {
    emit({ ok: false, message: err instanceof Error ? err.message : String(err) });
    return 1;
  }
}
