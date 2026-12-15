import path from 'node:path';
import fs from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';
import { exportAllCommands, exportAllManifest, exportFunctionFiles, functionWarning } from '../export.ts';
import { runTests } from '../engine/testrun.ts';
import { exportScene, exportSceneBlocks, SceneExportError } from '../engine/scene-export.ts';
import { exportMcstructure } from '../nbt/mcstructure.ts';
import { extent3 } from '../engine/extent.ts';
import { prepareBdxCells } from '../bdx/scene.ts';
import { buildBdx } from '../bdx/bdx.ts';
import { parseDimension } from '../language/dimension.ts';
import { DEFAULT_TARGETS } from './project.ts';
import { loadProject } from './node.ts';
import { hash, publish, type Receipt } from './output.ts';

export interface BuildProgress {
  phase: 'load' | 'check' | 'tests' | 'generate' | 'verify' | 'publish';
  detail: string;
  ms: number;
}

export interface BuildResult {
  cancelled?: boolean;
  ok: boolean;
  outDir: string;
  ms: number;
  warnings: string[];
  problems: { file: string; line: number; message: string }[];
  tests: { name: string; passed: boolean }[];
  receipt?: Receipt;
}
export function buildProject(input: string, expected?: { raw: string; files: Record<string,string> },
  progress?: (event: BuildProgress) => boolean | void): BuildResult {
  const start = Date.now();
  const result: BuildResult = { ok:false, outDir:'', ms:0, warnings:[], problems:[], tests:[] };
  const step = (phase: BuildProgress['phase'], detail = '') =>
    progress?.({phase,detail,ms:Date.now()-start});
  const { problems, warnings } = result;
  let report = (line: number, message: string) => { problems.push({file:'mcsim.json',line,message}); };
  try {
    step('load','mcsim.json');
    const dir = fs.statSync(input).isDirectory();
    if (!dir && path.basename(input) !== 'mcsim.json') throw Error('请选择项目目录');
    const root = fs.realpathSync(dir ? input : path.dirname(input));
    const configPath = path.join(root,'mcsim.json');
    if (fs.lstatSync(configPath).isSymbolicLink()) throw Error('配置不能是符号链接');
    const raw = fs.readFileSync(configPath,'utf8');
    const { config, project: p } = loadProject(root)!;
    if (fs.readFileSync(configPath,'utf8')!==raw) throw Error('配置已变化，请重试');
    const { program } = p;
    const { outDir = 'build', targets = DEFAULT_TARGETS, requireTests = false, dimension = 'overworld' } = config.build ?? {};
    result.outDir = outDir;
    step('check', config.entry + ' · ' + p.sources.size);
    const dim = parseDimension(dimension)!;
    const inputs: Record<string,string> = { 'mcsim.json': hash(raw) };
    for (const [name,text] of p.sources) {
      if (name.toLowerCase().startsWith(outDir.toLowerCase()+'/')) throw Error('输出目录包含源码 ' + name);
      inputs[name] = hash(text);
      if (expected && expected.files[name] !== text.replace(/\r\n?/g,'\n')) throw Error('请刷新并保存 ' + name);
    }
    if (expected && expected.raw !== raw) throw Error('配置已变化，请刷新');
    report = (line, message) => {
      const s = p.locate(line);
      problems.push({file:s?.file ?? 'mcsim.json', line:s?.physical ?? 1, message});
    };
    for (const d of p.diagnostics) problems.push({file:d.source.file,line:d.source.physical,message:d.message});
    const occupied = new Map<string,number>();
    const key = (d: string | undefined, pos: number[]) => (d ?? 'overworld') + ':' + pos.join(',');
    for (const b of program.blocks) occupied.set(key(b.dm,b.position), b.line);
    let blocks = 0;
    for (const c of program.chains) for (const n of c.nodes) {
      blocks++;
      const pos = n.pos;
      if (!pos) continue;
      const k = key(c.dm,pos);
      const other = occupied.get(k) ?? program.fills.find(f => (f.dm ?? 'overworld') === (c.dm ?? 'overworld')
        && pos.every((v,i) => v >= f.from[i] && v <= f.to[i]))?.line;
      if (other) report(n.line, '命令方块占位冲突 ' + k + ' · ' + p.label(other));
      occupied.set(k,n.line);
    }
    if (problems.length) return result;
    if (requireTests) {
      step('tests', String(program.tests.length));
      if (!program.tests.length) throw Error('requireTests 已启用，未找到测试');
      for (const t of runTests(program)) {
        result.tests.push({name:t.name,passed:t.passed});
        for (const f of t.failures) report(f.line, t.name + ' · ' + f.message);
      }
      if (problems.length) return result;
    }
    const files = new Map<string,Uint8Array>(), names = new Set<string>();
    const put = (name:string, content:string | Uint8Array) => {
      if (names.has(name.toLowerCase())) throw Error('产物名称冲突 ' + name);
      names.add(name.toLowerCase());
      files.set(name,Buffer.from(content));
    };
    const scenes: Receipt['scenes'] = [];
    const functions = functionWarning(program, program.chains.flatMap(c => c.nodes.map(n => n.command)));
    if (functions.defined.length && targets.some(t => t !== 'functions'))
      warnings.push('函数需单独部署 ' + functions.defined.join(', '));
    for (const target of targets) {
      step('generate',target);
      if (target === 'commands') put('commands.txt',exportAllCommands(program.chains));
      if (target === 'manifest') put('manifest.txt',exportAllManifest(program.chains));
      if (target === 'functions') for (const f of exportFunctionFiles(program)) put('functions/'+f.path,f.content);
      if (target === 'bdx' || target === 'mcstructure') {
        const scene = target === 'bdx' ? exportSceneBlocks(program,dim) : exportScene(program,dim);
        if (scene.otherDimensions.length) warnings.push(target + ' 未包含 ' + scene.otherDimensions.join(', '));
        for (const c of scene.placed) warnings.push(target + ' 自动放置 ' + c.chain + ' @ ' + c.pos.join(','));
        if ('template' in scene) {
          const { origin, size } = scene.template;
          scenes.push({target, dimension, origin, size});
          if (scene.skippedPlayers) warnings.push('mcstructure 跳过玩家 ' + scene.skippedPlayers);
          put('scene.mcstructure',exportMcstructure(scene.template));
        } else {
          const players = program.entities.filter(e => (e.dm ?? 'overworld') === dim && e.type === 'minecraft:player').length;
          if (players) warnings.push('BDX 跳过玩家 ' + players);
          const { cells, helper, omitted } = prepareBdxCells(scene.cells, scene.entities, config.build?.bdx);
          if (omitted) warnings.push(`BDX 已关闭实体辅助链，跳过 ${omitted} 个实体`);
          if (helper) warnings.push(...helper.warnings);
          if (!cells.length) throw Error('BDX 无可导出的方块或实体辅助链');
          const [minOffset, maxOffset] = extent3(cells, c => c.pos);
          const size = maxOffset.map((v,i) => v - minOffset[i] + 1);
          const info: Receipt['scenes'][number] = { target, dimension, origin: scene.origin, size, minOffset, maxOffset };
          if (helper?.button && helper.head) {
            const { entities, commandBlocks } = helper.stats;
            info.helper = { entities, commandBlocks, button: helper.button, head: helper.head };
            if (helper.clearTo) {
              info.helper.clearTo = helper.clearTo;
              warnings.push(`BDX 激活后自动清空相对区域 (${helper.button.join(', ')}) → (${helper.clearTo.join(', ')})，请预留空间`);
            }
          }
          scenes.push(info);
          const {content} = buildBdx(cells);
          put('scene.bdx',Buffer.concat([Buffer.from('BD@'),brotliCompressSync(content,{params:{[constants.BROTLI_PARAM_QUALITY]:6}})]));
        }
      }
    }
    if (!files.size) throw Error('没有可生成的文件');
    step('verify', String(files.size));
    for (const [name, digest] of Object.entries(inputs)) {
      const current = fs.readFileSync(path.join(root,name),'utf8');
      if (hash(name === 'mcsim.json' ? current : current.replace(/^\uFEFF/,'')) !== digest) throw Error('构建期间源码发生变化 ' + name);
    }
    // No filesystem writes before the worker has claimed the publication lock.
    if (step('publish', outDir) === false) {
      result.cancelled = true;
      return result;
    }
    result.receipt = publish(root,outDir,files,{sizes:Object.fromEntries([...files].map(([name,data])=>[name,data.byteLength])),entry:config.entry,targets,inputs,chains:program.chains.length,blocks,scenes});
    result.ok = true;
  } catch (e) {
    const message = (e as Error).message;
    report(e instanceof SceneExportError ? e.line ?? 0 : 0, e instanceof SceneExportError && message === 'There is nothing to export'
      ? '当前维度没有可导出的结构。请添加命令、方块或实体，或在构建目标中取消结构文件。' : message);
  } finally { result.ms = Date.now()-start; }
  return result;
}
export { publish, readReceipt, safeJoin, hash } from './output.ts';
export { previewOutput } from './preview.ts';
export { configOf } from './project.ts';
