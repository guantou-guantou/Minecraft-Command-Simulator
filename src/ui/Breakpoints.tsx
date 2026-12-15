import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { MapMode } from '@codemirror/state';
import { sourceRevision, pointAt, binding, breakpointIndex, type Breakpoint, type SourceIndex } from '../debug/breakpoints.ts';
import type { Program } from '../language/types.ts';
import type { Project } from '../project/project.ts';
import { moved } from '../project/rename.ts';
import type { ProjectView } from './project.ts';
import type { BreakpointEditor, Dot } from './breakpointGutter.ts';
import { docName, type Doc } from './docs.ts';
import { useLang } from './I18n.tsx';

function load(key:string):Breakpoint[] {
  if (!key) return [];
  try {
    const value=JSON.parse(localStorage.getItem(key)??'[]');
    return value.filter((p:Breakpoint)=>p && typeof p.file==='string' && Number.isSafeInteger(p.line) && p.line>0 &&
      typeof p.anchor==='string' && typeof p.revision==='string' && typeof p.enabled==='boolean');
  } catch {return [];}
}

export function useBreakpoints(doc:Doc,group:ProjectView|undefined,program:Program,project:Project|undefined,jump:(line:number)=>void) {
  const zh=useLang()[0]==='zh';
  const file=group?.file??'';
  const key=group?'mcsim.bp.project:'+group.folder.root:doc.path?'mcsim.bp.file:'+doc.path:'';
  const [points,set]=useState(()=>load(key));
  // An untouched untitled tab may be reused to open an existing file.
  // Load its own record before the first persistence effect for the new key.
  const [owner,setOwner]=useState(key);
  if(owner!==key) {
    setOwner(key);
    if(!points.length) set(load(key));
  }
  const [notice,notify]=useState('');
  const timer=useRef(0);
  const message=(s:string)=>{
    notify(s);
    clearTimeout(timer.current);
    timer.current=window.setTimeout(()=>notify(''),3000);
  };
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  const moves=group?.breakpointMoves;
  const last=useRef(moves);
  useEffect(()=>{
    if(moves && moves!==last.current) set(old=>old.map(p=>({...p,file:moved(p.file,moves)})));
    last.current=moves;
  },[moves]);
  const index=useMemo(()=>{
    let make:ReturnType<typeof breakpointIndex>|undefined;
    const cache=new Map<string,SourceIndex>();
    return (path:string)=>{
      const name=group ? path : project?.sources.keys().next().value??'';
      const text=group?project?.sources.get(path)??(path===file?doc.text:undefined):doc.text;
      if(text===undefined) return;
      if(!cache.has(path)) cache.set(path,(make??=breakpointIndex(program,project))(name,text));
      return cache.get(path);
    };
  },[program,project,doc.text,file,!!group]);
  const rows=useMemo(()=>points.map(p=>{
    const src=index(p.file);
    const site=binding(p,src);
    return {p,site,line:site?.physical??p.line};
  }),[index,points]);
  useEffect(()=>{
    if(!key) return;
    try {
      if(!points.length) localStorage.removeItem(key);
      else localStorage.setItem(key,JSON.stringify(rows.map(({p,site})=>site?
        {...pointAt(p.file,site,index(p.file)!),enabled:p.enabled}:p)));
    } catch {message(zh?'断点仅在当前会话保留':'Breakpoints saved for this session only');}
  },[key,points,index,rows]);
  const dots=useMemo(()=>{
    const result=new Map<number,Dot>();
    // A deleted line may now hold another breakpoint. Prefer the live one.
    for(const {p,line,site} of rows) if(p.file===file && (site || !result.has(line)))
      result.set(line,!site?'pending':p.enabled?'enabled':'disabled');
    return result;
  },[rows,file]);
  const remove=(p:Breakpoint)=>set(old=>old.filter(x=>x!==p));
  const toggle=(line:number)=>{
    const src=index(file);
    const site=src?.lines.get(line);
    const existing=rows.find(r=>r.p.file===file && r.site && r.line===site?.physical)
      ?? rows.find(r=>r.p.file===file && r.line===line);
    if(existing) {remove(existing.p);notify('');return;}
    if(!src||!site?.count) {
      const reasons={
        empty:zh?'空行和注释不能设置断点':'Blank lines and comments cannot stop',
        test:zh?'测试步骤不能设置断点':'Test steps cannot stop',
        function:zh?'请在调用函数的命令上设置断点':'Set the breakpoint on the function call',
        chain:zh?'请在链内的命令上设置断点':'Choose a command inside the chain',
        cb:zh?'请在 cb 配置后的命令上设置断点':'Choose the command after cb',
        unused:zh?'请先将此脚本引入项目入口':'Include this script in the project first',
        other:zh?'只能在命令链的可执行命令上设置断点':'Choose an executable chain command',
      };
      message(reasons[site?.reason??'other']);
      return;
    }
    set(old=>[...old,pointAt(file,site,src)]);
    message(zh?'断点已设置 · F8 启动调试':'Breakpoint set · F8 to debug');
  };
  const edit:BreakpointEditor['edit']=u=>{
    if(!dots.size) return;
    const before=u.startState.doc,after=u.state.doc;
    const revision=sourceRevision(after.toString());
    // Map the first non-space character, not the preceding newline. A deleted
    // command must never fall through to an identical command on the next line.
    const updates=new Map<Breakpoint,Breakpoint>();
    for(const {p,site,line} of rows) {
      if(p.file!==file || !site || line>before.lines) continue;
      const old=before.line(line);
      const pos=u.changes.mapPos(old.from+Math.max(0,old.text.search(/\S/)),1,MapMode.TrackAfter);
      updates.set(p,pos===null ? {...p,line,deleted:true,revision:index(file)!.revision}
        : {...p,line:after.lineAt(pos).number,deleted:false,revision});
    }
    set(old=>old.map(p=>updates.get(p)??p));
  };
  const bound = useMemo(()=>new Map(rows.flatMap(({site,p})=>site?[[site.virtual,p] as const]:[])),[rows]);
  const canBind=(line:number)=>!project || !!group || project.locate(line)?.file===project.sources.keys().next().value;
  const toggleSource=(line:number)=>{
    const existing=bound.get(line);
    if(existing) return remove(existing);
    const target=project?.locate(line);
    const path=group ? target?.file : '';
    if(path===undefined || (!group && target && target.file!==project?.sources.keys().next().value)) return;
    const src=index(path);
    const site=target ? src?.lines.get(target.physical) : [...(src?.lines.values()??[])].find(x=>x.logical===line);
    if(src && site?.count) set(old=>[...old,pointAt(path,site,src)]);
  };
  return {rows,dots,bound,toggleSource,canBind,notice,toggle,edit,remove,filename:docName(doc),set,
    go:(row:typeof rows[number])=>{if(row.site) jump(row.site.virtual);}};
}

