/**
 * pe-authentication: swap the oauth2 access token for the numeric uid + user-token.
 *
 * The request body is `enc(json)`; the `sign` field is NetEase's own hash over
 * `const_prefix + seed` (ported from ncbuilder `internal/naccount/sign.go`).
 */
import { randomBytes } from 'node:crypto';
import { enc, dec } from './crypto.ts';

const M64 = (1n << 64n) - 1n;
const M32 = 0xffffffffn;

const rotl = (v: bigint, n: number): bigint => ((v << BigInt(n)) | (v >> BigInt(64 - n))) & M64;

const rev32 = (x: number): number => (((x & 0xff) << 24) | ((x & 0xff00) << 8) | ((x & 0xff0000) >> 8) | (x >>> 24)) >>> 0;

/** The custom signature: 4-byte chunks into 64-bit slots, padded with 0xabcde987, 8 mixing rounds. */
export function peSign(message: string): string {
  const data = Buffer.from(message, 'utf8');
  const signs: bigint[] = [];
  for (let i = 0; i < data.length; i += 4) {
    const chunk = Buffer.alloc(4);
    data.copy(chunk, 0, i, Math.min(i + 4, data.length));
    signs.push(BigInt(rev32(chunk.readUInt32LE(0))));
  }
  while (signs.length % 64 !== 0) signs.push(0xabcde987n);

  let a = 0x67452301n;
  let b = 0xefcdab89n;
  let c = 0x98badcfen;
  let d = 0x10325476n;
  const k = [0x655b59c3n, 0x8f0ccc92n, 0xffeff47dn, 0x85845dd1n];
  const s = [4, 7, 11, 3];

  for (let round = 0; round < 8; round++) {
    for (let base = 0; base < signs.length; base += 4) {
      const x6 = signs[base];
      let x5 = c & b;
      const t6 = d & (~b & M64);
      a = (a + k[0]) & M64;
      x5 = t6 | x5;
      const x7 = c & (~d & M64);
      a = (a + x5) & M64;
      x5 = d & b;
      let tmp = c ^ d;
      a = (a + x6) & M64;
      x5 = (x5 | x7) & M64;
      a = rotl(a, s[0]);
      x5 = (k[1] + x5) & M64;
      a = (a + b) & M64;

      const x6b = (a + x6) & M64;
      x5 = (x6b + x5) & M64;
      x5 = rotl(x5, s[1]);
      b = (x5 + b) & M64;

      x5 = (x6b + k[2]) & M64;
      tmp = tmp ^ b;
      const dor = b | d;
      let cn = (x5 + tmp) & M64;
      x5 = (x6b + k[3]) & M64;
      cn = rotl(cn, s[2]);
      cn = (cn + b) & M64;

      let dn = cn ^ dor;
      dn = (x5 + dn) & M64;
      dn = rotl(dn, s[3]);
      dn = (dn + b) & M64;

      a = a & M32;
      b = b & M32;
      c = cn & M32;
      d = dn & M32;
    }
  }

  const out = Buffer.alloc(16);
  out.writeUInt32LE(Number(a & M32), 0);
  out.writeUInt32LE(Number(b & M32), 4);
  out.writeUInt32LE(Number(c & M32), 8);
  out.writeUInt32LE(Number(d & M32), 12);
  return out.toString('base64');
}

export interface PeTemplate {
  host: string;
  path: string;
  const_prefix: string;
  engine_version: string;
  patch_version: string;
  pay_channel: string;
  extra_param: string;
  sa_data: string;
  sauth_json: Record<string, unknown>;
  headers?: Record<string, string>;
}

export interface PeResult {
  uid: string;
  token: string;
  raw: Record<string, unknown>;
}

const randomUuid = (): string => {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const randomHex = (n: number): string => randomBytes(n).toString('hex');

/** The udid has to be the same across mpay and pe-authentication, or the fingerprint tears. */
function renderSAData(template: PeTemplate, udid: string): string {
  if (!template.sa_data || !udid) return template.sa_data;
  try {
    const parsed = JSON.parse(template.sa_data) as Record<string, unknown>;
    parsed.udid = udid;
    parsed.first_udid = udid;
    return JSON.stringify(parsed);
  } catch {
    return template.sa_data;
  }
}

export interface PeAuthOptions {
  template: PeTemplate;
  sdkuid: string;
  mpayToken: string;
  accessToken: string;
  deviceId: string;
  udid: string;
  /** The public address the client reports; empty when unknown. */
  clientIp?: string;
}

export async function peAuth(o: PeAuthOptions): Promise<PeResult> {
  const sauth: Record<string, unknown> = { ...o.template.sauth_json };
  sauth.sdkuid = o.sdkuid;
  sauth.sessionid = o.mpayToken;
  sauth.access_token = o.accessToken;
  sauth.client_login_sn = randomHex(16);
  sauth.deviceid = o.deviceId;
  sauth.udid = o.udid;
  sauth.ip = o.clientIp ?? '';
  sauth.aim_info = JSON.stringify({ aim: o.clientIp ?? '', country: 'CN', tz: '+0800', tzid: 'Asia\/Shanghai', celluar_ip: '', operator: '46011', is_vpn_enabled: false });
  sauth.get_access_token = '1';
  sauth.is_unisdk_guest = 0;
  sauth.sdklog = '';

  const seed = randomUuid();
  const message = o.template.const_prefix + seed;
  const body = JSON.stringify({
    engine_version: o.template.engine_version,
    extra_param: o.template.extra_param || 'extra',
    message,
    patch_version: o.template.patch_version,
    pay_channel: o.template.pay_channel,
    sa_data: renderSAData(o.template, o.udid),
    sauth_json: sauth,
    seed,
    sign: peSign(message),
  });
  const res = await fetch(`https://${o.template.host}${o.template.path}`, {
    method: 'POST',
    headers: {
      'content-type': o.template.headers?.['content-type'] ?? 'application/json',
      'user-agent': o.template.headers?.['user-agent'] ?? 'libhttpclient/1.0.0.0',
    },
    body: enc(body),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`pe-authentication HTTP ${res.status}: ${text.slice(0, 200)}`);
  const plain = dec(text);
  const out = JSON.parse(plain) as { code?: number; message?: string; uid?: unknown; token?: string; entity?: Record<string, unknown> };
  const entity = out.entity ?? {};
  const uid = String(out.uid ?? entity.entity_id ?? entity.uid ?? '');
  const token = String(out.token ?? entity.token ?? '');
  if (!uid || !token) throw new Error(`pe-authentication 没给 uid/token：${out.message ?? plain.slice(0, 200)}`);
  return { uid, token, raw: out };
}
