import { useEffect, useRef, useState } from 'react';
import { EditorView, Decoration, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { acceptCompletion, autocompletion, closeBrackets, type CompletionContext } from '@codemirror/autocomplete';
import { checkConfig, type Settings } from '../buildSettings.ts';
import { Icon } from '../Icon.tsx';
import { TARGETS, type Target } from '../../project/project.ts';
import { DIMENSIONS } from '../../language/dimension.ts';
import type { ProjectView } from '../project.ts';
import type { FileActions } from '../DocView.tsx';
import { useLang } from '../I18n.tsx';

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
  return <dialog ref={ref} className="projectdialog" onCancel={close}>
    <header>{o.title}<button onClick={close}>×</button></header>
    {o.config?<ConfigEditor g={g} change={setText}/>:<pre>{text}</pre>}
    {o.config&&<footer>
      <span className={error?'buildfail':'muted'}>{conflict ? (zh?'磁盘配置已更改，请先复制草稿':'Configuration changed. Copy the draft first.') : error|| (zh?'配置有效':'Valid configuration')}</span>
      <button onClick={close}>{zh?'取消':'Cancel'}</button>
      <button className="primary" disabled={!!error || conflict || g.saving} onClick={()=>void g.saveConfig(text)}>{zh?'保存配置':'Save settings'}</button>
    </footer>}
  </dialog>;
}

export function BuildPane({g,files}:{g:ProjectView;files:FileActions}) {
  const zh = useLang()[0] === 'zh';
  const t = (cn: string, en: string) => zh ? cn : en;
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
  const scripts = g.folder.files.filter(f => !g.folder.config.tests?.includes(f.name));
  const error = g.settingsError || g.folder.error;
  return <div className="buildpane">
    <header>
      <strong title={g.folder.root}>{g.folder.config.name || g.folder.config.entry}</strong>
      {g.settingsDirty && <small className="buildwarn">● {t('未保存','Unsaved')}</small>}
      <button disabled={busy} onClick={()=>g.editConfig()} title={t('编辑配置','Edit configuration')}>{'{ }'} mcsim.json</button>
    </header>
    {error && <div className="buildfail" role="alert">{error}</div>}
    {(!invalid || g.settingsDirty) && <fieldset disabled={busy || g.settingsChanged}>
      <details open>
        <summary>{t('基本配置','Settings')}</summary>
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
    </fieldset>}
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
      <button disabled={busy} onClick={()=>void g.command('reveal',g.out)}>{t('打开输出目录','Open output')}</button>
      <button disabled={busy || g.settingsDirty} onClick={()=>void g.command('clean',g.out)}>{t('清理产物','Clean outputs')}</button>
    </footer>}
  </div>;
}

export function BuildLog({g}:{g:ProjectView}) {
  const zh=useLang()[0]==='zh';
  const b=g.build,r=g.folder.receipt??b?.receipt;
  return <div className="scroll buildlog" aria-live="polite">
    <strong className={b&&!b.ok?'buildfail':''}>{g.building?'…':b?(b.ok?(zh?'构建成功':'Built'):(zh?'构建失败':'Failed')):(zh?'交付 → 构建':'Deliver → Build')}</strong>
    {b&&<>　{b.ms} ms　{b.tests.length?b.tests.map(t=>(t.passed?'✓ ':'× ')+t.name).join(' · '):(zh?'未运行测试':'Tests not run')}</>}
    {b?.problems.map((p,i)=><div key={i}><button className="buildfail" onClick={()=>{
      if(p.file==='mcsim.json')return g.editConfig();
      const line=g.project.reverse.get(p.file)?.get(p.line);
      g.visit(p.file,line?g.project.locate(line):undefined);
    }}>{p.file}:{p.line} · {p.message}</button></div>)}
    {b?.warnings.map((w,i)=><div className="buildwarn" key={i}>{w}</div>)}
    {r&&<>
      {g.staleBuild&&<div className="buildwarn">{zh?'上次成功产物 · 可能已过期':'Previous outputs may be stale'}</div>}
      <div>{g.out}/　{Object.keys(r.files).length} {zh?'个文件':'files'} · {r.chains} {zh?'条链':'chains'} · {r.blocks} {zh?'个命令方块':'command blocks'}</div>
      {Object.keys(r.files).map(n=><button key={n} onClick={()=>void g.command('preview',g.out+'/'+n)}>{n}</button>)}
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
  </div>;
}
