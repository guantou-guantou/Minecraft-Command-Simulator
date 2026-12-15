/**
 * Bedrock encryption and the JWT pieces of the login chain.
 *
 * Salt + shared secret -> SHA-256 -> AES-256-CTR with a per-packet 8-byte checksum (NetEase's
 * variant, see SessionCipher). The chain is ES384-signed JWTs whose `x5u` names the signing key.
 *
 * The cipher construction follows the protocol rather than any one implementation; the account-side
 * crypto next to it (`naccount/crypto.ts`) is ported from ncbuilder (MIT).
 *
 * Node only (node:crypto).
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  timingSafeEqual,
  createPublicKey,
  createSign,
  createVerify,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

/** 公钥 DER 用**标准** base64（带 + /）；网易按标准 base64 解码 `x5u`，
 *  用 url-safe 的 - _ 会让它解不出来，整条链失效（表现为登录被 246 拒绝）。 */
export const b64spki = (der: Uint8Array): string => Buffer.from(der).toString('base64');

export const b64url = (b: Uint8Array | string): string =>
  Buffer.from(typeof b === 'string' ? b : b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const unb64url = (s: string): Buffer => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export interface KeyPair {
  /** Raw DER SubjectPublicKeyInfo, the form `x5u` and `identityPublicKey` use. */
  publicDer: Buffer;
  privateKey: KeyObject;
}

export function generateIdentityKey(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  return { publicDer: publicKey.export({ type: 'spki', format: 'der' }), privateKey };
}

export interface Jwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signature: string;
}

