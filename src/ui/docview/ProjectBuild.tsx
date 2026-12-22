import { ImportTransfer } from '../importTransfer.ts';
import { OutputPreview } from './OutputPreview.tsx';
import { useContext, useEffect, useRef, useState } from 'react';
import { EditorView, Decoration, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { acceptCompletion, autocompletion, closeBrackets, type CompletionContext } from '@codemirror/autocomplete';
import { checkConfig, type Settings } from '../buildSettings.ts';
import { Icon } from '../Icon.tsx';
import { TARGETS, type Target } from '../../project/project.ts';
import { DIMENSIONS } from '../../language/dimension.ts';
import type { ProjectView } from '../project.ts';
import type { FileActions } from '../DocView.tsx';
import { desktop } from '../desktop.ts';
import { platform } from '../platform.ts';
import { useLang } from '../I18n.tsx';

const system = () => platform?.caps.fileManager !== false;

function ConfigEditor({g,change}:{g:ProjectView;change:(text:string)=>void}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const completion=(ctx:CompletionContext)=>{
      const m=ctx.matchBefore(/[\w./-]*/);
      if(!m||(!ctx.explicit&&!m.text))return null;
      const before=ctx.state.sliceDoc(0,m.from);
      const quote=before.endsWith('"');
      const quoted=(s:string)=>quote?s:JSON.stringify(s);
      const options = [
        ...['version','name','entry','tests','build','targets','outDir','requireTests','dimension','bdx','entityCommands','selfDestruct'].map(label=>({label,apply:quoted(label),type:'property'})),
        ...[...g.folder.files.map(f=>f.name),...TARGETS,...DIMENSIONS].map(label=>({label,apply:quoted(label),type:'text'}))
      ];
      return {from:m.from,options};
    };
    const view=new EditorView({
      parent:ref.current!,doc:g.overlay!.text,
      extensions:[lineNumbers(),history(),closeBrackets(),EditorView.lineWrapping,
        autocompletion({override:[completion]}),
        keymap.of([{key:'Tab',run:acceptCompletion},...historyKeymap,...defaultKeymap]),
        EditorView.decorations.compute(['doc'],s=>{
          const text=s.doc.toString();
          return Decoration.set(Array.from(text.matchAll(/"(?:\\.|[^"\\])*"|\b(?:true|false|null|\d+)\b/g),m=>{
            const end=m.index+m[0].length;
            const cls=m[0][0]!=='"'?'hl-num':/^\s*:/.test(text.slice(end))?'hl-prop':'hl-str';
            return Decoration.mark({class:cls}).range(m.index,end);
          }));
        }),EditorView.updateListener.of(u=>{if(u.docChanged)change(u.state.doc.toString());})]
    });
    (view.dom as unknown as {cmView: EditorView}).cmView = view;
    view.focus();
    return ()=>view.destroy();
  },[]);
  return <div ref={ref} className="configedit"/>;
}

export function ProjectDialog({g}:{g:ProjectView}) {
  const o=g.overlay!;
  const ref=useRef<HTMLDialogElement>(null);
  const [text,setText]=useState(o.text);
  const zh=useLang()[0]==='zh';
  useEffect(()=>{ref.current!.showModal();},[]);
  const error = o.config ? checkConfig(text, g.folder.files, zh) : '';
  const conflict = o.config && g.folder.raw !== o.before;
  const close=()=>g.setOverlay(undefined);
  if (o.settings) {
    const busy=g.saving||g.building;
    const dirty=g.settingsDirty;
    const save=dirty||!g.folder.raw;
    return <dialog ref={ref} className="projectdialog settingsDialog" onCancel={close}>
      <header><strong>{o.title}</strong><button onClick={close} aria-label={zh?'关闭':'Close'}>×</button></header>
      <div className="buildpane"><SettingsFields g={g} full/></div>
      <footer>
        <button disabled={busy} data-action="json" onClick={()=>g.editConfig()}>{zh?'高级 · 编辑 JSON':'Advanced · Edit JSON'}</button>
        <span>{dirty?(zh?'关闭后保留草稿':'Draft kept on close'):''}</span>
        {dirty&&<button disabled={busy} onClick={g.discard}>{zh?'放弃修改':'Discard'}</button>}
        <button className="primary" disabled={busy||!!g.settingsError||!!g.folder.error||!save}
          onClick={()=>void g.saveSettings()}>{zh?'保存设置':'Save settings'}</button>
      </footer>
    </dialog>;
  }
  return <dialog ref={ref} className={o.scene?'projectdialog sceneDialog':'projectdialog'} onCancel={close}>
    <header>{o.title}<button onClick={close}>×</button></header>
    {o.scene?<OutputPreview scene={o.scene} zh={zh}/>:o.config?<ConfigEditor g={g} change={setText}/>:<pre>{text}</pre>}
    {o.config&&<footer>
      <span className={error?'buildfail':'muted'}>{conflict ? (zh?'磁盘配置已更改，请先复制草稿':'Configuration changed. Copy the draft first.') : error|| (zh?'配置有效':'Valid configuration')}</span>
      <button onClick={close}>{zh?'取消':'Cancel'}</button>
      <button className="primary" disabled={!!error || conflict || g.saving} onClick={()=>void g.saveConfig(text)}>{zh?'保存配置':'Save settings'}</button>
    </footer>}
  </dialog>;
}

