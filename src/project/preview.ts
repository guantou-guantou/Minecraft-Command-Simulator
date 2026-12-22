import fs from 'node:fs';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { hash } from './output.ts';
import { PREVIEW_LIMIT, previewBytes, type OutputScene, type Scene } from './scene-preview.ts';

export type { OutputScene };
export interface ImportArtifact {file:string; digest:string; scene:Scene}

/** Decode published or external structures in an offline worker. No simulation or commands run. */
export function previewOutput(file: string, digest?: string, published?: Scene): OutputScene {
  const limit = PREVIEW_LIMIT;
  if (!/\.(bdx|mcstructure)$/i.test(file)) throw Error('请选择 BDX 或 MCStructure 文件');
  const stat=fs.statSync(file);
  if (!stat.isFile()) throw Error('请选择结构文件');
  if (stat.size > limit) throw Error('结构文件超过 32 MiB，无法预览');
  const bytes = fs.readFileSync(file);
  if (digest !== undefined && hash(bytes) !== digest) throw Error('结构文件已在构建后修改，无法按原清单预览');
  const head=bytes.toString('latin1',0,3);
  const opts={maxOutputLength:limit};
  const content=head==='BD@' ? brotliDecompressSync(bytes.subarray(3),opts)
    : head==='BDZ' ? gunzipSync(bytes.subarray(3),opts) : head==='BDX' ? bytes : null;
  return previewBytes(bytes,content,published);
}
