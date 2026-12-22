import { useTwoFingers } from '../../ui/twoFinger.ts';
import type { Dimension } from '../../language/dimension.ts';
import { DimensionPicker } from './DimensionPicker.tsx';
import { DebugContext } from '../../ui/Debugger.tsx';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Vec3 } from '../../language/types.ts';
import { useT } from '../../ui/I18n.tsx';
import type { PluginContext } from '../host.ts';
import { AXIS_VIEWS, MAX_PITCH, fitAround, type AxisView, type View } from '../particles/project.ts';
import { HOME_VIEW, PERSPECTIVE, canvasSize, cellsIn, collectBlocks, linksOf, type Perspective } from './model.ts';
import { chainBatches, numberBatches, pickBlockAt } from './scene3d.ts';
import { textureCanvas } from './glTextures.ts';
import { GlView } from '../../render/gl.ts';
import { eyeOf, cameraAxes, tanHalfFov, type Orbit } from '../../render/camera.ts';
import { SceneView } from './SceneView.tsx';
import { fillHeight } from './fillHeight.ts';
import { usePack } from '../../ui/usePack.ts';

const VIEWS: { key: AxisView; label: 'part.v.front' | 'part.v.back' | 'part.v.left' | 'part.v.right' | 'part.v.top' | 'part.v.bottom' }[] = [
  { key: 'front', label: 'part.v.front' }, { key: 'back', label: 'part.v.back' }, { key: 'left', label: 'part.v.left' },
  { key: 'right', label: 'part.v.right' }, { key: 'top', label: 'part.v.top' }, { key: 'bottom', label: 'part.v.bottom' },
];

interface Saved {
  view: View;
  chain: string;
  layer: number | null;
  arrows: boolean;
  ran: boolean;
  numbers: boolean;
  persp: Perspective;
  selected: string | null;
  mode?: 'chains' | 'scene';
  /** Where the camera looks (panned); null means the middle of the shown blocks. */
  focus?: Vec3 | null;
  dim?: Dimension;
  follow?: boolean;
}

