import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ALLOWED_OUTPUT, LEDGER, outputParts, parseReceipt, type Receipt } from './receipt.ts';

export type { Receipt };

export const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

export function safeJoin(root: string, name: string) {
  let dir = root;
  for (const part of outputParts(name)) {
    dir = path.join(dir, part);
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('输出路径含符号链接 ' + name);
  }
  return dir;
}

export function readReceipt(root: string, out: string): Receipt | null {
  const p = safeJoin(root, out + '/' + LEDGER);
  if (!fs.existsSync(p)) return null;
  const data = parseReceipt(fs.readFileSync(p, 'utf8'));
  for (const file of Object.keys(data.files)) safeJoin(root, out + '/' + file);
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
    if (!ALLOWED_OUTPUT.test(name)) throw Error('不支持的产物 ' + name);
    if (fs.existsSync(file) && (!Object.hasOwn(old, name) || hash(fs.readFileSync(file)) !== old[name]))
      throw Error('保留已有或被手动修改的文件，请先移走 ' + name);
  }
  if (!info && !previous) return;
  const receipt = info && { generator: 'mcsim/1', ...info, files: Object.fromEntries([...files].map(([n,b]) => [n,hash(b)])) };
  if (receipt) files.set(LEDGER, Buffer.from(JSON.stringify(receipt,null,2) + '\n'));
  paths.add(LEDGER);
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
