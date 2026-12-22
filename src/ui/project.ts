import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useBuildHistory } from './useBuildHistory.ts';
import { checkConfig, settingsOf, withSettings, type Settings } from './buildSettings.ts';
import { stripComment } from '../language/lines.ts';
import { INCLUDE, relativePath, configOf, definitionAt, hasInclude, resolvePath, resolveProject, type Config, type Project } from '../project/project.ts';
import { moved, under, type Move, renameEdits } from '../project/rename.ts';
import { closeDoc, setText, isUnsaved, isDirty, openFile, type Doc, type Docs } from './docs.ts';
import { baseName, type DesktopApi, type FileChange, type ProjectFiles } from './desktop.ts';
import { platform } from './platform.ts';
import { useLang } from './I18n.tsx';

type Folder = ProjectFiles & { config: Config; error?:string };
export type JumpTarget = { file: string; from: number; to: number; logical?: number };
export type Workspace = ReturnType<typeof useWorkspace>;
export type ProjectView = NonNullable<Workspace['view']>;
const folderOf = (data: ProjectFiles): Folder => {
  try {
    const config: Config = data.entry ? { version: 1, entry: data.entry } : configOf(data.raw ?? '');
    if (!data.files.some((f) => f.name === config.entry)) throw Error('Missing entry: ' + config.entry);
    return { ...data, config };
  } catch (e) {
    if (!data.files.length) throw Error('目录中没有脚本，请先新建 main.mcsim');
    return {...data, error: String(e), config:{version:1,entry:data.files[0].name}};
  }
};

