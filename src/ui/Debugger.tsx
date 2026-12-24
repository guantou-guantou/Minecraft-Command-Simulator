import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { DebugController, type Action, type Reason } from '../debug/controller.ts';
import { readWatch, type Watch } from '../debug/watch.ts';
import { DIMENSIONS, type Dimension } from '../language/dimension.ts';
import { lintCommands } from '../language/cmdlint.ts';
import { SYNC_LIMIT } from './useCommandLint.ts';
import { logicalLines } from '../language/lines.ts';
import { label } from '../engine/types.ts';
import type { SimState } from './docview/useSimulation.ts';
import type { useBreakpoints } from './Breakpoints.tsx';
import { Icon } from './Icon.tsx';
import { useLang } from './I18n.tsx';

const reasons:Record<Reason,[string,string]>={
  entry:['入口','Entry'], breakpoint:['命中断点','Breakpoint'], step:['单步完成','Stepped'],
  tick:['本刻结束','Tick finished'], pause:['手动暂停','Paused'], end:['执行结束','Finished'],
  steps:['达到步数上限，可继续','Step limit · resume to continue'], ticks:['达到刻数上限，可继续','Tick limit · resume to continue']
};

export function useDebugger(s:SimState,bp:ReturnType<typeof useBreakpoints>,active:boolean,issues:number,
  text:string,name:string,jump:(line:number)=>void,show:(line:number)=>void,select:(key:string)=>void) {
  const zh=useLang()[0]==='zh';
  const cursor=useRef<DebugController | null>(null);
  const timer=useRef<number | undefined>(undefined);
  const [watches,pin]=useState<Watch[]>([]);
  const before=useRef(new Map<Watch,string>());
  const lines=useRef(new Set<number>());
  const callbacks=useRef({show,refresh:s.refresh});
  const cancel=()=>{window.clearTimeout(timer.current);timer.current=undefined;};
  const driver=cursor.current;
  const busy=!!driver && !driver.reason;
  const stale=s.stale || s.invalid;
  const invalid=s.invalid || issues>0;
  const pause=(reveal=false)=>{
    if(cursor.current && !cursor.current.reason){
      cancel();
      cursor.current.pause();
      if(reveal) show(cursor.current.candidate?.line??0);
      s.refresh();
    }
  };
  useLayoutEffect(()=>{
    callbacks.current={show,refresh:s.refresh};
    lines.current=new Set([...bp.bound].filter(([,p])=>p.enabled).map(([n])=>n));
    if(!active || stale) pause();
  });
  useLayoutEffect(()=>cancel,[]);
  const close=()=>{cancel();cursor.current=null;before.current.clear();};
  const stop=()=>{close();s.stopDebug();};
  const reset=()=>{if(!s.invalid){close();s.reset();}};
  const start=(action:Action)=>{
    if(!active || cursor.current?.reason===null) return;
    let d=cursor.current;
    if(!d || stale || d.reason==='end'){
      if(invalid || !s.checked.length) return;
      // The worker result for a large edited script may still describe its previous revision.
      if(!s.project && text.length>=SYNC_LIMIT && lintCommands(text).length) return;
      d=cursor.current=new DebugController(s.startDebug());
      if(action==='next'||!lines.current.size) action='entry';
    }
    const run=d;
    before.current=new Map(watches.map(w=>[w,readWatch(run.sim,w)]));
    run.resume(action);
    s.refresh();
    const batch=()=>{
      if(cursor.current!==run || run.reason) return;
      const until=performance.now()+7;
      for(let i=0;i<512 && performance.now()<until;i++){
        if(run.advance(lines.current)){
          callbacks.current.refresh();
          callbacks.current.show(run.candidate?.line??0);
          return;
        }
      }
      timer.current=window.setTimeout(batch,0);
    };
    timer.current=window.setTimeout(batch,0);
  };
  const next=!busy && !stale ? driver?.candidate : null;
  const site=next?.line ? s.project?.locate(next.line) : undefined;
  const physical=next?.line ? site?.physical ?? ((logicalLines(text).find(g=>g.line===next.line)?.physical??-1)+1) : 0;
  const local=site && site.file!==name ? 0 : physical;
  const status=!driver?'':stale?(zh?'源码已变更，请重新调试':'Source changed · restart debugging'):
    driver.reason?reasons[driver.reason][zh?0:1]:zh?'调试中':'Running';
  return {s,bp,zh,driver,busy,stale,invalid,issues,next,local,status,start,pause,stop,reset,jump,select,
    location:physical?(site?.file||name||bp.filename)+':'+physical:'',
    watches,pin,before:before.current};
}
export const DebugContext=createContext<ReturnType<typeof useDebugger>|null>(null);

