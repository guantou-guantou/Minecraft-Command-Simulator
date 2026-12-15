/**
 * The Bedrock login state machine: Login -> (handshake) -> resource packs -> StartGame.
 *
 * The packet ids here are stable across the versions this project targets (1.16 and newer);
 * the Login body layout is NOT, so it is a switch (`loginLayout`) and a wrong guess fails
 * loudly with the server's own Disconnect text instead of hanging.
 */
import { Reader, Writer } from './bytes.ts';
import { Compression } from './batch.ts';
import { SessionCipher, deriveSessionKey, type KeyPair } from './crypto.ts';
import type { Link } from './link.ts';

export const PacketId = {
  Login: 0x01,
  PlayStatus: 0x02,
  ServerToClientHandshake: 0x03,
  ClientToServerHandshake: 0x04,
  Disconnect: 0x05,
  ResourcePacksInfo: 0x06,
  ResourcePackStack: 0x07,
  ResourcePackClientResponse: 0x08,
  StartGame: 0x0b,
  // Ids verified against a live NetEase session: the client sends varint 193 and the server
  // answers with a 9-byte settings packet. The Go id table says 179/129, so both are accepted.
  RequestNetworkSettings: 193,
  NetworkSettings: 129,
  NetworkSettingsAlt: 143,
  SetLocalPlayerAsInitialized: 0x71,
  CommandRequest: 0x4d,
  Text: 0x09,
  CommandOutput: 0x4f,
} as const;

export type LoginLayout = 'modern' | 'legacy';

export interface LoginIdentity {
  /** JWT chain as the login packet expects it: an array of JWT strings inside one JSON string. */
  chain: string[];
  /** Skin JWT. */
  clientData: string;
  displayName: string;
  uuid: string;
}

export interface LoginOptions {
  protocolVersion: number;
  identity: LoginIdentity;
  key: KeyPair;
  link: Link;
  layout?: LoginLayout;
  /** Trailing checksum on encrypted packets; false before 1.16.100. */
  checksum?: boolean;
  /** Milliseconds to wait for StartGame after the last reply was sent. */
  timeoutMs?: number;
  /** Every packet in and out, for `--trace`. */
  onPacket?: (dir: 'in' | 'out', id: number, packet: Uint8Array) => void;
  /** Called with the compression algorithm the server announced. */
  onCompression?: (algorithm: number) => void;
  /** Receives the exact Login packet bytes, for byte-level comparison with a capture. */
  onLoginPacket?: (packet: Uint8Array) => void;
  /** Sends Login straight away (some NetEase builds reject RequestNetworkSettings). */
  skipNetworkSettings?: boolean;
}

export class LoginError extends Error {
  readonly reason?: number;
  readonly detail?: string;

  constructor(message: string, reason?: number, detail?: string) {
    super(message);
    this.reason = reason;
    this.detail = detail;
  }
}

export interface LoginResult {
  startGame: Uint8Array;
  encrypted: boolean;
  /** Compression algorithm the server announced (0 flate, 1 snappy, 2 NetEase zlib). */
  compression: number | null;
  /** Packets that arrived after StartGame in the same batch; the caller must not drop them. */
  leftover: Uint8Array[];
  /**
   * StartGame **之前**到达、但登录状态机不认识的包。服务端会在 StartGame 之前就下发
   * PyRpc `PermissionStateInit`（权限表）——丢掉它命令通道永远不开，命令全部无效。
   */
  early: Uint8Array[];
}

export const PLAY_STATUS: Record<number, string> = {
  0: 'login success',
  1: 'failed client',
  2: 'failed server',
  3: 'player spawn',
  4: 'failed invalid tenant',
  5: 'failed vanilla edu',
  6: 'failed incompatible client',
  7: 'failed server full',
  8: 'failed editor mismatch',
  9: 'failed editor locked',
};

export class LoginClient {
  private cipher: SessionCipher | null = null;
  private compression: number | null = null;
  /** Set once the server answered RequestNetworkSettings; the Login packet waits for it. */
  private networkSettingsSeen = false;
  /** The settings packet can arrive twice (ordered + late delivery); Login must go out once. */
  private loginSent = false;
  private cacheStatusSent = false;
  private early: Uint8Array[] = [];

  private readonly o: LoginOptions;

  constructor(options: LoginOptions) {
    this.o = options;
  }

