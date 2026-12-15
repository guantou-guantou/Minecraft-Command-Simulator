import { useEffect, useRef, useState } from 'react';
import type { Vec3 } from '../../language/types.ts';
import type { ImportArtifact, OutputScene } from '../../project/preview.ts';
import { desktop, baseName } from '../../ui/desktop.ts';
import { OutputPreview } from '../../ui/docview/OutputPreview.tsx';
import { importOrigin } from '../../ui/importPosition.ts';
import { useLang } from '../../ui/I18n.tsx';

function PreviewDialog({data,file,at,zh,close}:{
  data:OutputScene; file:string; at:Vec3; zh:boolean; close:()=>void;
}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{ref.current!.showModal();},[]);
  return <dialog ref={ref} className="projectdialog sceneDialog" onCancel={close}>
    <header><strong>{zh?'导入前预览':'Import preview'} · {baseName(file)}</strong>
      <button onClick={close} aria-label={zh?'关闭':'Close'}>×</button></header>
    <OutputPreview scene={data} zh={zh} at={at}/>
  </dialog>;
}

export function StructurePreview({file,at,artifact,disabled}:{
  file:string; at:string[]; artifact?:ImportArtifact; disabled:boolean;
}) {
  const zh=useLang()[0]==='zh';
  const [data,setData]=useState<OutputScene>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const origin=importOrigin(at);
  const open=async()=>{
    if (!desktop || !origin || busy) return;
    setBusy(true);
    setError('');
    try {
      const result=await desktop.previewStructure(file,artifact?.digest);
      if (artifact) result.scene={...result.scene,dimension:artifact.scene.dimension,helper:artifact.scene.helper};
      setData(result);
    } catch(e) { setError(e instanceof Error?e.message:String(e)); }
    finally { setBusy(false); }
  };
  return <>
    <div className="offlinePreview">
      <button disabled={disabled||busy||!file.trim()||!origin} onClick={()=>void open()}>
        {busy?(zh?'读取中…':'Reading…'):(zh?'3D 预览':'3D preview')}
      </button>
      <small>{zh?'离线读取 · 不连接服务器':'Offline · No server connection'}</small>
    </div>
    {artifact&&<p className="muted">{zh?'已选构建产物，请核对导入坐标':'Build output selected. Check the import position.'} · {baseName(file)}</p>}
    {!origin&&<p className="buildwarn">{zh?'请填写 X、Y、Z 三个整数':'Enter integer X, Y and Z coordinates'}</p>}
    {error&&<p className="buildfail" role="alert">{error}</p>}
    {data&&origin&&<PreviewDialog file={file} data={data} at={origin} zh={zh} close={()=>setData(undefined)}/>}
  </>;
}