function SettingsFields({g,full=false}:{g:ProjectView;full?:boolean}) {
  const zh = useLang()[0] === 'zh';
  const t = (cn:string,en:string)=>zh?cn:en;
  const s = g.settings;
  const busy = g.saving || g.building;
  const invalid = !!g.folder.error;
  const change = (patch: Partial<Settings>) => g.updateSettings({...s, ...patch});
  const names: Record<Target,string> = {
    bdx: t('BDX 结构文件','BDX structure'), mcstructure: t('MCStructure 结构文件','MCStructure'),
    commands: t('指令文本','Command text'), manifest: t('方块清单','Block manifest'), functions: t('MCFunction 函数','MCFunction files'),
  };
  const dimensions: Record<string,string> = {overworld:'主世界', nether:'下界', the_end:'末地'};
  const toggle = (target: Target) => change({targets: s.targets.includes(target)
    ? s.targets.filter(x => x !== target) : [...s.targets,target]});
  const scripts = g.folder.files.filter(f => !s.tests.includes(f.name));
  const tests = Array.from(new Set([...s.tests,...g.folder.files.map(f=>f.name)])).filter(n=>n!==s.entry || s.tests.includes(n));
  const error = g.folder.error || g.settingsError;
  return <>
    {error && <div className="buildfail" role="alert">{error}</div>}
    {(!invalid || g.settingsDirty) && <fieldset disabled={busy || g.settingsChanged}>
      <details open>
        <summary>{t('基本配置','Settings')}</summary>
        {full&&<label>{t('项目名称','Project name')}
          <input name="projectName" value={s.name} placeholder={t('默认使用文件夹名','Folder name')} onChange={e=>change({name:e.target.value})}/>
        </label>}
        <label>{t('入口文件','Entry')}
          <select name="entry" value={s.entry} onChange={e=>change({entry:e.target.value})}>
            {scripts.map(f=><option key={f.name}>{f.name}</option>)}
          </select>
        </label>
        <div className="outputdir">
          <label>{t('输出目录','Output')}
            <input name="outDir" value={s.outDir} spellCheck={false} placeholder="build" onChange={e=>change({outDir:e.target.value})}/>
          </label>
          <button type="button" title={t('选择项目内目录','Choose a project subdirectory')} onClick={()=>void g.chooseOutput()}><Icon name="folder" size={16}/></button>
        </div>
        <label>{t('构建维度','Dimension')}
          <select name="dimension" value={s.dimension} onChange={e=>change({dimension:e.target.value})}>
            {DIMENSIONS.map(d=><option key={d} value={d}>{zh ? dimensions[d] ?? d : d}</option>)}
          </select>
        </label>
      </details>
      <details open>
        <summary>{t('构建目标','Targets')} <small>{s.targets.length} / {TARGETS.length}</small></summary>
        {Object.entries(names).map(([key,label])=>{
          const target = key as Target;
          const enabled = s.targets.includes(target);
          return <div key={target}>
            <label><input type="checkbox" name={target} checked={enabled} onChange={()=>toggle(target)}/>{label}</label>
            {target === 'bdx' && enabled && <div className="bdxoptions">
              <label><input type="checkbox" name="entityCommands" checked={s.entityCommands}
                onChange={e=>change({entityCommands:e.target.checked})}/>{t('实体转独立命令链','Create entity chain')}</label>
              <label title={t('激活后清空辅助链所在矩形区域，导入前请核对清理范围','Clears the helper area on activation. Check the bounds before import.')}>
                <input type="checkbox" name="selfDestruct" checked={s.entityCommands && s.selfDestruct} disabled={!s.entityCommands}
                  onChange={e=>change({selfDestruct:e.target.checked})}/>{t('执行后自动清理','Clean up after execution')}
              </label>
            </div>}
          </div>;
        })}
      </details>
      <details open>
        <summary>{t('构建检查','Checks')}</summary>
        <label><input type="checkbox" name="requireTests" checked={s.requireTests}
          onChange={e=>change({requireTests:e.target.checked})}/>{t('构建前运行测试','Require passing tests')}</label>
      </details>
      {full&&<details open>
        <summary>{t('测试文件','Test files')} <small>{s.tests.length}</small></summary>
        <p>{t('单独加载这些脚本中的测试。入口文件不可勾选。','Load tests from these scripts separately. The entry is excluded.')}</p>
        <div className="testChoices">
          {!tests.length&&<small>{t('暂无其他脚本','No other scripts')}</small>}
          {tests.map(n=><label key={n}>
            <input type="checkbox" name="testFile" value={n} checked={s.tests.includes(n)}
              onChange={e=>change({tests:e.target.checked?[...s.tests,n]:s.tests.filter(x=>x!==n)})}/>{n}
          </label>)}
        </div>
      </details>}
    </fieldset>}
  </>;
}

