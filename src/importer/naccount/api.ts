/**
 * NetEase account gateway calls: swap `uid + user-token` for a login chain, and ask where the
 * rental server actually is.
 *
 * Requests are signed with the `user-token` header (17 characters, sent RAW) and
 * `authentication-v2` wraps its `enc()` output in a `{"data":"<hex>"}` envelope. The shape and
 * the encoding follow the Python client that actually works against this gateway
 * (`proto/netease.py`): hex tokens are answered with code 10, a bare hex body with HTTP 400.
 */
import { gunzipSync } from 'node:zlib';
import { dec, dynamicToken, enc, md5Hex, tok17 } from './crypto.ts';
import { linkLogin } from './link.ts';

export const BASE_GATEWAY = 'https://g79apigatewayobt.minecraft.cn';

/**
 * 调试用：打一个任意路径，返回原始状态码和响应文本。
 * 用来判断某个网关路径"存不存在"（404/HTML = 不存在，业务 JSON = 存在）。
 */
export async function probeGateway(path: string, body: string, uid: string, token: string, base = BASE_GATEWAY): Promise<{ status: number; text: string }> {
  const res = await post(path, body, uid, token, body, base, false);
  return { status: res.status, text: res.text };
}

/** OBT 商城/道具网关（客户端 release 配置里的 `DCWebUrl`）。领取房间资源走这里。 */
export const DC_WEB_URL = 'https://x19apigatewayobt.nie.netease.com';

/**
 * 领取联机大厅房间使用的组件（免费）。房间详情里的 `res_id` 就是 `item_id`。
 * 不领取时 `online-lobby-room-enter` 会一直回 501「物品还未获得」。
 */
