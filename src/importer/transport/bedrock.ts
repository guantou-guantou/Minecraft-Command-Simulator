/**
 * A Transport that speaks Bedrock over RakNet to a real server.
 *
 * Layout facts that differ between game versions are options here (`commandEncoding`,
 * `loginLayout`, `checksum`, ids) rather than constants, because the NetEase build's exact
 * shapes have to come from one real capture - see `docs/导入器-登录层.md`.
 */
import { Writer } from '../net/bytes.ts';
import { BedrockLink, type LinkOptions, type RawChannel } from '../net/link.ts';
import { LoginClient, PacketId, type LoginLayout } from '../net/login.ts';
import { RaknetSession, type SessionState } from '../net/session.ts';
import type { AuthProvider, Identity } from '../auth/types.ts';
import type { SendResult, Transport, TransportStats } from '../transport.ts';

export type CommandEncoding = 'command-request' | 'text';

export interface BedrockTransportOptions {
  address: string;
  protocolVersion: number;
  auth: AuthProvider;
  layout?: LoginLayout;
  commandEncoding?: CommandEncoding;
  checksum?: boolean;
  /** Commands per second; 0 means "as fast as the socket takes it" (only for E4 measurements). */
  ratePerSecond?: number;
  /** How long to wait before a command counts as sent without confirmation. */
  settleMs?: number;
  connectTimeoutMs?: number;
  /** `hex` dumps every datagram to `sink`; the first real run then becomes the capture we need. */
  trace?: (dir: 'in' | 'out', bytes: Uint8Array, note: string) => void;
}

export class BedrockTransport implements Transport {
  readonly kind = 'bedrock';
  readonly stats: TransportStats = { sent: 0, rejected: 0, timeouts: 0, disconnected: 0 };
  private session: RaknetSession | null = null;
  private link: BedrockLink | null = null;
  private identity: Identity | null = null;
  private startGame: Uint8Array | null = null;
  private state: SessionState = 'idle';
  private queue: Promise<unknown> = Promise.resolve();
  private lastAt = 0;

  private readonly o: BedrockTransportOptions;

  constructor(options: BedrockTransportOptions) {
    this.o = options;
  }

  get stateName() {
    return this.state;
  }

  /** Opens the RakNet session, runs the login and stops at StartGame. */
  async connect(): Promise<{ identity: Identity; encrypted: boolean }> {
    const identity = await this.o.auth.login();
    this.identity = identity;
    const session = new RaknetSession({
      address: this.o.address,
      protocol: this.o.protocolVersion,
      onPayload: () => {},
      onState: (s) => {
        this.state = s;
      },
      onDatagram: this.o.trace ? (dir, bytes) => this.o.trace!(dir, bytes, 'raknet') : undefined,
    });
    this.session = session;
    await session.connect(this.o.connectTimeoutMs ?? 8000);
    const raw: RawChannel = {
      send: (payload) => session.send(payload),
      onPayload: (cb) => {
        session.onPayload = cb;
      },
      close: () => session.close(),
    };
    const linkOptions: LinkOptions = { checksum: this.o.checksum ?? true };
    const link = new BedrockLink(raw, linkOptions);
    this.link = link;
    const login = new LoginClient({
      protocolVersion: this.o.protocolVersion,
      identity: { chain: identity.chain, clientData: identity.clientData, displayName: identity.displayName, uuid: identity.uuid },
      key: keyFor(this.o.auth),
      link,
      layout: this.o.layout ?? 'modern',
      timeoutMs: 20000,
      onPacket: this.o.trace ? (dir, id, packet) => this.o.trace!(dir, packet, `packet 0x${id.toString(16)}`) : undefined,
    });
    const result = await login.run();
    this.startGame = result.startGame;
    this.state = 'connected';
    return { identity, encrypted: result.encrypted };
  }

  async probe() {
    if (!this.link) return { ok: false, detail: 'not connected' };
    return { ok: true, detail: `raknet ${this.state}, encryption ${this.link.encrypted ? 'on' : 'off'}` };
  }

  send(command: string): Promise<SendResult> {
    return this.sendBatch([command]).then((r) => r[0]);
  }

  async sendBatch(commands: string[], _options: { lingerMs?: number } = {}): Promise<SendResult[]> {
    const results: SendResult[] = [];
    for (const command of commands) {
      const started = Date.now();
      try {
        await this.pace();
        const packet = this.encodeCommand(command);
        this.link?.send(packet);
        this.stats.sent++;
        results.push({ outcome: 'ok', command, at: started, ms: Date.now() - started });
      } catch (err) {
        this.stats.disconnected++;
        results.push({ outcome: 'disconnected', command, message: (err as Error).message, at: started, ms: Date.now() - started });
      }
    }
    if (this.o.settleMs) await delay(this.o.settleMs);
    return results;
  }

  async close(): Promise<void> {
    this.link?.close();
    this.link = null;
    this.session = null;
    this.state = 'closed';
  }

  /** The two encodings, kept side by side because which one a NetEase server accepts is an open question (E4). */
  encodeCommand(command: string): Uint8Array {
    const text = command.startsWith('/') ? command : `/${command}`;
    if ((this.o.commandEncoding ?? 'command-request') === 'text') {
      return new Writer().u8(PacketId.Text).varint(1).str(this.identity?.displayName ?? '').str(text).end();
    }
    // CommandRequest: command, origin (player), request id, internal flag, then the version field.
    const w = new Writer().u8(PacketId.CommandRequest).str(text);
    w.varint(0); // origin type: player
    w.uuid(this.identity?.uuid || zeroUuid);
    w.str(''); // request id
    w.bool(false); // internal
    w.varint(this.o.protocolVersion >= 419 ? 52 : 1); // origin version; the number is a guess until E4
    return w.end();
  }

  private async pace() {
    const rate = this.o.ratePerSecond ?? 0;
    if (!rate) return;
    const interval = 1000 / rate;
    const wait = this.lastAt + interval - Date.now();
    if (wait > 0) await delay(wait);
    this.lastAt = Date.now();
  }
}

const zeroUuid = '00000000-0000-0000-0000-000000000000';
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The private key that signs our chain, when the provider exposes one (offline only). */
const keyFor = (auth: AuthProvider): ReturnType<typeof import('../net/crypto.ts').generateIdentityKey> => {
  const k = (auth as unknown as { publicKey?: ReturnType<typeof import('../net/crypto.ts').generateIdentityKey> }).publicKey;
  if (!k) throw new Error(`${auth.kind} auth does not expose a local key; the NetEase chain must be signed by the SDK, not by us`);
  return k;
};

export { LoginClient, PacketId };
