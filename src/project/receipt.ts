import type { Vec3 } from '../language/types.ts';

/** The list of what a build wrote (pure: the desktop and the web version check and read it the same way). */
export const LEDGER = '.mcsim-build.json';
export const ALLOWED_OUTPUT = /^(commands\.txt|manifest\.txt|scene\.(bdx|mcstructure)|functions\/.+\.mcfunction)$/;

/** The parts of an output path relative to the project; throws when one could leave the folder or hit a source file. */
export function outputParts(name: string): string[] {
  const parts = name.split('/');
  for (const part of parts)
    if (!part || /[\\:*?"<>|\x00-\x1f]|[. ]$/.test(part) || /^(\.git|node_modules|\.svn|mcsim\.json|.*\.mcsim)$/i.test(part))
      throw Error('无效的输出路径 ' + name);
  return parts;
}

interface SceneReceipt {
  target: string;
  dimension: string;
  origin: number[];
  size: number[];
  /** All offsets are relative to the unchanged import origin, including negative offsets. */
  minOffset?: Vec3;
  maxOffset?: Vec3;
  helper?: { entities: number; commandBlocks: number; button: Vec3; head: Vec3; clearTo?: Vec3 };
}

export interface Receipt {
  entry: string;
  inputs: Record<string, string>;
  targets: string[];
  files: Record<string, string>;
  sizes?: Record<string, number>;
  chains: number;
  blocks: number;
  scenes: SceneReceipt[];
}

export function parseReceipt(text: string): Receipt {
  const data = JSON.parse(text);
  const vec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  const validHelper = (h: SceneReceipt['helper']) => h === undefined || (h && vec(h.head) && vec(h.button) &&
    Number.isInteger(h.entities) && Number.isInteger(h.commandBlocks) && (h.clearTo === undefined || vec(h.clearTo)));
  if (data?.generator !== 'mcsim/1' || !data.files || typeof data.files !== 'object'
    || (data.sizes !== undefined && (!data.sizes || typeof data.sizes !== 'object' ||
      !Object.values(data.sizes).every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)))
    || !data.inputs || typeof data.inputs !== 'object' || !Array.isArray(data.scenes)
    || !Array.isArray(data.targets) || typeof data.entry !== 'string'
    || !Object.values(data.inputs).every(h=>typeof h==='string')
    || !data.scenes.every((s:Receipt['scenes'][number])=>s && typeof s.target==='string' && typeof s.dimension==='string' && vec(s.origin) && vec(s.size)
      && (s.minOffset === undefined && s.maxOffset === undefined || vec(s.minOffset) && vec(s.maxOffset)) && validHelper(s.helper))) throw Error('无法识别构建清单');
  for (const file of Object.keys(data.files)) {
    if (!ALLOWED_OUTPUT.test(file)) throw Error('清单含不支持的文件 ' + file);
    outputParts(file);
  }
  return data;
}
