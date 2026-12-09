/**
 * The link session NetEase wants bound before `authentication-v2` hands out a chain.
 *
 * The handshake and the framing follow ncbuilder's `internal/naccount/link.go` (MIT; see THIRD-PARTY-NOTICES.md):
 *
 *   client -> RSA(PKCS#1 v1.5, server public key) of a random 16-byte client key, then a fixed 16-byte magic
 *   server -> RSA of its own 16-byte key (only the holder of the matching private key can read it)
 *   client -> 0x00
 *   both   -> varint(length) + ChaCha8 (client key | server key one way, the reverse the other) of a message
 *   message = varint(server id) | 0x00 | len(method) | method | payload
 *
 * The private key of the server's answer is not shipped; see `link-keys.ts` for how the user provides it.
 * The two-phase bind (bind once, wait, then bind again with GameStart), the early resolve on the GameStart
 * acknowledgement and the other timings come from our own runs against a live server.
 */
import { createCipheriv, createHash, createPublicKey, privateDecrypt, publicEncrypt, randomBytes, constants } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { ChaCha8, varintBytes } from './crypto.ts';
import { LINK_SERVER_PUB_B64, loadLinkPrivateKey } from './link-keys.ts';

const MAGIC = Buffer.from('3f17d36cec77e47f1d301c0cc41cd73f', 'hex');
const HOST_LIST_URL = 'https://g79.update.netease.com/linkserver_obt.list';
const BUILT_IN_HOSTS: [string, number][] = [
  ['106.2.57.136', 10201],
  ['106.2.57.138', 10201],
  ['106.2.57.144', 10201],
  ['223.252.200.200', 10201],
];

export interface LinkHost {
  ip: string;
  port: number;
}

const builtIn = (): LinkHost[] => BUILT_IN_HOSTS.map(([ip, port]) => ({ ip, port }));

/** The link servers NetEase publishes (falls back to the built-in list when the list cannot be read). */
export async function refreshLinkHosts(timeoutMs = 10000): Promise<LinkHost[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(HOST_LIST_URL, { headers: { 'user-agent': 'libhttpclient/1.0.0.0' }, signal: controller.signal });
    if (!res.ok) return builtIn();
    const listed = ((await res.json()) as { ip?: string; port?: number; status?: number }[])
      .filter((h) => h.status === 1 && (h.port === 10201 || h.port === 10200) && h.ip)
      .map((h) => ({ ip: h.ip!, port: h.port! }));
    return listed.length ? listed : builtIn();
  } catch {
    return builtIn();
  } finally {
    clearTimeout(timer);
  }
}

const frameMessage = (method: string, payload: string): Buffer => {
  const name = Buffer.from(method, 'utf8');
  return Buffer.concat([varintBytes(0), Buffer.from([0x00, name.length]), name, Buffer.from(payload, 'utf8')]);
};

/** Reads one varint from the front of `buf`: its value and the bytes after it, or null when it is incomplete. */
const takeVarint = (buf: Buffer): { value: number; rest: Buffer } | null => {
  let value = 0;
  for (let i = 0, shift = 0; i < buf.length; i += 1, shift += 7) {
    value |= (buf[i] & 0x7f) << shift;
    if (buf[i] < 0x80) return { value, rest: buf.subarray(i + 1) };
  }
  return null;
};

/** The client key, encrypted with the login token the way the backend expects: AES-128-ECB, key = md5(token), hex. */
const sealClientKey = (clientKey: Buffer, token: string): string => {
  const cipher = createCipheriv('aes-128-ecb', createHash('md5').update(token).digest(), null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(clientKey), cipher.final()]).toString('hex');
};

export interface LinkLoginOptions {
  uid: string;
  token: string;
  /** The 8-digit rental code (`room_name` in the GameStart payload). */
  serverCode?: string;
  /** The internal server id (`game_id` / `id` in the GameStart payload). */
  serverId?: string;
  ownerId?: string;
  minLevel?: number;
  timeoutMs?: number;
  /** Waits for the backend's answer to GameStart instead of firing and forgetting. */
  waitAck?: boolean;
  /** Keeps the link socket open after GameStart (the backend may need it while the account joins). */
  hold?: boolean;
  onProgress?: (message: string) => void;
}

/** GameStart tells the backend which room the account is joining; without it the session is dropped with reason 246. */
export const buildGameStartPayload = (o: LinkLoginOptions): string => {
  const code = o.serverCode ?? '';
  const id = o.serverId ?? '';
  return JSON.stringify({
    game_info: JSON.stringify({ min_level: o.minLevel ?? 0, room_name: code, gameType: 'RentalGame', res_name: code, ownerName: o.ownerId || code, ownerId: o.ownerId ?? '', id }),
    strict_mode: true,
    game_type: 10,
    is_free_play: false,
    game_id: id,
    play_iids: [],
  });
};

const held: Socket[] = [];

/** Closes every link socket kept open by `hold`. */
export function releaseHeldLinks(): void {
  for (const socket of held.splice(0)) socket.destroy();
}

type Phase = 'key' | 'login' | 'gameStart';

