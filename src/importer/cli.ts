#!/usr/bin/env node
/**
 * Importer network tool. Everything the login layer can do, reachable without the UI:
 *
 *   node src/importer/cli.ts ping   --address 127.0.0.1:19132
 *   node src/importer/cli.ts login  --address HOST:PORT --protocol 800 --auth offline --trace out.hexlog
 *   node src/importer/cli.ts send   --address HOST:PORT --protocol 800 --auth offline --command "say hi"
 *   node src/importer/cli.ts explain-auth
 *
 * The trace is the point of `login`: a failed first run against a real server becomes the
 * capture that pins down the NetEase-specific fields (`docs/导入器-登录层.md`).
 */
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import './runtime.ts';
import { parseArgs } from 'node:util';
import { toHex } from './net/bytes.ts';
import { loadStructureFile } from './load.ts';
import { analyse, redactIdentity } from './pcap.ts';
import { extractLogin } from './netease/extract.ts';
import { acquireChain, enterServer, realDisplayName, searchServer } from './naccount/api.ts';
import { buildClientDataJwt, signJwt, b64url, b64spki } from './net/crypto.ts';
import type { Identity } from './auth/types.ts';
import { RiskControlError, loginPassword, uniSauth } from './naccount/mpay.ts';
import { ensureDevice } from './naccount/device.ts';
import { cliFile, readCliJson, recordRiskHit, riskCooldownMs, riskMarkerPath, riskRemainingMs, writeCliJson } from './state.ts';
import { peAuth, type PeTemplate } from './naccount/pe.ts';
import { LOGIN_TEMPLATE as loginTemplate } from './naccount/login-template.ts';
import { generateIdentityKey } from './net/crypto.ts';
import { inlineIdentity, loadKey } from './identity.ts';
import { signModeOf, type SignMode, type SignResult, type SignTask } from './nbt/sign.ts';
import { planImport } from './plan.ts';
import { buildCommandBlockUpdate } from './netease/block-entity.ts';
import { importComplete, runPlan } from './runner.ts';
import { MockTransport } from './transport/mock.ts';
import { ping } from './net/ping.ts';
import { BedrockTransport, type CommandEncoding } from './transport/bedrock.ts';
import { OfflineAuth } from './auth/offline.ts';
import { LocalChainAuth } from './auth/netease.ts';
import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { NeteaseTransport } from './transport/netease.ts';
import { NeteaseAuth } from './auth/netease.ts';
import { AuthError, type AuthProvider } from './auth/types.ts';
import type { LoginLayout } from './net/login.ts';

/** 风控熔断：命中后写标记文件（位置见 state.ts，和应用共用），冷却期内直接拒绝再登录，避免继续刷风控记录。 */
const RISK_MARKER = riskMarkerPath();

/** The command line keeps the device it registered in a plain file next to its other state (it is a developer tool). */
const cliDevice = async () => {
  const r = await ensureDevice(readCliJson('cli-device.json'));
  if (r.created) writeCliJson('cli-device.json', r.device);
  return r.device;
};

function reportSign(pos: SignTask['pos'], result: SignResult) {
  process.stdout.write(`告示牌 ${pos.join(',')} · ${result.sent ? '已发送文字' : '未发送文字'} · ${result.detail}\n`);
}

const USAGE = `usage:
  ping   --address HOST:PORT [--timeout MS]
  login  --address HOST:PORT [--transport bedrock|netease] [--protocol N] [--auth offline|netease]
         [--session FILE] [--uid UID] [--server-id SID] [--name NAME] [--trace FILE]
  send   --address HOST:PORT --protocol N [--auth ...] --command "/say hi" [--command ...]
         [--encoding command-request|text] [--rate N]
  capture --pcap dump.pcap [--jsonl events.jsonl] [--raw] [--hex N]
  session-info --file session.json      (checks a session file without connecting; prints no tokens)
  import --file scene.bdx|scene.mcstructure|scene.mcsim --at X Y Z   (quote the three numbers: --at "0 64 0")
         [--batch N] [--no-fills] [--clear box] [--pack-entities] [--batch-delay MS]
         [--sign-mode skip|write|verify (default write)] [--dry-run]
         [--journal FILE] [--address HOST:PORT --protocol N --auth ...]
  chain  --uid U --token T --server-id S [--display NAME] [--key client_key.pem] [--out chain.json]
         (binds a link session, asks NetEase for a login chain and the rental address)
  auth   --account EMAIL --password-file FILE --server-id S [--server-code C]
         (mpay login -> uni_sauth -> pe-authentication -> chain -> address, all in one go)
         [--connect --import-file FILE --import-at "0 64 0" --sign-mode skip|write|verify (default write)]
         (write imports the structure and checks both sides, verify only visits existing signs)
  explain-auth
`;