export function signJwt(header: Record<string, unknown>, payload: Record<string, unknown>, key: KeyObject): string {
  const head = b64url(JSON.stringify(header));
  const body = b64url(JSON.stringify(payload));
  const signer = createSign('sha384');
  signer.update(`${head}.${body}`);
  const sig = signer.sign({ key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${b64url(sig)}`;
}

export function verifyJwt(token: string, publicDer: Buffer): Jwt | null {
  const [head, body, sig] = token.split('.');
  if (!head || !body || !sig) return null;
  try {
    const verifier = createVerify('sha384');
    verifier.update(`${head}.${body}`);
    const ok = verifier.verify({ key: createPublicKey({ key: publicDer, format: 'der', type: 'spki' }), dsaEncoding: 'ieee-p1363' }, unb64url(sig));
    if (!ok) return null;
    return {
      header: JSON.parse(unb64url(head).toString('utf8')),
      payload: JSON.parse(unb64url(body).toString('utf8')),
      signature: sig,
    };
  } catch {
    return null;
  }
}

/** Reads a JWT without checking its signature (for logs and for chain inspection). */
export function readJwt(token: string): Jwt | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    return {
      header: JSON.parse(unb64url(parts[0]).toString('utf8')),
      payload: JSON.parse(unb64url(parts[1]).toString('utf8')),
      signature: parts[2],
    };
  } catch {
    return null;
  }
}

export interface HandshakeInfo {
  /** Shared key material, already hashed: SHA-256(salt || sharedSecret). */
  key: Buffer;
  salt: Buffer;
}

/** Derives the session key from the server's handshake JWT and our private key. */
export function deriveSessionKey(serverJwt: string, privateKey: KeyObject): HandshakeInfo {
  const jwt = readJwt(serverJwt);
  if (!jwt) throw new Error('the handshake JWT could not be read');
  const x5u = jwt.header.x5u;
  if (typeof x5u !== 'string') throw new Error('the handshake JWT has no x5u');
  const saltText = jwt.payload.salt;
  if (typeof saltText !== 'string') throw new Error('the handshake JWT has no salt');
  const salt = unb64url(saltText);
  const peer = createPublicKey({ key: unb64url(x5u), format: 'der', type: 'spki' });
  const secret = diffieHellman({ privateKey, publicKey: peer });
  return { key: createHash('sha256').update(salt).update(secret).digest(), salt };
}

export class SessionCipher {
  /**
   * NetEase's session encryption (verified against a working client's implementation):
   *
   *   keyBytes  = SHA256(salt ‖ sharedSecret)
   *   iv        = keyBytes[0:12] ‖ 00 00 00 02
   *   packet    = 0xFE ‖ AES-256-CTR(payload ‖ checksum8)
   *   checksum8 = SHA256(sendCounter_LE8 ‖ payload ‖ keyBytes)[0:8]
   *
   * The 0xFE header stays in the clear, the CTR stream is continuous across packets, and the
   * send/receive counters are independent. Vanilla Bedrock (AES-CFB8 + 32-byte trailing digest)
   * is what this class used before, and it makes every encrypted packet undecryptable here.
   */
  private readonly keyBytes: Buffer;
  private readonly enc: ReturnType<typeof createCipheriv>;
  private readonly dec: ReturnType<typeof createDecipheriv>;
  private sendCounter = 0;
  private recvCounter = 0;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new RangeError(`session key must be 32 bytes, got ${key.length}`);
    this.keyBytes = key;
    const iv = Buffer.concat([key.subarray(0, 12), Buffer.from([0x00, 0x00, 0x00, 0x02])]);
    this.enc = createCipheriv('aes-256-ctr', key, iv);
    this.dec = createDecipheriv('aes-256-ctr', key, iv);
  }

  /** Input and output both start with the clear 0xFE batch header. */
  encrypt(data: Uint8Array, _checksum?: boolean): Uint8Array {
    if (!data.length || data[0] !== 0xfe) throw new Error('encrypted payload must start with 0xFE');
    const payload = Buffer.from(data.subarray(1));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64LE(BigInt(this.sendCounter));
    const tag = createHash('sha256').update(counter).update(payload).update(this.keyBytes).digest().subarray(0, 8);
    this.sendCounter += 1;
    const sealed = this.enc.update(Buffer.concat([payload, tag]));
    return new Uint8Array(Buffer.concat([Buffer.from([0xfe]), sealed]));
  }

  /** Input and output both start with the clear 0xFE batch header. */
  decrypt(data: Uint8Array, _checksum?: boolean): Uint8Array {
    if (!data.length || data[0] !== 0xfe) {
      // 入站批次**不一定**都是密文：如果原始字节就是 0xFE 开头，说明服务端这一批没加密，
      // 直接当明文交回去（不动 recvCounter，否则密钥流会跟着错位）。
      if (data.length && data[0] === 0xfe) return data;
      throw new Error(
        `inbound batch is not encrypted: raw=${Buffer.from(data).subarray(0, 8).toString('hex')} len=${data.length} recvCounter=${this.recvCounter}`,
      );
    }
    const sealed = Buffer.from(data.subarray(1));
    if (sealed.length < 8) throw new Error('encrypted packet is too short');
    const plain = this.dec.update(sealed);
    const payload = plain.subarray(0, plain.length - 8);
    const tag = plain.subarray(plain.length - 8);
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64LE(BigInt(this.recvCounter));
    const expect = createHash('sha256').update(counter).update(payload).update(this.keyBytes).digest().subarray(0, 8);
    if (!timingSafeEqual(tag, expect)) {
      throw new Error(
        `decrypt checksum mismatch (desync): recvCounter=${this.recvCounter} len=${data.length} raw=${Buffer.from(data).subarray(0, 8).toString('hex')} plain=${plain.subarray(0, 8).toString('hex')}`,
      );
    }
    this.recvCounter += 1;
    return new Uint8Array(Buffer.concat([Buffer.from([0xfe]), payload]));
  }
}

/** The salt used by the client when it starts a handshake; random per connection. */
export const newSalt = (): Buffer => randomBytes(16);

/**
 * Builds the three-JWT chain a client sends in Login.
 *
 * `identity` is the offline form: every link is signed by the same local key and the
 * first link carries the local public key, which offline servers accept.
 */
/**
 * 自签链，两种形状：
 * - `flat`（**原版服**用）：`[<自签 JWT>]`，JWT 的 payload 直接带 `extraData` / `identityPublicKey`；
 * - 默认（网易用）：外层 JWT 的 payload 里再嵌一层 `chain: [<自签 JWT>]`。
 * 两种服务端认的形状不一样，混用会得到"发完 Login 服务端一声不响"。
 */
export function buildOfflineChain(key: KeyPair, identity: { name: string; uuid: string; xuid?: string }, flat = false): string[] {
  const identityPublicKey = b64spki(key.publicDer);
  const base = {
    identityPublicKey,
    certificateAuthority: true,
    extraData: {
      displayName: identity.name,
      identity: identity.uuid,
      // 离线服拿 XUID 当玩家身份：全空会让第二个连接被判成同一个玩家
      // （BDS 回 `disconnectionScreen.serverIdConflict`）。每次运行给一个唯一值。
      XUID: identity.xuid ?? `2${Array.from(randomBytes(7), (b) => (b % 10).toString()).join('')}`,
      titleId: '896928775',
    },
  };
  const now = Math.floor(Date.now() / 1000);
  const jwt = signJwt(
    { alg: 'ES384', x5u: identityPublicKey },
    { ...base, nbf: now - 60, exp: now + 24 * 3600, iat: now, certificateAuthority: true, randomNonce: b64url(randomBytes(8)) },
    key.privateKey,
  );
  if (flat) return [jwt];
  const chain = signJwt(
    { alg: 'ES384', x5u: identityPublicKey },
    { chain: [jwt], nbf: now - 60, exp: now + 24 * 3600 },
    key.privateKey,
  );
  return [chain];
}

/**
 * The `clientData` JWT: the client's skin and device fingerprint.
 *
 * Field set mirrors gophertunnel's `login.ClientData` as ncbuilder fills it (all fields present,
 * no zero values): a half-empty object makes the server treat the session as a fake client and
 * silently ignore the Login. `SkinData` is RAW RGBA, base64 encoded (64x64x4 bytes), not a PNG.
 */
export interface ClientDataOptions {
  /** Reuse every field of a real client's data (skin geometry, device strings) and only re-sign. */
  template?: Record<string, unknown>;
  displayName: string;
  /** NetEase XUID, e.g. `4b4797f8`. */
  xuid: string;
  /** `host:port` the client is connecting to; the server compares it. */
  serverAddress: string;
  deviceModel?: string;
  deviceId?: string;
  gameVersion?: string;
  clientRandomId?: number;
}

/** 64x64 solid RGBA skin, base64. Deterministic so tests can compare it. */
/**
 * The `SkinResourcePatch` every standard (non-persona) Bedrock skin carries: a base64 JSON object
 * naming the geometry the client should render it with. `geometry.humanoid.custom` is the game's own
 * built-in wide-arm model, so this references an id and ships no asset.
 */
export const HUMAN_SKIN_RESOURCE_PATCH = Buffer.from(
  JSON.stringify({ geometry: { default: 'geometry.humanoid.custom' } }),
  'utf8',
).toString('base64');

export const defaultSkinData = (): string => {
  const rgba = Buffer.alloc(64 * 64 * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 0x3c;
    rgba[i + 1] = 0x8a;
    rgba[i + 2] = 0xb4;
    rgba[i + 3] = 0xff;
  }
  return rgba.toString('base64');
};

export function buildClientDataJwt(key: KeyPair, o: ClientDataOptions): string {
  const base = o.template ? { ...o.template } : {};
  delete base.nbf;
  delete base.exp;
  // Template fields win: a real client's skin geometry, device strings and skin size are what the
  // server validates. Our own values are only defaults for a template-less login.
  const defaults = {
    AnimatedImageData: [],
    ArmSize: 'wide',
    BloomData: '',
    CapeData: '',
    CapeId: '-1',
    CapeImageHeight: 0,
    CapeImageWidth: 0,
    CapeOnClassicSkin: false,
    ClientRandomId: o.clientRandomId ?? Math.floor(Math.random() * 1e15),
    CompatibleWithClientSideChunkGen: true,
    CurrentInputMode: 1,
    DefaultInputMode: 1,
    DeviceModel: o.deviceModel ?? 'Win32',
    DeviceOS: 8, // Win32（实测客户端值）
    DeviceId: o.deviceId ?? randomHexId(),
    // 默认值必须是服务端当前版本：实测 1.25.0 会被 Disconnect(reason=272,
    // "disconnectionScreen.gameVersionMisMatch") 顶回来（租赁服跑的是 1.21.130）。
    GameVersion: o.gameVersion ?? '1.21.130',
    GraphicsMode: 1,
    GuiScale: 0,
    GrowthLevel: 24,
    IsEditorMode: false,
    IsReconnect: false,
    LanguageCode: 'zh_CN',
    MaxViewDistance: 42,
    MemoryTier: 3,
    OverrideSkin: false,
    PersonaPieces: [],
    PersonaSkin: false,
    PieceTintColors: [],
    PlatformOfflineId: '',
    PlatformOnlineId: '',
    PlatformType: 0,
    PremiumSkin: true,
    SelfSignedId: randomUuidString(),
    ServerAddress: o.serverAddress,
    SkinAnimationData: '',
    SkinColor: '#0',
    SkinIID: '-1',
    SkinData: defaultSkinData(),
    SkinGeometryData: '',
    SkinGeometryDataEngineVersion: 'MC4wLjA=',
    // `SkinResourcePatch` 指向游戏自带的几何体。留空时这个玩家只有贴图、没有几何体映射，
    // 玩家列表里就没有可画的头像——服务端也可能因此不把他当成"进全了"的玩家。
    // 这里只是引用 `geometry.humanoid.custom` 这个名字，不附带任何资源包文件。
    SkinResourcePatch: HUMAN_SKIN_RESOURCE_PATCH,
    SkinId: 'Standard_Custom',
    SkinImageHeight: 64,
    SkinImageWidth: 64,
    ThirdPartyName: o.displayName,
    TrustedSkin: true,
    UIProfile: 0,
  };
  const data: Record<string, unknown> = { ...defaults, ...base };
  // 不写 nbf/exp：gdb 抓到的可用客户端（nc）的 clientData JWT 里没有这两个声明，
  // 加上它们会让 skin 段多 76 字节（见 docs/导入器-网易-gdb发射明文.md 的 diff 结果）。
  return signJwt({ alg: 'ES384', x5u: b64spki(key.publicDer) }, data, key.privateKey);
}

const randomHexId = (): string => {
  const b = randomBytes(8);
  return b.toString('hex');
};

const randomUuidString = (): string => {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** Kept for the offline provider: a self-signed chain with a full client data object. */
export function buildSkinJwt(key: KeyPair, name: string, skinBase64: string, width = 64, height = 64): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(
    { alg: 'ES384', x5u: b64spki(key.publicDer) },
    {
      SkinId: `${name}-skin`,
      SkinData: skinBase64,
      SkinImageHeight: height,
      SkinImageWidth: width,
      CapeData: '',
      CapeId: '-1',
      CapeImageHeight: 0,
      CapeImageWidth: 0,
      CapeOnClassicSkin: false,
      ArmSize: 'wide',
      BloomData: '',
      PersonaSkin: false,
      PlatformType: 0,
      PremiumSkin: true,
      AnimatedImageData: [],
      ClientRandomId: Date.now(),
      ServerAddress: '',
      SkinGeometryData: '',
      SkinResourcePatch: HUMAN_SKIN_RESOURCE_PATCH,
      nbf: now - 60,
      exp: now + 24 * 3600,
    },
    key.privateKey,
  );
}
