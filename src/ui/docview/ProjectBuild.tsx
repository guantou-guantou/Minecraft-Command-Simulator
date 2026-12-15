import { useEffect, useRef, useState } from 'react';
import { EditorView, Decoration, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { acceptCompletion, autocompletion, closeBrackets, type CompletionContext } from '@codemirror/autocomplete';
import { configOf, TARGETS } from '../../project/project.ts';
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
  let error='';
  if (o.config) try {
    const c=configOf(text);
    for(const file of [c.entry,...(c.tests??[])]) if(!g.folder.files.some(f=>f.name===file)) throw Error('Missing: '+file);
  } catch(e){error=String(e);}
  const close=()=>g.setOverlay(undefined);
  return <dialog ref={ref} className="projectdialog" onCancel={close}>
    <header>{o.title}<button onClick={close}>×</button></header>
    {o.config?<ConfigEditor g={g} change={setText}/>:<pre>{text}</pre>}
    {o.config&&<footer>
      <span className={error?'buildfail':'muted'}>{error|| (zh?'配置有效':'Valid configuration')}</span>
      <button onClick={close}>{zh?'取消':'Cancel'}</button>
      <button className="primary" disabled={!!error} onClick={()=>void g.saveConfig(text)}>{zh?'保存配置':'Save settings'}</button>
    </footer>}
  </dialog>;
}

export function BuildPane({g,files}:{g:ProjectView;files:FileActions}) {
  const zh=useLang()[0]==='zh';
  const b=g.folder.config.build;
  return <div className="buildpane">
    <h3>{g.folder.config.name??g.folder.config.entry}</h3>
    <p>{zh?'入口':'Entry'}　{g.folder.config.entry}</p>
    <p>{zh?'输出':'Output'}　{g.out}/</p>
    <p>{(b?.targets??['commands','manifest','functions']).join(' · ')}</p>
    <p>{zh?'初始场景':'Initial scene'} · {b?.dimension??'overworld'}</p>
    <p>{b?.requireTests?(zh?'要求全部测试通过':'Tests required'):(zh?'跳过测试':'Tests skipped')}</p>
    <button className="primary" disabled={g.building} onClick={()=>void g.runBuild(files)}>{zh?'构建项目':'Build project'}</button>
    <button onClick={()=>g.editConfig()}>mcsim.json</button>
    {g.folder.receipt&&<>
      <button onClick={()=>void g.command('reveal',g.out)}>{zh?'打开目录':'Show output'}</button>
      <button onClick={()=>void g.command('clean',g.out)}>{zh?'清理产物':'Clean'}</button>
    </>}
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