const main = async (): Promise<number> => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      address: { type: 'string' },
      protocol: { type: 'string' },
      file: { type: 'string' },
      at: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      mock: { type: 'boolean', default: false },
      batch: { type: 'string' },
      'no-fills': { type: 'boolean', default: false },
      clear: { type: 'string' },
      'pack-entities': { type: 'boolean', default: false },
      'batch-delay': { type: 'string' },
      journal: { type: 'string' },
      pcap: { type: 'string' },
      jsonl: { type: 'string' },
      raw: { type: 'boolean', default: false },
      hex: { type: 'string' },
      'extract-login': { type: 'string' },
      'allow-expired-session': { type: 'boolean', default: false },
      key: { type: 'string' },
      token: { type: 'string' },
      display: { type: 'string' },
      out: { type: 'string' },
      'gen-key': { type: 'string' },
      account: { type: 'string' },
      phone: { type: 'string' },
      'sms-code': { type: 'string' },
      'sms-send': { type: 'boolean', default: false },
      'password-file': { type: 'string' },
      'server-code': { type: 'string' },
      reuse: { type: 'boolean', default: false },
      'stack-probe': { type: 'boolean', default: false },
      connect: { type: 'boolean', default: false },
      'skin-template': { type: 'string' },
      'connect-address': { type: 'string' },
      'dump-login': { type: 'string' },
      'import-file': { type: 'string' },
      'sign-mode': { type: 'string' },
      'read-sign': { type: 'string' },
      'import-at': { type: 'string' },
      cmdblock: { type: 'string' },
      click: { type: 'string' },
      face: { type: 'string' },
      rid: { type: 'string' },
      'server-number': { type: 'string' },
      'server-password': { type: 'string' },
      params: { type: 'boolean', default: false },
      'lobby-room': { type: 'string' },
      'room-password': { type: 'string' },
      'wait-op': { type: 'string' },
      hold: { type: 'string' },
      sign: { type: 'string' },
      'sign-text': { type: 'string' },
      'sign-back': { type: 'string' },
      cmdtext: { type: 'string' },
      'cmdblock-after': { type: 'string' },
      'cmdblock-mode': { type: 'string' },
      'cmdblock-redstone': { type: 'string', default: 'true' },
      'cmdblock-firsttick': { type: 'string', default: 'false' },
      // 默认**固定**设备指纹：每次换 DeviceId/SelfSignedId 等于每次登录都是一个新设备，
      // 这是风控最敏感的信号之一（需临时复现随机设备时用 NC_KEEP_DEVICE_ID=0）。
      'keep-device-id': { type: 'boolean', default: true },
      'for-executor': { type: 'boolean', default: false },
      'no-net-settings': { type: 'boolean', default: false },
      'compress-from-start': { type: 'boolean', default: false },
      auth: { type: 'string', default: 'none' },
      transport: { type: 'string', default: 'bedrock' },
      uid: { type: 'string' },
      xuid: { type: 'string' },
      'server-id': { type: 'string' },
      session: { type: 'string' },
      layout: { type: 'string', default: 'modern' },
      trace: { type: 'string' },
      name: { type: 'string' },
      command: { type: 'string', multiple: true },
      encoding: { type: 'string', default: 'command-request' },
      rate: { type: 'string' },
      timeout: { type: 'string' },
    },
  });
  const cooling = riskRemainingMs();
  if (cooling > 0) {
    process.stderr.write(
      `\n[熔断] 账号触发过风控，冷却中（还剩约 ${Math.ceil(cooling / 60000)} 分钟）。\n` +
        `       人工完成安全验证后删除这个文件： ${RISK_MARKER}\n`,
    );
    return 3;
  }
  const command = positionals[0];
  // Normal structure imports default to writing sign text. Plain command exports and
  // standalone probes cannot carry sign tasks, so they keep the old skip default unless
  // --sign-mode is passed explicitly.
  const importCommand = command === 'import' || (command === 'auth' && Boolean(values['import-file']) && Boolean(values.connect));
  const standingOnly = Boolean(values.click || values.sign || values.cmdblock || values['for-executor']);
  const defaultSignMode: SignMode = importCommand && !standingOnly ? 'write' : 'skip';
  const signMode = signModeOf(values['sign-mode'] ?? defaultSignMode);
  if (signMode !== 'skip' && command !== 'import' && !(command === 'auth' && values['import-file'])) {
    throw new Error('--sign-mode requires import or auth --import-file');
  }
  if (command === 'auth' && signMode !== 'skip' && (!values.connect || values['dry-run'] || values.mock)) {
    throw new Error('Live sign tasks require --connect. Use import --file ... --dry-run for an offline preview.');
  }
  if (signMode !== 'skip' && (values.click || values.sign || values.cmdblock || values['for-executor'])) {
    throw new Error('Cannot mix sign tasks with standalone actions or plain command export');
  }
  if (signMode === 'verify' && (values.command?.length || values.clear || values['pack-entities'])) {
    throw new Error('Sign verification cannot run extra commands or modify the world');
  }
  if (!command || command === 'help') {
    process.stdout.write(USAGE);
    return command ? 0 : 2;
  }

  switch (command) {
    case 'ping': {
      requireAddress(values.address);
      const result = await ping(values.address!, Number(values.timeout ?? 2000));
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    case 'login':
    case 'send': {
      requireAddress(values.address);
      const protocol = Number(values.protocol);
      if (!Number.isFinite(protocol)) throw new Error('--protocol is required (the ping output has it)');
      const netease = values.transport === 'netease';
      const auth = netease
        ? makeNeteaseAuth(values.uid, values.name, values['server-id'], values.session, values.xuid, values.address, values['allow-expired-session'], values.key ? loadKey(values.key) : undefined, values['skin-template'] ? loadClientDataTemplate(values['skin-template'], values['keep-device-id']) : undefined)
        : makeAuth(values.auth!, values.session, values.name, values['skin-template']);
      const trace = values.trace ? openTrace(values.trace) : undefined;
      const transport = netease
        ? new NeteaseTransport({
            address: values.address!,
            auth,
            commandRatePerSecond: values.rate ? Number(values.rate) : 2400,
            key: values.key ? loadKey(values.key) : undefined,
            serverCode: values['server-code'],
            serverIdForLink: values['server-id'],
            linkToken: (auth as { token?: string }).token,
            skipNetworkSettings: values['no-net-settings'],
            compressFromStart: values['compress-from-start'],
            trace,
            onPyRpc: (value) => {
              if (values.trace) process.stderr.write(`pyrpc ${JSON.stringify(value).slice(0, 160)}\n`);
            },
          })
        : new BedrockTransport({
            address: values.address!,
            protocolVersion: protocol,
            auth,
            layout: values.layout as LoginLayout,
            commandEncoding: values.encoding as CommandEncoding,
            ratePerSecond: values.rate ? Number(values.rate) : 0,
            trace,
          });
      try {
        const { identity, encrypted } = await (transport as NeteaseTransport).connect();
        process.stdout.write(
          `connected as ${identity.displayName} (${identity.uuid}), encryption ${encrypted ? 'on' : 'off'}\n`,
        );
        if (command === 'send') {
        const commands = values.command ?? [];
        if (process.env.NC_SHOW_PERM) {
          const perm = (transport as { permissions?: () => { build: boolean; teleport: boolean; raw: Record<string, unknown> } | null }).permissions?.() ?? null;
          process.stderr.write(`[perm] ${perm ? JSON.stringify({ build: perm.build, teleport: perm.teleport, raw: perm.raw }) : '没有收到权限表'}\n`);
        }
        if (values['wait-op']) {
          const limitMs = Number(values['wait-op']) * 1000;
          const startedAt = Date.now();
          let granted = false;
          while (Date.now() - startedAt < limitMs) {
            const [probe] = await transport.sendBatch(['say [mcsim] op-probe'], { lingerMs: 0 });
            process.stderr.write(`[op] 探测 ${probe?.outcome}（已等 ${Math.round((Date.now() - startedAt) / 1000)}s）\n`);
            if (probe?.outcome === 'ok') {
              granted = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 5000));
          }
          process.stderr.write(granted ? '[op] 已获得管理员权限\n' : '[op] 等待超时，仍未获得权限\n');
        }
          if (!commands.length && !values.sign && !values.click && !values['read-sign'] && !values['stack-probe']) throw new Error('send needs at least one --command');
          if (commands.length) {
            const results = await transport.sendBatch(commands, { lingerMs: Number(process.env.NC_LINGER_MS ?? 1200) });
            for (const r of results) process.stdout.write(`${r.outcome}\t${r.command}${r.message ? `\t${r.message}` : ''}\n`);
          }
          const bad = [];
          // 对照组用：标准 Bedrock 服上的点击与写牌（BDS 没有服务端策略，能写就说明序列没问题）。
          const ops = transport as unknown as {
            clickBlock?: (pos: [number, number, number], face?: number, botPos?: [number, number, number], rid?: number) => Promise<{ ok: boolean; detail: string }>;
            writeSign?: (pos: [number, number, number], front: string, back?: string, face?: number) => Promise<{ ok: boolean; detail: string }>;
            syncSign?: (task: { pos: [number, number, number]; front: string; back: string }, mode: 'write' | 'verify') => Promise<{ status: string; detail: string }>;
            readSign?: (pos: [number, number, number], timeoutMs?: number) => Promise<{ front: string; back: string } | null>;
          };
          const parsePos = (v: unknown) => (String(v).split(/[ ,]+/).filter(Boolean).map(Number) as [number, number, number]);
          if (values.click) {
            const pos = parsePos(values.click);
            const res = await ops.clickBlock!(pos, values.face === undefined ? 0 : Number(values.face), undefined, values.rid === undefined ? undefined : Number(values.rid));
            process.stdout.write(`click ${res.ok ? 'ok' : 'fail'} ${res.detail}\n`);
            await new Promise((r) => setTimeout(r, Number(process.env.NC_CLICK_LINGER_MS ?? 2500)));
            if (!res.ok) bad.push('click');
          }
          if (values['stack-probe']) {
            const probe = (transport as unknown as { probeStackRequest?: () => Promise<{ ok: boolean; detail: string }> }).probeStackRequest;
            if (probe) {
              const r = await probe.call(transport);
              process.stdout.write(`stack-probe: ${r.detail}\n`);
            } else {
              process.stdout.write('stack-probe: 当前传输层没有这个方法\n');
            }
          }
          if (values['read-sign']) {
            const pos = parsePos(values['read-sign']);
            const got = await ops.readSign!(pos, Number(process.env.NC_READ_SIGN_MS ?? 8000));
            if (!got) throw new Error(`没有等到 ${pos.join(',')} 的方块实体数据`);
            process.stdout.write(`read-sign ${pos.join(',')} front=${JSON.stringify(got.front)} back=${JSON.stringify(got.back)}\n`);
          }
          if (values.sign) {
            const pos = parsePos(values.sign);
            const res = await ops.writeSign!(pos, String(values['sign-text'] ?? ''), String(values['sign-back'] ?? ''), values.face === undefined ? undefined : Number(values.face));
            process.stdout.write(`sign: ${res.detail}\n`);
            if (process.env.NC_SIGN_VERIFY !== '0' && ops.syncSign) {
              const v = await ops.syncSign({ pos, front: String(values['sign-text'] ?? ''), back: String(values['sign-back'] ?? '') }, 'verify');
              process.stdout.write(`sign verify: ${v.status} ${v.detail}\n`);
            }
            if (!res.ok) bad.push('sign');
          }
          return bad.length ? 1 : 0;
        }
        return 0;
      } catch (err) {
        const reason = (err as { reason?: number }).reason;
        if (reason === 246) {
          process.stderr.write('提示：reason 246 是网易自定义码，含义是「账号在别处登录 / 会话冲突」。\n');
          process.stderr.write('      先把服务器上的 nc 停掉（或 screen -S nc -X quit），并确认手机端没登着同一个号，再重试。\n');
        }
        throw err;
      } finally {
        await transport.close();
      }
    }
    case 'session-info': {
      if (!values.file) throw new Error('session-info needs --file');
      const file = JSON.parse(readFileSync(values.file, 'utf8')) as { chain?: string[]; clientData?: string; displayName?: string };
      if (!Array.isArray(file.chain) || !file.clientData) throw new Error('not a session file: chain[] and clientData are required');
      const info = redactIdentity(JSON.stringify({ chain: file.chain }), file.clientData);
      // The values the command line needs after switching accounts.
      const claims = (file.chain ?? [])
        .map((token) => {
          const parts = token.split('.');
          if (parts.length !== 3) return null;
          try {
            return JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as {
              extraData?: { uid?: number; XUID?: string; displayName?: string; netease_sid?: string };
            };
          } catch {
            return null;
          }
        })
        .find((payload) => payload?.extraData?.uid !== undefined)?.extraData;
      const expires = info.expiresAt ? Date.parse(info.expiresAt) : null;
      process.stdout.write(
        `${JSON.stringify(
          {
            displayName: file.displayName ?? null,
            chainLength: info.chainLength,
            expiresAt: info.expiresAt,
            expired: expires === null ? null : expires < Date.now(),
            minutesLeft: expires === null ? null : Math.round((expires - Date.now()) / 60000),
            identity: claims
              ? { uid: claims.uid, xuid: claims.XUID, displayName: claims.displayName, netease_sid: claims.netease_sid }
              : null,
            keys: info.keys,
            skinKeys: info.skinKeys,
          },
          null,
          2,
        )}\n`,
      );
      return expires !== null && expires < Date.now() ? 1 : 0;
    }
    case 'capture': {
      if (!values.pcap) throw new Error('capture needs --pcap file');
      const stat = statSync(values.pcap);
      if (stat.size > 800 * 1024 * 1024) throw new Error(`${values.pcap} is ${Math.round(stat.size / 1048576)} MB; trim it first (see --hex, or: tcpdump -r in.pcap -w out.pcap -c 200)`);
      const bytes = new Uint8Array(readFileSync(values.pcap));
      const hexLimit = values.hex ? Number(values.hex) : 0;
      // Only the head of the capture is needed for a handshake diff; a full import pcap is hundreds of MB.
      const headFrames = hexLimit ? hexLimit * 4 + 40 : undefined;
      const { summary, events } = analyse(bytes, { hexLimit, headFrames });
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      if (values['extract-login']) {
        const { readPcap } = await import('./pcap.ts');
        const { frames } = readPcap(bytes);
        const session = await extractLogin(frames);
        if (!session) throw new Error('no Login packet found in this capture (was the whole login recorded?)');
        writeFileSync(values['extract-login'], JSON.stringify(session, null, 2));
        process.stderr.write(`wrote ${values['extract-login']}: chain ${session.chain.length} tokens, displayName ${session.displayName}\n`);
      }
      if (!summary.flows.length) {
        process.stderr.write(
          'no Bedrock flow found: was the capture started before the client connected?\n' +
            'record with a wide filter (udp and not port 53) and start it before the import.\n',
        );
      }
      if (values.jsonl) writeFileSync(values.jsonl, `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
      if (values.raw) for (const e of events) process.stdout.write(`${e.t}\t${e.dir}\t${e.kind}\t${e.bytes}\n`);
      for (const e of events) if (e.hex) process.stdout.write(`hex\t${e.dir}\t${e.kind}\t${e.hex}\n`);
      return 0;
    }
    case 'import': {
      if (!values.file) throw new Error('import needs --file');
      const at = parseAt(values.at, positionals.slice(1));
      const loaded = loadStructureFile(values.file);
      const plan = planImport(loaded.cells, values['pack-entities'] ? loaded.entities : [], {
        nbtItems: true,
        at,
        signMode,
        batchSize: values.batch ? Number(values.batch) : undefined,
        fills: !values['no-fills'],
        clear: (values.clear as 'off' | 'box' | undefined) ?? 'off',
        quietFeedback: true,
        entities: values['pack-entities'],
      });
      const omittedEntities = signMode === 'verify' ? 0 : loaded.entities.length - plan.stats.entities;
      const summaryOut = values['for-executor'] ? process.stderr : process.stdout;
      summaryOut.write(
        [
          `${loaded.name}: ${loaded.format}, ${loaded.cells.length} cells, ${loaded.entities.length} entities`,
          `commands: ${plan.stats.commands} (${plan.stats.fills} fill, ${plan.stats.setblocks} setblock, ${plan.stats.entities} summon, ${plan.phases.find(p => p.kind === 'items')?.batches.flat().length ?? 0} replaceitem)`,
          `batches: ${plan.phases.reduce((n, p) => n + p.batches.length, 0)}`,
          loaded.warnings.length ? `warnings: ${loaded.warnings.length}` : '',
          omittedEntities ? `entities skipped: ${omittedEntities}` : '',
          plan.signs.length ? `signs: ${plan.signs.length} (${signMode})` : '',
          plan.commandBlocks.length ? `command block contents: ${plan.commandBlocks.length} (separate packets, not in command text)` : '',
          plan.degraded.length ? `blocks whose NBT cannot be written: ${plan.degraded.length}` : '',
        ]
          .filter(Boolean)
          .join('\n') + '\n',
      );
      if (values['for-executor']) {
        // Plain command lines for an external executor (their Python client, nc's REPL, ...).
        for (const phase of plan.phases) {
          for (const batch of phase.batches) {
            for (const cmd of batch) process.stdout.write(`${cmd}\n`);
          }
        }
        return 0;
      }
      if (values['dry-run']) {
        for (const sign of plan.signs) process.stdout.write(`sign-${signMode}\t${sign.pos.join(' ')}\n`);
        for (const phase of plan.phases) {
          for (const batch of phase.batches) for (const cmd of batch) process.stdout.write(`${phase.kind}\t${cmd}\n`);
        }
        return 0;
      }
      if (plan.signs.length && values.address && !values.mock) throw new Error('Live sign tasks require the NetEase importer (auth --import-file)');
      const useMock = values.mock || !values.address;
      if (!useMock) requireAddress(values.address);
      const protocol = Number(values.protocol);
      const transport = useMock
        ? new MockTransport({ fallback: 'ok' })
        : new BedrockTransport({
            address: values.address!,
            protocolVersion: protocol,
            auth: makeAuth(values.auth!, values.session, values.name),
            layout: values.layout as LoginLayout,
            commandEncoding: values.encoding as CommandEncoding,
            ratePerSecond: values.rate ? Number(values.rate) : 0,
            trace: values.trace ? openTrace(values.trace) : undefined,
          });
      const journalLines: string[] = [];
      try {
        if (!useMock) {
          const { identity, encrypted } = await (transport as BedrockTransport).connect();
          process.stdout.write(`connected as ${identity.displayName}, encryption ${encrypted ? 'on' : 'off'}\n`);
        }
        const summary = await runPlan(transport, plan, {
          onSign: reportSign,
          batchDelayMs: values['batch-delay'] ? Number(values['batch-delay']) : 0,
          journal: (e) => journalLines.push(JSON.stringify(e)),
          onProgress: (done, total) => {
            if (total > 20 && done % 10 === 0) process.stdout.write(`  ${done}/${total}\n`);
          },
        });
        if (values.journal) writeFileSync(values.journal, `${journalLines.join('\n')}\n`);
        process.stdout.write(
          `done: ${summary.batches} batches, ${summary.commands} commands, ${summary.ok} ok, ${summary.rejected} rejected, ${summary.timeouts} timeouts in ${summary.ms} ms${
            summary.stopped ? ` (stopped: ${summary.reason})` : ''
          }\n`,
        );
        for (const r of plan.degraded.slice(0, 20)) process.stdout.write(`  incomplete: ${r.pos.join(' ')} ${r.block} ${r.reason}\n`);
        process.stdout.write(`item slot receipts ${summary.itemSlotsOk}/${summary.itemSlots}, command blocks sent (unverified) ${summary.commandBlocksSent}/${summary.commandBlocks}\n`);
        return importComplete(summary) && !omittedEntities && !loaded.warnings.length ? 0 : 1;
      } finally {
        await transport.close();
      }
    }
    case 'probe-lobby': {
      const { probeLobbyMain } = await import('./probe-lobby.ts');
      return probeLobbyMain(values.params === true);
    }
    case 'sms': {
      const { smsMain } = await import('./gui.ts');
      return smsMain();
    }
    case 'gui': {
      // 主进程用：配置从 stdin 读（密码不进进程表），进度按 JSON 行写 stdout。
      const { guiMain } = await import('./gui.ts');
      return guiMain();
    }
    case 'auth': {
      if (!values.account) throw new Error('auth needs --account (email)');
      const pf = values['password-file'] ?? process.env.NC_PASSWORD_FILE;
      if (!pf) throw new Error('auth needs --password-file (or NC_PASSWORD_FILE)');
      verifyPasswordFile(pf);
      const password = readFileSync(pf, 'utf8').replace(/\r?\n$/, '');
      // --server-number（8 位服号）会在拿到 token 之后自动解析成 server-id
      if (!values['server-id'] && !values['server-number'] && !values['lobby-room']) throw new Error('auth needs --server-id / --server-number / --lobby-room');
      const keyPath = values.key ?? defaultKeyPath();
      let key = values.key ? loadKey(values.key) : null;
      if (!key && existsSync(keyPath)) {
        key = loadKey(keyPath);
        process.stdout.write(`reusing the client key at ${keyPath}\n`);
      }
      if (!key) {
        key = generateIdentityKey();
        writeFileSync(keyPath, key.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, { mode: 0o600 });
        process.stdout.write(`generated a new key at ${keyPath}\n`);
      }

      const cachePath = cliFile('account.json');
      let auth: { uid: string; token: string; displayName?: string } | null = null;
      /** 本次登录/续期拿到的 mpay 会话，用于写回缓存。 */
      let mpaySession: { sdkuid: string; mpayToken: string } | null = null;
      if (values.reuse) {
        if (!existsSync(cachePath)) {
          throw new Error(`没有 ${cachePath}：先不带 --reuse 跑一次（它会走 mpay + pe-auth 并把 uid/token 存下来）`);
        }
        const rawCache = JSON.parse(readFileSync(cachePath, 'utf8')) as {
          uid?: string;
          token?: string;
          displayName?: string;
          display_name?: string;
          sdkuid?: string;
          mpayToken?: string;
        };
        if (!rawCache.uid || !rawCache.token) throw new Error(`${cachePath} 里缺 uid 或 token`);
        auth = { uid: rawCache.uid, token: rawCache.token, displayName: rawCache.displayName ?? rawCache.display_name };
        // 复用成功时也要把已有的 mpay 会话写回去，否则会被这次重写覆盖掉（续期就没种子了）。
        if (rawCache.sdkuid && rawCache.mpayToken) mpaySession = { sdkuid: rawCache.sdkuid, mpayToken: rawCache.mpayToken };
        process.stderr.write(`复用 ${cachePath} 里的 uid=${auth.uid}\n`);
        // A cached user-token goes stale silently; the display-name call is the cheapest probe.
        const probe = await realDisplayName(auth.uid, auth.token);
        if (!probe && rawCache.sdkuid && rawCache.mpayToken) {
          // game-token 过期但 mpay 会话还在 → 直接续期，不需要短信
          process.stderr.write('  user-token 过期，用 mpay 会话续期…\n');
          const { refreshGameToken } = await import('./naccount/login.ts');
          try {
            const fresh = await refreshGameToken(rawCache.sdkuid, rawCache.mpayToken, await cliDevice());
            auth = { uid: fresh.uid, token: fresh.token, displayName: fresh.displayName };
            process.stderr.write('  续期成功\n');
          } catch (err) {
            process.stderr.write(`  续期失败（mpay 会话也过期了）：${(err as Error).message}\n`);
            auth = null;
          }
        } else if (!probe) {
          process.stderr.write('  缓存的 user-token 已失效，重新登录一次\n');
          auth = null;
        } else {
          auth.displayName = probe;
        }
      }
      if (!auth) {
        if (values.phone) {
          const { requestSms, loginWithSms } = await import('./naccount/login.ts');
          if (values['sms-send'] || !values['sms-code']) {
            const r = await requestSms(values.phone, await cliDevice());
            if (r.needUpstream) {
              process.stdout.write(`需要上行短信：把内容 "${r.upstreamContent}" 发到 ${r.upstreamNumber}，然后再跑一次（带 --sms-code 留空）\n`);
              return 1;
            }
            process.stdout.write(`${r.message}\n`);
            return r.ok ? 0 : 1;
          }
          const result = await loginWithSms(values.phone, values['sms-code'], await cliDevice());
          auth = { uid: result.uid, token: result.token, displayName: result.displayName };
          mpaySession = result.sdkuid && result.mpayToken ? { sdkuid: result.sdkuid, mpayToken: result.mpayToken } : null;
        } else {
        process.stderr.write('1/5 mpay 登录…\n');
        const acc = await loginPassword(values.account, password, await cliDevice());
        process.stderr.write(`    sdkuid ${acc.sdkuid}\n`);
        process.stderr.write('2/5 uni_sauth…\n');
        const access = await uniSauth(acc);
        process.stderr.write('3/5 pe-authentication…\n');
        const pe = await peAuth({
          template: loginTemplate as unknown as PeTemplate,
          sdkuid: acc.sdkuid,
          mpayToken: acc.mpayToken,
          accessToken: access,
          deviceId: acc.device.deviceId,
          udid: acc.device.udid,
        });
        auth = { uid: pe.uid, token: pe.token };
        mpaySession = { sdkuid: acc.sdkuid, mpayToken: acc.mpayToken };
        }
      }
      process.stdout.write(`uid ${auth.uid} token ${auth.token.slice(0, 6)}…\n`);
      const displayName = auth.displayName || (await realDisplayName(auth.uid, auth.token)) || values.display || previousDisplayName();
      if (!displayName) throw new Error('拿不到昵称：pe-user-detail 没返回，加 --display <昵称> 再跑一次');
      auth.displayName = displayName;
      const cacheOut = mpaySession ? { ...auth, ...mpaySession } : auth;
      writeFileSync(cachePath, JSON.stringify(cacheOut), { mode: 0o600 });

      if (values['server-number'] && !values['server-id']) {
        process.stderr.write(`按服号检索 server_id：${values['server-number']}…\n`);
        const found = await searchServer(values['server-number'], auth.uid, auth.token);
        values['server-id'] = found.entityId;
        values['server-code'] = values['server-code'] ?? values['server-number'];
        process.stderr.write(`  → ${found.entityId}\n`);
      }
      const lobbyRoom = values['lobby-room'] as string | undefined;
      // 联机大厅：链里的 netease_sid 用 19 位 roomId + `:LobbyGame`，地址也走大厅接口。
      const serverId: string = lobbyRoom ?? values['server-id'] ?? '';
      if (!serverId) throw new Error('拿不到服务器 id（--server-id / --server-number / --lobby-room）');
      process.stderr.write('4/5 换链（link + authentication-v2）…\n');
      const chainJson = await acquireChain({
        uid: auth.uid,
        token: auth.token,
        clientPublicKeyB64: Buffer.from(key.publicDer).toString('base64'),
        displayName,
        serverId,
        serverCode: values['server-code'],
        ...(lobbyRoom ? { gameType: 'LobbyGame' as const } : {}),
        onProgress: (m) => process.stderr.write(`${m}\n`),
      });
      const parsed = JSON.parse(chainJson) as { chain?: string[] };
      if (!parsed.chain) throw new Error(`unexpected chain response: ${chainJson.slice(0, 200)}`);
      verifyChainKey(parsed.chain, key);
      const out = values.out ?? 'chain.json';
      writeFileSync(out, JSON.stringify({ chain: parsed.chain, displayName }, null, 2));
      process.stdout.write(`wrote ${out}: chain ${parsed.chain.length} tokens, displayName ${displayName}\n`);

      let addr: Awaited<ReturnType<typeof enterServer>>;
      if (lobbyRoom) {
        process.stderr.write(`5/5 联机大厅：进房 ${lobbyRoom}…\n`);
        const { enterLobbyRoom, enterLobbyGame } = await import('./naccount/api.ts');
        await enterLobbyRoom(lobbyRoom, auth.uid, auth.token, values['room-password'] ?? '');
        process.stderr.write('    占位成功，拿游戏服地址…\n');
        addr = await enterLobbyGame(lobbyRoom, auth.uid, auth.token);
        process.stderr.write(`    entity=${JSON.stringify(addr.raw).slice(0, 300)}\n`);
      } else {
        process.stderr.write('5/5 查服地址…\n');
        addr = await enterServer(serverId, auth.uid, auth.token, values['server-password'] ?? '');
      }
      process.stdout.write(`address ${addr.host}:${addr.port}\n`);
      if (!values.connect) {
        process.stdout.write(`uid=${auth.uid} token=${auth.token} display=${displayName}\n`);
        return 0;
      }
      const skinTemplate = values['skin-template']
        ? loadClientDataTemplate(values['skin-template'], values['keep-device-id'])
        : undefined;
      // A relay lets the traffic leave from another host (same IP as the bot client).
      const connectAddress = (values['connect-address'] as string | undefined) ?? `${addr.host}:${addr.port}`;
      if (connectAddress !== `${addr.host}:${addr.port}`) process.stderr.write(`connecting through ${connectAddress}\n`);
      const identity = inlineIdentity(key, parsed.chain, displayName, `${addr.host}:${addr.port}`, skinTemplate);
      const transport = new NeteaseTransport({
        address: connectAddress,
        serverCode: values['server-code'],
        serverIdForLink: values['server-id'],
        linkToken: (auth as { token?: string }).token,
        protocolVersion: values.protocol ? Number(values.protocol) : undefined,
        auth: { kind: 'inline', login: async () => identity },
        key,
        commandRatePerSecond: 2400,
        trace: values.trace ? openTrace(values.trace) : undefined,
        onLoginPacket: values['dump-login'] ? (p) => writeFileSync(values['dump-login'] as string, Buffer.from(p)) : undefined,
        // 服务端 PyRpc（权限表、挑战、命令回执）打出来，否则"命令有没有执行"看不见。
        onPyRpc: (v) => {
          if (process.env.NC_DEBUG || process.env.NC_SHOW_PYRPC) {
            process.stderr.write(`[pyrpc←] ${JSON.stringify(v).slice(0, 220)}\n`);
          }
        },
      });
      try {
        const connected = await transport.connect();
        process.stdout.write(`connected as ${identity.displayName}, encryption ${connected.encrypted ? 'on' : 'off'}, entity ${connected.entityUniqueId}\n`);
        // **一次性下发**（sendBatch 内部先按节奏发完、再统一收回执）。
        // 之前这里是逐条 `transport.send(cmd)`，而每条 send 都会各自 linger 一次
        // （NC_LINGER_MS 设 6 秒时，26 条就白等 2.6 分钟）——这就是"早就导完了、任务还在跑"的原因。
        if (values.hold) {
          const secs = Number(values.hold);
          if (secs > 0) {
            process.stderr.write(`[hold] 保持连接 ${secs}s，观察机器人是否落地\n`);
            await new Promise((r) => setTimeout(r, secs * 1000));
          }
        }
        const commands = values.command ?? [];
        if (values['stack-probe']) {
          if (process.env.NC_PRE_COMMAND) {
            const pre = process.env.NC_PRE_COMMAND.split(';').map((x) => x.trim()).filter(Boolean);
            const rs = await transport.sendBatch(pre, { lingerMs: 600 });
            for (const r of rs) process.stderr.write(`[pre-cmd] ${r.outcome}\t${r.command}\t${r.message ?? ''}\n`);
            await new Promise((res) => setTimeout(res, 800));
          }
          const probe = (transport as unknown as { probeStackRequest?: () => Promise<{ ok: boolean; detail: string }> }).probeStackRequest;
          if (probe) {
            const r = await probe.call(transport);
            process.stdout.write(`stack-probe: ${r.detail}\n`);
            await new Promise((res) => setTimeout(res, Number(process.env.NC_STACK_LINGER_MS ?? 1500)));
            return r.ok ? 0 : 1;
          }
          process.stdout.write('stack-probe: 当前传输层没有这个方法\n');
          return 1;
        }
        if (values.click) {
          // 交互实验：点一下方块，看服务端是否打开编辑器（告示牌/容器要编辑态才收 NBT）
          const pos = (values.click as string).split(/[ ,]+/).filter(Boolean).map(Number) as [number, number, number];
          const face = Number(values.face ?? 0);
          if (values['command']) await transport.sendBatch(values.command as string[], { lingerMs: 1200 });
          const rid = values.rid === undefined ? undefined : Number(values.rid);
          const res = await transport.clickBlock(pos, face, undefined, rid);
          process.stdout.write(`click ${res.ok ? 'ok' : 'fail'} ${res.detail}\n`);
          await new Promise((r) => setTimeout(r, Number(process.env.NC_CLICK_LINGER_MS ?? 2500)));
          return res.ok ? 0 : 1;
        }
        if (values.sign) {
          // 告示牌：先 setblock standing_sign（等 UpdateBlock）→ ClickBlock → BlockEntityData(56)
          const pos = (values.sign as string).split(/[ ,]+/).filter(Boolean).map(Number) as [number, number, number];
          // 默认**不**放牌子：目标位置上本来就该有一块（玩家放的）。之前无条件 setblock
          // 会把玩家的牌子替换成空白牌，让"写入失败"看起来像"牌子被清空"。
          if (process.env.NC_SIGN_PLACE_CMD === '1') {
            const placed = await transport.sendBatch([`setblock ${pos.join(' ')} minecraft:standing_sign`]);
            process.stdout.write(`sign setblock: ${placed.map((r) => r.outcome).join(',')}\n`);
          }
          const res = await transport.writeSign(pos, values['sign-text'] ?? '', values['sign-back'] ?? '', values.face === undefined ? undefined : Number(values.face));
          process.stdout.write(`sign: ${res.detail}\n`);
          // 写完之后在**同一个会话**里回读：新会话的 block runtime id 会变，跨会话验证没有意义。
          if (process.env.NC_SIGN_VERIFY !== '0' && typeof transport.syncSign === 'function') {
            const v = await transport.syncSign(
              { pos, front: values['sign-text'] ?? '', back: values['sign-back'] ?? '' },
              'verify',
            );
            process.stdout.write(`sign verify: ${v.status} ${v.detail}\n`);
            return v.status === 'match' ? 0 : 1;
          }
          return res.ok ? 0 : 1;
        }
        if (values['import-file']) {
          // 先跑 `--command` 里的前置命令（通常是 tp，让目标区块加载起来），再导入。
          if (commands.length) {
            const pre = await transport.sendBatch(commands, { lingerMs: Number(process.env.NC_LINGER_MS ?? 1200) });
            for (const r of pre) process.stdout.write(`pre\t${r.outcome}\t${r.command}\n`);
          }
          // 端到端：结构文件 → plan（含命令方块 78）→ runPlan
          const loaded = loadStructureFile(values['import-file'] as string);
          const planAt = parseAt(values['import-at'] as string | undefined);
          const plan = planImport(loaded.cells, loaded.entities ?? [], { at: planAt, fills: true, signMode, nbtItems: true });
          process.stdout.write(
            `plan: ${plan.stats.blocks} 格 / ${plan.stats.commands} 命令 / 命令方块 ${plan.commandBlocks.length} 个 / 降级 ${plan.degraded.length}\n`,
          );
          const [ax, ay, az] = planAt;
          let maxY = 0;
          for (const cell of loaded.cells) maxY = Math.max(maxY, cell.pos[1]);
          const summary = await runPlan(transport, plan, {
            commandRatePerSecond: 2400,
            onSign: reportSign,
            // 区块没加载时 fill/setblock 会被拒，所以先站到结构中心
            teleport: { name: displayName, to: [ax, ay + maxY + 2, az] },
          });
          process.stdout.write(
            `runPlan: ok=${summary.ok} rejected=${summary.rejected} timeout=${summary.timeouts} batches=${summary.batches} ${summary.ms}ms\n`,
          );
          if (plan.degraded.length) {
            for (const d of plan.degraded.slice(0, 5)) {
              process.stdout.write(`  降级 ${d.pos.join(',')} ${d.block}: ${d.reason}\n`);
            }
          }
          process.stdout.write(`容器槽位成功回执 ${summary.itemSlotsOk}/${summary.itemSlots}，命令方块已发送（未验证）${summary.commandBlocksSent}/${summary.commandBlocks}\n`);
          if (summary.signs) process.stdout.write(`告示牌已发送 ${summary.signsSent} 块，双面回读一致 ${summary.signsMatched}/${summary.signs}\n`);
          for (const message of loaded.warnings.slice(0, 10)) process.stdout.write(`文件警告 ${message}\n`);
          return importComplete(summary) && !loaded.warnings.length ? 0 : 1;
        }
        if (values.cmdblock) {
          // 命令方块的验证序列：发命令的同时，在第 N 条之后注入一个 CommandBlockUpdate(78)。
          // 没有 MCP 也能证明 78 是否生效（配合 testforblock 做判据）。
          const pos = (values.cmdblock as string).split(/[ ,]+/).filter(Boolean).map(Number) as [number, number, number];
          const after = Number(values['cmdblock-after'] ?? 0);
          const mode = (values['cmdblock-mode'] ?? 'impulse') as 'impulse' | 'repeat' | 'chain';
          const modeId = mode === 'repeat' ? 1 : mode === 'chain' ? 2 : 0;
          const pkt = buildCommandBlockUpdate({
            position: pos,
            command: values.cmdtext ?? '',
            mode: modeId as 0 | 1 | 2,
            needsRedstone: values['cmdblock-redstone'] !== 'false',
            conditional: false,
            shouldTrackOutput: true,
            tickDelay: 0,
            executeOnFirstTick: values['cmdblock-firsttick'] === 'true',
          });
          process.stdout.write(`cmdblock 78 → ${pos.join(',')} cmd=${JSON.stringify(values.cmdtext ?? '')} mode=${mode} 包长=${pkt.length}B\n`);
          const results = [];
          for (let i = 0; i < commands.length; i += 1) {
            results.push(await transport.send(commands[i]));
            if (i + 1 === after) transport.sendRawPacket(pkt);
          }
          if (after >= commands.length) transport.sendRawPacket(pkt);
          for (const r of results) process.stdout.write(`${r.outcome}\t${r.command}${r.message ? `\t${r.message}` : ''}\t${r.ms}ms\n`);
        } else if (commands.length) {
          const results = await transport.sendBatch(commands, { lingerMs: Number(process.env.NC_LINGER_MS ?? 1200) });
          let ok = 0;
          let bad = 0;
          for (const r of results) {
            process.stdout.write(`${r.outcome}\t${r.command}${r.message ? `\t${r.message}` : ''}\t${r.ms}ms\n`);
            if (r.outcome === 'ok') ok += 1;
            else bad += 1;
          }
          process.stdout.write(`summary: ok=${ok} 其他=${bad} 共=${results.length}\n`);
          return bad ? 1 : 0;
        }
        return 0;
      } catch (err) {
        const reason = (err as { reason?: number }).reason;
        if (reason === 246) {
          process.stderr.write('提示：reason 246 是网易自定义码，含义是「账号在别处登录 / 会话冲突」。\n');
          process.stderr.write('      先停掉服务器上的 nc、退出手机端的游戏，再重试。\n');
        }
        throw err;
      } finally {
        await transport.close();
      }
    }
    case 'chain': {
      if (!values.uid) throw new Error('chain needs --uid');
      if (!values.token) throw new Error('chain needs --token (cred.json 里的 token)');
      if (!values['server-id']) throw new Error('chain needs --server-id');
      const keyPath = values.key ?? values['gen-key'] ?? cliFile('client-key.pem');
      let key = values.key ? loadKey(values.key) : null;
      if (!key) {
        key = generateIdentityKey();
        writeFileSync(keyPath, key.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, { mode: 0o600 });
        process.stdout.write(`generated a new key at ${keyPath}\n`);
      }
      const displayName = values.display ?? (await realDisplayName(values.uid, values.token));
      if (!displayName) throw new Error('could not read the display name; pass --display');
      process.stdout.write(`account ${values.uid} (${displayName})\n`);
      const chainJson = await acquireChain({
        uid: values.uid,
        token: values.token,
        clientPublicKeyB64: Buffer.from(key.publicDer).toString('base64'),
        displayName,
        serverId: values['server-id'],
        serverCode: values['server-code'],
        onProgress: (m) => process.stderr.write(`${m}\n`),
      });
      const parsed = JSON.parse(chainJson) as { chain?: string[] };
      if (!parsed.chain) throw new Error(`unexpected chain response: ${chainJson.slice(0, 200)}`);
      verifyChainKey(parsed.chain, key);
      const chainFile = values.out ?? 'chain.json';
      writeFileSync(chainFile, JSON.stringify({ chain: parsed.chain, displayName }, null, 2));
      process.stdout.write(`wrote ${chainFile}: chain ${parsed.chain.length} tokens\n`);
      try {
        const addr = await enterServer(values['server-id'], values.uid, values.token);
        process.stdout.write(`address ${addr.host}:${addr.port}\n`);
      } catch (err) {
        process.stderr.write(`address lookup failed: ${(err as Error).message}\n`);
      }
      return 0;
    }
    case 'explain-auth': {
      process.stdout.write(
        [
          'offline   self-signed chain, works on standard servers with online-mode=false',
          'netease   needs one of:',
          '          --session FILE      a captured chain + skin JWT (see docs/导入器-登录层.md)',
          '          oracle              a subprocess that prints {"chain":[...],"clientData":"..."}',
          '          credentials         a JSON step list for the account login endpoints',
          '',
        ].join('\n'),
      );
      return 0;
    }
    default:
      process.stderr.write(`unknown command ${command}\n${USAGE}`);
      return 2;
  }
};

/**
 * The chain has to end at OUR public key: that is the key the client data is signed with and the
 * one the session encrypts with. A mismatch here is exactly what makes a login bounce.
 */
const verifyChainKey = (chain: string[], key: ReturnType<typeof generateIdentityKey>) => {
  const last = chain[chain.length - 1].split('.');
  const payload = JSON.parse(Buffer.from(last[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as { identityPublicKey?: string };
  const ours = Buffer.from(key.publicDer).toString('base64');
  if (payload.identityPublicKey === ours) {
    process.stderr.write(`链自检：t${chain.length - 1}.identityPublicKey == 本地公钥 ✓\n`);
    return;
  }
  process.stderr.write(`链自检：identityPublicKey 与本地公钥不一致！\n  链上=${String(payload.identityPublicKey).slice(0, 24)}…\n  本地=${ours.slice(0, 24)}…\n`);
};

/** Keeps the last known display name so a rate-limited pe-user-detail call cannot block us. */
const previousDisplayName = (): string => {
  try {
    return readCliJson<{ displayName?: string }>('chain.json')?.displayName ?? '';
  } catch {
    return '';
  }
};

/**
 * Pulls a real client's clientData fields out of a session file, for re-signing.
 *
 * The device identity is regenerated: copying the bot's DeviceId makes the server see the same
 * device logged in from a second place, which is answered with Disconnect(246).
 */
const loadClientDataTemplate = (path: string, keepDeviceId = process.env.NC_KEEP_DEVICE_ID !== '0'): Record<string, unknown> => {
  const file = JSON.parse(readFileSync(path, 'utf8')) as { clientData?: string };
  if (!file.clientData) throw new Error(`${path} has no clientData`);
  const parts = file.clientData.split('.');
  const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as Record<string, unknown>;
  delete payload.nbf;
  delete payload.exp;
  // A fresh device id makes every attempt look like a brand-new device, which risk control
  // treats harshly; the bot keeps one stable id, so we can too.
  const pinnedDevice = process.env.NC_DEVICE_ID;
  const pinnedSelf = process.env.NC_SELF_SIGNED_ID;
  if (pinnedDevice) payload.DeviceId = pinnedDevice;
  if (pinnedSelf) payload.SelfSignedId = pinnedSelf;
  else if (pinnedDevice) {
    // 由 DeviceId 派生的稳定 UUID：同一个设备号永远得到同一个 SelfSignedId
    const h = createHash('sha256').update(pinnedDevice).digest();
    const b = Buffer.from(h.subarray(0, 16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = b.toString('hex');
    payload.SelfSignedId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  if (!keepDeviceId) {
    if (!pinnedDevice) payload.DeviceId = randomBytes(8).toString('hex');
    if (!pinnedSelf && !pinnedDevice) payload.SelfSignedId = randomUuid();
  }
  payload.ClientRandomId = Math.floor(Math.random() * 1e15);
  return payload;
};

const randomUuid = (): string => {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** The client key must survive between runs: the chain ends with its public key. */
const defaultKeyPath = () => cliFile('client-key.pem');

/** Refuses a password file the whole world can read. */
const verifyPasswordFile = (path: string) => {
  const st = statSync(path);
  if ((st.mode & 0o077) !== 0) throw new Error(`${path} 权限过宽（${(st.mode & 0o777).toString(8)}），先 chmod 600`);
  if (st.size === 0) throw new Error(`${path} 是空的`);
  if (st.size > 512) throw new Error(`${path} 太大了，不像是密码文件`);
};

const parseAt = (text: string | undefined, extra: string[] = []): [number, number, number] => {
  const parts = [...(text ?? '').split(/[ ,]+/), ...extra].filter(Boolean).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) throw new Error('--at needs three numbers, e.g. --at 100 64 -20');
  return [parts[0], parts[1], parts[2]];
};

const requireAddress = (address: string | undefined) => {
  if (!address) throw new Error('--address is required');
};

const makeNeteaseAuth = (
  uid: string | undefined,
  name: string | undefined,
  serverId: string | undefined,
  session: string | undefined,
  xuid?: string,
  address?: string,
  allowExpired = false,
  key?: ReturnType<typeof loadKey>,
  clientDataTemplate?: Record<string, unknown>,
): AuthProvider => {
  if (session)
    return new NeteaseAuth({
      source: 'session',
      sessionPath: session,
      minValidityMinutes: allowExpired ? -1 : 5,
      key,
      serverAddress: address,
      clientDataTemplate,
    });
  if (!uid) throw new Error('--transport netease needs --uid (the numeric NetEase uid)');
  return new LocalChainAuth({ uid, displayName: name ?? 'Importer', serverId, xuid, serverAddress: address });
};

const makeAuth = (kind: string, session: string | undefined, name: string | undefined, template?: string): AuthProvider => {
  if (kind === 'none' || kind === 'offline') {
    // 原版服会校验皮肤，占位皮肤会被 invalidSkin 顶回来；给了模板就用模板里的皮肤字段。
    return new OfflineAuth({
      name: name ?? 'Importer',
      ...(template ? { template: loadClientDataTemplate(template, false) } : {}),
    });
  }
  if (kind === 'netease') {
    if (!session) {
      throw new AuthError('netease auth needs --session FILE (or edit src/importer/cli.ts to use the oracle)', [
        'a session file, or a login oracle command',
      ]);
    }
    return new NeteaseAuth({ source: 'session', sessionPath: session });
  }
  throw new Error(`unknown --auth ${kind}`);
};

const openTrace = (path: string) => {
  writeFileSync(path, `# trace started ${new Date().toISOString()}\n`);
  return (dir: 'in' | 'out', bytes: Uint8Array, note: string) => {
    appendFileSync(path, `${Date.now()}\t${dir}\t${note}\t${bytes.length}\t${toHex(bytes)}\n`);
  };
};

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    if (err instanceof RiskControlError) {
      recordRiskHit(err.message);
      process.stderr.write(`\n[熔断] ${err.message}\n       已写入 ${RISK_MARKER}，${Math.round(riskCooldownMs() / 60000)} 分钟内不再尝试登录。\n`);
      process.exit(3);
    }
    if (err instanceof AuthError) {
      process.stderr.write(`${err.message}\nmissing:\n${err.missing.map((m) => `  - ${m}`).join('\n')}\n`);
      process.exit(1);
    }
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  });
