/**
 * 会话身份：私钥文件、把网关链拼上我们自己的 token、以及链尾公钥校验。
 *
 * 这三件事原来写在 `cli.ts` 里，GUI 走的是同一条链路，所以挪出来共用一份。
 */
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { b64spki, buildClientDataJwt, generateIdentityKey, signJwt } from './net/crypto.ts';
import type { Identity } from './auth/types.ts';

/** An EC P-384 private key in PEM form (the file the bot client keeps next to its credentials). */
export const keyFromPem = (pem: string) => {
  const privateKey = createPrivateKey({ key: pem, format: 'pem' });
  const publicDer = createPublicKeyFromPrivate(privateKey);
  return { publicDer, privateKey };
};

export const loadKey = (path: string) => keyFromPem(readFileSync(path, 'utf8'));

export const createPublicKeyFromPrivate = (privateKey: import('node:crypto').KeyObject): Buffer =>
  createPublicKey(privateKey).export({ type: 'spki', format: 'der' }) as Buffer;

/**
 * Builds the identity the server expects: the gateway chain prefixed with our own token
 * (gophertunnel does the same) plus client data signed by the key the chain ends with.
 */
export const inlineIdentity = (key: ReturnType<typeof generateIdentityKey>, gatewayChain: string[], displayName: string, address: string, template?: Record<string, unknown>): Identity => {
  const first = gatewayChain[0].split('.');
  // x5u lives in the HEADER (first[0]); reading it from the payload silently fell back to our
  // own key, which breaks the chain link and makes the server drop the login immediately.
  const header = JSON.parse(Buffer.from(first[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as { x5u?: string };
  if (!header.x5u) throw new Error('gateway chain has no x5u in its first token header');
  const now = Math.floor(Date.now() / 1000);
  const client = signJwt(
    { alg: 'ES384', x5u: b64spki(key.publicDer) },
    { nbf: now - 3600, exp: now + 6 * 3600, identityPublicKey: header.x5u, certificateAuthority: true },
    key.privateKey,
  );
  const extra = chainExtraOf(gatewayChain);
  return {
    chain: [client, ...gatewayChain],
    clientData: buildClientDataJwt(key, { displayName, xuid: extra.xuid ?? '', serverAddress: address, template }),
    displayName,
    uuid: extra.uuid ?? '',
    xuid: extra.xuid ?? '',
  };
};

export const chainExtraOf = (chain: string[]): { xuid?: string; uuid?: string } => {
  for (const token of chain) {
    const parts = token.split('.');
    if (parts.length !== 3) continue;
    try {
      const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as {
        extraData?: { XUID?: string; identity?: string };
      };
      if (payload.extraData?.XUID) return { xuid: payload.extraData.XUID, uuid: payload.extraData.identity };
    } catch {
      /* skip */
    }
  }
  return {};
};

