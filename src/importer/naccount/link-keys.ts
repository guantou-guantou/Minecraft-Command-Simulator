/**
 * The two RSA keys of the link handshake.
 *
 * The server's public key is the one the client encrypts its random key with; it is public and kept here.
 * The matching private key (the one that decrypts the server's answer) is NOT part of this repository: the user
 * provides it at run time, from one of these places (first match wins):
 *   1. `NC_LINK_PRIVATE_KEY`      the key itself (PEM, or base64 of the DER)
 *   2. `NC_LINK_KEY_FILE`         path to a file holding it
 *   3. `<state dir>/link-private-key`   (the app keeps it encrypted and hands it over through the first way)
 */
import { createPrivateKey, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from '../state.ts';

export const LINK_SERVER_PUB_B64 =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArht9ioo6tc3Z7On/80iYjNI+HpxnEpSc0tXC9JLykvwkxluZiLPrlvO6sgkkPsQMBXudGRu335dBCVdwfMefY7wswrQG51U+Nw3xfSSRgSptNV8PcmNjh6EYAluRSy7AZLcWc6+qJ6fJFOeABGYxNwMVvbpDC0R+t7BtcmQCk+4uXP2dsRjJSs6ALlfT7iEs8IL7iRfu1IvomTAc6eJarStgxEBTWdV/d2XfoIshbNYQ9ziBk0iWzHoI15UXFWLL+jZwhQYwzB0f+ilckgFT0IFKU4msUUQ7io4CBY2iI1G0BnSQYwpm84WR0HrgKL7uoxtJQ98iPk2GbZgWFv1OTwIDAQAB';

export const LINK_KEY_MISSING = '缺少链接握手的私钥：它不随程序发布，请在导入面板里导入密钥文件（或设置 NC_LINK_PRIVATE_KEY / NC_LINK_KEY_FILE）。';

const parsePrivateKey = (text: string): KeyObject => {
  const trimmed = text.trim();
  if (trimmed.includes('BEGIN')) return createPrivateKey(trimmed);
  const der = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64');
  for (const type of ['pkcs1', 'pkcs8'] as const) {
    try {
      return createPrivateKey({ key: der, format: 'der', type });
    } catch {
      /* try the other encoding */
    }
  }
  throw new Error('链接握手私钥的格式不对（需要 PEM，或 DER 的 base64，PKCS#1 或 PKCS#8）');
};

export const loadLinkPrivateKey = (): KeyObject => {
  const inline = process.env.NC_LINK_PRIVATE_KEY;
  if (inline) return parsePrivateKey(inline);
  const file = process.env.NC_LINK_KEY_FILE || join(stateDir(), 'link-private-key');
  if (existsSync(file)) return parsePrivateKey(readFileSync(file, 'utf8'));
  throw new Error(LINK_KEY_MISSING);
};