export function useWorkspace(api: DesktopApi, state: Docs, set: Dispatch<SetStateAction<Docs>>) {
  const [lang] = useLang();
  const zh = lang === 'zh';
  const [breakpointMoves,setBreakpointMoves]=useState<Move[]>();
  const [folder, setFolder] = useState<Folder>();
  const [draft, setDraft] = useState<{ base: Folder; value: Settings }>();
  const [saving, setSaving] = useState(false);
  const discard = () => setDraft(undefined);
  const canLeave = async () => !draft || await api.confirmDiscard('mcsim.json');
  const [request, setRequest] = useState<JumpTarget>();
  const [warning, setWarning] = useState('');
  const current = useRef(folder);
  current.current = folder;
  const byPath = new Map(folder?.files.map((f) => [f.path, f]));
  const members = state.docs.filter((d) => d.path && byPath.has(d.path));
  const last = useRef<number | undefined>(undefined);
  const selected = members.find((d) => d.id === state.activeId) ?? members.find((d) => d.id === last.current) ?? members[0];
  last.current = selected?.id;
  const file = selected?.path && byPath.get(selected.path)?.name;
  const buffer = new Map(members.map((d) => [byPath.get(d.path!)!.name, d]));
  const disk = useMemo(() => new Map(folder?.files.map((f) => [f.name, f])), [folder]);
  const project = useMemo(() => folder && resolveProject(folder.config, (name) => {
    const f = disk.get(name);
    if (!f) throw Error(zh ? '文件不存在或不在项目中' : 'File missing or outside project');
    return buffer.get(name)?.text ?? f.content;
  }), [folder, state.docs, zh]);

  const notify = (e: unknown) => api.choose(String(e), ['OK']);
  /** `keepTab`: stay on the active tab when it belongs to the project (a project opened again at the start). */
  async function open(kind: 'new' | 'open', known?: string, keepTab = false) {
    try {
      if (building || saving || !await canLeave()) return;
      const data = await api.openProject(kind, known);
      if (!data) return;
      const next = sync(await api.projectFiles(data.root,data.entry));
      discard();
      history.clear();
      setBuiltVersion('');
      setOverlay(undefined);
      setRequest(undefined);
      set((prev) => {
        const active = keepTab && prev.docs.find((x) => x.id === prev.activeId);
        return active && next.files.some((f) => f.path === active.path) ? prev : openFile(prev, next.files.find((f) => f.name === next.config.entry)!);
      });
    } catch (e) { await notify(e); }
  }
  function visit(name: string, range?: JumpTarget) {
    const f = disk.get(name);
    if (!f) { void notify('Missing: ' + name); return; }
    setRequest(range);
    set((prev) => openFile(prev, f));
  }
  function sync(data: ProjectFiles, change?: FileChange) {
    const next = folderOf(data);
    if (change?.kind==='rename' && !change.copy) setBreakpointMoves(change.moves);
    setFolder(next);
    setWarning(next.error ?? '');
    set((prev) => {
      if (change?.kind==='trash') for(const d of prev.docs) {
        const name=d.path && byPath.get(d.path)?.name;
        if(name && change.names.some(n=>under(name,n)) && !isUnsaved(d)) prev=closeDoc(prev,d.id);
      }
      const docs = prev.docs.map((d) => {
        if (!d.path) return d;
        const original = byPath.get(d.path)?.name;
        const f = change?.kind === 'rename' && !change.copy && original
          ? next.files.find((f) => f.name === moved(original,change.moves)) : next.files.find((f) => f.path === d.path);
        if (!f) return d;
        const saved = d.savedText === f.content;
        if (saved && d.path === f.path) return d;
        if (isDirty(d) && d.text !== f.content) return d.path === f.path ? d : { ...d, path: f.path };
        return { ...d, path: f.path, text: f.content, savedText: f.content, eol: f.eol };
      });
      return { ...prev, docs };
    });
    return next;
  }
  async function refresh(change?: FileChange) {
    if (!folder) return;
    const entry = change?.kind==='edit' && change.name==='mcsim.json' ? undefined :
      change?.kind === 'rename' && folder.entry && !change.copy ? moved(folder.entry,change.moves) : folder.entry;
    try {
      const data = await api.projectFiles(folder.root, entry, change, folder.revision);
      if (current.current !== folder && !change) return;
      if (!change && data.revision===folder.revision && data.outdated===folder.outdated && JSON.stringify(data.receipt)===JSON.stringify(folder.receipt)) {
        setWarning(folder.error ?? '');
        return folder;
      }
      const next = sync(data, change);
      if (change?.kind === 'create') set((prev) => openFile(prev, data.files.find((f) => f.name === change.name)!));
      return next;
    } catch (e) {
      if (change) await notify(e);
      else setWarning(String(e));
    }
  }
  useEffect(() => {
    if (!folder) return;
    const check = () => void refresh();
    window.addEventListener('focus', check);
    const off = api.watchProject(root => { if (root===folder.root) check(); });
    if (!folder.revision) check();
    return () => { off(); window.removeEventListener('focus', check); };
  }, [folder]);

  const [overlay, setOverlay] = useState<{settings?:boolean; scene?:import('../project/preview.ts').OutputScene; title:string; text:string; config?:boolean; before?:string|null}>();
  const history = useBuildHistory(api);
  const build = history.head?.result;
  async function stopBuild() {
    if (!folder || !history.head || history.head.result) return;
    try { await api.cancelBuild(folder.root, history.head.id); }
    catch (error) { await notify(error); }
  }
  const [building, setBuilding] = useState(false);
  const [builtVersion, setBuiltVersion] = useState('');
  const version = JSON.stringify([folder?.raw,project?.version]);
  const out = folder?.config.build?.outDir ?? 'build';
  const roots = (names:string[]) => names.filter(n => !names.some(m=>n!==m && under(n,m)));
  const references = (names:string[]) => {
    const refs:string[] = [];
    for (const f of folder?.files ?? []) {
      (buffer.get(f.name)?.text ?? f.content).split('\n').forEach((line,i) => {
        const inc = INCLUDE.exec(stripComment(line).trimEnd());
        if (!inc) return;
        try {
          const child = resolvePath(f.name,inc[1]);
          if (names.some(n=>under(child,n))) refs.push(f.name+':'+(i+1)+' → '+child);
        } catch { /* Invalid paths are already diagnostics. */ }
      });
    }
    for (const child of [folder?.config.entry,...(folder?.config.tests ?? [])])
      if (child && names.some(n=>under(child,n))) refs.push('mcsim.json → '+child);
    return refs;
  };
  const changed = !!draft && draft.base.raw !== folder?.raw;
  const configText = draft && JSON.stringify(withSettings(draft.base.config, draft.value), null, 2) + '\n';
  const settingsError = useMemo(() => !folder ? '' : changed
    ? (zh ? '磁盘配置已更改。请复制草稿后放弃修改，重新载入磁盘版本。' : 'Configuration changed on disk. Copy the draft before discarding it.')
    : checkConfig(configText ?? folder.raw ?? JSON.stringify(folder.config), folder.files, zh), [changed, configText, folder, zh]);
  function updateSettings(value: Settings) {
    if (!folder || saving || building) return;
    const base = draft?.base ?? folder;
    setDraft(JSON.stringify(value) === JSON.stringify(settingsOf(base.config)) ? undefined : { base, value });
  }
  async function chooseOutput() {
    if (!folder) return;
    try {
      const outDir = await api.chooseOutput(folder.root);
      if (outDir && current.current?.root === folder.root) updateSettings({...draft?.value ?? settingsOf(folder.config), outDir});
    } catch (e) { await notify(e); }
  }
  const openSettings = (patch?: Partial<Settings>) => {
    if (!folder || saving || building) return;
    if (patch && !folder.error && !changed) updateSettings({...draft?.value ?? settingsOf(folder.config), ...patch});
    setOverlay({title:zh?'项目设置':'Project settings',text:'',settings:true});
  };
  const editConfig = () => {
    if (!folder || saving || building) return;
    const text = configText ?? folder.raw ?? JSON.stringify(folder.config,null,2)+'\n';
    setOverlay({title:'mcsim.json', config:true, before:draft ? draft.base.raw : folder.raw,
      text:text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')});
  };
  async function persist(text: string, before: string | null | undefined) {
    if (!folder || saving) return;
    const error = checkConfig(text, folder.files, zh);
    if (before !== folder.raw || error) {
      await notify(before !== folder.raw ? (zh ? '配置已在外部修改，请先保留草稿' : 'Configuration changed externally') : error);
      return;
    }
    setSaving(true);
    try {
      const saved = await refresh({kind:'edit',name:'mcsim.json',before:(folder.raw??'').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n'),after:text});
      if (saved) {
        discard();
        history.reset();
        setBuiltVersion('');
        setOverlay(undefined);
      }
      return saved;
    } finally { setSaving(false); }
  }
  const saveConfig = (text:string) => persist(text,overlay?.before);
  const saveSettings = () => configText && draft ? persist(configText,draft.base.raw)
    : folder && !folder.raw && !folder.error ? persist(JSON.stringify(withSettings(folder.config,settingsOf(folder.config)),null,2)+'\n',folder.raw) : undefined;
  async function transfer(moves: Move[], copy=false) {
    if (!folder || !moves.length) return;
    try {
      if (members.some(isDirty)) throw Error(zh?'请先保存已修改的脚本':'Save edited files first');
      if (folder.error) throw Error(folder.error);
      if (moves.some(m=>under(m.to,out) || under(out,m.from) || under(m.from,out))) throw Error('不能移动构建目录或写入产物区');
      const change = renameEdits(folder,moves[0].from,moves[0].to,moves,copy);
      const preview = moves.map(m=>m.from+' → '+m.to).join('\n') + '\n\n' +
        (zh?'同步更新引用':'Update references') + '\n' + (change.edits.map(x=>x.name).join('\n')||'—');
      if (await api.choose(preview,[copy?(zh?'复制':'Copy'):(zh?'移动并更新':'Move and update'),zh?'取消':'Cancel'])===0)
        return await refresh(change);
    } catch (e) { await notify(e); }
  }
  async function trash(names:string[]) {
    if (!folder) return;
    const list = roots(names);
    const refs = references(list).filter(r=>!list.some(n=>under(r.split(':')[0],n)));
    if (refs.length) return notify('请先移除以下引用\n'+refs.join('\n'));
    if (members.some(isUnsaved)) return notify('请先保存项目编辑和会话');
    const [ask, yes] = platform?.caps.fileManager === false
      ? zh ? ['永久删除？浏览器没有废纸篓，删除后无法恢复。','永久删除'] : ['Delete for good? A browser has no trash, so this cannot be undone.','Delete']
      : ['移到废纸篓？','移到废纸篓'];
    if (await api.choose(ask+'\n'+list.join('\n'),[yes,zh?'取消':'Cancel'])===0)
      await refresh({kind:'trash',names:list});
  }
  async function changeFile(name:string, from?:string, dir=false) {
    if (!folder) return;
    try {
      const to = dir ? name : resolvePath('',/\.mcsim$/i.test(name)?name:name+'.mcsim');
      if (under(to,out) || to==='mcsim.json') throw Error('保留路径 '+to);
      if (from) return await transfer([{from,to}]);
      return await refresh({kind:dir?'mkdir':'create',name:to});
    } catch (e) { await notify(e); }
  }
  async function include(name:string) {
    if (!folder || !project) return;
    const entry=folder.config.entry;
    const target=disk.get(entry);
    if (!target || project.sources.has(name)) return notify('入口缺失或文件已经引用');
    const line='include "' + relativePath(entry,name) + '"';
    const content=buffer.get(entry)?.text ?? target.content;
    const next=content+(content && !content.endsWith('\n')?'\n':'')+line+'\n';
    const preview=resolveProject(folder.config, n=>{
      if (n===entry) return next;
      if (!disk.has(n)) throw Error(n);
      return buffer.get(n)?.text ?? disk.get(n)!.content;
    });
    const cycle=preview.diagnostics.find(d=>d.message.startsWith('Circular include'));
    if (cycle) return notify(cycle.message);
    if (await api.choose(entry+' · 末尾\n'+line,['插入引用','取消'])!==0) return;
    set(prev=>{
      const s=openFile(prev,target);
      const d=s.docs.find(x=>x.id===s.activeId)!;
      return d.text===content?setText(s,d.id,next):s;
    });
  }
  async function handoff(name:string,digest:string,stale:boolean) {
    if (!folder || building) return;
    try {
      if (stale && await api.choose(zh?'这是上次成功构建的文件，可能不含最新修改。仍发送到导入器？':'This output may be stale. Send it to the importer?',
        zh?['发送旧产物','取消']:['Send previous output','Cancel'])!==0) return;
      const artifact=await api.projectCommand(folder.root,'handoff',name);
      if (current.current?.root!==folder.root) return;
      if (artifact.digest!==digest) throw Error(zh?'产物已更新，请刷新构建结果':'Output changed. Refresh the build results.');
      return artifact;
    } catch(e) { await notify(e); }
  }
  async function command(op: 'reveal'|'preview'|'clean'|'copyPath'|'copyFile', name:string) {
    if (!folder) return;
    try {
      if (op==='clean' && await api.choose('只清理清单内未被修改的产物？',['清理','取消'])!==0) return;
      if (op==='preview' && /\.(bdx|mcstructure)$/.test(name)) {
        const scene=await api.projectCommand(folder.root,'scene',name);
        setOverlay({title:name,text:'',scene});
        return;
      }
      const text=await api.projectCommand(folder.root,op,name);
      if (op==='preview') setOverlay({title:name,text});
      if (op==='clean') { history.reset(); await refresh(); }
      if (op==='reveal' && text) await notify(text);
    } catch(e) { await notify(e); }
  }
  async function runBuild(files: import('./DocView.tsx').FileActions) {
    if (!folder || !project || building || saving || overlay) return;
    if (!draft && (!folder.raw || folder.error)) return openSettings();
    if (settingsError) return notify(settingsError);
    if (conflict || warning) return notify(zh ? '请先处理磁盘冲突或刷新项目' : 'Resolve conflicts or refresh the project first');
    const dirty = members.some(isDirty);
    setBuilding(true);
    try {
      if (draft || dirty) {
        const what = [draft && (zh?'构建配置':'build settings'), dirty && (zh?'项目脚本':'scripts')].filter(Boolean).join(zh?'和':' and ');
        if (await api.choose(zh?`保存${what}后构建？`:`Save ${what} before building?`,
          zh?['保存并构建','取消']:['Save and build','Cancel']) !== 0) return;
      }
      const saved = draft ? await saveSettings() : folder;
      if (!saved || !saved.raw || (dirty && !await files.saveAll())) return;
      // A new entry can introduce dependencies that weren't in the previous snapshot.
      const built = draft ? resolveProject(saved.config, name => {
        const source = buffer.get(name)?.text ?? disk.get(name)?.content;
        if (source === undefined) throw Error('Missing source ' + name);
        return source;
      }) : project;
      const result = await history.execute(folder.root, {raw:saved.raw, files:Object.fromEntries(built.sources)});
      if (result.ok) {
        setBuiltVersion(JSON.stringify([saved.raw,built.version]));
      }
      const data = await api.projectFiles(saved.root, saved.entry);
      if (current.current?.root === saved.root) sync(data);
    } catch (e) { await notify(e); }
    finally { setBuilding(false); }
  }

  function saved(path: string, content: string) {
    setFolder((prev) => {
      if (!prev?.files.some((f) => f.path === path)) return prev;
      return { ...prev, revision:'', files: prev.files.map((f) => f.path === path ? { ...f, content } : f) };
    });
  }
  async function checkSave(doc: Doc) {
    if (!doc.path || !byPath.has(doc.path)) return true;
    try {
      const f = await api.dependency(doc.path, baseName(doc.path));
      if (f.content === doc.savedText || f.content === doc.text) return true;
      const answer = await api.choose(zh ? '文件已在外部修改。要保留哪一版？' : 'File changed on disk. Which version should be kept?',
        zh ? ['保留编辑，暂不保存', '重新加载磁盘内容', '覆盖磁盘版本', '取消'] : ['Keep editing', 'Reload from disk', 'Overwrite disk', 'Cancel']);
      if (answer === 1) reload(doc, f.content);
      if (answer === 0) saved(doc.path, f.content);
      return answer === 2;
    } catch (e) { await notify(e); return false; }
  }
  function reload(doc: Doc, content: string) {
    saved(doc.path!, content);
    set((prev) => ({ ...prev, docs: prev.docs.map((d) => d.id === doc.id ? { ...d, text: content, savedText: content } : d) }));
  }
  const conflict = members.find((d) => isDirty(d) && byPath.get(d.path!)!.content !== d.savedText);
  const view = folder && project && selected && file ? {
    chooseOutput, settings: draft?.value ?? settingsOf(folder.config), updateSettings, settingsError, saving,
    settingsDirty: !!draft, settingsChanged: changed, discard, saveSettings,
    history, stopBuild, build, building, runBuild, out, staleBuild: !!folder.receipt && (folder.outdated || !!folder.error || !!warning || build?.ok===false || (builtVersion ? builtVersion!==version : members.some(isDirty))),
    overlay,setOverlay,openSettings,editConfig,saveConfig,transfer,command,handoff,include,trash,references,roots,
    compare: () => { if (conflict) setOverlay({title:'磁盘版本 / 本地编辑',text:byPath.get(conflict.path!)!.content+'\n\n──── 本地编辑 ────\n'+conflict.text}); },
    folder, file, project, selected, members, buffer, breakpointMoves, request, visit, changeFile, refresh: () => void refresh(), warning, conflict,
    reload: async () => {
      if (!conflict) return;
      if (await api.choose(zh ? '放弃本地编辑并重新加载？' : 'Discard local edits and reload?', zh ? ['重新加载','取消'] : ['Reload','Cancel']) === 0)
        reload(conflict, byPath.get(conflict.path!)!.content);
    },
    close: async () => { if (!building && !saving && await canLeave()) { discard(); setFolder(undefined); } },
    definition: (pos: number) => {
      const loc = definitionAt(project, file, selected.text, pos);
      if (loc) visit(loc.file, loc);
      return !!loc;
    },
  } : undefined;
  return { root: folder?.root, view, open, checkSave, saved, refresh, byPath, hasDraft: !!draft, saveSettings, canLeave, discard };
}

/** Loose scripts with include use only the named dependencies, never a recursive scan of e.g. Desktop. */
export function useLooseProject(api: DesktopApi, doc: Doc, enabled: boolean, docs: Doc[]) {
  const [result, setResult] = useState<{ project: Project; docs: Doc[] }>();
  const needed = enabled && !!doc.path && hasInclude(doc.text);
  useEffect(() => {
    if (!needed) { setResult(undefined); return; }
    const owner = doc.path!;
    let disposed = false;
    async function load() {
      const entry = baseName(owner);
      const texts = new Map([[entry, doc.text]]);
      const failed = new Map<string, string>();
      while (!disposed) {
        const missing = new Set<string>();
        const p = resolveProject({ version: 1, entry }, (file) => {
          if (texts.has(file)) return texts.get(file)!;
          if (!failed.has(file)) missing.add(file);
          throw Error(failed.get(file) ?? file);
        });
        if (!missing.size) { setResult({ project: p, docs }); return; }
        for (const file of missing) {
          try {
            const res = await api.dependency(owner, file);
            texts.set(file, docs.find((d) => d.path === res.path)?.text ?? res.content);
          } catch (e) { failed.set(file, String(e)); }
        }
      }
    }
    void load();
    return () => { disposed = true; };
  }, [needed, doc.path, doc.text, docs, api]);
  return { project: needed ? result?.project : undefined, pending: needed && result?.docs !== docs };
}
