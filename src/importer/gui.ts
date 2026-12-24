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
import { acquireChain, enterLobbyGame, enterLobbyRoom, enterServer, realDisplayName, searchServer } from './naccount/api.ts';
import { RiskControlError, type Device } from './naccount/mpay.ts';
import { ensureDevice, isDevice } from './naccount/device.ts';
import { recordRiskHit, riskRemainingMs } from './state.ts';
import { loginWithPassword, loginWithSms, refreshGameToken } from './naccount/login.ts';
import { inlineIdentity, keyFromPem } from './identity.ts';
import { generateIdentityKey } from './net/crypto.ts';
import { loadStructureFile } from './load.ts';
import { signModeOf, type SignMode } from './nbt/sign.ts';
import { planImport } from './plan.ts';
import { importComplete, runPlan, type RunSummary } from './runner.ts';
import { NeteaseTransport } from './transport/netease.ts';

export interface GuiConfig {
  /** The device kept from an earlier run (the main process stores it encrypted); one is registered when it is missing. */
  device?: Device;
  /**
   * `session` 是"上次登录留下的 uid + token"，走它就不必再要密码/验证码。
   * 主进程把 token 用 safeStorage 存着，启动时探活，失效了才回落到 password / sms。
   */
  login:
    | { kind: 'session'; uid: string; token: string; displayName?: string; sdkuid?: string; mpayToken?: string }
    | { kind: 'password'; account: string; password: string }
    | { kind: 'sms'; mobile: string; code: string; upstream?: string };
  /**
   * 两种场景：
   *  - `rental`（租赁服）：填玩家看到的 4-8 位服号，内部 server_id 由服号检索；
   *  - `lobby`（联机大厅）：填 19 位 room_id（二维码里那个 `from: onlineLobby` 的 id），
   *    玩家看到的 4-6 位房间号只是别名，进服用不到。
   * 两种都需要服务端密码（没设就留空）。
   */
  server?:
    | { kind: 'rental'; number: string; id?: string; password?: string }
    | { kind: 'lobby'; roomId: string; password?: string; roomNumber?: string };
  /** `loginOnly` 为 true 时只登录、不导入（界面上的「登录」按钮走这条）。 */
  loginOnly?: boolean;
  /** 只读文件、出计划、发一个 `plan` 事件就结束：不登录、不联网，给界面做“导入前预览”。 */
  previewOnly?: boolean;
  /** 终端模式：进服后不导入，保持连接，stdin 里每一行都当命令发出去，直到 stdin 关闭。 */
  terminal?: boolean;
  import?: { file: string; at: [number, number, number]; signMode?: SignMode };
  /** The session key (PKCS#8 PEM). The main process keeps it encrypted; a new one is made, and sent back as a `key` event, when it is missing. */
  key?: string;
  displayName?: string;
  skinTemplate?: string;
  out?: string;
  commandRatePerSecond?: number;
}

/** What the panel shows before anything is sent: counts, the box the structure will fill and what cannot be written. */
export interface PlanSummary {
  name: string;
  format: string;
  blocks: number;
  size: [number, number, number];
  from: [number, number, number];
  to: [number, number, number];
  commands: number;
  fills: number;
  setblocks: number;
  entities: number;
  commandBlocks: number;
  /** Non-empty container item slots that will be written: command items plus console/workbench items. */
  containerSlots: number;
  signs: number;
  signMode: string;
  degraded: { pos: [number, number, number]; block: string; reason: string }[];
  degradedTotal: number;
  warnings: string[];
}

export type GuiEvent =
  | { type: 'stage'; name: string; status: 'start' | 'done'; message?: string }
  | { type: 'progress'; phase: string; done: number; total: number }
  | { type: 'log'; level: 'info' | 'warn'; message: string }
  /** 终端里发出的一条命令的回执（服务端只回成功与否，没有聊天式的输出文字）。 */
  | { type: 'terminal'; command: string; outcome: string; ms: number; message?: string }
  | { type: 'plan'; summary: PlanSummary }
  | { type: 'result'; ok: boolean; summary: Record<string, unknown> }
  | { type: 'error'; kind: 'risk' | 'auth' | 'network' | 'plan' | 'permission' | 'internal'; message: string }
  /** 等管理员权限的过程；`waiting` 会反复出现。 */
  | { type: 'permission'; state: 'waiting' | 'granted' | 'timeout'; attempts: number; waitedMs: number }
  /** 登录成功（或 session 仍有效）时把身份交给主进程保管，下次直接复用。 */
  /** A device was registered just now: the main process keeps it for the next run. */
  | { type: 'device'; device: Device }
  /** A new session key was made: the main process keeps it (encrypted) for the next run. */
  | { type: 'key'; pem: string }
  | { type: 'session'; uid: string; token: string; displayName: string; reused: boolean; sdkuid?: string; mpayToken?: string };

