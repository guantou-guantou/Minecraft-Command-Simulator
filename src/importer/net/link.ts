/**
 * The link between the RakNet session and single Bedrock packets: batch framing plus,
 * once the handshake is done, encryption.
 */
import { decodeBatch, encodeBatch, type BatchOptions } from './batch.ts';
import type { SessionCipher } from './crypto.ts';

export interface Link {
  send(...packets: Uint8Array[]): void;
  /** 运行中切换批次头形式（协商压缩前后不一样）。 */
  setBatchOptions?(o: Partial<BatchOptions>): void;
  onPackets(cb: (packets: Uint8Array[]) => void): void;
  close(): void;
}

export interface RawChannel {
  send(payload: Uint8Array): void;
  onPayload(cb: (payload: Uint8Array) => void): void;
  close(): void;
}

export interface LinkOptions extends BatchOptions {
  /** Trailing SHA-256 checksum on encrypted packets. Off for protocol versions before 1.16.100. */
  checksum?: boolean;
}

export class BedrockLink implements Link {
  private cipher: SessionCipher | null = null;
  private readonly listeners: ((packets: Uint8Array[]) => void)[] = [];

  private readonly raw: RawChannel;
  private readonly o: LinkOptions;

  constructor(raw: RawChannel, options: LinkOptions = {}) {
    this.raw = raw;
    this.o = options;
    raw.onPayload((payload) => this.receive(payload));
  }

  send(...packets: Uint8Array[]) {
    for (const p of packets) this.raw.send(this.wrap(encodeBatch([p], this.o)));
  }

  /** Sends several packets in one batch, which is what the importer does to stay under the rate limit. */
  sendBatch(packets: Uint8Array[]) {
    if (!packets.length) return;
    this.raw.send(this.wrap(encodeBatch(packets, this.o)));
  }

  onPackets(cb: (packets: Uint8Array[]) => void) {
    this.listeners.push(cb);
  }

  close() {
    this.raw.close();
  }

  /** 协商出压缩算法之后，批次头要改回"带压缩字节"的形式。 */
  setBatchOptions(o: Partial<BatchOptions>) {
    Object.assign(this.o, o);
  }

  enableEncryption(cipher: SessionCipher) {
    this.cipher = cipher;
  }

  get encrypted() {
    return this.cipher !== null;
  }

  private wrap(batch: Uint8Array): Uint8Array {
    return this.cipher ? this.cipher.encrypt(batch, this.o.checksum ?? true) : batch;
  }

  private receive(payload: Uint8Array) {
    // 1~2 字节的负载不可能是合法批次（原版服偶尔会把控制包当数据递上来），直接跳过。
    if (payload.length < 2) return;
    let plain = payload;
    if (this.cipher) {
      try {
        plain = this.cipher.decrypt(payload, this.o.checksum ?? true);
      } catch (err) {
        throw new Error(`could not decrypt a packet from the server: ${(err as Error).message}`);
      }
    }
    const { packets } = decodeBatch(plain);
    for (const cb of this.listeners) cb(packets);
  }
}
