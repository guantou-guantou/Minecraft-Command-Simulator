/**
 * RakNet session over UDP: handshake, ACK/NAK, retransmission, ordering and splitting.
 *
 * Node only (dgram). Everything above this file talks in "payload" chunks, which are the
 * raw Bedrock batches; `net/batch.ts` frames them.
 */
import { createSocket, type Socket } from 'node:dgram';
import { Reader } from './bytes.ts';
import {
  DATAGRAM,
  Reliability,
  connectionRequest,
  connectedPing,
  connectedPong,
  decodeConnectionRequestAccepted,
  decodeAck,
  decodeConnectedPong,
  decodeDatagram,
  decodeOpenConnectionReply1,
  decodeOpenConnectionReply2,
  encodeDatagram,
  newIncomingConnection,
  openConnectionRequest1,
  openConnectionRequest2,
  type Datagram,
  type Encapsulated,
} from './raknet.ts';

export type SessionState = 'idle' | 'handshake' | 'connected' | 'closed';

export interface SessionOptions {
  /** `host:port` of the server. */
  address: string;
  /** Bedrock protocol version, only used by the MTU probe. */
  protocol: number;
  mtu?: number;
  guid?: bigint;
  /** Called once per ordered payload (a Bedrock batch). */
  onPayload: (payload: Uint8Array, channel: number) => void;
  onState?: (state: SessionState) => void;
  onError?: (err: Error) => void;
  /** Every datagram, before decoding. Used by `--trace` to turn a failed run into a capture. */
  onDatagram?: (dir: 'in' | 'out', bytes: Uint8Array) => void;
}

interface Pending {
  datagram: Datagram;
  tries: number;
  firstAt: number;
  lastAt: number;
}

/** RakNet packet ids that arrive as ordered encapsulated packets (not game payloads). */
const CONTROL_IDS = new Set([0x00, 0x03, 0x10, 0x13, 0x15]);

const RTO = 300;
const MAX_TRIES = 8;

const randomGuid = () => BigInt.asUintN(64, BigInt(`0x${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('')}`));

export class RaknetSession {
  state: SessionState = 'idle';
  mtu: number;
  readonly guid: bigint;
  private socket: Socket | null = null;
  private seq = 0;
  private reliableIndex = 0;
  private orderIndex = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly acked = new Set<number>();
  private readonly orderBuffer = new Map<number, Map<number, Uint8Array>>();
  private readonly nextOrder = new Map<number, number>();
  private readonly delivered = new Map<number, Set<number>>();
  private dropped = 0;
  /** 有序流缺口开始时间：超时后跳过缺失下标，别让一个丢包把整条流钉死。 */
  private readonly orderGapAt = new Map<number, number>();
  private readonly splits = new Map<number, { got: Map<number, Uint8Array>; count: number; at: number }>();
  /** Replaced by `BedrockLink`; `onPayload` in the options is only a default. */
  onPayload: (payload: Uint8Array, channel: number) => void;
  private timer: NodeJS.Timeout | null = null;
  private handshakeResolve: (() => void) | null = null;
  private handshakeReject: ((e: Error) => void) | null = null;
  private cookie: number | null = null;
  private requestPackets: Encapsulated[] | null = null;
  private requestTries = 0;
  private lastRtt = 0;
  private lastRequestAt: number | null = null;
  private splitId = 0;
  private readonly startedAt = Date.now();
  private closed = false;

  private readonly o: SessionOptions;

  constructor(options: SessionOptions) {
    this.o = options;
    this.onPayload = options.onPayload;
    // The working client probes 1492 and lets the server pick (it answers 1400 here).
    this.mtu = options.mtu ?? 1492;
    this.guid = options.guid ?? randomGuid();
  }

  connect(timeoutMs = 8000): Promise<void> {
    return new Promise((resolve, reject) => {
      const [host, portText] = splitAddress(this.o.address);
      const port = Number(portText);
      const type = host.includes(':') ? 'udp6' : 'udp4';
      const sock = createSocket(type);
      this.socket = sock;
      sock.on('error', (err) => this.fail(err));
      sock.on('message', (msg) => this.receive(new Uint8Array(msg)));
      const deadline = setTimeout(() => this.fail(new Error(`raknet handshake timed out after ${timeoutMs} ms`)), timeoutMs);
      this.handshakeResolve = () => {
        clearTimeout(deadline);
        resolve();
      };
      this.handshakeReject = (e) => {
        clearTimeout(deadline);
        reject(e);
      };
      sock.bind(0, () => {
        this.setState('handshake');
        this.rawSend(openConnectionRequest1(this.o.protocol, this.mtu));
        this.startTimer();
      });
    });
  }

