import path from 'node:path';
import fs from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { emptyResult, generateProject, type BuildProgress, type BuildResult, type BuildTools } from './generate.ts';
import { loadProject } from './node.ts';
import { hash, publish } from './output.ts';

export type { BuildProgress, BuildResult };

const tools: BuildTools = {
  hash,
  bdx: (content) => Buffer.concat([Buffer.from('BD@'),brotliCompressSync(content,{params:{[constants.BROTLI_PARAM_QUALITY]:6}})]),
};

export function buildProject(input: string, expected?: { raw: string; files: Record<string,string> },
  progress?: (event: BuildProgress) => boolean | void): BuildResult {
  const start = Date.now();
  const result = emptyResult();
  const step = (phase: BuildProgress['phase'], detail = '') =>
    progress?.({phase,detail,ms:Date.now()-start});
  try {
    step('load','mcsim.json');
    const dir = fs.statSync(input).isDirectory();
    if (!dir && path.basename(input) !== 'mcsim.json') throw Error('请选择项目目录');
    const root = fs.realpathSync(dir ? input : path.dirname(input));
    const configPath = path.join(root,'mcsim.json');
    if (fs.lstatSync(configPath).isSymbolicLink()) throw Error('配置不能是符号链接');
    const raw = fs.readFileSync(configPath,'utf8');
    const loaded = loadProject(root)!;
    if (fs.readFileSync(configPath,'utf8')!==raw) throw Error('配置已变化，请重试');
    const made = generateProject({ raw, ...loaded }, expected, tools, result, step);
    if (!made) return result;
    const { files, inputs, info } = made;
    step('verify', String(files.size));
    for (const [name, digest] of Object.entries(inputs)) {
      const current = fs.readFileSync(path.join(root,name),'utf8');
      if (hash(name === 'mcsim.json' ? current : current.replace(/^\uFEFF/,'')) !== digest) throw Error('构建期间源码发生变化 ' + name);
    }
    // No filesystem writes before the worker has claimed the publication lock.
    if (step('publish', result.outDir) === false) {
      result.cancelled = true;
      return result;
    }
    result.receipt = publish(root,result.outDir,files,info);
    result.ok = true;
  } catch (e) {
    result.problems.push({file:'mcsim.json',line:result.outDir?1:0,message:(e as Error).message});
  } finally { result.ms = Date.now()-start; }
  return result;
}
export { publish, readReceipt, safeJoin, hash } from './output.ts';
export { previewOutput } from './preview.ts';
export { configOf } from './project.ts';
