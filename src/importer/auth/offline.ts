/**
 * Offline identity: a locally generated P-384 key signs its own chain.
 *
 * This is what "no account" mode uses. It works on standard Bedrock servers started with
 * `online-mode=false`; the NetEase rental server does not accept it (see `auth/netease.ts`).
 */
import { buildOfflineChain, buildSkinJwt, generateIdentityKey, type KeyPair } from '../net/crypto.ts';
import { DEFAULT_SKIN_BASE64, DEFAULT_SKIN_HEIGHT, DEFAULT_SKIN_WIDTH } from './skin.ts';
import type { AuthProvider, Identity } from './types.ts';

export interface OfflineOptions {
  name?: string;
  uuid?: string;
  key?: KeyPair;
  skinBase64?: string;
}

export class OfflineAuth implements AuthProvider {
  readonly kind = 'offline';
  private key: KeyPair;
  readonly name: string;
  readonly uuid: string;

  private readonly o: OfflineOptions;

  constructor(options: OfflineOptions = {}) {
    this.o = options;
    this.key = options.key ?? generateIdentityKey();
    this.name = options.name ?? 'Importer';
    this.uuid = options.uuid ?? randomUuid();
  }

  get publicKey() {
    return this.key;
  }

  async login(): Promise<Identity> {
    return {
      chain: buildOfflineChain(this.key, { name: this.name, uuid: this.uuid }),
      clientData: buildSkinJwt(
        this.key,
        this.name,
        this.o.skinBase64 ?? DEFAULT_SKIN_BASE64,
        DEFAULT_SKIN_WIDTH,
        DEFAULT_SKIN_HEIGHT,
      ),
      displayName: this.name,
      uuid: this.uuid,
      xuid: '',
    };
  }
}

export const randomUuid = (): string => {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20)}`;
};
