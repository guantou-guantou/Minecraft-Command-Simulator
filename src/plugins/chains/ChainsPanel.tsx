import { useEffect, useMemo, useRef, useState } from 'react';
import type { Vec3 } from '../../language/types.ts';
import { useT } from '../../ui/I18n.tsx';
import type { PluginContext } from '../host.ts';
import { AXIS_VIEWS, MAX_PITCH, fitAround, type AxisView, type View } from '../particles/project.ts';
import { HOME_VIEW, PERSPECTIVE, canvasSize, collectBlocks, linksOf, pickBlock, type DrawnFace, type Perspective } from './model.ts';
import { drawScene } from './render.ts';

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
}

/** The command blocks of the world as textured cubes you can turn: arrows, kinds, chains and what ran in the last tick. */
export function ChainsPanel({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const [s, setS] = useState<Saved>(() => (ctx.panelState.get('chains') as Saved | undefined) ?? { view: HOME_VIEW, chain: '', layer: null, arrows: true, ran: true, numbers: true, persp: 'mid', selected: null });
  useEffect(() => void ctx.panelState.set('chains', s), [s, ctx.panelState]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 480, h: 360 });
  const { w: W, h: H } = dims;
  const drawn = useRef<DrawnFace[]>([]);
  const drag = useRef<{ x: number; y: number; moved: number } | null>(null);
  const viewRef = useRef(s.view);
  viewRef.current = s.view;
  const patch = (p: Partial<Saved>) => setS((x) => ({ ...x, ...p }));
  const setView = (f: (v: View) => View) => {
    viewRef.current = f(viewRef.current);
    patch({ view: viewRef.current });
  };

  const all = collectBlocks(ctx.sim);
  const chains = [...new Set(all.map((b) => b.chain).filter((c): c is string => !!c))];
  const layers = [...new Set(all.map((b) => b.pos[1]))].sort((a, b) => a - b);
  const blocks = all.filter((b) => (!s.chain || b.chain === s.chain) && (s.layer === null || b.pos[1] === s.layer));
  const selected = blocks.find((b) => b.key === s.selected) ?? null;
  const key = blocks.map((b) => b.key).join(';');
  const fit = useMemo(() => {
    const f = fitAround(blocks.map((b) => [b.pos[0] + 0.5, b.pos[1] + 0.5, b.pos[2] + 0.5] as Vec3), null);
    return { center: f.center, radius: f.radius + 1 };
  }, [key]);

  useEffect(() => {
    const g = canvas.current?.getContext('2d');
    if (!g) return;
    drawn.current = drawScene(g, W, H, blocks, fit.center, s.view, fit.radius, {
      links: s.arrows ? linksOf(all) : null, ran: s.ran ? ctx.sim.ranLastTick() : null, selected: selected?.key ?? null,
      order: s.numbers ? new Map(ctx.sim.ranOrderLastTick().map((k, i) => [k, i + 1])) : null, step: ctx.sim.lastStep?.pos?.join(',') ?? null, cam: PERSPECTIVE[s.persp ?? 'mid'],
    });
  });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      setDims((d) => canvasSize(d, el.clientWidth - 4));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setView((v) => ({ ...v, zoom: Math.min(200, Math.max(0.05, v.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) }));
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, []);

  const info = selected && t('ch.block', {
    n: selected.index >= 0 ? selected.index + 1 : '?', chain: selected.chain ?? t('ch.noChain'), pos: selected.pos.join(', '), kind: t(`ch.kind.${selected.kind}` as 'ch.kind.chain'),
    power: t(`ch.power.${selected.power}` as 'ch.power.always_on'), cond: t(selected.conditional ? 'ch.cond.yes' : 'ch.cond.no'), delay: selected.delay, facing: selected.facing,
  });

  const stat = selected && ctx.sim.profile.lines.get(selected.line);
  const place = selected ? ctx.sim.ranOrderLastTick().indexOf(selected.key) : -1;
  const statText = selected && t('ch.stat', { runs: stat?.runs ?? 0, fail: stat?.fail ?? 0, order: place >= 0 ? t('ch.orderN', { n: place + 1 }) : t('ch.orderNone') });

  return (
    <div className="nx" ref={box}>
      <div className="nxrow">
        <select value={s.chain} onChange={(e) => patch({ chain: e.target.value, selected: null })}>
          <option value="">{t('ch.all')}</option>
          {chains.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={s.layer ?? ''} onChange={(e) => patch({ layer: e.target.value === '' ? null : Number(e.target.value), selected: null })}>
          <option value="">{t('ch.layerAll')}</option>
          {layers.map((y) => <option key={y} value={y}>{t('ch.layer', { y })}</option>)}
        </select>
        <label><input type="checkbox" checked={s.arrows} onChange={(e) => patch({ arrows: e.target.checked })} /> {t('ch.links')}</label>
        <label><input type="checkbox" checked={s.ran} onChange={(e) => patch({ ran: e.target.checked })} /> {t('ch.ran')}</label>
        <label><input type="checkbox" checked={s.numbers} onChange={(e) => patch({ numbers: e.target.checked })} /> {t('ch.order')}</label>
        <select value={s.persp ?? 'mid'} title={t('ch.persp')} onChange={(e) => patch({ persp: e.target.value as Perspective })}>
          {(['weak', 'mid', 'strong'] as const).map((k) => <option key={k} value={k}>{t('ch.persp')}: {t(`ch.persp.${k}` as 'ch.persp.mid')}</option>)}
        </select>
        <button onClick={() => patch({ view: HOME_VIEW })}>{t('ch.reset')}</button>
      </div>
      <div className="nxrow">
        {VIEWS.map((v) => (
          <button key={v.key} onClick={() => patch({ view: { ...s.view, ...AXIS_VIEWS[v.key], pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, AXIS_VIEWS[v.key].pitch)) } })}>{t(v.label)}</button>
        ))}
      </div>
      {blocks.length ? (
        <canvas
          ref={canvas} width={W} height={H} className="pcanvas"
          onPointerDown={(e) => {
            drag.current = { x: e.clientX, y: e.clientY, moved: 0 };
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
            setView((v) => ({ ...v, yaw: v.yaw + dx * 0.01, pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, v.pitch - dy * 0.01)) }));
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!d || d.moved > 4) return;
            const r = e.currentTarget.getBoundingClientRect();
            const hit = pickBlock(drawn.current, ((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height);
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
          {selected!.line > 0 && <button onClick={() => ctx.jump(selected!.line)}>{t('ch.jump', { line: selected!.line })}</button>}
        </div>
      )}
      <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{t('ch.legend')}</div>
    </div>
  );
}