import { configOf } from '../../project/project.ts';
import { ALLOWED_OUTPUT, LEDGER, outputParts, parseReceipt, type Receipt } from '../../project/receipt.ts';
import { under } from '../../project/rename.ts';
import type { FileChange, ProjectFiles } from '../../ui/desktop.ts';
import { decodeText, encodeText } from '../files.ts';
import { ignored, join, safePath, walk, type Folder } from './folder.ts';
import { sha256 } from './sha256.ts';

/** What `electron/project.cjs`, `project-actions.cjs` and `src/project/output.ts` do on disk, over a `Folder`. */

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const bytes = (text: string) => new TextEncoder().encode(text);
/** The text as stored, byte order mark included. */
export const textOf = (data: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(data);
export const readText = async (folder: Folder, name: string) => textOf(await folder.read(name));

/** Scripts, directories and the configuration, with a revision that changes whenever any of them does. */
export async function snapshot(folder: Folder, root: string, entry?: string): Promise<ProjectFiles> {
  const all = await walk(folder);
  const files = await Promise.all(all.files.filter((n) => /\.mcsim$/i.test(n)).map(async (name) => ({ name, path: `${root}/${name}`, ...decodeText(await readText(folder, name)) })));
  const raw = !entry && all.files.includes('mcsim.json') ? await readText(folder, 'mcsim.json') : null;
  return { root, entry, raw, files, directories: all.directories, revision: sha256(JSON.stringify([all.directories, raw, files])) };
}

export async function readReceipt(folder: Folder, out: string): Promise<Receipt | null> {
  const name = `${out}/${LEDGER}`;
  outputParts(out);
  return (await folder.kind(name)) === 'file' ? parseReceipt(await readText(folder, name)) : null;
}

/** The snapshot plus the last build's list and whether its sources have changed since. */
export async function projectFiles(folder: Folder, root: string, entry?: string): Promise<ProjectFiles> {
  const data = await snapshot(folder, root, entry);
  try {
    const out = configOf(data.raw!).build?.outDir ?? 'build';
    const receipt = await readReceipt(folder, out);
    if (receipt) {
      const inputs = new Map(data.files.map((f) => [f.name, encodeText(f.content, f.eol)]));
      inputs.set('mcsim.json', data.raw!);
      const present = await Promise.all(Object.keys(receipt.files).map((n) => folder.kind(`${out}/${n}`)));
      data.receipt = receipt;
      data.outdated = Object.entries(receipt.inputs).some(([name, digest]) => !inputs.has(name) || sha256(inputs.get(name)!) !== digest) || present.some((k) => k !== 'file');
    }
  } catch { /* A broken configuration is still editable. */ }
  return data;
}

type Undo = () => Promise<void>;

async function edit(folder: Folder, name: string, e: { before: string; after: string }): Promise<Undo> {
  const old = await folder.read(name);
  const raw = textOf(old);
  const { content, eol } = decodeText(raw);
  if (content !== e.before) throw Error(`File changed: ${name}`);
  await folder.write(name, bytes((raw.startsWith('\uFEFF') ? '\uFEFF' : '') + encodeText(e.after, eol)));
  return () => folder.write(name, old);
}

/** The scripts and directories below `name`. Throws when something else is in there, which the project tree does not show. */
async function inspect(folder: Folder, name: string): Promise<{ files: string[]; directories: string[] }> {
  const kind = await folder.kind(name);
  if (!kind) throw Error(`找不到 ${name} / File not found`);
  if (kind === 'file') {
    if (!/\.mcsim$/i.test(name)) throw Error(`Folder contains non-project files: ${name}`);
    return { files: [name], directories: [] };
  }
  const out = { files: [] as string[], directories: [name] };
  for (const child of await folder.children(name)) {
    if (child.name === '.DS_Store' && child.kind === 'file') continue;
    if (ignored(child.name)) throw Error(`Reserved folder: ${child.name}`);
    const inner = await inspect(folder, join(name, child.name));
    out.files.push(...inner.files);
    out.directories.push(...inner.directories);
  }
  return out;
}

/**
 * Moves or copies scripts and directories and updates the `include` lines. The browser cannot move a real folder, so the files are copied,
 * read back and compared, and the originals go last: whatever fails before that is undone, and nothing is ever only half there.
 */
export async function transfer(folder: Folder, action: Pick<Extract<FileChange, { kind: 'rename' }>, 'moves' | 'edits' | 'copy'>): Promise<void> {
  const { moves, edits, copy } = action;
  const taken = new Set<string>();
  const plans: { from: string; to: string; files: string[]; directories: string[] }[] = [];
  for (const { from, to } of moves) {
    safePath(from, true);
    safePath(to, true);
    if ((await folder.kind(to)) || taken.has(to.toLowerCase())
      || moves.some((m) => under(to.toLowerCase(), m.from.toLowerCase()) || (m.from !== from && under(from, m.from)))) throw Error(`Invalid or occupied destination: ${to}`);
    taken.add(to.toLowerCase());
    const found = await inspect(folder, from);
    if (!found.directories.length && !/\.mcsim$/i.test(to)) throw Error('Expected .mcsim');
    plans.push({ from, to, ...found });
  }
  const undo: Undo[] = [];
  try {
    for (const { from, to, files, directories } of plans) {
      undo.push(async () => { if (await folder.kind(to)) await folder.remove(to); });
      for (const d of directories) await folder.mkdir(to + d.slice(from.length));
      for (const f of files) {
        const data = await folder.read(f);
        const dest = to + f.slice(from.length);
        await folder.write(dest, data);
        if (!same(await folder.read(dest), data)) throw Error(`校验失败 ${dest}`);
      }
    }
    for (const e of edits) {
      const m = moves.find((x) => under(e.name, x.from));
      if (copy && !m) throw Error('Invalid copy edit');
      undo.push(await edit(folder, safePath(m ? m.to + e.name.slice(m.from.length) : e.name), e));
    }
  } catch (e) {
    for (const restore of undo.reverse()) await restore();
    throw e;
  }
  if (!copy) for (const { from } of plans) {
    try {
      await folder.remove(from);
    } catch (e) {
      throw Error(`已复制到新位置，但没能删除原来的 ${from}，请手动删除。/ Copied, but the original could not be removed. ${(e as Error).message}`);
    }
  }
}

/** Applies one change from the project tree. `revision` must be the one the change was decided on. */
export async function change(folder: Folder, root: string, entry: string | undefined, action: FileChange, revision?: string): Promise<void> {
  if (revision !== (await snapshot(folder, root, entry)).revision) throw Error('磁盘文件有变化，请刷新后重试');
  switch (action.kind) {
    case 'create':
    case 'mkdir':
      safePath(action.name, action.kind === 'mkdir');
      if (await folder.kind(action.name)) throw Error(`已存在 ${action.name} / Already exists`);
      return action.kind === 'mkdir' ? folder.mkdir(action.name) : folder.write(action.name, new Uint8Array());
    case 'rename':
      return transfer(folder, action);
    case 'edit':
      safePath(action.name);
      if (action.name === 'mcsim.json' && !action.before && !(await folder.kind(action.name))) return folder.write(action.name, bytes(action.after));
      await edit(folder, action.name, action);
      return;
    case 'trash':
      for (const name of action.names) await inspect(folder, safePath(name, true));
      for (const name of action.names) await folder.remove(name);
  }
}

/**
 * Writes the outputs of a build, or with no `info` removes the ones of the last build. Files the last build did not write, or that were
 * edited since, are never touched. A failure puts the previous outputs back.
 */
export async function publish(folder: Folder, out: string, files: Map<string, Uint8Array>, info?: Omit<Receipt, 'files'>): Promise<Receipt | undefined> {
  const previous = await readReceipt(folder, out);
  const old = previous?.files ?? {};
  const before = new Map<string, Uint8Array | null>();
  const read = async (name: string) => ((await folder.kind(`${out}/${name}`)) === 'file' ? folder.read(`${out}/${name}`) : null);
  for (const name of new Set([...Object.keys(old), ...files.keys()])) {
    outputParts(`${out}/${name}`);
    if (!ALLOWED_OUTPUT.test(name)) throw Error('不支持的产物 ' + name);
    const data = await read(name);
    if (data && (!Object.hasOwn(old, name) || sha256(data) !== old[name])) throw Error('保留已有或被手动修改的文件，请先移走 ' + name);
    before.set(name, data);
  }
  if (!info && !previous) return;
  const receipt = info && { generator: 'mcsim/1', ...info, files: Object.fromEntries([...files].map(([n, b]) => [n, sha256(b)])) };
  before.set(LEDGER, await read(LEDGER));
  const next = new Map(files);
  if (receipt) next.set(LEDGER, bytes(JSON.stringify(receipt, null, 2) + '\n'));
  const touched: string[] = [];
  try {
    for (const [name, data] of before) {
      const now = next.get(name);
      if (!now && !data) continue;
      touched.push(name);
      if (!now) { await folder.remove(`${out}/${name}`); continue; }
      await folder.write(`${out}/${name}`, now);
      if (!same(await folder.read(`${out}/${name}`), now)) throw Error('校验失败 ' + name);
    }
  } catch (e) {
    const lost: string[] = [];
    for (const name of touched.reverse()) {
      const data = before.get(name);
      try {
        if (data) await folder.write(`${out}/${name}`, data);
        else if (await folder.kind(`${out}/${name}`)) await folder.remove(`${out}/${name}`);
      } catch { lost.push(name); }
    }
    if (lost.length) throw Error(`${(e as Error).message}\n还原失败，请重新构建 ${lost.join(', ')}`);
    throw e;
  }
  return receipt;
}
