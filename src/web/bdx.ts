import { brotliDecode, parseDictionary } from './brotli/decode.ts';
import { brotliEncode } from './brotli/encode.ts';
import { bytesOf, gunzip } from './files.ts';

/** A BDX file like the desktop app writes: the `BD@` header and the brotli-compressed content. Checked by reading it back. */
export function bdxFile(content: Uint8Array): Uint8Array<ArrayBuffer> {
  const packed = brotliEncode(content);
  const back = brotliDecode(packed);
  if (back.length !== content.length || !back.every((b, i) => b === content[i])) throw new Error('The BDX file could not be compressed correctly / BDX 压缩校验失败');
  const out = new Uint8Array(3 + packed.length);
  out.set([0x42, 0x44, 0x40]);
  out.set(packed, 3);
  return out;
}

/** Tells a .bdx from a .mcstructure and unpacks a .bdx (`BD@` = brotli, `BDZ` = gzip) to its content. */
export async function decodeStructureFile(bytes: Uint8Array<ArrayBuffer>): Promise<{ kind: 'bdx' | 'mcstructure'; content: Uint8Array }> {
  const head = String.fromCharCode(...bytes.subarray(0, 3));
  if (head === 'BDZ') return { kind: 'bdx', content: await gunzip(bytes.subarray(3)) };
  if (head !== 'BD@') return { kind: 'mcstructure', content: bytes };
  // The dictionary is large, so it is loaded only when a file needs reading.
  const d = await import('./brotli/dictionary.generated.ts');
  return { kind: 'bdx', content: brotliDecode(bytes.subarray(3), parseDictionary(bytesOf(d.DICTIONARY), bytesOf(d.TRANSFORMS))) };
}
