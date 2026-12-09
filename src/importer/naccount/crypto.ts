/**
 * Crypto used by NetEase's account gateway (ported from ncbuilder `internal/naccount`).
 *
 *   enc/dec   AES-CBC over a 16-key table whose index rides in the last byte's high nibble
 *   tok17     the `user-token` header
 *   chacha8   the link session stream cipher (8 rounds, fixed nonce)
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { NETEASE_KEYS } from '../netease/challenge.ts';

export const GATEWAY_SALT = '0eGsBkhl';

export const md5Hex = (s: string): string => createHash('md5').update(s).digest('hex');

/** hex(iv + AES-CBC(body+iv) + [idx<<4|0x0C]) */
export function enc(content: string): string {
  // No trailing newline: the signature covers exactly this text, and the working client
  // encrypts the signed bytes. (Go's variant appends "\n" on both sides; mixing the two
  // makes the signature disagree with the decrypted body.)
  const text = content;
  const iv = randomBytes(16);
  const idx = randomBytes(1)[0] % NETEASE_KEYS.length;
  let plain = Buffer.concat([Buffer.from(text, 'utf8'), iv]);
  const pad = plain.length % 16;
  if (pad !== 0) plain = Buffer.concat([plain, Buffer.alloc(16 - pad)]);
  const cipher = createCipheriv('aes-128-cbc', NETEASE_KEYS[idx], iv);
  cipher.setAutoPadding(false);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, body, Buffer.from([((idx << 4) | 0x0c) & 0xff])]).toString('hex');
}

/** Inverse of `enc`; returns the balanced JSON object found in the plaintext. */
export function dec(hexText: string): string {
  const raw = Buffer.from(hexText.trim(), 'hex');
  if (raw.length < 18) throw new RangeError(`response too short: ${raw.length} bytes`);
  const iv = raw.subarray(0, 16);
  const ciphertext = raw.subarray(16, raw.length - 1);
  const idx = (raw[raw.length - 1] >> 4) & 0x0f;
  const key = NETEASE_KEYS[idx];
  const decipher = createDecipheriv('aes-128-cbc', key, iv);
  decipher.setAutoPadding(false);
  const out = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  let depth = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] === '{') depth++;
    else if (out[i] === '}') {
      depth--;
      if (depth === 0) return out.slice(0, i + 1);
    }
  }
  return out.replace(/[\0\n]+$/, '');
}

/** The `user-token` header: md5(first+content+salt+path), 12 bytes mixed, base64 + "1". */
export function tok17(first: string, path: string, content: string): string {
  const sum = Buffer.from(md5Hex(first + content + GATEWAY_SALT + path), 'hex');
  const raw = Buffer.from(sum.toString('hex'), 'utf8');
  for (let i = 0; i < 12 && i + 1 < raw.length; i++) {
    raw[i] ^= ((raw[i] & 0x03) << 6) | ((raw[i + 1] & 0xfc) >> 2);
  }
  let out = `${raw.subarray(0, 12).toString('base64')}1`;
  out = out.replace(/\+/g, 'm').replace(/\//g, 'o');
  return out;
}

/** ChaCha8 with the link session's fixed nonce (12 bytes "163 NetEase\n"). */
const LINK_NONCE = Buffer.from('163 NetEase\n', 'utf8');

export class ChaCha8 {
  private key: Buffer;
  private ctr = 0;
  private buf: Buffer = Buffer.alloc(0);

  constructor(key: Buffer) {
    if (key.length !== 32) throw new RangeError(`chacha key must be 32 bytes, got ${key.length}`);
    this.key = key;
  }

  crypt(data: Buffer): Buffer {
    const out = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i++) {
      if (this.buf.length === 0) {
        this.buf = Buffer.from(this.block());
        this.ctr++;
      }
      out[i] = data[i] ^ this.buf[0];
      this.buf = this.buf.subarray(1);
    }
    return out;
  }

  private block(): Buffer {
    const s = new Uint32Array(16);
    s[0] = 0x61707865;
    s[1] = 0x3320646e;
    s[2] = 0x79622d32;
    s[3] = 0x6b206574;
    for (let i = 0; i < 8; i++) s[4 + i] = this.key.readUInt32LE(i * 4);
    s[12] = this.ctr;
    for (let i = 0; i < 3; i++) s[13 + i] = LINK_NONCE.readUInt32LE(i * 4);
    const x = Uint32Array.from(s);
    for (let r = 0; r < 4; r++) {
      qr(x, 0, 4, 8, 12);
      qr(x, 1, 5, 9, 13);
      qr(x, 2, 6, 10, 14);
      qr(x, 3, 7, 11, 15);
      qr(x, 0, 5, 10, 15);
      qr(x, 1, 6, 11, 12);
      qr(x, 2, 7, 8, 13);
      qr(x, 3, 4, 9, 14);
    }
    const out = Buffer.alloc(64);
    for (let i = 0; i < 16; i++) out.writeUInt32LE((x[i] + s[i]) >>> 0, i * 4);
    return out;
  }
}

const qr = (x: Uint32Array, a: number, b: number, c: number, d: number) => {
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] ^= x[a];
  x[d] = ((x[d] << 16) | (x[d] >>> 16)) >>> 0;
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] ^= x[c];
  x[b] = ((x[b] << 12) | (x[b] >>> 20)) >>> 0;
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] ^= x[a];
  x[d] = ((x[d] << 8) | (x[d] >>> 24)) >>> 0;
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] ^= x[c];
  x[b] = ((x[b] << 7) | (x[b] >>> 25)) >>> 0;
};

/** Little-endian varint used by the link framing. */
export const varintBytes = (n: number): Buffer => {
  const out: number[] = [];
  let v = n;
  while (v >= 128) {
    out.push((v & 0xff) | 0x80);
    v >>= 7;
  }
  out.push(v);
  return Buffer.from(out);
};

/**
 * The `user-token` header as the working Python client computes it
 * (`proto/netease.py: calculate_dynamic_token`) and sends it RAW (17 chars).
 *
 * Their v17 capture nailed this: raw -> code 0, hex (34 chars) -> code 10 "请先登录".
 * The mixing is a 6-bit rotate of the md5 bits XORed back into the digest.
 */
export function dynamicToken(path: string, content: string, token: string): string {
  const digest = Buffer.from(md5Hex(token) + content + GATEWAY_SALT + path.replace(/\?+$/, ''), 'utf8');
  const sum = createHash('md5').update(digest).digest();
  const hex = sum.toString('hex');
  const bits = [...hex].map((c) => parseInt(c, 16).toString(2).padStart(4, '0')).join('');
  const rotated = bits.slice(6) + bits.slice(0, 6);
  const out = Buffer.alloc(sum.length);
  for (let i = 0; i < sum.length; i++) {
    const section = rotated.slice(i * 8, (i + 1) * 8);
    let val = 0;
    for (let j = 0; j < 8; j++) if (section[7 - j] === '1') val |= 1 << j;
    out[i] = sum[i] ^ val;
  }
  return `${out.toString('base64').slice(0, 16).replace(/\+/g, 'm').replace(/\//g, 'o')}1`;
}