export function BuildPane({g,files}:{g:ProjectView;files:FileActions}) {
  const zh = useLang()[0] === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
  const busy = g.saving || g.building;
  const invalid = !!g.folder.error;
  const error = g.settingsError || g.folder.error;
  return <div className="buildpane">
    <header>
      <strong title={g.folder.root}>{g.folder.config.name || g.folder.config.entry}</strong>
      {g.settingsDirty && <small className="buildwarn">● {t('未保存','Unsaved')}</small>}
      <button disabled={busy} onClick={()=>g.openSettings()}><Icon name="gear" size={14}/>{t('项目设置','Project settings')}</button>
    </header>
    <SettingsFields g={g}/>
    {g.settingsDirty && <div className="buildsave">
      <button disabled={busy || !!error} onClick={()=>void g.saveSettings()}>{t('保存配置','Save settings')}</button>
      <button disabled={busy} onClick={g.discard}>{t('放弃修改','Discard')}</button>
    </div>}
    {invalid ? <button className="primary" disabled={busy} onClick={()=>g.editConfig()}>{t('修复配置','Repair configuration')}</button>
      : <button className="primary" disabled={busy || !!error} onClick={()=>void g.runBuild(files)}>
        <Icon name="deliver" size={15}/>{g.building?t('正在构建…','Building…'):t('构建项目','Build project')}
        <kbd>{navigator.platform.startsWith('Mac')?'⌘⇧B':'Ctrl+Shift+B'}</kbd>
      </button>}
    {g.folder.receipt && <footer>
      <button disabled={busy} onClick={()=>void g.command('reveal',g.out)}>{system()?t('打开输出目录','Open output'):t('下载产物','Download outputs')}</button>
      <button disabled={busy || g.settingsDirty} onClick={()=>void g.command('clean',g.out)}>{t('清理产物','Clean outputs')}</button>
    </footer>}
  </div>;
}

function fileSize(bytes?: number) {
  if (bytes === undefined) return '';
  if (bytes < 1024) return bytes + ' B';
  return bytes < 1048576 ? (bytes/1024).toFixed(1)+' KB' : (bytes/1048576).toFixed(1)+' MB';
}