export async function claimRoomResource(itemId: string, uid: string, token: string): Promise<{ code: number; message: string }> {
  // 手机端（PE）走的是 `pe-purchase-item`，挂在 g79 网关上，body 只要 item_id。
  // `/user-item-purchase` 是 PC（WPF 启动器）那条线，挂 x19 网关，我们用错了端点。
  // 认证用 tok17(md5(token), path, body)（ncbuilder Go 变体）；dynamicToken 接口会回 22，伪装成账号在线。
  const body = JSON.stringify({ item_id: itemId });
  const path = '/pe-purchase-item/';
  const res = await fetch(`${BASE_GATEWAY}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-id': uid,
      'user-token': tok17(md5Hex(token), path, body),
      'user-agent': USER_AGENT,
      'accept-encoding': 'gzip',
    },
    body,
  });
  const raw = Buffer.from(await res.arrayBuffer());
  const text = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  try {
    const out = JSON.parse(text) as { code?: number; message?: string };
    return { code: out.code ?? -1, message: out.message ?? '' };
  } catch {
    return { code: -1, message: text.slice(0, 160) };
  }
}

async function claimRoomResourceLegacy(itemId: string, uid: string, token: string): Promise<{ code: number; message: string }> {
  const body = JSON.stringify({
    entity_id: 0,
    item_id: itemId,
    item_level: 0,
    user_id: Number(uid),
    purchase_time: 0,
    last_play_time: 0,
    total_play_time: 0,
    receiver_id: '',
    buy_path: 'PC_H5_COMPONENT_DETAIL',
    coupon_ids: [],
    diamond: 0,
    activity_name: '',
    batch_count: 1,
  });
  const res = await post('/user-item-purchase', body, uid, token, body, DC_WEB_URL, false);
  try {
    const out = JSON.parse(res.text) as { code?: number; message?: string };
    return { code: out.code ?? -1, message: out.message ?? '' };
  } catch {
    return { code: -1, message: res.text.slice(0, 160) };
  }
}
export const BASE_AUTH = 'https://g79authobt.minecraft.cn';
// The gateway is spoken to by the NetEase PC launcher; the working client sends this UA.
const USER_AGENT = 'WPFLauncher/0.0.0.0';
/** Their production path sends the 17-character token raw; hex is rejected as "not logged in". */
// Sweep result on the live gateway: only (tok17 + hex token + bare hex body) returns a chain;
// envelope returns 200 with an empty body, dynamic token + hex body returns 401.
const USER_TOKEN_ENCODING: 'raw' | 'hex' = (process.env.NC_AUTH_TOKEN_ENC as 'raw' | 'hex') ?? 'hex';
/** Envelope (`{"data":"<hex>"}`) is the shape that passes this gateway; bare hex is the old form. */
const AUTH_FORM: 'envelope' | 'hex' = (process.env.NC_AUTH_FORM as 'envelope' | 'hex') ?? 'hex';

/** Build strings the server fingerprints; a real client reports these. */
// Refreshed from the launcher's own endpoint (the client reports these; a stale patchVersion
// yields a chain the rental server refuses). Overridable for the next game update.
export const ENGINE_VERSION = process.env.NC_ENGINE_VERSION ?? '3.10.5.301327';
export const PATCH_VERSION = process.env.NC_PATCH_VERSION ?? '3.10.23.303047';

export class GatewayError extends Error {
  readonly status: number;
  readonly traceId: string | null;

  constructor(message: string, status: number, traceId: string | null = null) {
    super(message);
    this.status = status;
    this.traceId = traceId;
  }
}

interface PostResult {
  status: number;
  text: string;
  traceId: string | null;
}

async function post(path: string, body: string, uid: string, token: string, signedContent: string, base: string, hexHeader: boolean): Promise<PostResult> {
  // Two known-good producers: the Python client's 6-bit-rotate variant and ncbuilder's Go one.
  const ALG = (process.env.NC_AUTH_TOKEN_ALG as 'dynamic' | 'tok17') ?? 'tok17';
  let header = ALG === 'tok17' ? tok17(md5Hex(token), path, signedContent) : dynamicToken(path, signedContent, token);
  // Per endpoint: authentication-v2 wants the hex form, the gateway endpoints want it raw.
  if (hexHeader) header = Buffer.from(header, 'utf8').toString('hex');
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'user-id': uid,
      'user-token': header,
      'content-type': 'application/json',
      'user-agent': USER_AGENT,
      'accept-encoding': 'gzip',
    },
    body,
  });
  // 网关在带 `accept-encoding: gzip` 时会回 gzip，而 fetch 的手动 header 不会自动解压：
  // 直接 `res.text()` 得到的是被 UTF-8 替换字符糊掉的二进制，JSON.parse 报
  // `Unexpected token  in JSON at position 0`。实测 body 以 1f 8b 开头，按魔数解压即可。
  const buf = Buffer.from(await res.arrayBuffer());
  const plain = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf;
  return { status: res.status, text: plain.toString('utf8'), traceId: res.headers.get('ntes-trace-id') };
}

/** Recursively sorts object keys, matching Go's map serialization the upstream uses. */
function sortKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => sortKeys(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) out[key] = sortKeys((value as Record<string, unknown>)[key]);
    return out as unknown as T;
  }
  return value;
}

/** The account's display name as the server knows it; authentication-v2 needs it byte-identical. */
export async function realDisplayName(uid: string, token: string): Promise<string> {
  const res = await post('/pe-user-detail/get', '{}', uid, token, '{}', BASE_GATEWAY, false);
  if (res.status !== 200) return '';
  try {
    const out = JSON.parse(res.text) as { entity?: { name?: string } };
    return out.entity?.name ?? '';
  } catch {
    return '';
  }
}

export interface ChainOptions {
  uid: string;
  /** The account's user-token (cred.json `token`). */
  token: string;
  /** Base64 DER of OUR P-384 public key; the chain will end at its private key. */
  clientPublicKeyB64: string;
  displayName: string;
  /** Internal server_id (the long number), not the 8-digit rental code. */
  serverId: string;
  /** The 8-digit rental code; GameStart needs it as `room_name`. */
  serverCode?: string;
  /** `RentalGame`（租赁服，默认）或 `LobbyGame`（联机大厅）。 */
  gameType?: 'RentalGame' | 'LobbyGame';
  onProgress?: (message: string) => void;
}

/** Binds the link session then asks for the chain. Returns the `{"chain":[...]}` JSON. */
export async function acquireChain(o: ChainOptions): Promise<string> {
  o.onProgress?.('  绑定 link 会话…');
  // 这里**只**做 LoginV2；GameStart 要等游戏连接建立之后再上报（可用实现就是这么做的），
  // 提前上报会让服务端认为房间会话没登记，登录随即被踢。
  await linkLogin({
    uid: o.uid,
    token: o.token,
    waitAck: true,
    hold: process.env.NC_LINK_HOLD !== '0',
    onProgress: o.onProgress,
  });
  // Sorted keys + compact separators, exactly like the client that works.
  const payload = JSON.stringify(sortKeys({
    bit: '64',
    clientKey: o.clientPublicKeyB64,
    displayName: o.displayName,
    engineVersion: ENGINE_VERSION,
    netease_sid: `${o.serverId}:${o.gameType ?? 'RentalGame'}`,
    os_name: 'android',
    patchVersion: PATCH_VERSION,
    uid: Number(o.uid),
  }));
  // Envelope shape: {"data":"<hex>"}; a bare hex body dies at 400 on this gateway.
  const sealed = enc(payload);
  const body = AUTH_FORM === 'envelope' ? JSON.stringify({ data: sealed }) : sealed;
  let last: PostResult | null = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    last = await post('/authentication-v2', body, o.uid, o.token, payload, BASE_AUTH, true);
    if (process.env.NC_AUTH_DEBUG) process.stderr.write(`    auth2 尝试 ${attempt}: HTTP ${last.status}, body ${last.text.length} 字节\n`);
    if (last.status === 200 && last.text.trim()) {
      if (process.env.NC_SAVE_CHAIN_RESPONSE) {
        const { writeFileSync } = await import('node:fs');
        writeFileSync(process.env.NC_SAVE_CHAIN_RESPONSE, last.text);
      }
      break;
    }
    if (last.status < 500 && last.text.trim()) break;
    if (attempt < 4) {
      o.onProgress?.(`  auth2 第 ${attempt} 次返回 ${last.status}，2 秒后重试…`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (!last) throw new GatewayError('authentication-v2 没有响应', 0);
  if (last.status !== 200) {
    const hint =
      last.status === 400 && !last.text.trim()
        ? '（空响应的 400 = 网易网关拦下，通常要冷却 30~60 分钟）'
        : last.status === 400
          ? '（参数问题：displayName 必须与服务端存的逐字节一致）'
          : '';
    throw new GatewayError(`authentication-v2 HTTP ${last.status}${hint}${last.text ? `: ${last.text.slice(0, 200)}` : ''}`, last.status, last.traceId);
  }
  const plain = dec(last.text);
  if (process.env.NC_SAVE_CHAIN_RESPONSE) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(process.env.NC_SAVE_CHAIN_RESPONSE, plain);
  }
  return plain;
}

/** Runs `fn` up to three times while `retryable(result)` holds; 2s/4s backoff like the bot. */
async function withRetry<T>(fn: () => Promise<T>, retryable: (r: T) => boolean, tries = 3): Promise<T> {
  let last = await fn();
  for (let i = 1; i < tries && retryable(last); i += 1) {
    await new Promise((r) => setTimeout(r, 2000 * i));
    last = await fn();
  }
  return last;
}

/**
 * The answer to the server's `GetMCPCheckNum` challenge can only be computed by a verification service
 * (ncbuilder, MIT, notes the same and names the endpoint `/api/phoenix/transfer_check_num`; see THIRD-PARTY-NOTICES.md).
 * This asks NetEase's own gateway, signed with the account's uid and token, and nothing else: no relay or
 * third-party service is ever contacted.
 *
 * Wire format as seen on the live gateway: request `{"data": "<JSON array [first, second, uid]>"}`, reply
 * `{"value": "<JSON array>"}`; that array, with its seventh item cut to an integer when it came back as a float,
 * is the payload of the `SetMCPCheckNum` reply.
 */
export async function transferCheckNum(first: string, second: string, uid: string, token: string): Promise<unknown[] | null> {
  const body = JSON.stringify({ data: JSON.stringify([first, second, uid]) });
  const res = await post('/api/phoenix/transfer_check_num', body, uid, token, body, BASE_GATEWAY, false);
  if (process.env.NC_DEBUG) process.stderr.write(`[mcp] 网关返回 status=${res.status} 长度=${res.text.length}\n`);
  return res.status === 200 ? parseCheckNumValue(res.text) : null;
}

function parseCheckNumValue(text: string): unknown[] | null {
  try {
    const out = JSON.parse(text) as { value?: string };
    if (typeof out.value !== 'string') return null;
    const parsed = JSON.parse(out.value) as unknown;
    if (!Array.isArray(parsed)) return null;
    const list = parsed as unknown[];
    if (list.length > 6 && typeof list[6] === 'number' && !Number.isInteger(list[6])) list[6] = Math.trunc(list[6] as number);
    return list;
  } catch {
    return null;
  }
}

/**
 * 用 8 位租赁服号检索内部 server_id（`1234567890123456789` 那种长数字）。
 * 移植自 ncbuilder `SearchServer`：POST /rental-server/query/search-by-name，body {"server_name": "<服号>"}。
 */
export async function searchServer(number: string, uid: string, token: string): Promise<{ entityId: string; name: string }> {
  const body = `{"server_name":${JSON.stringify(number)}}`;
  const res = await post('/rental-server/query/search-by-name', body, uid, token, body, BASE_GATEWAY, false);
  if (res.status !== 200) throw new GatewayError(`检索租赁服 HTTP ${res.status}: ${res.text.slice(0, 200)}`, res.status, res.traceId);
  const out = JSON.parse(res.text) as { code?: number; message?: string; entities?: { entity_id?: string; name?: string }[] };
  if (out.code !== 0) throw new GatewayError(`检索被拒：${out.message ?? out.code}`, res.status, res.traceId);
  const entities = out.entities ?? [];
  if (!entities.length) throw new Error(`没找到租赁服 ${number}`);
  const hit = entities.find((e) => e.name === number) ?? entities[0];
  const entityId = String(hit.entity_id ?? '');
  if (!entityId) throw new Error(`租赁服 ${number} 没有返回 entity_id`);
  return { entityId, name: String(hit.name ?? number) };
}

export interface LobbyRoomInfo {
  res_id?: unknown;
  lobby_manifest_version?: unknown;
  [key: string]: unknown;
}

/** 联机大厅房间详情；`res_id` 是房间组件，`lobby_manifest_version` 进房时必须原样带上。 */
export async function getLobbyRoomInfo(roomId: string, uid: string, token: string): Promise<LobbyRoomInfo> {
  const body = JSON.stringify({ room_id: roomId });
  const res = await post('/online-lobby-room/get', body, uid, token, body, BASE_GATEWAY, false);
  if (res.status !== 200) throw new GatewayError(`online-lobby-room/get HTTP ${res.status}: ${res.text.slice(0, 200)}`, res.status, res.traceId);
  let out: { code?: number; message?: string; entity?: Record<string, unknown> };
  try {
    out = JSON.parse(res.text) as { code?: number; message?: string; entity?: Record<string, unknown> };
  } catch {
    throw new GatewayError(`房间详情返回不是 JSON：${res.text.slice(0, 200)}`, res.status, res.traceId);
  }
  if (out.code !== 0) throw new GatewayError(`取房间详情被拒：${out.message ?? out.code}`, res.status, res.traceId);
  return (out.entity ?? {}) as LobbyRoomInfo;
}

/**
 * 联机大厅：取房间详情 → 自动领取房间组件 → 占位进房。
 * `roomId` 是 19 位 entity_id（二维码里那个），不是玩家看到的房间号。
 * 官方客户端首次进房会静默领取 res_id；API 路径必须先走一次免费的 pe-purchase-item，
 * 否则服务端会一直回 501「物品还未获得」。body 四个字段缺一不可，manifest version 不能传空。
 */
export async function enterLobbyRoom(roomId: string, uid: string, token: string, password = ''): Promise<void> {
  const room = await getLobbyRoomInfo(roomId, uid, token);
  const resId = typeof room.res_id === 'string' ? room.res_id
    : typeof room.res_id === 'number' ? String(room.res_id) : '';
  if (resId) {
    const claim = await claimRoomResource(resId, uid, token);
    if (claim.code !== 0 && claim.code !== 44 && claim.code !== 502) {
      const hint = claim.code === 22 ? '；请先退出该账号的其他客户端' : '';
      throw new GatewayError(`领取房间组件被拒：${claim.message || claim.code}${hint}`, 200);
    }
  }
  const manifest = typeof room.lobby_manifest_version === 'string' ? room.lobby_manifest_version : '';
  const body = JSON.stringify({ password, room_id: roomId, lobby_manifest_version: manifest, check_visibility: 1 });
  const res = await post('/online-lobby-room-enter', body, uid, token, body, BASE_GATEWAY, false);
  if (res.status !== 200) throw new GatewayError(`online-lobby-room-enter HTTP ${res.status}: ${res.text.slice(0, 200)}`, res.status, res.traceId);
  const out = JSON.parse(res.text) as { code?: number; message?: string };
  if (out.code !== 0) throw new GatewayError(`进房被拒：${out.message ?? out.code}`, res.status, res.traceId);
}

/** 联机大厅：拿真正要连的游戏服地址（这一步才决定连哪台机器）。 */
export async function enterLobbyGame(roomId: string, uid: string, token: string): Promise<ServerAddress> {
  const body = '{}';
  const res = await post('/online-lobby-game-enter', body, uid, token, body, BASE_GATEWAY, false);
  if (res.status !== 200) throw new GatewayError(`online-lobby-game-enter HTTP ${res.status}: ${res.text.slice(0, 200)}`, res.status, res.traceId);
  const out = JSON.parse(res.text) as { code?: number; message?: string; entity?: Record<string, unknown> };
  if (out.code !== 0) throw new GatewayError(`进游戏服被拒：${out.message ?? out.code}`, res.status, res.traceId);
  const e = out.entity ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v) || 0 : 0);
  // 字段名先按租赁服的命名猜，拿不到再按实际返回调整
  const host = str(e.server_host) || str(e.mcserver_host) || str(e.host) || str(e.ip);
  const port = num(e.server_port) || num(e.mcserver_port) || num(e.port);
  if (!host || !port) throw new GatewayError(`联机大厅没有返回地址：${JSON.stringify(e).slice(0, 300)}`, res.status, res.traceId);
  return { host, port, raw: e };
}

export interface ServerAddress {
  host: string;
  port: number;
  raw: Record<string, unknown>;
}

/** `rental-server-world-enter/get`: the address the RakNet session must dial. */
export async function enterServer(serverId: string, uid: string, token: string, password = ''): Promise<ServerAddress> {
  const body = `{"server_id": ${JSON.stringify(serverId)}, "pwd": ${JSON.stringify(password)}}`;
  // 网关节流时会返回 200 + 空 body（`Unexpected token in JSON at position 0`，实测连跑几次必现）。
  // 可用客户端自带 RetryPolicy，这里补一个等价的三次退避，别让实验被这个无关错误打断。
  const res = await withRetry(
    () => post('/rental-server-world-enter/get', body, uid, token, body, BASE_GATEWAY, false),
    (r) => r.status === 200 && r.text.trim().length === 0,
  );
  if (res.status !== 200) throw new GatewayError(`rental-server-world-enter HTTP ${res.status}: ${res.text.slice(0, 200)}`, res.status, res.traceId);
  const out = JSON.parse(res.text) as { code?: number; message?: string; entity?: Record<string, unknown> };
  if (out.code !== 0) throw new GatewayError(`进服被拒：${out.message ?? out.code}`, res.status, res.traceId);
  const entity = out.entity ?? {};
  // The real payload names the endpoint per carrier: mcserver_host/port plus cmcc_/unicom_/telecom_ variants.
  const pick = (keys: string[]): string => {
    for (const k of keys) {
      const v = entity[k];
      if (typeof v === 'string' && v) return v;
    }
    return '';
  };
  const host = pick(['mcserver_host', 'ip', 'host', 'cmcc_mcserver_host', 'unicom_mcserver_host', 'telecom_mcserver_host']);
  const port = Number(
    entity.mcserver_port ?? entity.port ?? entity.cmcc_mcserver_port ?? entity.unicom_mcserver_port ?? entity.telecom_mcserver_port ?? 0,
  );
  if (!host || !port) throw new GatewayError(`进服响应里没有地址：${res.text.slice(0, 200)}`, res.status, res.traceId);
  return { host, port, raw: entity };
}
