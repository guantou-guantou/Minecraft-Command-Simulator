/**
 * Reads a structure file from disk into cells, the way the Structures panel does for the UI.
 *
 * BDX: `BD@` + brotli, `BDZ` + gzip, or bare content. mcstructure: NBT (little endian).
 * .mcsim: parsed as a project (includes via the nearest mcsim.json) and its starting scene is exported.
 * Node only (fs, zlib).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { bdxToCells, lazyTemplateCells, parseBdx } from '../bdx/bdx.ts';
import type { CellList } from '../bdx/bdx.ts';
import type { SavedEntity } from '../engine/structure.ts';
import { importMcstructure } from '../nbt/mcstructure.ts';
import { exportSceneBlocks } from '../engine/scene-export.ts';
import type { Dimension } from '../language/dimension.ts';
import { resolveProject } from '../project/project.ts';

export interface LoadedStructure {
  name: string;
  format: 'bdx' | 'mcstructure' | 'mcsim';
  cells: CellList;
  entities: SavedEntity[];
  warnings: string[];
}

/** A .mcsim is a script, so direct import means its starting scene (the same scene the Structures panel exports). */
function loadMcsimFile(filePath: string, name: string): LoadedStructure {
  const abs = resolve(filePath);
  let root = dirname(abs);
  for (let dir = root; ; ) {
    if (existsSync(join(dir, 'mcsim.json'))) { root = dir; break; }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const entry = relative(root, abs).split('\\').join('/');
  let project;
  try {
    project = resolveProject({ version: 1, entry }, (rel) => readFileSync(join(root, rel), 'utf8'));
  } catch (error) {
    throw new Error(`.mcsim 读取失败：${error instanceof Error ? error.message : String(error)}`);
  }
  const program = project.program;
  if (program.diagnostics.length) {
    const d = program.diagnostics[0];
    const at = project.locate(d.line);
    const where = at ? `${at.file}:${at.physical}` : `line ${d.line}`;
    throw new Error(`.mcsim 解析失败（${where}）：${d.message}`);
  }

  const declared = new Set<Dimension>();
  const add = (dm?: Dimension) => declared.add(dm ?? 'overworld');
  for (const b of program.blocks) add(b.dm);
  for (const f of program.fills) add(f.dm);
  for (const e of program.entities) if (e.type !== 'minecraft:player') add(e.dm);
  for (const c of program.chains) if (c.nodes.length) add(c.dm);

  let dim: Dimension = 'overworld';
  if (!declared.has('overworld') && declared.size) {
    if (declared.size > 1) {
      throw new Error(`.mcsim 的初始场景分布在多个维度（${[...declared].join(', ')}），主世界没有可导入内容；请先按需要的维度导出再导入`);
    }
    dim = [...declared][0];
  }
  let scene;
  try {
    scene = exportSceneBlocks(program, dim);
  } catch (error) {
    throw new Error(`.mcsim 初始场景无法导入：${error instanceof Error ? error.message : String(error)}`);
  }
  const warnings: string[] = [];
  if (scene.otherDimensions.length) warnings.push(`其他维度未包含：${scene.otherDimensions.join(', ')}`);
  return { name, format: 'mcsim', cells: scene.cells, entities: scene.entities, warnings };
}

export function loadStructureFile(path: string): LoadedStructure {
  const name = path.replace(/^.*[\\/]/, '');
  if (/\.mcsim$/i.test(name)) return loadMcsimFile(path, name);
  const file = readFileSync(path);
  const bytes = new Uint8Array(file.buffer, file.byteOffset, file.length);
  if (looksLikeBdx(bytes)) {
    const parsed = parseBdx(unwrapBdx(bytes));
    const { cells, warnings } = bdxToCells(parsed);
    return { name, format: 'bdx', cells, entities: [], warnings: [...parsed.warnings, ...warnings] };
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Error('.mcworld（zip 存档）还没有实现，目前只支持 .bdx、.mcstructure 和 .mcsim');
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) throw new Error('.schematic / .schem（gzip 压缩的 NBT）还没有实现，目前只支持 .bdx、.mcstructure 和 .mcsim');
  const template = importMcstructure(bytes);
  return { name, format: 'mcstructure', cells: lazyTemplateCells(template), entities: template.entities, warnings: [] };
}

export function looksLikeBdx(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0x42 && bytes[1] === 0x44 && (bytes[2] === 0x40 || bytes[2] === 0x5a || bytes[2] === 0x58);
}

/** Strips the `BD@`/`BDZ` wrapper and decompresses; a bare `BDX\0` content is returned as is. */
export function unwrapBdx(bytes: Uint8Array): Uint8Array {
  if (bytes.length > 3 && bytes[0] === 0x42 && bytes[1] === 0x44 && bytes[2] === 0x40) {
    return new Uint8Array(brotliDecompressSync(bytes.subarray(3)));
  }
  if (bytes.length > 3 && bytes[0] === 0x42 && bytes[1] === 0x44 && bytes[2] === 0x5a) {
    return new Uint8Array(gunzipSync(bytes.subarray(3)));
  }
  return bytes;
}
