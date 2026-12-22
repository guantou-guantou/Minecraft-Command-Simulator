import { useEffect, useRef, useState } from 'react';
import { under } from '../../project/rename.ts';
import { useLang } from '../I18n.tsx';
import { Icon } from '../Icon.tsx';
import { baseName } from '../desktop.ts';
import { platform } from '../platform.ts';
import { isDirty } from '../docs.ts';
import type { ProjectView } from '../project.ts';
import type { FileActions } from '../DocView.tsx';

const parent = (s:string) => s.slice(0,Math.max(0,s.lastIndexOf('/')));
const join = (a:string,b:string) => a ? a+'/'+b : b;
const config = 'mcsim.json';
type Edit = { from?:string; value:string; dir:boolean; at:string };
type Clip = { names:string[]; copy:boolean };
export function ProjectTree({group:g,files}: {group:ProjectView;files:FileActions}) {
  const zh = useLang()[0]==='zh';
  const t = (a:string,b:string) => zh?a:b;
  const system=platform?.caps.fileManager!==false;
  const {file,folder,project,out}=g;
  const tree = useRef<HTMLDivElement>(null);
  const restored=useRef(false);
  const [selection,setSelection] = useState([file]);
  const [filter,setFilter] = useState('');
  const [edit,setEdit] = useState<Edit>();
  const [menu,setMenu] = useState<{x:number;y:number}>();
  const [clip,setClip] = useState<Clip>();
  const drag = useRef<string[]>([]);
  const storage='mcsim:tree:'+folder.root;
  const [fold,setFold] = useState<Set<string>>(()=>{
    try { return new Set(JSON.parse(localStorage.getItem(storage)??JSON.stringify([out]))); } catch { return new Set(); }
  });
  const selected=selection.at(-1)??'';
  const artifacts = Object.keys(folder.receipt?.files??{}).map(n=>join(out,n));
  const paths = [config,...folder.files.map(f=>f.name),...artifacts];
  const dirs = new Set(folder.directories);
  for(const p of paths) for(let d=parent(p);d;d=parent(d)) dirs.add(d);
  const isOutput = (p:string)=>under(p,out);
  const writable=(n:string)=>!!n && n!==config && !isOutput(n) && !under(out,n);
  const mutable=selection.length>0 && selection.every(writable);
  const dir=dirs.has(selected)?selected:parent(selected);
  const rows:string[]=[];
  const children=new Map<string,string[]>();
  const all=[...dirs,...paths];
  const settingsLabel=t('项目设置','Project settings');
  const visible=new Set<string>();
  if(filter)for(const p of all)if((p===config?p+' '+settingsLabel:p).toLowerCase().includes(filter.toLowerCase()))
    for(let d=p;d;d=parent(d))visible.add(d);
  for (const p of all) {
    if(filter&&!visible.has(p))continue;
    const d=parent(p);
    if (!children.has(d)) children.set(d,[]);
    children.get(d)!.push(p);
  }
  function walk(d:string) {
    for (const p of (children.get(d)??[]).sort((a,b)=>Number(dirs.has(b))-Number(dirs.has(a))||a.localeCompare(b))) {
      rows.push(p);
      if (dirs.has(p) && (filter || !fold.has(p))) walk(p);
    }
  }
  walk('');
  function toggle(n:string) {
    const next=new Set(fold);
    if (!next.delete(n)) next.add(n);
    setFold(next);
  }
  useEffect(()=>{localStorage.setItem(storage,JSON.stringify([...fold]));},[fold,storage]);
  function focus(n:string) {
    setSelection([n]);
    tree.current?.querySelectorAll<HTMLButtonElement>('[data-file]').forEach(b=>{if(b.dataset.file===n)b.focus();});
  }
  useEffect(()=>{
    setSelection([file]);
    setFilter('');
    setFold(old=>new Set([...old].filter(d=>!under(file,d))));
    const scroll=tree.current?.closest('.sidebody');
    const id=requestAnimationFrame(()=>{
      if (!restored.current && scroll) {
        scroll.scrollTop=Number(sessionStorage.getItem(storage+':scroll')??0);
        restored.current=true;
      }
      tree.current?.querySelector('.on')?.scrollIntoView({block:'nearest'});
    });
    return ()=>cancelAnimationFrame(id);
  },[file]);
  useEffect(()=>{
    const close=()=>setMenu(undefined);
    const scroll=tree.current?.closest('.sidebody');
    const save=()=>sessionStorage.setItem(storage+':scroll',String(scroll?.scrollTop??0));
    scroll?.addEventListener('scroll',save);
    window.addEventListener('click',close);
    return ()=>{
      scroll?.removeEventListener('scroll',save);
      window.removeEventListener('click',close);
    };
  },[storage]);
  const open=(n:string)=>{
    if (!n) return;
    if (dirs.has(n)) toggle(n);
    else if (n===config) g.openSettings();
    else if (isOutput(n)) void g.command('preview',n);
    else g.visit(n);
  };
  const start=(folder:boolean,from?:string)=>{
    const at=from?parent(from):dir;
    if (isOutput(at)) return;
    setFilter('');
    setFold(old=>new Set([...old].filter(d=>!under(at,d))));
    setEdit({at,dir:folder,from,value:from?baseName(from):''});
  };
  const rename=()=>{if (mutable && selection.length===1) start(dirs.has(selected),selected);};
  async function paste(c:Clip,d:string) {
    if (isOutput(d)) return;
    const moves=g.roots(c.names).map(from=>{
      let to=join(d,baseName(from));
      if(c.copy && to===from) to=dirs.has(from)?from+'-copy':from.replace(/\.mcsim$/i,'-copy.mcsim');
      return {from,to};
    });
    if (await g.transfer(moves,c.copy)) {
      if (!c.copy) setClip(undefined);
      setSelection(moves.map(m=>m.to));
      if(fold.has(d)) toggle(d);
    }
  }
  function form() {
    return edit && <form key="edit" style={{paddingLeft:(edit.at?edit.at.split('/').length:0)*14}}
      onSubmit={async e=>{
        e.preventDefault();
        const name=join(edit.at,edit.value.trim());
        if(await g.changeFile(name,edit.from,edit.dir)) setEdit(undefined);
      }}>
      <input autoFocus value={edit.value} placeholder={edit.dir?'folder':'file.mcsim'} onFocus={e=>e.target.select()}
        onChange={e=>setEdit({...edit,value:e.target.value})} onKeyDown={e=>{if(e.key==='Escape')setEdit(undefined);}}/>
      <button disabled={!edit.value.trim()}>✓</button><button type="button" onClick={()=>setEdit(undefined)}>×</button>
    </form>;
  }
  const keyDown=(e:React.KeyboardEvent)=>{
    if(e.target instanceof HTMLInputElement || !rows.length) return;
    const i=rows.indexOf(selected);
    const key=(e.ctrlKey||e.metaKey)?'mod-'+e.key.toLowerCase():e.key;
    switch(key){
      case 'ArrowDown': focus(rows[Math.min(rows.length-1,i+1)]);break;
      case 'ArrowUp': focus(rows[Math.max(0,i-1)]);break;
      case 'ArrowLeft': if(dirs.has(selected)&&!fold.has(selected))toggle(selected);else focus(parent(selected));break;
      case 'ArrowRight': if(dirs.has(selected)){if(fold.has(selected))toggle(selected);else if(parent(rows[i+1]??'')===selected)focus(rows[i+1]);}break;
      case 'F2':rename();break;
      case 'mod-c':case 'mod-x':if(mutable)setClip({names:selection,copy:key==='mod-c'});break;
      case 'mod-v':if(clip)void paste(clip,dir);break;
      case 'Delete':case 'mod-backspace':if(mutable)void g.trash(selection);break;
      case 'Escape':setMenu(undefined);setClip(undefined);setSelection([file]);break;
      default:return;
    }
    e.preventDefault();
    e.stopPropagation();
  };
  const tests=folder.config.tests??[];
  const single=selection.length===1;
  const script=single && mutable && !dirs.has(selected);
  const errors = new Map<string,number>();
  for(const d of project.diagnostics) errors.set(d.source.file,(errors.get(d.source.file)??0)+1);
  return <section className="projecttree" onKeyDown={keyDown}>
    <header title={folder.root}>{folder.config.name || baseName(folder.root)}</header>
    <div className="projecttools">
      <button data-action="new" disabled={isOutput(dir)} title={t('新建文件','New file')} onClick={()=>start(false)}><Icon name="newFile"/></button>
      <button data-action="mkdir" disabled={isOutput(dir)} title={t('新建文件夹','New folder')} onClick={()=>start(true)}><Icon name="newProject"/></button>
      <button title={t('全部保存','Save all')} onClick={files.saveAll}><Icon name="save"/></button>
      <button title={t('全部折叠','Collapse all')} onClick={()=>setFold(new Set(dirs))}><Icon name="collapse"/></button>
      <button data-action="menu" className="touchonly" title={t('更多操作','More actions')} aria-label={t('更多操作','More actions')} onClick={e=>{e.stopPropagation();const r=e.currentTarget.getBoundingClientRect();setMenu(menu?undefined:{x:Math.max(6,Math.min(r.left,window.innerWidth-225)),y:Math.max(6,Math.min(r.bottom,window.innerHeight-470))});}}>⋯</button>
      {!system&&<button data-action="download" title={t('下载项目（zip）','Download project (zip)')} onClick={()=>void g.command('reveal','')}><Icon name="import"/></button>}
      <button title={t('刷新','Refresh')} onClick={g.refresh}><Icon name="reset"/></button>
    </div>
    <input className="treefilter" placeholder={t('筛选文件…','Filter files…')} value={filter} onChange={e=>setFilter(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setFilter('');}}/>
    <div ref={tree} onClick={e=>{if(e.target===e.currentTarget)setSelection([]);}} className="projectfiles" role="tree" aria-multiselectable="true"
      onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(drag.current.length)void paste({names:drag.current,copy:e.altKey},'');}}
      onContextMenu={e=>{
        e.preventDefault();
        const name=(e.target as Element).closest<HTMLElement>('[data-file]')?.dataset.file;
        if (!name || !selection.includes(name)) setSelection(name?[name]:[]);
        setMenu({x:Math.min(e.clientX,window.innerWidth-225),y:Math.max(6,Math.min(e.clientY,window.innerHeight-470))});
      }}>
      {edit&&!edit.from&&!edit.at&&form()}
      {rows.map((n,i)=>{
        if (edit?.from===n) return form();
        const doc=g.buffer.get(n), directory=dirs.has(n), active=selection.includes(n);
        return <div key={n}>
          <button role="treeitem" aria-selected={active} aria-expanded={directory?!fold.has(n):undefined}
            className={n===file?'on':''} data-file={n} title={n} style={{paddingLeft:4+(n.split('/').length-1)*14}}
            draggable={writable(n)} onDragStart={e=>{drag.current=active&&mutable?selection:[n];e.dataTransfer.setData('text/plain',n);}}
            onDragEnd={()=>{drag.current=[];}} onDrop={e=>{e.preventDefault();e.stopPropagation();if(drag.current.length)void paste({names:drag.current,copy:e.altKey},directory?n:parent(n));}}
            onClick={e=>{
              if(e.shiftKey && selected){const j=rows.indexOf(selection[0]);setSelection(rows.slice(Math.min(i,j),Math.max(i,j)+1));return;}
              if(e.ctrlKey||e.metaKey){setSelection(active?selection.filter(p=>p!==n):[...selection,n]);return;}
              setSelection([n]);open(n);
            }}>
            {directory&&<span>{fold.has(n)&&!filter?'▸':'▾'}</span>}
            <Icon size={15} name={directory?'folder':n===config?'gear':isOutput(n)?'deliver':tests.includes(n)?'tests':'script'}/>
            <span>{n===config?settingsLabel:baseName(n)}</span>{(n===config?g.settingsDirty:doc&&isDirty(doc))&&<b>●</b>}
            {n===out?<small>{t('产物','Output')}</small>:n===folder.config.entry?<small>{t('入口','Entry')}</small>:
              writable(n)&&!directory&&!project.sources.has(n)&&<small>{t('未引用','Unused')}</small>}
            {errors.has(n)&&<strong>{errors.get(n)}</strong>}
          </button>
          {edit&&!edit.from&&edit.at===n&&form()}
        </div>;
      })}
    </div>
    {menu&&<div className="treemenu" style={{left:menu.x,top:menu.y}} role="menu">
      {!isOutput(dir)&&<>
        <button onClick={()=>start(false)}>{t('新建文件','New file')}</button><button onClick={()=>start(true)}>{t('新建文件夹','New folder')}</button>
      </>}
      {single&&selected===config&&<button data-action="json" onClick={()=>g.editConfig()}>{t('编辑 JSON','Edit JSON')}</button>}
      {single&&<button onClick={()=>open(selected)}>{t('打开','Open')}</button>}
      {mutable&&<>
        {single&&<button data-action="rename" onClick={rename}>{t('重命名','Rename')}　F2</button>}
        <button onClick={()=>setClip({names:selection,copy:true})}>{t('复制','Copy')}</button>
        <button onClick={()=>setClip({names:selection,copy:false})}>{t('剪切','Cut')}</button>
        <button onClick={()=>void g.trash(selection)}>{system?t('移到废纸篓','Move to trash'):t('永久删除','Delete for good')}</button>
      </>}
      {clip&&!isOutput(dir)&&<button onClick={()=>void paste(clip,dir)}>{t('粘贴到','Paste into')} {dir||'/'}</button>}
      {script&&<>
        {selected===file&&<button onClick={files.saveAs}>{t('另存为','Save as')}</button>}
        {!g.settings.tests.includes(selected)&&<button onClick={()=>g.openSettings({entry:selected})}>{t('设为入口','Set entry')}</button>}
        {selected!==g.settings.entry&&<button onClick={()=>g.openSettings({tests:g.settings.tests.includes(selected)?g.settings.tests.filter(x=>x!==selected):[...g.settings.tests,selected]})}>
          {g.settings.tests.includes(selected)?t('移出测试清单','Remove test'):t('加入测试清单','Add test')}</button>}
        {!project.sources.has(selected)&&<button onClick={()=>void g.include(selected)}>{t('在入口插入 include','Include in entry')}</button>}
      </>}
      {mutable&&<button onClick={()=>g.setOverlay({title:t('引用','References'),text:g.references(selection).join('\n')||'—'})}>{t('查找引用','Find references')}</button>}
      {single&&<button onClick={()=>void g.command('copyPath',selected)}>{t('复制相对路径','Copy relative path')}</button>}
      <button onClick={()=>void g.command('reveal',selected)}>{system?t('在文件管理器中显示','Reveal in file manager'):selected?t('下载','Download'):t('下载项目','Download project')}</button>
      <button onClick={()=>void g.runBuild(files)}>{t('构建项目','Build project')}</button>
      {folder.receipt&&isOutput(selected)&&<button onClick={()=>void g.command('clean',out)}>{t('清理产物','Clean outputs')}</button>}
    </div>}
    <footer>
      <button onClick={()=>void g.runBuild(files)} disabled={g.building}>{t('构建','Build')}</button>
      <button onClick={()=>files.project('open')}>{t('打开项目…','Open project…')}</button>
      <button onClick={g.close}>{t('退出项目','Leave project')}</button>
    </footer>
  </section>;
}
