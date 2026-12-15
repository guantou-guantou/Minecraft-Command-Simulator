import { useEffect, useMemo, useRef, useState } from 'react';
import type { OutputScene } from '../../project/preview.ts';
import { GlView, gridAndAxes } from '../../render/gl.ts';
import { dragOrbit, panOrbit, rayBox, rayThrough, type Orbit } from '../../render/camera.ts';
import { boxFrame, type Batches } from '../../render/mesh.ts';
import { textureCanvas } from '../../plugins/chains/glTextures.ts';
import { outputMesh, type Marker } from '../outputMesh.ts';

const fov = Math.tan(Math.PI/8);

export function OutputPreview({scene:data,zh}:{scene:OutputScene; zh:boolean}) {
  const t = (cn:string,en:string)=>zh?cn:en;
  const {scene,cells,entities} = data;
  const helper = scene.helper;
  const model = useMemo(()=>outputMesh(data),[data]);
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
    const v = view.current;
    if (!v) return;
    const overlay:Batches = new Map();
    if (picked) boxFrame(overlay,picked.lo,picked.hi,'solid:#ffffff');
    const batches = [...model.mesh.values(),...overlay.values()];
    for (const {texture} of batches) if (!v.hasTexture(texture)) {
      const img = textureCanvas(texture);
      if (img) v.setTexture(texture,img);
    }
    v.draw(cam,batches,gridAndAxes(Math.floor(cam.target[0]),model.floor,Math.floor(cam.target[2]),
      [0,0,0],Math.min(64,Math.ceil(model.span)+3)),[.064,.082,.11],fov);
  });
  const focus = (m:Marker)=>{
    pick(m);
    setOrbit({...cam,target:m.lo.map((v,i)=>(v+m.hi[i])/2) as Orbit['target'],distance:4});
  };
  const button = model.markers.find(m=>m.pos.join(',')===helper?.button.join(','));
  const info = picked?.command;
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
          for (const m of model.markers) {
            const depth=rayBox(origin,dir,m.lo,m.hi);
            if (depth!==null && depth<best) {hit=m;best=depth;}
          }
          pick(hit);
        }}/>
      <div className="outputTools">
        <button onClick={()=>{setOrbit(undefined);pick(undefined);}}>{t('重置视角','Reset')}</button>
        <button onClick={()=>setOrbit({target:model.center,yaw:0,pitch:1.55,distance})}>{t('俯视','Top')}</button>
      </div>
      <small>{error||t('拖动旋转 · 右键平移 · 滚轮缩放 · 点击查看','Drag to orbit · Right drag to pan · Scroll to zoom · Click to inspect')}</small>
    </div>
    <aside>
      <strong>{scene.target.toUpperCase()} · {t('只读预览','Read only')}</strong>
      <dl>{[
        [t('维度','Dimension'),scene.dimension],
        [t('尺寸','Size'),scene.size.join(' × ')],
        [t('原点','Origin'),scene.origin.join(', ')],
        [t('方块','Blocks'),cells.length],
        [t('命令方块','Command blocks'),model.commands],
        [t('实体','Entities'),entities.length]
      ].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {helper && <section>
        <strong>{t('实体辅助链','Entity chain')}</strong>
        <p>{helper.entities} {t('个实体','entities')} · {helper.commandBlocks} {t('个命令方块','command blocks')}</p>
        {button&&<button onClick={()=>focus(button)}>{t('定位按钮','Find button')} ({helper.button.join(', ')})</button>}
        {helper.clearTo&&<p>{t('激活后清理至','Clears through')} ({helper.clearTo.join(', ')})</p>}
      </section>}
      <section>
        <strong>{t('选中内容','Selection')}</strong>
        {picked?<><p>{picked.title}</p>
          <button onClick={()=>focus(picked)}>{t('相对位置','Offset')} ({picked.pos.join(', ')})</button>
          {info&&<><p>{info.facing} · {info.delay} ticks · {info.conditional?t('有条件','Conditional'):t('无条件','Unconditional')}</p>
            <code>{info.command}</code></>}</>:<p>{t('点击方块查看坐标与指令','Click a block for its position and command')}</p>}
      </section>
      <small>{t('普通方块用色块表示，实体用绿色标记。预览不会执行指令。','Solid colors represent blocks, green markers represent entities. No commands run.')}</small>
      {data.warnings.map((w,i)=><p key={i}>{w}</p>)}
    </aside>
  </div>;
}