export function DebugControls(){
  const d=useContext(DebugContext)!;
  const {zh,driver,busy,stale,s}=d;
  const restart=!driver || stale || driver.reason==='end';
  const startIcon = !driver ? 'debug' : restart ? 'restartDebug' : 'play';
  return <>
    {busy && !stale ? <button data-debug="pause" className="primary" onClick={()=>d.pause(true)}><Icon name="pause" /> {zh?'暂停':'Pause'}</button> :
      <button className={driver?'primary':'debugStart'} data-debug="start" disabled={restart && (d.invalid||!s.checked.length)}
        title={!restart?'F8':d.issues?(zh?`先修好「问题」里的 ${d.issues} 个问题，才能调试`:`Fix the ${d.issues} issue(s) in Problems before debugging`):
          d.invalid?(zh?'请先解决源码或项目问题':'Resolve source or project issues first'):
          !s.checked.length?(zh?'先在「命令链」里选择要调试的链':'Choose a chain to debug first'):'F8'} onClick={()=>d.start('continue')}>
        <Icon name={startIcon} /> {restart?(driver?(zh?'重新调试':'Restart'):(zh?'调试':'Debug')):(zh?'继续':'Continue')}</button>}
    {driver && <>
      <button data-debug="step" disabled={busy||restart} title="F10" onClick={()=>d.start('next')}><Icon name="step" /> {zh?'单步':'Step'}</button>
      <button data-debug="tick" disabled={busy||restart} title="F6" onClick={()=>d.start('tick')}><Icon name="nextTick" /> {zh?'下一刻':'Next tick'}</button>
      <button data-debug="stop" title="Shift+F8" onClick={d.stop}><Icon name="stop" /> {zh?'停止':'Stop'}</button>
      <button disabled={s.invalid} onClick={d.reset}><Icon name="reset" /> {zh?'重置':'Reset'}</button>
      <span className="dbgStatus" role="status">{d.status} · {zh?'刻':'Tick'} {s.sim.tick}</span>
      {d.next?.line ? <button className="dbgSource" onClick={()=>d.jump(d.next!.line)}>{zh?'显示源码':'Source'} · {d.location}</button>:null}
    </>}
  </>;
}

export function DebugInspector(){
  const d=useContext(DebugContext);
  if(!d?.driver) return null;
  const {zh,driver,next,s}=d;
  const last=driver.last;
  return <section className="debugInfo">
    <b>{d.status} · {zh?'刻':'Tick'} {s.sim.tick}</b>
    {next&&<>
      <div>{zh?'即将处理':'Next'} · {next.chain??'—'} #{next.index+1}</div>
      <div>{next.dim} · {next.pos?.join(', ')??(zh?'虚拟链':'Virtual chain')}</div>
      {d.location&&<button onClick={()=>d.jump(next.line)}>{d.location}</button>}
      <code>/{next.command}</code>
    </>}
    {!d.busy && last&&<div className="dbgLast">{zh?'上一步':'Previous'} · {last.skipped?(zh?'跳过':'Skipped'):last.ok?(zh?'成功':'OK'):(zh?'失败':'Failed')}<code>/{last.command}</code></div>}
    <Watches/>
  </section>;
}

