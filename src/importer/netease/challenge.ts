/**
 * The post-join challenges a NetEase rental server sends on the PyRpc channel.
 *
 * Miss one and the session is dropped a few seconds later:
 *
 *   S2CHeartBeat          -> C2SHeartBeat      (else Disconnect reason=110)
 *   GetStartType [content]-> SetStartType [answer]  (content is AES-128-CBC hex, decoded here)
 *   GetMCPCheckNum [a,[b]]-> SetMCPCheckNum [answer]  (answer computed by netease/mcp.ts)
 *   SetOwnerId            -> no reply
 *
 * The AES keys come from the NetEase client, each byte XORed with 0x7c; the key index is the
 * high nibble of the last byte of the challenge blob.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** 16 keys, as stored by ncbuilder `internal/netease/challenge.go` (already XORed with 0x7c at load). */
export const NETEASE_KEY_HEX = [
  '1C8D9CAD811F2F1E3F7B3B5D208DBE83',
  '96271EAE017F444B342EB8C53AE106BA',
  '6B5FF1292C60237E776923CF4C49ED9A',
  'F020969C883F9C7ADC2C5A130FD1A9CC',
  '607EB25E875E8C9B5C1C5D08648F2D8F',
  'E67D0B4397CCB39C97A78F03315FBE03',
  '3F8F5F7CC35950BF5C9E2B56B20A1F1B',
  '7B8D1D7D674D7D8D917F7D0F2A4D9B48',
  '78289B0C06234B2A2A7D9D7C3C1C1CD3',
  '180928C6AF6C703FBD1A1C8C7EB06C8F',
  '9D2B5D4D0C843E445C4E2A3E19CCCC3F',
  'ED33B9EF6DCC3D2D45428AF516F80A4A',
  '7B6CBC5C215E3E4B7E2F5F5A206823DD',
  '7932137D6A2E1B7E204D6D891ED55D95',
  '0E516BF59BEE9EB6712F5E5D63AC89D2',
  'ED8BBB2D808A0D8F353F3F7B0E486BE5',
] as const;

export const NETEASE_KEYS: readonly Buffer[] = NETEASE_KEY_HEX.map((hex) => {
  const b = Buffer.from(hex, 'hex');
  for (let i = 0; i < b.length; i++) b[i] ^= 0x7c;
  return b;
});

export const Challenge = {
  heartbeatS2C: 'S2CHeartBeat',
  heartbeatC2S: 'C2SHeartBeat',
  getStartType: 'GetStartType',
  setStartType: 'SetStartType',
  getCheckNum: 'GetMCPCheckNum',
  setCheckNum: 'SetMCPCheckNum',
  setOwnerId: 'SetOwnerId',
} as const;

/** Decodes a GetStartType payload: 16 byte IV, ciphertext, one trailing key-index byte. */
export function neteaseDec(content: string): string {
  const raw = Buffer.from(content.trim(), 'hex');
  if (raw.length < 33) throw new RangeError(`challenge content is ${raw.length} bytes, expected at least 33`);
  const iv = raw.subarray(0, 16);
  const tail = raw[raw.length - 1];
  const ciphertext = raw.subarray(16, raw.length - 1);
  if (ciphertext.length % 16 !== 0) throw new RangeError(`ciphertext is ${ciphertext.length} bytes, not a multiple of 16`);
  const key = NETEASE_KEYS[(tail >> 4) & 0x0f];
  const decipher = createDecipheriv('aes-128-cbc', key, iv);
  decipher.setAutoPadding(false);
  const out = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return out.replace(/[\0\n\r]+$/, '');
}


const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const randomBase62 = (length: number): string => {
  const out: string[] = [];
  const bytes = randomBytes(length);
  for (let i = 0; i < length; i += 1) out.push(BASE62[bytes[i] % BASE62.length]);
  return out.join('');
};

