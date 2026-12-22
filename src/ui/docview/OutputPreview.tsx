import { useTwoFingers } from '../twoFinger.ts';
import type { Vec3 } from '../../language/types.ts';
import { translated } from '../importPosition.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { OutputScene } from '../../project/preview.ts';
import { GlView, gridAndAxes } from '../../render/gl.ts';
import { toScreen, eyeOf, frustumPlanes, viewProjection, dragOrbit, panOrbit, rayBox, rayThrough, type Orbit } from '../../render/camera.ts';
import { boxFrame, type Batches } from '../../render/mesh.ts';
import { textureCanvas } from '../../plugins/chains/glTextures.ts';
import { choosePack, packImage, usePack } from '../usePack.ts';
import { COMMAND_BLOCK_MODE } from '../../engine/world.ts';
import { pickBlockRay } from '../../render/pick.ts';
import { outputMesh, type PreviewMode, type Marker } from '../outputMesh.ts';

const fov = Math.tan(Math.PI/8);

const preference = 'mcsim.preview.mode';
function readMode():PreviewMode {
  try {
    const mode=localStorage.getItem(preference);
    if (mode==='chains') return mode;
  } catch { /* Storage unavailable. */ }
  return 'pack';
}

function ImportBounds({scene,at,zh}:{scene:OutputScene['scene'];at:Vec3;zh:boolean}) {
  return <section className="importBounds">
    <strong>{zh?'导入原点':'Import origin'} · {at.join(', ')}</strong>
    {scene.minOffset && scene.maxOffset && <p>{zh?'预计占用范围':'Estimated extent'}<br/>
      {translated(at,scene.minOffset)} → {translated(at,scene.maxOffset)}</p>}
  </section>;
}

export function OutputPreview({scene:data,zh,at}:{scene:OutputScene; zh:boolean; at?:Vec3}) {
  const t = (cn:string,en:string)=>zh?cn:en;
  const pack = usePack();
  const [preferred,choose] = useState(readMode);
  const hasChains = useMemo(()=>data.cells.some(c=>COMMAND_BLOCK_MODE[c.id]),[data]);
  const requested = preferred==='chains' && !hasChains ? 'pack' : preferred;
  const mode = requested==='pack' && pack.data ? 'pack' : 'chains';
  const result = useMemo(()=>{
    if (mode==='chains' && !hasChains) return null;
    try { return {model:outputMesh(data,mode,pack.data),mode:mode as PreviewMode}; }
    catch(e) {
      if (mode!=='pack' || !hasChains) return {error:String(e)};
      return {model:outputMesh(data,'chains'),mode:'chains' as const,error:String(e)};
    }
  },[data,mode,hasChains,pack.data]);
  const unavailable = pack.loading ? t('正在加载资源包…','Loading resource pack…') :
    pack.error || t('未配置可用的资源包','No usable resource pack');
  if (!result?.model) return <div className="previewEmpty">
    <strong>{hasChains || result?.error ? t('预览不可用','Preview unavailable') : t('此结构没有命令方块','No command blocks in this structure')}</strong>
    <p>{result?.error || (pack.loading ? unavailable : t('请选择资源包以查看方块和实体。','Choose a resource pack to view blocks and entities.'))}</p>
    {at&&<>
      <p>{data.scene.size.join(' × ')} · {data.cells.length} {t('方块','blocks')} · {data.entities.length} {t('实体','entities')}</p>
      <ImportBounds scene={data.scene} at={at} zh={zh}/>
    </>}
    {!pack.loading && <button className="primary" onClick={()=>void choosePack()}>{t('选择资源包…','Choose resource pack…')}</button>}
    {pack.error && <p>{pack.error}</p>}
  </div>;
  const controls = <div className="previewModes" role="group" aria-label={t('渲染模式','Rendering mode')}>
    {(['pack','chains'] as const).map(m=>{
      const reason = m==='pack'&&!pack.data ? unavailable : m==='chains'&&!hasChains ? t('没有命令方块','No command blocks') : '';
      return <button key={m} data-mode={m} aria-pressed={result.mode===m} disabled={!!reason} title={reason}
        onClick={()=>{
          choose(m);
          try { localStorage.setItem(preference,m); } catch { /* Session only. */ }
        }}>{m==='pack'?t('资源包','Resource pack'):t('指令链','Chains')}</button>;
    })}
  </div>;
  return <PreviewCanvas at={at} key={result.mode} data={data} zh={zh} model={result.model} mode={result.mode}
    controls={controls} canChoose={!pack.data&&!pack.loading} notice={result.error || (requested==='pack'&&!pack.data ? unavailable : '')}/>;
}

