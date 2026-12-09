/** Unconnected ping: tells "the server is reachable" from "the login is wrong" before any account is used. */
import { createSocket } from 'node:dgram';
import { MAGIC, unconnectedPing } from './raknet.ts';
import { Reader } from './bytes.ts';
import { splitAddress } from './session.ts';

export interface PingResult {
  address: string;
  latencyMs: number;
  /** MOTD: the first line is the edition, the second the world name in vanilla; NetEase adds its own fields. */
  motd: string;
  protocolVersion: number | null;
  versionName: string | null;
  players: number | null;
  maxPlayers: number | null;
  raw: string;
}

export function ping(address: string, timeoutMs = 2000): Promise<PingResult> {
  return new Promise((resolve, reject) => {
    const [host, portText] = splitAddress(address);
    const sock = createSocket(host.includes(':') ? 'udp6' : 'udp4');
    const started = Date.now();
    const timer = setTimeout(() => {
      sock.close();
      reject(new Error(`no pong from ${address} within ${timeoutMs} ms`));
    }, timeoutMs);
    sock.on('error', (err) => {
      clearTimeout(timer);
      sock.close();
      reject(err);
    });
    sock.on('message', (msg) => {
      const r = new Reader(new Uint8Array(msg));
      if (r.u8() !== 0x1c) return;
      clearTimeout(timer);
      r.u64le(); // time
      r.u64le(); // server guid
      const magic = r.bytes(16);
      if (Buffer.compare(Buffer.from(magic), Buffer.from(MAGIC)) !== 0) {
        sock.close();
        reject(new Error('the pong has the wrong RakNet magic (not a Bedrock server?)'));
        return;
      }
      const raw = r.str();
      sock.close();
      resolve({ address, latencyMs: Date.now() - started, ...parseMotd(raw), raw });
    });
    sock.bind(0, () => {
      const time = BigInt(Date.now());
      const payload = unconnectedPing(time, 0n);
      sock.send(payload, Number(portText), host);
    });
  });
}

export function parseMotd(raw: string): Omit<PingResult, 'address' | 'latencyMs' | 'raw'> {
  // Vanilla: "MCPE;motd;protocol;version;players;max;serverId;subMotd;gameMode;...;portV4;portV6"
  const parts = raw.split(';');
  const num = (i: number) => {
    const n = Number(parts[i]);
    return Number.isFinite(n) ? n : null;
  };
  return {
    motd: `${parts[1] ?? ''}${parts[7] ? ` | ${parts[7]}` : ''}`,
    protocolVersion: num(2),
    versionName: parts[3] ?? null,
    players: num(4),
    maxPlayers: num(5),
  };
}