  /** Sends one payload as a reliable, ordered chunk, splitting it when it exceeds the MTU. */
  send(payload: Uint8Array) {
    if (this.state !== 'connected') throw new Error('raknet session is not connected');
    // Match the working client: datagram = MTU - 28 (IP+UDP headers), payload = that - 24
    // (RakNet datagram+encapsulation headers) => 1348 bytes of body at MTU 1400.
    const maxBody = this.mtu - 28 - 24;
    if (payload.length <= maxBody) {
      this.queue([this.encapsulate(payload)]);
      return;
    }
    const count = Math.ceil(payload.length / maxBody);
    // The working client starts split ids at 0 and increments; a random id is not accepted.
    const id = this.splitId++ & 0xffff;
    // All fragments of one message share the order index; they are delivered after reassembly.
    const orderIndex = this.orderIndex++ & 0xffffff;
    for (let i = 0; i < count; i++) {
      this.queue([
        {
          reliability: Reliability.ReliableOrdered,
          reliableIndex: this.reliableIndex++ & 0xffffff,
          sequenceIndex: 0,
          orderIndex,
          orderChannel: 0,
          split: { count, id, index: i },
          body: payload.subarray(i * maxBody, Math.min((i + 1) * maxBody, payload.length)),
        },
      ]);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      this.socket?.close();
    } catch {
      /* already closed */
    }
    this.socket = null;
    this.setState('closed');
  }

  private setState(s: SessionState) {
    this.state = s;
    this.o.onState?.(s);
  }

  private fail(err: Error) {
    if (this.closed) return;
    this.handshakeReject?.(err);
    this.handshakeResolve = null;
    this.handshakeReject = null;
    this.o.onError?.(err);
    this.close();
  }

  private rawSend(bytes: Uint8Array) {
    this.o.onDatagram?.('out', bytes);
    const sock = this.socket;
    if (!sock) return;
    const [host, port] = splitAddress(this.o.address);
    sock.send(bytes, Number(port), host);
  }

  private encapsulate(body: Uint8Array): Encapsulated {
    return {
      reliability: Reliability.ReliableOrdered,
      reliableIndex: this.reliableIndex++ & 0xffffff,
      sequenceIndex: 0,
      orderIndex: this.orderIndex++ & 0xffffff,
      orderChannel: 0,
      split: null,
      body,
    };
  }

  private queue(packets: Encapsulated[]) {
    const datagram: Datagram = { sequence: this.seq++ & 0xffffff, packets };
    this.pending.set(datagram.sequence, { datagram, tries: 1, firstAt: Date.now(), lastAt: Date.now() });
    this.rawSend(encodeDatagram(datagram));
  }

