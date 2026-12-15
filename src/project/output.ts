import type { Vec3 } from '../language/types.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const ledger = '.mcsim-build.json';
const allowed = /^(commands\.txt|manifest\.txt|scene\.(bdx|mcstructure)|functions\/.+\.mcfunction)$/;

export function safeJoin(root: string, name: string) {
  let dir = root;
  for (const part of name.split('/')) {
    if (!part || /[\\:*?"<>|\x00-\x1f]|[. ]$/.test(part) || /^(\.git|node_modules|\.svn|mcsim\.json|.*\.mcsim)$/i.test(part))
      throw Error('无效的输出路径 ' + name);
    dir = path.join(dir, part);
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('输出路径含符号链接 ' + name);
  }
  return dir;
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
export function readReceipt(root: string, out: string): Receipt | null {
  const p = safeJoin(root, out + '/' + ledger);
  if (!fs.existsSync(p)) return null;
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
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
    if (!allowed.test(file)) throw Error('清单含不支持的文件 ' + file);
    safeJoin(root, out + '/' + file);
  }
  return data;
}

// Move only previously generated, unchanged files aside. A failed publish restores them in reverse order.
export function publish(root: string, out: string, files: Map<string, Uint8Array>, info?: Omit<Receipt,'files'>) {
  const dest = safeJoin(root, out);
  const previous = readReceipt(root, out);
  const old = previous?.files ?? {};
  const paths = new Set([...Object.keys(old), ...files.keys()]);
  for (const name of paths) {
    const file = safeJoin(dest, name);
    if (!allowed.test(name)) throw Error('不支持的产物 ' + name);
    if (fs.existsSync(file) && (!Object.hasOwn(old, name) || hash(fs.readFileSync(file)) !== old[name]))
      throw Error('保留已有或被手动修改的文件，请先移走 ' + name);
  }
  if (!info && !previous) return;
  const receipt = info && { generator: 'mcsim/1', ...info, files: Object.fromEntries([...files].map(([n,b]) => [n,hash(b)])) };
  if (receipt) files.set(ledger, Buffer.from(JSON.stringify(receipt,null,2) + '\n'));
  paths.add(ledger);
  const temp = fs.mkdtempSync(path.join(root,'.mcsim-stage-'));
  const restore: [string,string][] = [], created: string[] = [];
  let retain = false;
  try {
    let i = 0;
    const staged = new Map<string,string>();
    for (const [name, bytes] of files) {
      const file = path.join(temp, 'new-' + i++);
      fs.writeFileSync(file, bytes);
      if (hash(fs.readFileSync(file)) !== hash(bytes)) throw Error('校验失败 ' + name);
      staged.set(name,file);
    }
    for (const name of paths) {
      const target = safeJoin(dest,name);
      if (fs.existsSync(target)) {
        const backup = path.join(temp, 'old-' + i++);
        fs.renameSync(target,backup);
        restore.push([backup,target]);
      }
      const file = staged.get(name);
      if (file) {
        fs.mkdirSync(path.dirname(target),{recursive:true});
        fs.renameSync(file,target);
        created.push(target);
      }
    }
    return receipt;
  } catch (e) {
    try {
      for (const f of created.reverse()) fs.unlinkSync(f);
      for (const [a,b] of restore.reverse()) fs.renameSync(a,b);
    } catch { retain = true; throw Error('还原失败，备份保留于 ' + temp); }
    throw e;
  } finally {
    if (!retain) fs.rmSync(temp,{recursive:true,force:true});
  }
}
