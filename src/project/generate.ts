import { exportAllCommands, exportAllManifest, exportFunctionFiles, functionWarning } from '../export.ts';
import { runTests } from '../engine/testrun.ts';
import { exportScene, exportSceneBlocks, SceneExportError } from '../engine/scene-export.ts';
import { exportMcstructure } from '../nbt/mcstructure.ts';
import { extent3 } from '../engine/extent.ts';
import { prepareBdxCells } from '../bdx/scene.ts';
import { buildBdx } from '../bdx/bdx.ts';
import { parseDimension } from '../language/dimension.ts';
import { DEFAULT_TARGETS, type Config, type Project } from './project.ts';
import type { Receipt } from './receipt.ts';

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
/** What differs between Node and the browser. */
export interface BuildTools {
  hash(data: Uint8Array | string): string;
  /** The .bdx file (header and brotli) of the uncompressed content. */
  bdx(content: Uint8Array): Uint8Array;
}

export interface Generated {
  files: Map<string,Uint8Array>;
  /** Hashes of the sources the files were made from. */
  inputs: Record<string,string>;
  info: Omit<Receipt,'files'>;
}

export const emptyResult = (): BuildResult => ({ ok:false, outDir:'', ms:0, warnings:[], problems:[], tests:[] });

/** Checks the project, runs its tests and makes every output in memory. Undefined when `result.problems` says why not. */
export function generateProject({ raw, config, project: p }: { raw: string; config: Config; project: Project },
  expected: { raw: string; files: Record<string,string> } | undefined, tools: BuildTools, result: BuildResult,
  step: (phase: BuildProgress['phase'], detail?: string) => unknown): Generated | undefined {
  const { problems, warnings } = result;
  let report = (line: number, message: string) => { problems.push({file:'mcsim.json',line,message}); };
  try {
    const { program } = p;
    const { outDir = 'build', targets = DEFAULT_TARGETS, requireTests = false, dimension = 'overworld' } = config.build ?? {};
    result.outDir = outDir;
    step('check', config.entry + ' · ' + p.sources.size);
    const dim = parseDimension(dimension)!;
    const inputs: Record<string,string> = { 'mcsim.json': tools.hash(raw) };
    for (const [name,text] of p.sources) {
      if (name.toLowerCase().startsWith(outDir.toLowerCase()+'/')) throw Error('输出目录包含源码 ' + name);
      inputs[name] = tools.hash(text);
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
    if (problems.length) return;
    if (requireTests) {
      step('tests', String(program.tests.length));
      if (!program.tests.length) throw Error('requireTests 已启用，未找到测试');
      for (const t of runTests(program)) {
        result.tests.push({name:t.name,passed:t.passed});
        for (const f of t.failures) report(f.line, t.name + ' · ' + f.message);
      }
      if (problems.length) return;
    }
    const files = new Map<string,Uint8Array>(), names = new Set<string>();
    const put = (name:string, content:string | Uint8Array) => {
      if (names.has(name.toLowerCase())) throw Error('产物名称冲突 ' + name);
      names.add(name.toLowerCase());
      files.set(name,typeof content === 'string' ? new TextEncoder().encode(content) : content);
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
          put('scene.bdx',tools.bdx(content));
        }
      }
    }
    if (!files.size) throw Error('没有可生成的文件');
    return { files, inputs, info: {sizes:Object.fromEntries([...files].map(([name,data])=>[name,data.byteLength])),entry:config.entry,targets,inputs,chains:program.chains.length,blocks,scenes} };
  } catch (e) {
    const message = (e as Error).message;
    report(e instanceof SceneExportError ? e.line ?? 0 : 0, e instanceof SceneExportError && message === 'There is nothing to export'
      ? '当前维度没有可导出的结构。请添加命令、方块或实体，或在构建目标中取消结构文件。' : message);
  }
}