export const BreakpointContext=createContext<ReturnType<typeof useBreakpoints>|null>(null);

export function BreakpointList() {
  const bp=useContext(BreakpointContext);
  const zh=useLang()[0]==='zh';
  if(!bp) return null;
  const {rows,set}=bp;
  const files=[...new Set(rows.map(r=>r.p.file))].sort();
  const enabled=rows.some(r=>r.p.enabled);
  return <details className="bpList" open>
    <summary>{zh?'断点':'Breakpoints'} · {rows.length} <kbd>F9</kbd></summary>
    {!rows.length?<small>{zh?'点击行号左侧或按 F9 设置断点':'Click the gutter or press F9'}</small>:<>
      <div className="bpActions">
        <button onClick={()=>set(old=>old.map(p=>({...p,enabled:!enabled})))}>{enabled?(zh?'全部禁用':'Disable all'):(zh?'全部启用':'Enable all')}</button>
        <button onClick={()=>set([])}>{zh?'清空':'Clear all'}</button>
      </div>
      {files.map(file=><div key={file}>
        <strong>{file||bp.filename}</strong>
        {rows.filter(r=>r.p.file===file).sort((a,b)=>a.line-b.line).map(row=>{
          const {p,site,line}=row;
          return <div className="bpRow" key={rows.indexOf(row)}>
            <input type="checkbox" checked={p.enabled} aria-label={zh?'启用断点':'Enable breakpoint'}
              onChange={()=>set(old=>old.map(x=>x===p?{...x,enabled:!p.enabled}:x))}/>
            <button disabled={!site} onClick={()=>bp.go(row)} title={site?.text}>
              L{line} · {site?.text??(zh?'? 待绑定':'? Unbound')}
            </button>
            {site && site.count>1&&<small>×{site.count}</small>}
            <button aria-label={zh?'移除断点':'Remove breakpoint'} onClick={()=>bp.remove(p)}>×</button>
          </div>;
        })}
      </div>)}
    </>}
  </details>;
}
