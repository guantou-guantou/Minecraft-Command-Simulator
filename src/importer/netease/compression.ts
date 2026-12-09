/**
 * NetEase's batch compression: ONE continuous deflate stream per connection.
 *
 * Vanilla Bedrock compresses every batch on its own and prefixes the algorithm id. The
 * Chinese client does neither: the batches are consecutive pieces of one raw deflate stream
 * (sync-flushed, never closed), and the batch header carries no algorithm byte
 * (`EncodeCompression()` returns 0xff in the gophertunnel fork ncbuilder pins).
 *
 * Consequences, all of which cost ncbuilder a bug each:
 *   - the deflate writer must stay alive for the whole session and only be sync-flushed;
 *     closing it writes an end block and every later batch becomes undecodable;
 *   - the inflater must stay alive too; re-inflating the accumulated history is O(n^2);
 *   - feeding the inflater through a pipe deadlocks, so it is fed directly and drained
 *     after each chunk.
 */
import { createDeflateRaw, createInflateRaw, constants, deflateRawSync, inflateRawSync, type DeflateRaw, type InflateRaw } from 'node:zlib';

export class NeteaseDeflate {
  private out: DeflateRaw;
  private inflate: InflateRaw;
  private outChunks: Buffer[] = [];
  private inChunks: Buffer[] = [];
  private closed = false;

  constructor(level = 6) {
    this.out = createDeflateRaw({ level });
    this.out.on('data', (c: Buffer) => this.outChunks.push(c));
    this.inflate = createInflateRaw();
    this.inflate.on('data', (c: Buffer) => this.inChunks.push(c));
  }

  /** Compresses one batch and returns only the bytes produced by this batch. */
  compress(bytes: Uint8Array): Promise<Uint8Array> {
    if (this.closed) return Promise.reject(new Error('the deflate stream is closed'));
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        this.out.off('error', onError);
        reject(err);
      };
      this.out.once('error', onError);
      this.out.write(bytes);
      this.out.flush(constants.Z_SYNC_FLUSH, () => {
        this.out.off('error', onError);
        // `data` may still be queued behind the flush callback.
        setImmediate(() => resolve(Buffer.concat(this.outChunks.splice(0))));
      });
    });
  }

  /** Feeds one batch into the inflater and returns whatever it produced for it. */
  async decompress(chunk: Uint8Array): Promise<Uint8Array> {
    if (this.closed) throw new Error('the inflate stream is closed');
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.inflate.off('error', onError);
        reject(err);
      };
      this.inflate.once('error', onError);
      this.inflate.write(chunk, () => {
        this.inflate.off('error', onError);
        resolve();
      });
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    return Buffer.concat(this.inChunks.splice(0));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.out.close();
    this.inflate.close();
  }
}

/**
 * 逐批独立压缩 + 32KB 滚动字典（可用实现的做法）。
 *
 * 每个批次都是一个**独立的** raw deflate 流，但压缩时把"之前所有已还原字节的后 32KB"作为
 * 预置字典；解压侧同样用这个字典。连续流模式（上面那个类）在服务端只解到前两三个批就
 * 不再推进——现象正是"资源包栈之后服务端沉默"。
 */
export class NeteaseDeflateIndependent {
  private hist: Buffer = Buffer.alloc(0);

  private remember(bytes: Buffer) {
    this.hist = this.hist.length ? Buffer.concat([this.hist, bytes]) : bytes;
    if (this.hist.length > 32768) this.hist = this.hist.subarray(this.hist.length - 32768);
  }

  async compress(bytes: Uint8Array): Promise<Uint8Array> {
    const dict = this.hist.length ? this.hist : undefined;
    const out = deflateRawSync(Buffer.from(bytes), dict ? { dictionary: dict } : {});
    this.remember(Buffer.from(bytes));
    return new Uint8Array(out);
  }

  async decompress(chunk: Uint8Array): Promise<Uint8Array> {
    const dict = this.hist.length ? this.hist : undefined;
    const out = inflateRawSync(Buffer.from(chunk), dict ? { dictionary: dict } : {});
    this.remember(out);
    return new Uint8Array(out);
  }

  close() {
    this.hist = Buffer.alloc(0);
  }
}
