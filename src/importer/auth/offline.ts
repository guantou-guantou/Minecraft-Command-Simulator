/**
 * Offline identity: a locally generated P-384 key signs its own chain.
 *
 * This is what "no account" mode uses. It works on standard Bedrock servers started with
 * `online-mode=false`; the NetEase rental server does not accept it (see `auth/netease.ts`).
 */
import { buildClientDataJwt, buildOfflineChain, buildSkinJwt, generateIdentityKey, type KeyPair } from '../net/crypto.ts';
import { DEFAULT_SKIN_BASE64, DEFAULT_SKIN_HEIGHT, DEFAULT_SKIN_WIDTH } from './skin.ts';
import type { AuthProvider, Identity } from './types.ts';

export interface OfflineOptions {
  name?: string;
  uuid?: string;
  key?: KeyPair;
  skinBase64?: string;
  /** 平铺自签链（原版服要这个形状；网易要嵌套的，默认嵌套）。`NC_OFFLINE_FLAT=1` 可覆盖。 */
  flatChain?: boolean;
  /**
   * clientData 模板（真实客户端的皮肤字段）。原版服会校验皮肤，占位皮肤会被
   * `disconnectionScreen.invalidSkin` 顶回来，这时候要喂一份真的。
   */
  template?: Record<string, unknown>;
}

/**
 * 只借模板里的皮肤字段：设备/客户端那套身份字段必须每次重新随机，
 * 否则原版服会把两个连接当成同一个客户端（`disconnectionScreen.serverIdConflict`）。
 */
const uniqueInstall = (template: Record<string, unknown>): Record<string, unknown> => {
  const out = { ...template };
  for (const key of ['DeviceId', 'SelfSignedId', 'ClientRandomId', 'PlayFabId', 'PlatformOfflineId', 'PlatformOnlineId', 'SkinId']) {
    delete out[key];
  }
  return out;
};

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
      chain: buildOfflineChain(this.key, { name: this.name, uuid: this.uuid }, this.o.flatChain ?? process.env.NC_OFFLINE_FLAT === '1'),
      clientData: this.o.template
        ? buildClientDataJwt(this.key, { displayName: this.name, xuid: '', serverAddress: '', template: uniqueInstall(this.o.template) })
        : buildSkinJwt(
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