/** 配置校验单独抽出来，好在没有网络的情况下测。 */
export function validateConfig(raw: unknown): GuiConfig {
  if (!raw || typeof raw !== 'object') throw new Error('配置不是对象');
  const c = raw as Record<string, unknown>;
  const loginOnly = c.loginOnly === true;
  const previewOnly = c.previewOnly === true;
  const terminal = c.terminal === true;
  const server = c.server as Record<string, unknown> | undefined;
  // 只登录（界面上的「登录」按钮）用不到服号，别在这里拦人。
  if ((!loginOnly && !previewOnly) || server) {
    if (!server) throw new Error('缺少 server（租赁服号或联机大厅 id）');
    if (server.kind === 'lobby') {
      // 19 位 room_id 超过 2^53，必须按字符串传
      if (typeof server.roomId === 'number' && !Number.isSafeInteger(server.roomId)) {
        throw new Error('server.roomId 必须以字符串传递（数字超过安全整数范围会丢精度）');
      }
      if (!/^\d{15,20}$/.test(String(server.roomId ?? ''))) {
        throw new Error(`联机大厅要填 19 位房间 id（二维码里 from=onlineLobby 那个），收到 "${String(server.roomId ?? '')}"`);
      }
    } else {
      if (!/^\d{4,8}$/.test(String(server.number ?? ''))) {
        throw new Error(`租赁服要填 4-8 位服务器号，收到 "${String(server.number ?? '')}"。19 位的是联机大厅 id，请把场景切到「联机大厅」。`);
      }
      for (const [k, v] of [['server.number', server.number], ['server.id', server.id]] as const) {
        if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new Error(`${k} 必须以字符串传递（数字超过安全整数范围会丢精度）`);
      }
    }
  }
  const imp = c.import as { file?: unknown; at?: unknown; signMode?: unknown } | undefined;
  if ((!loginOnly && !terminal) || imp || previewOnly) {
    if (!imp?.file || typeof imp.file !== 'string') throw new Error('缺少 import.file');
    const at = imp.at;
    if (!Array.isArray(at) || at.length !== 3 || at.some((v) => typeof v !== 'number')) throw new Error('import.at 必须是三个数字');
  }
  const login = c.login as Record<string, unknown> | undefined;
  if (previewOnly && !login) {
    return { login: { kind: 'session', uid: '', token: '' }, previewOnly: true, import: { file: String(imp?.file), at: imp!.at as [number, number, number], signMode: signModeOf(imp?.signMode) } };
  }
  if (!login || !['session', 'password', 'sms'].includes(String(login.kind))) throw new Error('login.kind 必须是 session / password / sms');
  if (login.kind === 'session' && (!login.uid || !login.token)) throw new Error('session 登录缺少 uid / token');
  if (login.kind === 'password' && (!login.account || !login.password)) throw new Error('邮箱登录缺少 account / password');
  if (login.kind === 'sms' && (!login.mobile || (!login.code && !login.upstream))) throw new Error('短信登录缺少 mobile / code（上行短信时给 upstream）');
  if (c.key !== undefined && typeof c.key !== 'string') throw new Error('key 必须是 PEM 字符串');
  return {
    login: login as GuiConfig['login'],
    ...(server
      ? {
          server:
            server.kind === 'lobby'
              ? {
                  kind: 'lobby' as const,
                  roomId: String(server.roomId),
                  ...(server.password ? { password: String(server.password) } : {}),
                  ...(server.roomNumber ? { roomNumber: String(server.roomNumber) } : {}),
                }
              : {
                  kind: 'rental' as const,
                  number: String(server.number),
                  ...(server.id ? { id: String(server.id) } : {}),
                  ...(server.password ? { password: String(server.password) } : {}),
                },
        }
      : {}),
    ...(loginOnly ? { loginOnly: true } : {}),
    ...(terminal ? { terminal: true } : {}),
    ...(imp ? { import: { file: String(imp.file), at: imp.at as [number, number, number], signMode: signModeOf(imp.signMode) } } : {}),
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
export interface CommandInput {
  /** Called for every line the user types in the terminal (already trimmed, never empty). */
  onLine(cb: (line: string) => void): void;
  /** Resolves when no more lines will come (stdin closed). */
  closed: Promise<void>;
}

/** A remote disconnect also ends the terminal, even with stdin or a command still pending. */
export function waitForTerminalEnd(disconnected: Promise<void>, inputClosed: Promise<void>, drain: () => Promise<void>) {
  return Promise.race([disconnected, inputClosed.then(drain)]);
}

/** Loads the file and plans the import without any network: what the confirmation page shows. */
export function previewImport(config: GuiConfig, emit: (e: GuiEvent) => void): boolean {
  const target = config.import;
  if (!target) {
    emit({ type: 'error', kind: 'plan', message: '缺少 import.file' });
    return false;
  }
  try {
    const loaded = loadStructureFile(target.file);
    const plan = planImport(loaded.cells, loaded.entities, { at: target.at, signMode: target.signMode, entities: false, nbtItems: true });
    const lo: [number, number, number] = [Infinity, Infinity, Infinity];
    const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const c of loaded.cells) {
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], c.pos[i] + target.at[i]);
        hi[i] = Math.max(hi[i], c.pos[i] + target.at[i]);
      }
    }
    if (!loaded.cells.length) lo.fill(0), hi.fill(0);
    const size = [0, 1, 2].map((i) => hi[i] - lo[i] + 1) as [number, number, number];
    const commandContainerSlots = plan.phases.filter((p) => p.kind === 'items').reduce((n, p) => n + p.batches.reduce((m, b) => m + b.length, 0), 0);
    const consoleContainerSlots = plan.consoleContainers.reduce((n, task) => n + task.items.length, 0);
    const containerSlots = commandContainerSlots + consoleContainerSlots;
    emit({
      type: 'plan',
      summary: {
        name: loaded.name,
        format: loaded.format,
        blocks: plan.stats.blocks,
        size,
        from: lo,
        to: hi,
        commands: plan.stats.commands,
        fills: plan.stats.fills,
        setblocks: plan.stats.setblocks,
        entities: loaded.entities.length,
        commandBlocks: plan.commandBlocks.length,
        containerSlots,
        signs: plan.signs.length,
        signMode: plan.signMode,
        degraded: plan.degraded.slice(0, 300).map((d) => ({ pos: d.pos, block: d.block, reason: d.reason })),
        degradedTotal: plan.degraded.length,
        warnings: [...loaded.warnings, ...plan.warnings, ...(loaded.entities.length ? [`${loaded.entities.length} 个实体不会导入`] : [])],
      },
    });
    return true;
  } catch (err) {
    emit({ type: 'error', kind: 'plan', message: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

export async function runGui(config: GuiConfig, emit: (e: GuiEvent) => void, input?: CommandInput): Promise<boolean> {
  if (config.previewOnly) return previewImport(config, emit);
  const stage = (name: string, status: 'start' | 'done', message?: string) => {
    emit({ type: 'stage', name, status, ...(message ? { message } : {}) });
    // 同时落一行日志：面板的日志区只显示 log/error，之前"日志停在 MCP"就是这个原因。
    emit({ type: 'log', level: 'info', message: `${status === 'start' ? '▶' : '✓'} ${name}${message ? ` — ${message}` : ''}` });
  };
  const cooling = riskRemainingMs();
  if (cooling > 0) {
    emit({ type: 'error', kind: 'risk', message: `账号不久前触发过风控，冷却中（还剩约 ${Math.ceil(cooling / 60000)} 分钟）。请先在网易官方客户端或网页上完成安全验证，再到面板里点“已完成验证，解除冷却”。` });
    return false;
  }
  try {
    stage('login', 'start');
    const reused = config.login.kind === 'session';
    let auth: { uid: string; token: string; displayName: string; sdkuid?: string; mpayToken?: string };
    if (reused) {
      const saved = config.login as { uid: string; token: string; displayName?: string; sdkuid?: string; mpayToken?: string };
      auth = {
        uid: saved.uid,
        token: saved.token,
        displayName: saved.displayName ?? '',
        ...(saved.sdkuid ? { sdkuid: saved.sdkuid } : {}),
        ...(saved.mpayToken ? { mpayToken: saved.mpayToken } : {}),
      };
      const probe = await realDisplayName(auth.uid, auth.token).catch(() => '');
      if (probe) {
        auth.displayName = probe;
      } else if (auth.sdkuid && auth.mpayToken) {
        emit({ type: 'log', level: 'info', message: '登录态已过期，用 mpay 会话续期…' });
        const dev = await ensureDevice(config.device);
        const fresh = await refreshGameToken(auth.sdkuid, auth.mpayToken, dev.device);
        auth = {
          uid: fresh.uid,
          token: fresh.token,
          displayName: fresh.displayName || auth.displayName || '',
          sdkuid: fresh.sdkuid,
          mpayToken: fresh.mpayToken,
        };
      } else {
        throw new Error('登录态已过期，请重新登录一次');
      }
    } else {
      const dev = await ensureDevice(config.device);
      if (dev.created) emit({ type: 'device', device: dev.device });
      auth = config.login.kind === 'password'
        ? await loginWithPassword((config.login as { account: string }).account, (config.login as { password: string }).password, dev.device)
        : await loginWithSms((config.login as { mobile: string }).mobile, (config.login as { code: string }).code, dev.device, (config.login as { upstream?: string }).upstream);
    }
    // 新登录、刷新成功，或主进程把 mpay 会话一起传来了，才回写 session。
    // 旧主进程只传 uid/token 时不要回写，否则会把它自己存的 sdkuid/mpayToken 覆盖掉。
    const savedToken = reused ? (config.login as { token: string }).token : '';
    if (!reused || auth.token !== savedToken || Boolean(auth.sdkuid && auth.mpayToken)) {
      emit({
        type: 'session',
        uid: auth.uid,
        token: auth.token,
        displayName: auth.displayName || config.displayName || '',
        reused,
        // mpay 会话：gameToken 过期时用它续期，避免每次都要短信
        ...(('sdkuid' in auth && auth.sdkuid) ? { sdkuid: auth.sdkuid, mpayToken: (auth as { mpayToken?: string }).mpayToken } : {}),
      });
    }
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
    // 两种场景的差别只在这里：租赁服按 4-8 位服号查 id，联机大厅直接用 19 位 room_id。
    let serverId: string;
    let serverCode: string | undefined;
    let addr: Awaited<ReturnType<typeof enterServer>>;
    if (server.kind === 'lobby') {
      serverId = server.roomId;
      serverCode = server.roomNumber;
      await enterLobbyRoom(serverId, auth.uid, auth.token, server.password ?? '');
      emit({ type: 'log', level: 'info', message: `联机大厅：已占位 ${serverId}` });
      addr = await enterLobbyGame(serverId, auth.uid, auth.token);
    } else {
      serverId = server.id ?? '';
      if (!serverId) {
        const found = await searchServer(server.number, auth.uid, auth.token);
        serverId = found.entityId;
        emit({ type: 'log', level: 'info', message: `服号 ${server.number} → server_id ${serverId}` });
      }
      serverCode = server.number;
      addr = await enterServer(serverId, auth.uid, auth.token, server.password ?? '');
    }
    stage('address', 'done', `${addr.host}:${addr.port}`);

    stage('chain', 'start');
    const chainJson = await acquireChain({
      uid: auth.uid,
      token: auth.token,
      clientPublicKeyB64: Buffer.from(key.publicDer).toString('base64'),
      displayName: auth.displayName || config.displayName || 'importer',
      serverId,
      serverCode,
      ...(server.kind === 'lobby' ? { gameType: 'LobbyGame' as const } : {}),
    });
    const chain = (JSON.parse(chainJson) as { chain?: string[] }).chain;
    if (!chain) throw new Error('换链没有返回 chain');
    stage('chain', 'done', `${chain.length} tokens`);

    const identity = inlineIdentity(key, chain, auth.displayName || config.displayName || 'importer', `${addr.host}:${addr.port}`);
    stage('connect', 'start');
    const transport = new NeteaseTransport({
      address: `${addr.host}:${addr.port}`,
      serverCode,
      serverIdForLink: serverId,
      linkToken: auth.token,
      auth: { kind: 'inline', login: async () => identity },
      key,
      commandRatePerSecond: config.commandRatePerSecond ?? 2400,
    });
    let active = transport;
    try {
      await transport.connect();
      stage('connect', 'done');
      let queue = Promise.resolve();
      if (config.terminal) {
        stage('terminal', 'start', '已连接，输入命令（不带 /）');
        input?.onLine((line) => {
          queue = queue.then(async () => {
            const [r] = await active.sendBatch([line.replace(/^\/+/, '')]);
            emit({ type: 'terminal', command: line, outcome: r?.outcome ?? 'no result', ms: r?.ms ?? 0, ...(r?.message ? { message: r.message } : {}) });
          }).catch((err) => emit({ type: 'terminal', command: line, outcome: 'error', ms: 0, message: err instanceof Error ? err.message : String(err) }));
        });
      }
      const holdTerminal = async () => {
        if (!config.terminal) return;
        // Only the final transport owns the idle terminal. A retired connection
        // must not terminate an import that successfully resumed on a new one.
        await waitForTerminalEnd(active.disconnected, input?.closed ?? Promise.resolve(), () => queue);
        stage('terminal', 'done');
      };
      if (config.terminal && !config.import) {
        await holdTerminal();
        emit({ type: 'result', ok: true, summary: { terminal: true } });
        return true;
      }
      stage('plan', 'start');
      const target = config.import;
      if (!target) throw new Error('缺少导入目标（file / at）');
      const loaded = loadStructureFile(target.file);
      const plan = planImport(loaded.cells, [], { at: target.at, signMode: target.signMode, nbtItems: true });
      const warnings = [...loaded.warnings, ...plan.warnings];
      if (plan.signMode !== 'verify' && loaded.entities.length) warnings.push(`结构中有 ${loaded.entities.length} 个实体未导入`);
      for (const message of warnings.slice(0, 10)) emit({ type: 'log', level: 'warn', message });
      if (plan.degraded.length) {
        emit({ type: 'log', level: 'warn', message: `${plan.degraded.length} 个方块有无法还原的内容，最多列出前 10 个` });
        for (const d of plan.degraded.slice(0, 10)) emit({ type: 'log', level: 'warn', message: `${d.pos.join(',')} ${d.block} · ${d.reason}` });
      }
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
      const total = plan.stats.commands + plan.signs.length + (plan.consoleContainers?.length ?? 0) + (plan.structureBlocks?.length ?? 0);
      stage('plan', 'done', `${plan.stats.commands} 条命令 / 命令方块 ${plan.commandBlocks.length} 个 / 告示牌 ${plan.signs.length} 块 / 结构方块 ${plan.structureBlocks?.length ?? 0} 个`);
      emit({ type: 'progress', phase: 'import', done: 0, total });
      stage('import', 'start');
      // 断线续导：记住最后完成的批次，掉线后重连并从下一批继续（最多 NC_RESUME_TRIES 次）。
      let cursor = 0;
      const tries = Number(process.env.NC_RESUME_TRIES ?? 3);
      let summary: RunSummary | null = null;
      const started = Date.now();
      let previous: RunSummary | undefined;
      for (let attempt = 0; attempt <= tries; attempt += 1) {
        try {
          summary = await runPlan(active, plan, {
            onProgress: (done, all, phase) => emit({ type: 'progress', phase, done, total: all }),
            onSign: (pos, result) => emit({ type: 'log', level: result.status === 'match' ? 'info' : 'warn',
              message: `告示牌 ${pos.join(',')} · ${result.sent ? '已发送文字' : '未发送文字'} · ${result.detail}` }),
            teleport: { name: identity.displayName, to: center },
            onPermission: (p) => emit({ type: 'permission', ...p }),
            resumeFrom: cursor,
            previous,
            onBatchDone: (n, completed) => {
              cursor = n;
              previous = completed;
            },
          });
          if (summary.stopped && summary.reason?.startsWith('connection lost:') && attempt < tries) {
            throw new Error(summary.reason);
          }
          break;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (attempt >= tries) throw err;
          emit({ type: 'log', level: 'warn', message: `导入中断（${message}），第 ${attempt + 1}/${tries} 次重连，从第 ${cursor + 1} 批继续` });
          await active.close().catch(() => undefined);
          await new Promise((r) => setTimeout(r, Number(process.env.NC_RESUME_GAP_MS ?? 3000)));
          active = new NeteaseTransport({
            address: `${addr.host}:${addr.port}`,
            serverCode,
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
      if (!summary.stopped) stage('import', 'done');
      summary.ms = Date.now() - started;
      const ok = importComplete(summary) && !warnings.length;
      emit({ type: 'result', ok, summary: { ...summary, signMode: plan.signMode, warnings: warnings.length } });
      if (summary.reason) emit({ type: 'log', level: 'warn', message: summary.reason });
      const longBlocks = summary.longCommandBlocks ?? [];
      if (longBlocks.length) {
        emit({ type: 'log', level: 'warn', message: `${longBlocks.length} 个命令方块的指令很长（${longBlocks.map((b) => `${b.pos.join(',')}:${b.chars}字`).slice(0, 8).join('、')}），已发送，需在游戏里确认是否生效` });
      }
      const lostBlocks = summary.rejectedCommands.filter((r) => r.command.startsWith('command-block'));
      if (lostBlocks.length) {
        emit({ type: 'log', level: 'warn', message: `${lostBlocks.length} 个命令方块的内容没有写：${lostBlocks.map((r) => `${r.command.replace('command-block @', '')}（${r.message ?? ''}）`).slice(0, 6).join('；')}` });
      }
      if (summary.rejected > 0) {
        emit({ type: 'log', level: 'warn', message: `${summary.rejected} 条命令被拒（多为"无变化"）` });
      }
      await holdTerminal();
      return ok;
    } finally {
      await active.close().catch(() => undefined);
    }
  } catch (err) {
    if (err instanceof RiskControlError) recordRiskHit(err.message);
    emit(errorKind(err));
    return false;
  }
}

/**
 * CLI 入口：`node importer/cli.js gui`。第一行（或到 EOF 为止）是 JSON 配置，之后的每一行是终端命令。
 * 普通导入里主进程发完配置就关 stdin；终端模式不关，直到用户断开。
 */
export async function guiMain(stream: NodeJS.ReadableStream = process.stdin): Promise<number> {
  const emit = (e: GuiEvent) => process.stdout.write(`${JSON.stringify(e)}\n`);
  let buffer = '';
  let handler: ((line: string) => void) | null = null;
  let onClosed: () => void = () => undefined;
  const closed = new Promise<void>((r) => (onClosed = r));
  const pending: string[] = [];
  const line = (text: string) => {
    const t = text.trim();
    if (!t) return;
    if (handler) handler(t);
    else pending.push(t);
  };
  const input: CommandInput = {
    onLine(cb) {
      handler = cb;
      for (const t of pending.splice(0)) cb(t);
    },
    closed,
  };
  let configText = '';
  let gotConfig = false;
  let resolveConfig: () => void = () => undefined;
  const configReady = new Promise<void>((r) => (resolveConfig = r));
  stream.setEncoding?.('utf8');
  stream.on('data', (chunk) => {
    buffer += String(chunk);
    if (!gotConfig) {
      const at = buffer.indexOf('\n');
      if (at < 0) return;
      configText = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      gotConfig = true;
      resolveConfig();
    }
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      line(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
    }
  });
  stream.on('end', () => {
    if (!gotConfig) {
      configText = buffer;
      gotConfig = true;
      resolveConfig();
    } else line(buffer);
    buffer = '';
    onClosed();
  });
  await configReady;
  let config: GuiConfig;
  try {
    config = validateConfig(JSON.parse(configText.trim() || '{}'));
  } catch (err) {
    emit({ type: 'error', kind: 'internal', message: err instanceof Error ? err.message : String(err) });
    return 2;
  }
  const ok = await runGui(config, emit, input);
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