function Watches(){
  const {zh,s,watches,pin,before,busy}=useContext(DebugContext)!;
  const [type,setType]=useState<Watch['type']>('score');
  const [holder,setHolder]=useState(''),[objective,setObjective]=useState('');
  const [id,setId]=useState(''),[cell,setCell]=useState('');
  const [dim,setDim]=useState<Dimension>('overworld');
  const entities=s.sim.world.entities;
  const coords=cell.trim().split(/[ ,，]+/);
  const entity=id || String(entities[0]?.id??'');
  const item:Watch|undefined=type==='score'?holder.trim()&&objective.trim()?{type,holder:holder.trim(),objective:objective.trim()}:undefined:
    type==='tags'?entity?{type,id:Number(entity)}:undefined:
    coords.length===3 && coords.every(n=>/^-?\d+$/.test(n))?{type,dim,cell:coords.map(Number).join(',')}:undefined;
  return <fieldset disabled={busy} className="watches">
    <legend>{zh?'监视':'Watch'}</legend>
    {watches.map(w=>{
      const old=before.get(w),value=readWatch(s.sim,w);
      return <div key={JSON.stringify(w)}>
        <button onClick={()=>pin(watches.filter(x=>x!==w))}>×</button>
        {w.type==='score'?w.holder+' · '+w.objective:w.type==='tags'?'#'+w.id+' tags':w.dim+' '+w.cell}
        <strong>{old!==undefined&&old!==value?old+' → ':''}{value}</strong>
      </div>;
    })}
    <select value={type} onChange={e=>setType(e.target.value as Watch['type'])}>
      <option value="score">{zh?'计分板':'Score'}</option><option value="tags">{zh?'实体标签':'Tags'}</option><option value="block">{zh?'方块':'Block'}</option>
    </select>
    {type==='score'?<>
      <input placeholder={zh?'持有者':'Holder'} value={holder} onChange={e=>setHolder(e.target.value)}/>
      <input placeholder={zh?'计分项':'Objective'} value={objective} onChange={e=>setObjective(e.target.value)}/>
    </>:type==='tags'?<select value={entity} onChange={e=>setId(e.target.value)}>{entities.map(e=><option key={e.id} value={e.id}>#{e.id} {label(e)}</option>)}</select>:<>
      <select value={dim} onChange={e=>setDim(e.target.value as Dimension)}>{DIMENSIONS.map(x=><option key={x}>{x}</option>)}</select>
      <input placeholder="x y z" value={cell} onChange={e=>setCell(e.target.value)}/>
    </>}
    <button disabled={!item||watches.some(w=>JSON.stringify(w)===JSON.stringify(item))} onClick={()=>item&&pin([...watches,item])}>＋ {zh?'固定':'Pin'}</button>
  </fieldset>;
}

export function BlockActions({dim,cell}:{dim:Dimension;cell:string}){
  const d=useContext(DebugContext);
  if(!d) return null;
  const {s,zh,bp}=d;
  const src=s.sim.sourceAt(cell.split(',').map(Number) as [number,number,number],dim);
  if(d.stale || !src) return <small>{d.stale?(zh?'请先重置世界':'Reset the world first'):
    (zh?'运行时方块或来源不唯一，无法绑定':'Runtime or ambiguous block · no source binding')}</small>;
  if(!bp.canBind(src.line)) return <small>{zh?'请用项目模式打开依赖文件':'Open this dependency in project mode'}</small>;
  const exists=bp.bound.has(src.line);
  return <div className="blockActions">
    <button onClick={()=>bp.toggleSource(src.line)}>{exists?(zh?'移除断点':'Remove breakpoint'):(zh?'添加断点':'Add breakpoint')}</button>
    <button onClick={()=>d.jump(src.line)}>{zh?'查看源码':'Show source'}</button>
  </div>;
}