/** One connection: handshake, LoginV2, and (when a room is given) GameStart. */
function runLink(host: LinkHost, o: LinkLoginOptions, clientKey: Buffer, sealedKey: Buffer): Promise<void> {
  const privateKey = loadLinkPrivateKey();
  return new Promise((resolve, reject) => {
    const socket = connect(host.port, host.ip);
    const debug = Boolean(process.env.NC_LINK_DEBUG);
    let phase: Phase = 'key';
    let inbox: Buffer = Buffer.alloc(0);
    let out: ChaCha8 | null = null;
    let inn: ChaCha8 | null = null;
    const timer = setTimeout(() => stop(new Error('握手超时')), o.timeoutMs ?? 12000);
    const stop = (err: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    const finish = (closeAfterMs?: number) => {
      clearTimeout(timer);
      resolve();
      if (o.hold) return;
      if (closeAfterMs) setTimeout(() => socket.end(), closeAfterMs);
      else socket.end();
    };
    const send = (method: string, payload: string) => {
      const cipher = out!.crypt(frameMessage(method, payload));
      if (debug) process.stderr.write(`  [link→] ${method} ${cipher.length}B\n`);
      socket.write(Buffer.concat([varintBytes(cipher.length), cipher]));
    };

    const onReply = (text: string) => {
      if (debug) process.stderr.write(`  [link←] ${JSON.stringify(text.slice(0, 200))}\n`);
      const start = text.indexOf('{');
      if (start < 0) return stop(new Error(`link 回包异常：${text.slice(0, 80)}`));
      let reply: { code?: number; message?: string };
      try {
        reply = JSON.parse(text.slice(start)) as typeof reply;
      } catch {
        return stop(new Error(`link 回包不是 JSON：${text.slice(0, 80)}`));
      }
      if (reply.code !== undefined && reply.code !== 0) {
        // 16777218 = bad token; most often the account signed in somewhere else, which rotates the token.
        const hint = reply.code === 16777218 ? '（user-token 可能已被别处登录轮换）' : '';
        return stop(new Error(`link ${phase === 'login' ? '绑定' : 'GameStart'} 被拒：${reply.message ?? reply.code}${hint}`));
      }
      if (phase === 'login') {
        phase = 'gameStart';
        if (!o.serverCode || !o.serverId) return finish();
        send('GameStart', buildGameStartPayload(o));
        if (!o.waitAck) finish();
        return;
      }
      // The acknowledgement of GameStart is the completion signal. The server also pushes a message after it; that
      // one is read in the background and must not hold the login up (waiting for it timed out every time).
      if (o.hold) held.push(socket);
      finish(process.env.NC_LINK_PUSH === '0' ? undefined : 2500);
    };

    socket.on('error', stop);
    socket.on('connect', () => socket.write(Buffer.concat([sealedKey, MAGIC])));
    socket.on('data', (chunk: Buffer) => {
      inbox = Buffer.concat([inbox, chunk]);
      if (phase === 'key') {
        if (inbox.length < 256) return;
        const serverKey = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(inbox.subarray(0, 256)));
        inbox = inbox.subarray(256);
        out = new ChaCha8(Buffer.concat([clientKey, serverKey]));
        inn = new ChaCha8(Buffer.concat([serverKey, clientKey]));
        phase = 'login';
        send('LoginV2', JSON.stringify({ s1: clientKey.toString('hex'), s2: sealClientKey(clientKey, o.token), uid: Number(o.uid), is_zip: false }));
        return;
      }
      for (let head = takeVarint(inbox); head && head.rest.length >= head.value; head = takeVarint(inbox)) {
        inbox = head.rest.subarray(head.value);
        onReply(inn!.crypt(head.rest.subarray(0, head.value)).toString('utf8'));
      }
    });
  });
}

/** Binds a link session on the first host that accepts it. Throws when every host refuses (usually rate limiting). */
export async function linkLogin(o: LinkLoginOptions): Promise<void> {
  const publicKey = createPublicKey({ key: Buffer.from(LINK_SERVER_PUB_B64, 'base64'), format: 'der', type: 'spki' });
  const clientKey = randomBytes(16);
  const sealedKey = publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, clientKey);
  // NC_LINK_HOST=127.0.0.1:10201 points the login at one given endpoint (for example an ssh tunnel).
  const forced = process.env.NC_LINK_HOST;
  const hosts = forced ? [{ ip: forced.split(':')[0], port: Number(forced.split(':')[1] ?? 10201) }] : (await refreshLinkHosts()).slice(0, 12);
  let last: Error | null = null;
  for (const host of hosts) {
    try {
      if (process.env.NC_LINK_TWOPHASE !== '0') {
        // Bind once without a room, wait, then bind again with GameStart: the order the working client uses.
        await runLink(host, { ...o, serverCode: '', serverId: '', hold: false, waitAck: true }, clientKey, sealedKey);
        await new Promise((r) => setTimeout(r, Number(process.env.NC_LINK_GAP_MS ?? 4800)));
      }
      await runLink(host, o, clientKey, sealedKey);
      return;
    } catch (err) {
      last = err as Error;
      if (last.message.startsWith('缺少链接握手的私钥')) throw last;
      o.onProgress?.(`  link ${host.ip}:${host.port} 失败：${last.message}`);
    }
  }
  throw new Error(`linkserver 全部无响应（${last?.message ?? 'no host'}），通常要冷却几分钟`);
}