/** The command blocks of the world as textured cubes you can turn: arrows, kinds, chains and what ran in the last tick. */
export function ChainsPanel({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const pack = usePack();
  const [mode, setModeState] = useState<'chains' | 'scene'>(() => (ctx.panelState.get('chains-mode') as 'chains' | 'scene' | undefined) ?? 'chains');
  const setMode = (m: 'chains' | 'scene') => {
    ctx.panelState.set('chains-mode', m);
    setModeState(m);
  };
  const tabs = (
    <div className="nxrow">
      {(['chains', 'scene'] as const).map((m) => (
        <button key={m} className={mode === m ? 'active' : ''} onClick={() => setMode(m)}>{t(`sc.mode.${m}` as 'sc.mode.chains')}</button>
      ))}
    </div>
  );
  if (mode === 'scene') return <div>{tabs}<SceneView ctx={ctx} pack={pack} /></div>;
  return <div>{tabs}<ChainsMode ctx={ctx} /></div>;
}

function ChainsMode({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const [s, setS] = useState<Saved>(() => (ctx.panelState.get('chains') as Saved | undefined) ?? { view: HOME_VIEW, chain: '', layer: null, arrows: true, ran: true, numbers: true, persp: 'mid', selected: null });
  useEffect(() => void ctx.panelState.set('chains', s), [s, ctx.panelState]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 480, h: 360 });
  const { w: W, h: H } = dims;
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const glView = useRef<GlView | null>(null);
  const [glError, setGlError] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; moved: number; pan: boolean } | null>(null);
  const viewRef = useRef(s.view);
  viewRef.current = s.view;
  const patch = (p: Partial<Saved>) => setS((x) => ({ ...x, ...p }));
  const setView = (f: (v: View) => View) => {
    viewRef.current = f(viewRef.current);
    patch({ view: viewRef.current });
  };

  const dim = s.dim ?? (ctx.panelState.get('dim') as Dimension | undefined) ?? 'overworld';
  const context=useContext(DebugContext);
  const debug=context?.s.sim===ctx.sim ? context : null;
  const next=debug?.next;
  useEffect(()=>{
    if(s.follow && next?.pos) patch({dim:next.dim,focus:next.pos.map(v=>v+.5) as Vec3,chain:'',layer:null,selected:null});
  },[s.follow,next]);
  const all = collectBlocks(ctx.sim, dim);
  const ranKeys = new Set(cellsIn(ctx.sim.ranLastTick(), dim));
  const ranOrder = cellsIn(ctx.sim.ranOrderLastTick(), dim);
  const chains = [...new Set(all.map((b) => b.chain).filter((c): c is string => !!c))];
  const layers = [...new Set(all.map((b) => b.pos[1]))].sort((a, b) => a - b);
  const blocks = all.filter((b) => (!s.chain || b.chain === s.chain) && (s.layer === null || b.pos[1] === s.layer));
  const selected = blocks.find((b) => b.key === s.selected) ?? null;
  const key = blocks.map((b) => b.key).join(';');
  const fit = useMemo(() => {
    const f = fitAround(blocks.map((b) => [b.pos[0] + 0.5, b.pos[1] + 0.5, b.pos[2] + 0.5] as Vec3), null);
    return { center: f.center, radius: f.radius + 1 };
  }, [key]);

  const camFactor = PERSPECTIVE[s.persp ?? 'mid'];
  const orbit: Orbit = { target: s.focus ?? fit.center, yaw: s.view.yaw + Math.PI, pitch: -s.view.pitch, distance: fit.radius * camFactor };
  const tanHalf = tanHalfFov(W, H, camFactor, s.view.zoom);
  const orbitRef = useRef(orbit);
  orbitRef.current = orbit;
  const hasCanvas = blocks.length > 0;
  useEffect(() => {
    try {
      if (canvas.current) glView.current = new GlView(canvas.current);
      setGlError(null);
    } catch (e) {
      setGlError((e as Error).message);
    }
    return () => {
      glView.current?.dispose();
      glView.current = null;
    };
  }, [hasCanvas]);
  useEffect(() => {
    const v = glView.current;
    if (!v) return;
    const order = s.numbers ? new Map(ranOrder.map((k, i) => [k, i + 1])) : null;
    const batches = chainBatches(blocks, { links: s.arrows ? linksOf(all) : null, ran: s.ran ? ranKeys : null, selected: selected ? {key:selected.key, eye:eyeOf(orbit)} : null, step: ctx.sim.lastStep?.dim===dim ? ctx.sim.lastStep.pos?.join(',') ?? null : null });
    const badges=new Map<string,string>();
    if(debug && !debug.stale) for(const b of blocks){
      const source=ctx.sim.sourceAt(b.pos,dim);
      const bp=source && debug.bp.bound.get(source.line);
      const current=next?.dim===dim && next.pos?.join(',')===b.key;
      if(current||bp) badges.set(b.key,'debug:'+(bp?(bp.enabled?'on':'off'):'none')+(current?':next':''));
    }
    if (order || badges.size) numberBatches(blocks, order??new Map(), orbit, tanHalf, W, H, batches,badges);
    for (const b of batches.values()) {
      if (v.hasTexture(b.texture)) continue;
      const c = textureCanvas(b.texture);
      if (c) v.setTexture(b.texture, c);
    }
    v.draw(orbit, batches.values(), { positions: [], colors: [] }, [0.078, 0.078, 0.078], tanHalf);
  });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const fh = fillHeight(el, canvas.current);
      if (fh !== null) setDims((d) => { const w = Math.max(304, el.clientWidth - 4); return Math.abs(w - d.w) < 4 && Math.abs(fh - d.h) < 4 ? d : { w, h: fh }; });
      else setDims((d) => canvasSize(d, el.clientWidth - 4));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const slot = el.closest('.sceneslot');
    if (slot) ro.observe(slot);
    return () => ro.disconnect();
  }, []);
  /** World units per canvas pixel at the target for a zoom (the camera distance is fixed by the perspective strength). */
  const unitsPerPx = (zoom: number) => (2 * orbitRef.current.distance * tanHalfFov(W, H, camFactor, zoom)) / H;
  const focusRef = useRef<Vec3>(fit.center);
  focusRef.current = s.focus ?? fit.center;
  /** Zooms so that what is under the point (client pixels) stays there, after moving the picture by `dx`, `dy`. */
  const zoomAt = (c: HTMLElement, x: number, y: number, factor: number, dx = 0, dy = 0) => {
    const r = c.getBoundingClientRect();
    const cx = ((x - r.left) * W) / r.width - W / 2;
    const cy = ((y - r.top) * H) / r.height - H / 2;
    const old = viewRef.current;
    const zoom = Math.min(200, Math.max(0.05, old.zoom * factor));
    const next = { ...old, zoom };
    const { right, up } = cameraAxes(orbitRef.current);
    const before = unitsPerPx(old.zoom), k = before - unitsPerPx(zoom);
    const mx = cx * k - dx * (W / r.width) * before, my = cy * k - dy * (H / r.height) * before;
    const f = focusRef.current;
    const focus = [0, 1, 2].map((i) => f[i] + right[i] * mx - up[i] * my) as Vec3;
    viewRef.current = next;
    focusRef.current = focus;
    setS((s) => ({ ...s, view: next, focus }));
  };
  useTwoFingers(canvas, {
    start: () => { drag.current = null; },
    move: (ratio, dx, dy, x, y) => { if (canvas.current) zoomAt(canvas.current, x, y, ratio, dx, dy); },
  });
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(c, e.clientX, e.clientY, e.deltaY < 0 ? 1.1 : 1 / 1.1);
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, [hasCanvas, W, H, fit.radius, camFactor]);
  const pickAt = (e: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return pickBlockAt(blocks, orbitRef.current, tanHalf, W, H, ((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height);
  };

  const info = selected && t('ch.block', {
    n: selected.index >= 0 ? selected.index + 1 : '?', chain: selected.chain ?? t('ch.noChain'), pos: selected.pos.join(', '), kind: t(`ch.kind.${selected.kind}` as 'ch.kind.chain'),
    power: t(`ch.power.${selected.power}` as 'ch.power.always_on'), cond: t(selected.conditional ? 'ch.cond.yes' : 'ch.cond.no'), delay: selected.delay, facing: selected.facing,
  });

  const stat = selected && ctx.sim.profile.lines.get(selected.line);
  const place = selected ? ranOrder.indexOf(selected.key) : -1;
  const statText = selected && t('ch.stat', { runs: stat?.runs ?? 0, fail: stat?.fail ?? 0, order: place >= 0 ? t('ch.orderN', { n: place + 1 }) : t('ch.orderNone') });

  return (
    <div className="nx" ref={box}>
      <div className="nxrow">
        <select value={s.chain} onChange={(e) => patch({ chain: e.target.value, selected: null })}>
          <option value="">{t('ch.all')}</option>
          {chains.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <DimensionPicker world={ctx.sim.world} value={dim} onChange={(d) => { ctx.panelState.set('dim', d); patch({ dim: d, chain: '', layer: null, selected: null, focus: null }); }} />
        <select value={s.layer ?? ''} onChange={(e) => patch({ layer: e.target.value === '' ? null : Number(e.target.value), selected: null })}>
          <option value="">{t('ch.layerAll')}</option>
          {layers.map((y) => <option key={y} value={y}>{t('ch.layer', { y })}</option>)}
        </select>
        {debug&&<label><input type="checkbox" checked={!!s.follow} onChange={e=>patch({follow:e.target.checked})}/>{debug.zh?'跟随调试':'Follow debug'}</label>}
        <label><input type="checkbox" checked={s.arrows} onChange={(e) => patch({ arrows: e.target.checked })} /> {t('ch.links')}</label>
        <label><input type="checkbox" checked={s.ran} onChange={(e) => patch({ ran: e.target.checked })} /> {t('ch.ran')}</label>
        <label><input type="checkbox" checked={s.numbers} onChange={(e) => patch({ numbers: e.target.checked })} /> {t('ch.order')}</label>
        <select value={s.persp ?? 'mid'} title={t('ch.persp')} onChange={(e) => patch({ persp: e.target.value as Perspective })}>
          {(['weak', 'mid', 'strong'] as const).map((k) => <option key={k} value={k}>{t('ch.persp')}: {t(`ch.persp.${k}` as 'ch.persp.mid')}</option>)}
        </select>
        <button onClick={() => patch({ view: HOME_VIEW, focus: null })}>{t('ch.reset')}</button>
        <button disabled={!selected} onClick={() => selected && patch({ focus: selected.pos.map((v) => v + 0.5) as Vec3 })}>{t('ch.focusSel')}</button>
        <button onClick={() => patch({ focus: null, view: { ...s.view, zoom: 1 } })}>{t('ch.fitChain')}</button>
        <button onClick={() => patch({ chain: '', layer: null, focus: null, view: { ...s.view, zoom: 1 } })}>{t('ch.fitAll')}</button>
      </div>
      <div className="nxrow">
        {VIEWS.map((v) => (
          <button key={v.key} onClick={() => patch({ view: { ...s.view, ...AXIS_VIEWS[v.key], pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, AXIS_VIEWS[v.key].pitch)) } })}>{t(v.label)}</button>
        ))}
      </div>
      {blocks.length && glError ? (
        <div className="nxstatus bad">{glError}</div>
      ) : blocks.length ? (
        <canvas
          ref={canvas} width={Math.round(W * dpr)} height={Math.round(H * dpr)} className="pcanvas" style={{ width: '100%', aspectRatio: `${W} / ${H}` }}
          onContextMenu={(e) => e.preventDefault()}
          onDoubleClick={(e) => {
            const hit = pickAt(e);
            if (hit !== null) patch({ selected: blocks[hit].key, focus: blocks[hit].pos.map((v) => v + 0.5) as Vec3 });
          }}
          onPointerDown={(e) => {
            if (e.button === 1) e.preventDefault();
            drag.current = { x: e.clientX, y: e.clientY, moved: 0, pan: e.button === 1 || e.button === 2 || e.shiftKey };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const dx = e.clientX - d.x;
            const dy = e.clientY - d.y;
            d.moved += Math.abs(dx) + Math.abs(dy);
            d.x = e.clientX;
            d.y = e.clientY;
            const r = e.currentTarget.getBoundingClientRect();
            if (d.pan) {
              const { right, up } = cameraAxes(orbitRef.current);
              const k = unitsPerPx(viewRef.current.zoom);
              setS((x) => ({ ...x, focus: (x.focus ?? fit.center).map((c, i) => c - (right[i] * dx * (W / r.width) - up[i] * dy * (H / r.height)) * k) as Vec3 }));
            } else setView((v) => ({ ...v, yaw: v.yaw - dx * 0.01, pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, v.pitch - dy * 0.01)) }));
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!d || d.moved > 4) return;
            const hit = pickAt(e);
            if(hit!==null && e.button===0) debug?.select((dim==='overworld'?'':dim+'|')+blocks[hit].key);
            patch({ selected: hit === null ? null : blocks[hit].key });
          }}
          onPointerCancel={() => void (drag.current = null)}
        />
      ) : (
        <div className="nxstatus warn">{t('ch.empty')}</div>
      )}
      {info && (
        <div className="nxstatus ok">
          {info}
          <div>{selected!.command ? `/${selected!.command}` : 'pass'}</div>
          {selected!.line > 0 && <div>{statText}</div>}
          {selected!.line > 0 && ctx.sim.sourceAt(selected!.pos,dim) && <button disabled={ctx.worldStale} onClick={() => ctx.jump(selected!.line)}>{ctx.sourceLabel?.(selected!.line) ?? t('ch.jump', { line: selected!.line })}</button>}
        </div>
      )}
      <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{t('ch.legend')}</div>
    </div>
  );
}