/**
 * Builds the SetStartType answer the official client sends back.
 *
 * The challenge is IV (16) + AES-128-CBC ciphertext + key-index byte. Its plaintext is
 * a 36-character server session string followed by a 16-character nonce. The reply is a
 * fresh AES-128-CBC blob, not the decrypted text: IV (16) + ciphertext + key-index byte,
 * with plaintext `uid + session-string + client-nonce`. The raw blob is hex-encoded.
 *
 * Both official captures (2026-12-17 and 2026-12-18) show this exact shape:
 * challenge plaintext = 36-char session + 16-char nonce; reply plaintext = uid + same
 * 36-char session + a fresh 16-char nonce. The client may pick any key index; the low
 * nibble of the trailing byte stays 4.
 */
export function neteaseStartTypeAnswer(content: string, uid: string): string {
  const raw = Buffer.from(content.trim(), 'hex');
  if (raw.length < 33) throw new RangeError(`StartType content is ${raw.length} bytes, expected at least 33`);
  const iv = raw.subarray(0, 16);
  const ciphertext = raw.subarray(16, raw.length - 1);
  const tail = raw[raw.length - 1];
  if (ciphertext.length % 16 !== 0) throw new RangeError(`StartType ciphertext is ${ciphertext.length} bytes, not a multiple of 16`);
  const decipher = createDecipheriv('aes-128-cbc', NETEASE_KEYS[(tail >> 4) & 0x0f], iv);
  decipher.setAutoPadding(false);
  const decoded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const plain = decoded.toString('utf8').replace(/[\0\n\r]+$/, '');
  // The last 16 chars are the server nonce; the reply replaces them with a client nonce.
  const session = plain.length >= 16 ? plain.slice(0, -16) : plain;
  const response = Buffer.from(`${uid}${session}${randomBase62(16)}`, 'utf8');
  const padded = Buffer.concat([response, Buffer.alloc((16 - (response.length % 16)) % 16)]);
  const keyIndex = randomBytes(1)[0] & 0x0f;
  const responseIv = Buffer.from(randomBase62(16), 'utf8');
  const cipher = createCipheriv('aes-128-cbc', NETEASE_KEYS[keyIndex], responseIv);
  cipher.setAutoPadding(false);
  const responseCipher = Buffer.concat([cipher.update(padded), cipher.final()]);
  return Buffer.concat([responseIv, responseCipher, Buffer.from([(keyIndex << 4) | (tail & 0x0f)])]).toString('hex');
}

export type ChallengeAction =
  | { kind: 'reply'; name: string; value: unknown }
  | { kind: 'check-num'; first: string; second: string }
  | { kind: 'none'; name: string };

const asString = (v: unknown): string => (typeof v === 'string' ? v : v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : '');

/** Decides what to do with an inbound PyRpc value. */
export function handleChallenge(value: unknown, options: { uid?: string } = {}): ChallengeAction {
  if (!Array.isArray(value) || value.length < 2) return { kind: 'none', name: '' };
  const name = asString(value[0]);
  const args = Array.isArray(value[1]) ? value[1] : [];
  switch (name) {
    case Challenge.heartbeatS2C:
      return { kind: 'reply', name: Challenge.heartbeatC2S, value: [Challenge.heartbeatC2S, value[1], null] };
    case Challenge.getStartType: {
      const content = asString(args[0]);
      try {
        const answer = options.uid ? neteaseStartTypeAnswer(content, options.uid) : neteaseDec(content);
        return { kind: 'reply', name: Challenge.setStartType, value: [Challenge.setStartType, [answer], null] };
      } catch {
        return { kind: 'none', name };
      }
    }
    case Challenge.getCheckNum: {
      const first = asString(args[0]);
      const inner = Array.isArray(args[1]) ? args[1] : [];
      return { kind: 'check-num', first, second: asString(inner[0]) };
    }
    default:
      return { kind: 'none', name };
  }
}

/** `["SetMCPCheckNum", answer, nil]` — the answer list is the RPC argument list, not wrapped again. */
export const checkNumReply = (answer: unknown): unknown => [Challenge.setCheckNum, answer, null];