export function BuildLog({g, rebuild}:{g:ProjectView; rebuild:()=>void}) {
  const zh = useLang()[0] === 'zh';
  const t = (cn:string, en:string) => zh ? cn : en;
  const transfer=useContext(ImportTransfer);
  const [sending,setSending]=useState(false);
  const [selection, select] = useState('');
  const [copied, setCopied] = useState('');
  const {runs, head} = g.history;
  const run = runs.find(item => item.id === selection) ?? head;
  const historical = run !== head;
  const b = run?.result;
  const live = !!run && !b;
  const r = b?.receipt ?? (!historical && !live ? g.folder.receipt : undefined);
  const dir = b?.receipt ? b.outDir : g.out;
  const phases = zh
    ? {load:'读取配置',check:'检查入口与源文件',tests:'运行测试',generate:'生成',verify:'校验产物和源码',publish:'写入产物'}
    : {load:'Read configuration',check:'Check entry and sources',tests:'Run tests',generate:'Generate',verify:'Verify outputs and sources',publish:'Publish'};
  const timeline = run?.events.map(e=>`+${e.ms} ms  ${phases[e.phase]}  ${e.detail}`) ?? [];
  const publishing = run?.events.at(-1)?.phase === 'publish';
  const status = live ? t('正在构建','Building') : b?.cancelled ? t('构建已取消','Cancelled')
    : b ? (b.ok ? t('构建成功','Built') : t('构建失败','Failed'))
    : r ? t('上次成功产物','Previous outputs') : t('尚无构建记录','No build log');
  const counts = r ? `${Object.keys(r.files).length} ${t('个文件','files')} · ${r.chains} ${t('条链','chains')} · ${r.blocks} ${t('个命令方块','command blocks')}` : '';
  const testText = b?.tests.map(test => (test.passed?'✓ ':'× ') + test.name).join('  ');
  const problemText = (p: NonNullable<typeof b>['problems'][number]) => p.file ? `${p.file}:${p.line} · ${p.message}` : p.message;
  async function copyLog() {
    const lines = [status, run && new Date(run.started).toLocaleString(), ...timeline, testText,
      ...(b?.problems.map(problemText) ?? []), ...(b?.warnings ?? []), b && b.ms+' ms',
      r && !b?.receipt && t('上次成功产物','Previous outputs'), counts];
    if (r) lines.push(...Object.keys(r.files).map(n => dir+'/'+n+'  '+fileSize(r.sizes?.[n])),
      ...r.scenes.map(scene => JSON.stringify(scene)), ...Object.entries(r.inputs).map(([n,h])=>n+' '+h));
    try {
      await navigator.clipboard.writeText(lines.filter(Boolean).join('\n'));
      setCopied(t('已复制','Copied'));
    } catch { setCopied(t('复制失败','Copy failed')); }
  }
  useEffect(()=>{
    if (!copied) return;
    const id = setTimeout(()=>setCopied(''),1800);
    return ()=>clearTimeout(id);
  },[copied]);
  return <div className="buildlog">
    <header>
      <select aria-label={t('构建记录','Build history')} disabled={g.building || !runs.length}
        value={run?.id ?? ''} onChange={e=>select(e.target.value)}>
        {!head && <option value="">{t('当前项目','Current project')}</option>}
        {runs.map((item,i)=><option key={item.id} value={item.id}>
          {item === head ? t('本次','Latest') : '#'+(runs.length-i)} · {new Date(item.started).toLocaleTimeString()}
          {item.result ? item.result.cancelled?' –':item.result.ok?' ✓':' ×':''}
        </option>)}
      </select>
      {live ? <button disabled={publishing} onClick={g.stopBuild}>{publishing?t('正在写入','Publishing'):t('停止','Stop')}</button>
        : <button disabled={g.building} onClick={rebuild}><Icon name="reset" size={13}/>{t('重新构建','Rebuild')}</button>}
      <button className="copylog" disabled={!run&&!r} onClick={copyLog}>{copied || t('复制日志','Copy')}</button>
      <button disabled={g.building || !runs.length} onClick={g.history.clear}>{t('清空','Clear')}</button>
    </header>
    <div key={run?.id} className="scroll buildbody">
      <div className="buildsummary" role="status">
        <strong className={live || b?.cancelled ? '' : b?.ok ? 'buildok' : b ? 'buildfail' : ''}>{status}</strong>
        {b && <span>{b.ms} ms</span>}
        {b?.receipt && <span>{counts}</span>}
        {timeline.length>0 && <details open={live}>
          <summary>{live ? timeline.at(-1) : t('过程日志','Steps')}</summary>
          {timeline.map((line,i)=><div key={i}>{line}</div>)}
        </details>}
      </div>
      {historical && <div className="buildwarn">{t('历史记录，磁盘文件可能已变化','Historical run. Files may have changed.')}</div>}
      {b?.problems.map((p,i)=>p.file ? <button key={i} className="buildfail" onClick={()=>{
        if(p.file==='mcsim.json')return g.openSettings();
        const line=g.project.reverse.get(p.file)?.get(p.line);
        g.visit(p.file,line?g.project.locate(line):undefined);
      }}>{problemText(p)}</button> : <div className="buildfail" key={i}>{p.message}</div>)}
      {testText && <div>{testText}</div>}
      {b?.warnings.map((w,i)=><div className="buildwarn" key={i}>⚠ {w}</div>)}
      {r&&<>
        {!historical && g.staleBuild && <div className="buildwarn">{t('上次成功产物 · 可能已过期','Previous outputs may be stale')}</div>}
        <div className="buildfolder">
          <strong>{dir}/</strong>
          {!b?.receipt && <span>{counts}</span>}
          {!historical && <button onClick={()=>void g.command('reveal',dir)}>{system()?t('打开目录','Open folder'):t('下载全部','Download all')}</button>}
        </div>
        <div className="buildfiles">
          {Object.keys(r.files).map(n=><div key={n}>
            <button disabled={historical} onClick={()=>void g.command('preview',dir+'/'+n)}>{n}{/\.(bdx|mcstructure)$/.test(n)&&!historical?'  ·  3D':''}</button>
            <small>{fileSize(r.sizes?.[n])}</small>
            {!historical && <>
              {desktop && transfer && /\.(bdx|mcstructure)$/.test(n) && <button className="sendArtifact"
                disabled={sending||g.building||!!transfer.pending} onClick={async()=>{
                  setSending(true);
                  try {
                    const artifact=await g.handoff(dir+'/'+n,r.files[n],g.staleBuild||g.settingsDirty);
                    if (artifact) transfer.send(artifact);
                  } finally { setSending(false); }
                }}>{t('发送到导入器','Send to importer')}</button>}
              {system() && <button onClick={()=>void g.command('copyFile',dir+'/'+n)}>{t('复制路径','Copy path')}</button>}
              <button title={system()?t('在文件管理器中显示','Reveal file'):t('下载','Download')} onClick={()=>void g.command('reveal',dir+'/'+n)}><Icon name={system()?'folder':'import'} size={14}/></button>
            </>}
          </div>)}
        </div>
      {r.scenes.map(s=><div key={s.target}>
        {s.target} · {s.dimension} · {zh?'原点':'origin'} ({s.origin.join(', ')}) · {s.size.join(' × ')}
        {s.helper && <div>
          {zh?'实体辅助链':'Entity helper'} · {s.helper.entities} {zh?'个实体':'entities'} · {s.helper.commandBlocks} {zh?'个额外命令方块':'extra command blocks'}
          <div>{zh?'导入后手动按下石按钮，按钮相对坐标':'After import, press the stone button at offset'} ({s.helper.button.join(', ')})</div>
          {s.helper.clearTo && !b?.ok && <div className="buildwarn">
            {zh?'激活后自动清空相对区域':'Cleared after activation (offsets)'} ({s.helper.button.join(', ')}) → ({s.helper.clearTo.join(', ')})
          </div>}
        </div>}
        {s.minOffset && s.maxOffset && <div>{zh?'方块相对范围':'Block offsets'} ({s.minOffset.join(', ')}) → ({s.maxOffset.join(', ')})</div>}
      </div>)}
      <details><summary>{zh?'构建输入':'Inputs'} · {r.entry}</summary>{Object.entries(r.inputs).map(([n,h])=><div key={n}>{n} · {h.slice(0,12)}</div>)}</details>
      </>}
    </div>
  </div>;
}
