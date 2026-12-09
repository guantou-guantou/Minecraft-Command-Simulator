/**
 * The login chain a NetEase rental server accepts.
 *
 * The server verifies exactly three things: the signature of t1, the signature of t2, and
 * that `t2.identityPublicKey` equals the public key the Login packet declares. It does not
 * call back to NetEase to check who issued the chain - so a self-signed chain works, as
 * ncbuilder's `internal/auth/chain.go` states and as its users' imports demonstrate.
 *
 * Two details that must be right:
 *   - `extraData.uid` is a NUMBER; a string is rejected.
 *   - ES384 JWT signatures are r||s, 48 bytes each (Node's ieee-p1363 encoding).
 */
import { b64spki, b64url, signJwt, type KeyPair } from '../net/crypto.ts';

export interface NeteaseIdentity {
  /** Numeric uid, as a string; written into the chain as a number. */
  uid: string;
  displayName: string;
  /** Account XUID as the 8 hex digits the client puts in extraData (e.g. `4b4797f8`). */
  xuid?: string;
  /** Client build strings the rental server fingerprints. */
  engineVersion?: string;
  patchVersion?: string;
  /** Internal server_id (not the 8-digit rental number); empty for a network server. */
  serverId?: string;
  /** Client fingerprint fields the server may compare. */
  env?: string;
  platform?: string;
  /** Drops env/platform (a control experiment ncbuilder supports through NC_CHAIN_OMIT_META). */
  omitMeta?: boolean;
  /** Token seconds; ncbuilder uses 24 h with an hour of clock tolerance. */
  lifetimeSeconds?: number;
}

export interface NeteaseChain {
  chain: string[];
  publicKey: string;
  extraData: Record<string, unknown>;
}

export const NET_EASE_TITLE_ID = '896928775';

/** Fingerprint values taken from a real `c1.25.0` client chain. */
export const DEFAULT_ENGINE_VERSION = '3.10.5.301327';
export const DEFAULT_PATCH_VERSION = '3.10.22.302864';

/**
 * The identity object a real client puts in the chain (captured 2026-12):
 *
 *   XUID      "4b4797f8"                     8 hex digits, NOT 10000000+uid
 *   identity  "00000000-0000-4000-8000-00004b4797f8"
 *   netease_sid "<server_id>"                no ":RentalGame" suffix; game_type carries that
 *   env "obt", platform "pe", os_name "android", bit "64",
 *   game_type "RentalGame", engineVersion/patchVersion as above, version 2
 *
 * There is no titleId in a NetEase chain.
 */
export function neteaseExtraData(id: NeteaseIdentity): Record<string, unknown> {
  const uid = BigInt(id.uid);
  const xuid = id.xuid ?? (10000000n + uid).toString(16).padStart(8, '0');
  const extra: Record<string, unknown> = {
    XUID: xuid,
    identity: `00000000-0000-4000-8000-${xuid.padStart(12, '0').slice(-12)}`,
    displayName: id.displayName,
    uid: Number(uid),
    version: 2,
  };
  if (id.serverId) {
    extra.netease_sid = id.serverId;
    extra.game_type = 'RentalGame';
  } else {
    extra.netease_sid = `${id.uid}:NetworkGame`;
  }
  if (!id.omitMeta) {
    extra.env = id.env ?? 'obt';
    extra.platform = id.platform ?? 'pe';
    extra.engineVersion = id.engineVersion ?? DEFAULT_ENGINE_VERSION;
    extra.patchVersion = id.patchVersion ?? DEFAULT_PATCH_VERSION;
    extra.os_name = 'android';
    extra.bit = '64';
  }
  return extra;
}

export function buildNeteaseChain(key: KeyPair, id: NeteaseIdentity): NeteaseChain {
  if (!/^\d+$/.test(id.uid)) throw new Error(`uid must be numeric, got ${JSON.stringify(id.uid)}`);
  const publicKey = b64spki(key.publicDer);
  const now = Math.floor(Date.now() / 1000);
  const nbf = now - 3600;
  const exp = now + (id.lifetimeSeconds ?? 86400);
  const extraData = neteaseExtraData(id);
  // No `typ`: the client that works against these servers emits only alg + x5u.
  const header = { alg: 'ES384', x5u: publicKey };
  const t1 = signJwt(header, { iss: 'NetEase', nbf, exp, identityPublicKey: publicKey }, key.privateKey);
  const t2 = signJwt(header, { iss: 'NetEase', nbf, exp, identityPublicKey: publicKey, extraData }, key.privateKey);
  // The client prepends its own token (gophertunnel login.Encode does the same), giving a
  // three-token chain: [client, t1, t2].
  const client = signJwt(header, { nbf, exp, identityPublicKey: publicKey, certificateAuthority: true }, key.privateKey);
  return { chain: [client, t1, t2], publicKey, extraData };
}