function PreviewCanvas({at,data,zh,model,mode,controls,canChoose,notice}:{
  at?:Vec3; data:OutputScene; zh:boolean; model:ReturnType<typeof outputMesh>; mode:PreviewMode;
  controls:React.ReactNode; canChoose:boolean; notice:string;
}) {
  const t = (cn:string,en:string)=>zh?cn:en;
  const {scene,cells,entities} = data;
  const helper = scene.helper;
  const [missing,setMissing] = useState(0);
  const [,redraw] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<GlView|null>(null);
  const drag = useRef<{x:number;y:number;pan:boolean;travel:number} | null>(null);
  const [error,setError] = useState('');
  const [size,setSize] = useState({width:1,height:1});
  const [orbit,setOrbit] = useState<Orbit>();
  const [picked,pick] = useState<Marker>();
  const distance = model.span * 1.52 / Math.min(1,size.width/size.height);
  const cam = orbit ?? {target:model.center,yaw:.65,pitch:.52,distance};

  useEffect(()=>{
    const el = canvas.current!;
    try { view.current = new GlView(el); }
    catch(e) { setError(String(e)); return; }
    const resize = new ResizeObserver(()=>{
      if (!el.clientWidth || !el.clientHeight) return;
      const ratio = Math.min(devicePixelRatio,2);
      el.width = Math.round(el.clientWidth*ratio);
      el.height = Math.round(el.clientHeight*ratio);
      setSize({width:el.width,height:el.height});
    });
    resize.observe(el);
    return ()=>{resize.disconnect(); view.current?.dispose(); view.current=null;};
  },[]);
  useEffect(()=>{
    const v=view.current;
    if (!v || !model.chunks) return;
    const keys=new Set([...model.chunks.batches,...model.models].map(b=>b.texture));
    let active=true, frame=0, failed=0;
    const refresh=()=>{
      if (frame) return;
      frame=requestAnimationFrame(()=>{frame=0; setMissing(failed); redraw(n=>n+1);});
    };
    for (const key of keys) {
      if (key.endsWith('__missing__')) {failed++; refresh(); continue;}
      void packImage(key).then(image=>{
        if (!active) return;
        if (image) v.setTexture(key,image);
        else failed++;
        refresh();
      }).catch(()=>{ if (active) {failed++; refresh();} });
    }
    return ()=>{active=false; cancelAnimationFrame(frame);};
  },[model]);
  useEffect(()=>{
    const v = view.current;
    if (!v) return;
    const overlay:Batches = new Map();
    if (picked) boxFrame(overlay,picked.lo,picked.hi,'solid:#ffffff', eyeOf(cam));
    const batches = [...model.mesh.values(),...overlay.values()];
    for (const {texture} of batches) if (!v.hasTexture(texture)) {
      const img = textureCanvas(texture);
      if (img) v.setTexture(texture,img);
    }
    if (model.chunks) {
      const planes=frustumPlanes(viewProjection(cam,fov,size.width/size.height));
      for (const batch of model.chunks.visibleBatches(planes)) batches.push(batch);
      for (const batch of model.models) batches.push(batch);
    }
    v.draw(cam,batches,gridAndAxes(Math.floor(cam.target[0]),model.floor,Math.floor(cam.target[2]),
      [0,0,0],Math.min(64,Math.ceil(model.span)+3)),[.064,.082,.11],fov);
  });
  useTwoFingers(canvas,{
    start:()=>{drag.current=null;},
    move:(ratio,dx,dy)=>setOrbit(old=>{
      const o=panOrbit(old??cam,dx,dy,canvas.current?.clientHeight||1);
      return {...o,distance:Math.max(.5,Math.min(distance*5,o.distance/ratio))};
    }),
  });
  const focus = (m:Marker)=>{
    pick(m);
    setOrbit({...cam,target:m.lo.map((v,i)=>(v+m.hi[i])/2) as Orbit['target'],distance:4});
  };
  const button = model.markers.find(m=>m.pos.join(',')===helper?.button.join(','));
  const info = picked?.command;
  const anchor=at && toScreen(cam,fov,size.width,size.height,[0,0,0]);
  return <div className="outputPreview">
    <div className="outputViewport">
      <canvas ref={canvas} aria-label={t('结构三维预览','3D structure preview')}
        onContextMenu={e=>e.preventDefault()}
        onWheel={e=>setOrbit({...cam,distance:Math.max(.5,Math.min(distance*5,cam.distance*(e.deltaY>0?1.12:1/1.12)))})}
        onPointerDown={e=>{
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current={x:e.clientX,y:e.clientY,pan:e.button!==0||e.shiftKey,travel:0};
        }}
        onPointerMove={e=>{
          const d=drag.current;
          if (!d) return;
          const dx=e.clientX-d.x, dy=e.clientY-d.y;
          d.x=e.clientX; d.y=e.clientY; d.travel+=Math.abs(dx)+Math.abs(dy);
          const h=e.currentTarget.clientHeight;
          setOrbit(old=>d.pan?panOrbit(old??cam,dx,dy,h):dragOrbit(old??cam,dx,dy));
        }}
        onLostPointerCapture={()=>{drag.current=null;}}
        onPointerUp={e=>{
          const d=drag.current;
          drag.current=null;
          if (!d || d.pan || d.travel>4) return;
          const r=e.currentTarget.getBoundingClientRect();
          const {origin,dir}=rayThrough(cam,fov,r.width,r.height,e.clientX-r.left,e.clientY-r.top);
          let hit:Marker|undefined, best=Infinity;
          if (model.world) {
            const block = pickBlockRay(model.world,origin,dir,cam.distance+model.span);
            if (block) {
              const marker=model.markers.find(m=>m.pos.join(',')===block.pos.join(','));
              if (marker) { hit={...marker,lo:block.lo,hi:block.hi}; best=block.t; }
            }
          }
          for (const m of model.world?model.entityMarkers:model.markers) {
            const depth=rayBox(origin,dir,m.lo,m.hi);
            if (depth!==null && depth<best) {hit=m;best=depth;}
          }
          pick(hit);
        }}/>
      {anchor && anchor.depth>0 && anchor.x>=0 && anchor.x<size.width && anchor.y>=0 && anchor.y<size.height &&
        <span className="originPin" style={{left:anchor.x/size.width*100+'%',top:anchor.y/size.height*100+'%'}}>
          {t('原点','Origin')}
        </span>}
      <div className="outputTools">
        {controls}
        {at&&<button className="focusOrigin" title={t('坐标轴交点是导入原点','The axes meet at the import origin')} onClick={()=>{
          setOrbit({target:[0,0,0],yaw:-2.4,pitch:.5,distance:6}); pick(undefined);
        }}>{t('定位原点','Find origin')}</button>}
        <button onClick={()=>{setOrbit(undefined);pick(undefined);}}>{t('重置视角','Reset')}</button>
        <button onClick={()=>setOrbit({target:model.center,yaw:0,pitch:1.55,distance})}>{t('俯视','Top')}</button>
      </div>
      <small>{error||t('拖动旋转 · 右键平移 · 滚轮缩放 · 点击查看','Drag to orbit · Right drag to pan · Scroll to zoom · Click to inspect')}</small>
    </div>
    <aside>
      <strong>{scene.target.toUpperCase()} · {t('只读预览','Read only')}</strong>
      <dl>{[
        ...(scene.dimension?[[t('维度','Dimension'),scene.dimension]]:[]),
        [t('尺寸','Size'),scene.size.join(' × ')],
        ...(at?[]:[[t('原点','Origin'),scene.origin.join(', ')]]),
        [t('方块','Blocks'),cells.length],
        [t('命令方块','Command blocks'),model.commands],
        [t('实体','Entities'),entities.length]
      ].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {at&&<ImportBounds scene={scene} at={at} zh={zh}/>}
      {helper && <section>
        <strong>{t('实体辅助链','Entity chain')}</strong>
        <p>{helper.entities} {t('个实体','entities')} · {helper.commandBlocks} {t('个命令方块','command blocks')}</p>
        {button&&<button onClick={()=>focus(button)}>{t('定位按钮','Find button')} ({at?translated(at,helper.button):helper.button.join(', ')})</button>}
        {helper.clearTo&&<p>{t('激活后清理至','Clears through')} ({at?translated(at,helper.clearTo):helper.clearTo.join(', ')})</p>}
      </section>}
      <section>
        <strong>{t('选中内容','Selection')}</strong>
        {picked?<><p>{picked.title}</p>
          <button onClick={()=>focus(picked)}>{t('相对位置','Offset')} ({picked.pos.join(', ')})</button>
          {at&&<p className="importPosition">{t('预计坐标','Target position')} · {translated(at,picked.pos)}</p>}
          {info&&<><p>{info.facing} · {info.delay} ticks · {info.conditional?t('有条件','Conditional'):t('无条件','Unconditional')}</p>
            <code>{info.command}</code></>}</>:<p>{t('点击方块查看坐标与指令','Click a block for its position and command')}</p>}
      </section>
      {notice&&<p>{notice}</p>}
      {canChoose && <button onClick={()=>void choosePack()}>{t('选择资源包…','Choose resource pack…')}</button>}
      {missing>0&&<p>{t('部分贴图缺失，已用棋盘格标记','Missing textures use a checkerboard')}</p>}
      {model.missingModels>0&&<p>{model.missingModels} {t('个实体缺少模型，已用绿色标记','entities use green markers for missing models')}</p>}
      <small>{mode==='chains'?t('仅显示命令方块和辅助链按钮。','Only command blocks and the helper button are visible. '):''}
        {t('预览不会执行指令。','No commands run.')}</small>
      {data.warnings.map((w,i)=><p key={i}>{w}</p>)}
    </aside>
  </div>;
}