  run(): Promise<LoginResult> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new LoginError(`no StartGame after ${this.o.timeoutMs ?? 15000} ms (try --login-layout legacy if the server is older)`));
      }, this.o.timeoutMs ?? 15000);

      this.o.link.onPackets((packets) => {
        try {
          for (const packet of packets) {
            const r = new Reader(packet);
            // Packet ids are varints; 0x8f 0x01 is 143 (NetworkSettings).
            const id = r.varint();
            this.o.onPacket?.('in', id, packet);
            if (process.env.NC_DEBUG) process.stderr.write(`[login] in id=${id} len=${packet.length}\n`);
            switch (id) {
              case PacketId.NetworkSettings:
              case PacketId.NetworkSettingsAlt: {
                // threshold(u16) | algorithm(u16) | throttle(bool) | threshold(u8) | scalar(f32)
                r.u16le();
                this.compression = r.u16le();
                this.networkSettingsSeen = true;
                this.o.onCompression?.(this.compression);
                // 协商之后批次要按算法压缩：0=deflate（原版）、2=网易的连续 zlib、0xFFFF=不压缩。
                this.o.link.setBatchOptions?.({ compression: this.compression === 0 || this.compression === 2 ? Compression.zlib : Compression.none });
                this.o.onPacket?.('in', id, packet);
            if (process.env.NC_DEBUG) process.stderr.write(`[login] in id=${id} len=${packet.length}\n`);
                this.sendLogin();
                break;
              }
              case 0x3f: {
                // 网易自定义包（载荷含玩家名/世界信息），**不是** StartGame。
                // 真正的 StartGame 是 0x0b，必须等它；提前当成就绪会让后续初始化全部错位。
                this.o.onPacket?.('in', 0x3f, packet);
                break;
              }
              case 0x20: {
                // NetworkStackLatency：服务端用它测延迟，客户端必须原样回显。
                this.o.link.send(packet.slice());
                break;
              }
              case 0x32: {
                // 网易在**登录阶段**就开始发心跳（StartGame 之前），不回就以 reason=110 被踢：
                // 消息是 `netease.report.kick.hint`，而我们的心跳逻辑原来只在 StartGame 之后跑。
                this.o.onPacket?.('out', 0x32, packet);
                if (process.env.NC_ECHO_HB_LOGIN === '1') this.o.link.send(packet.slice());   // 抓包里真客户端不回 0x32，默认不回
                break;
              }
              case PacketId.PlayStatus: {
                const status = r.i32be();
                if (status !== 0) throw new LoginError(`the server refused the login: ${PLAY_STATUS[status] ?? `status ${status}`}`, status);
                // 网易服在 PlayStatus(登录成功) 之后**等这一包**才继续推资源包；
                // 发早了（Login 之后立刻发）会被判非法包并断开。
                if (!this.cacheStatusSent) {
                  this.cacheStatusSent = true;
                  this.o.link.send(new Uint8Array([0x81, 0x01, process.env.NC_LOGIN_CACHE_OFF === '1' ? 0x00 : 0x01]));   // 抓包: 81 01 01 enabled=true
                }
                break;
              }
              case PacketId.Disconnect: {
                const reason = readVarintSafe(r);
                const message = safeString(r);
                // 服务端的原话有时藏在别的字段里（原版 1.21 的 Disconnect 还有 skipMessage / filtered），
                // 失败时把整包里的可打印串也带出来，省得再猜。
                const printable = Array.from(packet, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
                throw new LoginError(
                  `the server disconnected us during login: reason=${reason ?? '?'} ${message ? `message=${JSON.stringify(message)}` : `(no message) text=${JSON.stringify(printable.slice(0, 120))}`}`,
                  reason,
                  message,
                );
              }
              case PacketId.ServerToClientHandshake: {
                const jwt = r.str();
                const { key } = deriveSessionKey(jwt, this.o.key.privateKey);
                const cipher = new SessionCipher(key);
                this.cipher = cipher;
                const handshake = new Writer().u8(PacketId.ClientToServerHandshake).end();
                // The ClientToServerHandshake is the first packet sent with the new key.
                this.enableEncryption(cipher);
                this.o.onPacket?.('out', PacketId.ClientToServerHandshake, handshake);
                this.o.link.send(handshake);
                break;
              }

              case PacketId.ResourcePacksInfo: {
                this.replyPackStatus(3);
                break;
              }
              case PacketId.ResourcePackStack: {
                this.replyPackStatus(4);
                // 有些网易服在状态 4 之后要客户端先申请区块才推 StartGame。
                this.o.link.send(new Uint8Array([0x45, 0x14, 0x1c]));   // 抓包: 45 14 1c (radius 20, max 28)
                break;
              }
              case PacketId.StartGame: {
                clearTimeout(timeout);
                resolve({
                  startGame: packet,
                  encrypted: this.cipher !== null,
                  compression: this.compression,
                  leftover: packets.slice(packets.indexOf(packet) + 1),
                  early: this.early,
                });
                break;
              }
              default: {
                // A 9-byte packet with a plausible algorithm word is the network settings reply,
                // whatever id this build happens to use.
                if (packet.length === 9) {
                  const alg = (packet[3] << 8) | packet[4];
                  if ([0, 1, 2, 0xffff].includes(alg)) {
                    this.compression = alg;
                    this.networkSettingsSeen = true;
                    this.o.onCompression?.(alg);
                    this.sendLogin();
                  }
                } else if (packet[0] !== 0x02) {
                  // 不认识的包先收着（StartGame 之后由 transport 统一处理）
                  this.early.push(packet);
                }
                break;
              }
            }
          }
        } catch (err) {
          clearTimeout(timeout);
          reject(err as Error);
        }
      });

      if ((this.o.layout ?? 'modern') === 'modern' && !this.o.skipNetworkSettings) {
        // Protocol 898 wants RequestNetworkSettings first; the server answers with the
        // compression algorithm (NetEase: 2 = continuous zlib) and only then accepts Login.
        // Packet ids are varints: 193 is two bytes (0xc1 0x01). Writing a single byte made the
        // server parse the protocol word as part of the id and drop the connection with reason 98.
        const request = new Writer().varint(PacketId.RequestNetworkSettings).u32be(this.o.protocolVersion).end();
        this.o.onPacket?.('out', PacketId.RequestNetworkSettings, request);
        this.o.link.send(request);
        return;
      }
      this.sendLogin();
    });
  }

  get encryptionEnabled() {
    return this.cipher !== null;
  }

  private enableEncryption(cipher: SessionCipher) {
    const link = this.o.link as Link & { enableEncryption?: (c: SessionCipher) => void };
    if (typeof link.enableEncryption !== 'function') throw new Error('the link cannot encrypt; use BedrockLink');
    this.cipher = cipher;
    link.enableEncryption(cipher);
    void this.o.checksum;
  }

  private replyPackStatus(status: number) {
    // ResourcePackClientResponse is id + varint(status) + uint16 LE(count) + count × string.
    // Sending only id+status makes the server's BinaryStream read past the end of the buffer
    // ("read() overflow checkedNumber = 4 ... packetId: 8") and it drops the connection (180).
    const packet = new Writer().u8(PacketId.ResourcePackClientResponse).varint(status).u16le(0).end();
    this.o.onPacket?.('out', PacketId.ResourcePackClientResponse, packet);
    this.o.link.send(packet);
  }

  private sendLogin() {
    if (this.loginSent) return;
    this.loginSent = true;
    const login = this.buildLogin();
    this.o.onLoginPacket?.(login);
    this.o.onPacket?.('out', PacketId.Login, login);
    this.o.link.send(login);
  }

  /** The Login packet, in one of the two body layouts. */
  buildLogin(): Uint8Array {
    const chainText = JSON.stringify({ chain: this.o.identity.chain });
    const w = new Writer().u8(PacketId.Login);
    if ((this.o.layout ?? 'modern') === 'modern') {
      // 1.19.30+: big-endian protocol, then one byte slice = `<request json>.<client data jwt>`.
      // The certificate is a STRING containing the chain JSON (gophertunnel login.Encode).
      // The connection request is TWO little-endian int32-prefixed blobs: the request JSON
      // (`{"Certificate":"<chain json>","AuthenticationType":2,"Token":""}`) and the client
      // data JWT. gophertunnel's login.encodeRequest, not the `json.jwt` form.
      const encoder = new TextEncoder();
      // 认证类型：网易那条线用 0；原版服（BDS）要 2（full），用 NC_AUTH_TYPE 可覆盖。
      const authType = Number(process.env.NC_AUTH_TYPE ?? 0);
      const head = encoder.encode(JSON.stringify({ Certificate: chainText, AuthenticationType: authType, Token: '' }));
      const tail = encoder.encode(this.o.identity.clientData);
      const body = new Uint8Array(4 + head.length + 4 + tail.length);
      const view = new DataView(body.buffer);
      view.setInt32(0, head.length, true);
      body.set(head, 4);
      view.setInt32(4 + head.length, tail.length, true);
      body.set(tail, 8 + head.length);
      w.u32be(this.o.protocolVersion).varint(body.length).bytes(body);
    } else {
      // 1.16 - 1.20.x: big-endian protocol, then the two strings, no enclosing blob.
      w.u32be(this.o.protocolVersion);
      const text = new Writer().str(chainText).str(this.o.identity.clientData).end();
      w.bytes(text);
    }
    return w.end();
  }

  /** The request body of the modern layout, split out so tests can check it without a socket. */
  static loginBody(protocolVersion: number, identity: LoginIdentity): { chain: string; clientData: string } {
    const chain = JSON.stringify({ chain: identity.chain });
    void protocolVersion;
    return { chain, clientData: identity.clientData };
  }
}

const readVarintSafe = (r: Reader): number | undefined => {
  try {
    return r.varint();
  } catch {
    return undefined;
  }
};

const safeString = (r: Reader): string => {
  try {
    return r.str();
  } catch {
    return '';
  }
};