  private startTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 50);
    this.timer.unref?.();
  }

  private tick() {
    const now = Date.now();
    if (this.state === 'handshake' && this.requestPackets && this.requestTries < 6 && now - (this.lastRequestAt ?? 0) >= 500) {
      this.lastRequestAt = now;
      this.requestTries++;
      this.queue(this.requestPackets);
    }
    const rto = Math.max(RTO, this.lastRtt * 2);
    for (const [seq, p] of this.pending) {
      if (now - p.lastAt < rto) continue;
      if (p.tries >= MAX_TRIES) {
        // 一个可靠包重传 8 次还没 ACK，**不要**直接判死整条会话：实测 20Hz 保活一开始，
        // 偶尔就有一个包拿不到 ACK，然后 fail() 把连接关掉 —— 用户看到的就是"机器人掉线"。
        // 现在只丢这一个包并记账，连续丢太多次才认为是链路真的死了。
        this.pending.delete(seq);
        this.dropped++;
        if (process.env.NC_DEBUG) process.stderr.write(`[raknet] 丢包 seq=${seq}（第 ${this.dropped} 次）\n`);
        if (this.dropped >= Number(process.env.NC_MAX_DROPS ?? 40)) {
          this.fail(new Error(`链路持续无响应：已丢 ${this.dropped} 个可靠包`));
        }
        return;
      }
      p.tries++;
      p.lastAt = now;
      // 重传**沿用原来的 seq**：RakNet 允许重发同一个 datagram（接收端按 seq 去重）。
      // 之前这里每次重传都换新 seq 并把旧 pending 删掉 —— 服务端对旧 seq 的迟到 ACK 就再也
      // 匹配不上，10Hz 保活下会滚成雪崩式的"未 ACK"，最后被我们自己的 40 次上限关掉会话。
      this.rawSend(encodeDatagram(p.datagram));
    }
    for (const [key, s] of this.splits) {
      if (now - s.at > 30000) this.splits.delete(key);
    }
  }

  private receive(bytes: Uint8Array) {
    this.o.onDatagram?.('in', bytes);
    const id = bytes[0];
    if (id & 0x40 || id & 0x20) {
      const { nak, sequences } = decodeAck(bytes);
      for (const s of sequences) {
        if (nak) {
          const p = this.pending.get(s);
          if (p) p.lastAt = 0; // force a resend on the next tick
        } else {
          this.pending.delete(s);
        }
      }
      return;
    }
    // 数据报只要高位置 1 就算（服务端灌世界时用 0x8c，我们发的是 0x84）。
    // 原来这里写死 `id !== DATAGRAM`，于是 0x8c 被当成"离线消息"丢进 offline()，
    // 82 个 1364 字节的世界包一个都没进解码器 —— 这就是"RPCR(4) 之后静默"的真相。
    const isData = (id & 0x80) !== 0 && (id & 0x40) === 0 && (id & 0x20) === 0;
    if (!isData) {
      this.offline(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint8(0), bytes);
      return;
    }
    this.ack((bytes[1] | (bytes[2] << 8) | (bytes[3] << 16)) >>> 0);
    let datagram: Datagram | null;
    try {
      datagram = decodeDatagram(bytes);
    } catch (err) {
      this.o.onError?.(err as Error);
      return;
    }
    if (!datagram) return;
    for (const p of datagram.packets) {
      if (p.split) {
        this.fragment(p);
        continue;
      }
      // Only ordered/sequenced reliabilities take part in ordering; unreliable packets must not
      // consume an order slot (the server's pings would otherwise shift the whole stream).
      const ordered = p.reliability === Reliability.ReliableOrdered || p.reliability === Reliability.ReliableSequenced;
      if (ordered) this.deliver(p.orderChannel, p.orderIndex, p.body);
      else if (p.body.length && !CONTROL_IDS.has(p.body[0])) this.onPayload(p.body, p.orderChannel);
      else if (p.body.length) this.offline(p.body[0], p.body);
    }
  }

  private ack(sequence: number) {
    // One ACK per datagram: exact, and cheap next to the payloads. A single-range record is
    // flag(1) + one 24-bit sequence, so the frame is 7 bytes.
    this.rawSendRaw(new Uint8Array([0xc0, 0x00, 0x01, 0x01, sequence & 0xff, (sequence >> 8) & 0xff, (sequence >>> 16) & 0xff]));
  }

  private rawSendRaw(bytes: Uint8Array) {
    this.o.onDatagram?.('out', bytes);
    const sock = this.socket;
    if (!sock) return;
    const [host, port] = splitAddress(this.o.address);
    sock.send(bytes, Number(port), host);
  }

  private fragment(p: Encapsulated) {
    // 分片键**不能**带 reliableIndex：同一次拆包的每个分片 reliableIndex 各不相同
    // （实测 170 片的 ri 是 5,6,7,…），带上它每片都会自成一"包"，永远拼不起来 ——
    // 表现出来就是"世界包一直收不到，idx=5 永远缺"。用 split.id + 通道做键。
    const key = (p.split!.id ^ (p.orderChannel << 16)) | 0;
    let entry = this.splits.get(key);
    if (!entry) {
      entry = { got: new Map(), count: p.split!.count, at: Date.now() };
      this.splits.set(key, entry);
    }
    entry.got.set(p.split!.index, p.body);
    if (entry.got.size < entry.count) return;
    const parts: Uint8Array[] = [];
    for (let i = 0; i < entry.count; i++) {
      const part = entry.got.get(i);
      if (!part) return;
      parts.push(part);
    }
    this.splits.delete(key);
    const total = parts.reduce((n, b) => n + b.length, 0);
    const whole = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      whole.set(part, at);
      at += part.length;
    }
    this.deliver(p.orderChannel, p.orderIndex, whole);
  }


  /** 已交付过的有序下标（按通道，限制窗口），用来识别重复包。 */
  private markDelivered(channel: number, orderIndex: number) {
    let seen = this.delivered.get(channel);
    if (!seen) {
      seen = new Set();
      this.delivered.set(channel, seen);
    }
    seen.add(orderIndex);
    if (seen.size > 4096) {
      const cutoff = orderIndex - 2048;
      for (const v of seen) if (v < cutoff) seen.delete(v);
    }
  }

  /** Ordered delivery: hold back payloads whose order index has a gap. */
  private deliver(channel: number, orderIndex: number, body: Uint8Array) {
    // RakNet's own control packets also arrive encapsulated; game payloads start with the 0xfe batch header.
    if (body.length > 0 && CONTROL_IDS.has(body[0])) {
      this.offline(body[0], body);
      return;
    }
    // The server's first ordered packet may be the standalone ConnectionRequestAccepted, which
    // never passes through here; anchor the stream at whatever index arrives first instead of
    // waiting forever for index 0.
    const known = this.nextOrder.get(channel);
    if (known === undefined) this.nextOrder.set(channel, orderIndex + 1);
    const expected = this.nextOrder.get(channel)!;
    if (process.env.NC_DEBUG) process.stderr.write(`[raknet] ordered ch=${channel} idx=${orderIndex} expected=${expected} len=${body.length}\n`);
    if (orderIndex < expected) {
      // 关键：**不能**把"下标落后"的包再投一次。之前这里的注释说"服务端重发会带新下标"，
      // 于是重复包被再交付一次 —— 但网易的加密是连续 CTR，同一批解密两次就多吃一格密钥流，
      // 之后每个入站批都 `checksum mismatch`（实测一次跑出 1.3 万行失步日志）。
      // 现在按"已交付过的下标"去重：真重复就丢，只有从没见过的迟到包才交付。
      const seen = this.delivered.get(channel);
      if (seen && seen.has(orderIndex)) {
        if (process.env.NC_DEBUG) process.stderr.write(`[raknet] 重复包 idx=${orderIndex}，丢弃\n`);
        return;
      }
      if (process.env.NC_DEBUG) process.stderr.write(`[raknet] late ordered packet ${orderIndex} < ${expected}\n`);
      this.markDelivered(channel, orderIndex);
      this.onPayload(body, channel);
      return;
    }
    if (orderIndex === expected) {
      this.orderGapAt.delete(channel);
      this.markDelivered(channel, orderIndex);
      this.onPayload(body, channel);
      let next = expected + 1;
      const buffer = this.orderBuffer.get(channel);
      while (buffer?.has(next)) {
        // The handler that `BedrockLink` installed is `this.onPayload`; `this.o.onPayload` is only the default.
        // Also mark the index as delivered, so a retransmission of it is dropped instead of delivered a second time
        // (either mistake costs or doubles one batch of the continuous cipher stream and the session desyncs).
        this.markDelivered(channel, next);
        this.onPayload(buffer.get(next)!, channel);
        buffer.delete(next);
        next++;
      }
      this.nextOrder.set(channel, next);
      return;
    }
    let buffer = this.orderBuffer.get(channel);
    if (!buffer) {
      buffer = new Map();
      this.orderBuffer.set(channel, buffer);
    }
    if (buffer.size < 4096) buffer.set(orderIndex, body);
    // 缺口宽限：服务端灌世界时每秒几百个有序包，丢一个会把后面全部扣住（实测 idx=4 之后直接来
    // idx=6，400+ 个包卡在缓冲区里 → "收不到世界"）。但**不能**跳过：网易是连续 CTR + 连续
    // deflate，少解一批 → 密钥流永久错位，之后每个包都 checksum mismatch（曾刷出 1.3 万行）。
    // 所以缺口超时就判死会话，让上层立刻停，而不是假装还能继续。
    const since = this.orderGapAt.get(channel);
    if (since === undefined) {
      this.orderGapAt.set(channel, Date.now());
      return;
    }
    if (Date.now() - since > Number(process.env.NC_GAP_MS ?? 5000)) {
      this.orderGapAt.delete(channel);
      this.o.onError?.(new Error(`有序流缺口无法补齐（缺 ${expected} 起的包），会话终止`));
      this.fail(new Error(`ordered gap at ${expected}`));
    }
  }

  private offline(id: number, bytes: Uint8Array) {
    switch (id) {
      case 0x15: // RakNet DisconnectionNotification.
        if (this.state === 'connected') this.close();
        break;
      case 0x06: {
        const reply = decodeOpenConnectionReply1(bytes);
        this.mtu = Math.min(this.mtu, reply.mtu);
        this.cookie = reply.cookie;
        this.rawSend(openConnectionRequest2(this.mtu, this.o.address, this.guid, reply.cookie));
        break;
      }
      case 0x08: {
        const reply = decodeOpenConnectionReply2(bytes);
        // Reply 2 also carries an MTU, but some builds write extra bytes there; only trust a plausible one.
        if (reply.mtu >= 400 && reply.mtu <= 1500) this.mtu = Math.min(this.mtu, reply.mtu);
        // ConnectionRequest travels as an ordered encapsulated packet, like the vanilla client sends it.
        // It is repeated until the server answers: a single drop here used to look like a dead server.
        // The reference client sends a timestamp relative to the session start and leaves the
        // security flag clear even when reply 1 announced a cookie.
        this.requestPackets = [this.encapsulate(connectionRequest(this.guid, BigInt(Date.now() - this.startedAt), false))];
        this.requestTries = 0;
        this.lastRequestAt = Date.now();
        this.queue(this.requestPackets);
        break;
      }
      case 0x10: {
        // ConnectionRequestAccepted -> NewIncomingConnection, echoing the server's pong time.
        const accepted = decodeConnectionRequestAccepted(bytes);
        const now = BigInt(Date.now());
        this.queue([this.encapsulate(newIncomingConnection(this.o.address, accepted.pongTime, now))]);
        this.setState('connected');
        this.handshakeResolve?.();
        this.handshakeResolve = null;
        break;
      }
      case 0x00: {
        // ConnectedPing: the server pings us and drops the session if we never answer.
        try {
          const r = new Reader(bytes);
          r.u8();
          const pingTime = r.u64be();
          // Unreliable, exactly like the working client: a reliable-ordered pong consumes an
          // order slot and shifts every later packet (Login included) by one.
          this.rawSendRaw(
            encodeDatagram({
              sequence: this.seq++ & 0xffffff,
              packets: [{ reliability: Reliability.Unreliable, reliableIndex: 0, sequenceIndex: 0, orderIndex: 0, orderChannel: 0, split: null, body: connectedPong(pingTime, BigInt(Date.now())) }],
            }),
          );
        } catch {
          /* ignore a malformed ping */
        }
        break;
      }
      case 0x04: {
        // DetectLostConnections: answer with a ping so the server keeps us.
        this.rawSendRaw(
          encodeDatagram({
            sequence: this.seq++ & 0xffffff,
            packets: [{ reliability: Reliability.Unreliable, reliableIndex: 0, sequenceIndex: 0, orderIndex: 0, orderChannel: 0, split: null, body: connectedPing(BigInt(Date.now())) }],
          }),
        );
        break;
      }
      case 0x03: {
        const pong = decodeConnectedPong(bytes);
        this.lastRtt = Math.max(1, Date.now() - Number(pong.ping));
        break;
      }
      case 0x1c:
      case 0x1d: {
        // Unconnected pong (only in answer to the probe) - nothing to do here.
        break;
      }
      default:
        break;
    }
  }
}

const splitAddress = (address: string): [string, string] => {
  if (address.startsWith('[')) {
    const end = address.indexOf(']');
    return [address.slice(1, end), address.slice(end + 2)];
  }
  const at = address.lastIndexOf(':');
  return [address.slice(0, at), address.slice(at + 1)];
};

export { splitAddress };
