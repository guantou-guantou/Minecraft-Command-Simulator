import { useTwoFingers } from '../../ui/twoFinger.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Vec3 } from '../../language/types.ts';
import type { PluginContext } from '../host.ts';
import type { PackState } from '../../ui/usePack.ts';
import { choosePack, packImage } from '../../ui/usePack.ts';
import { useT } from '../../ui/I18n.tsx';
import { GlView, gridAndAxes } from '../../render/gl.ts';
import { eyeOf, dragOrbit, panOrbit, pinchOrbit, zoomOrbit, type Orbit } from '../../render/camera.ts';
import { ChunkedScene } from '../../render/chunks.ts';
import { batchBounds, pickBlockRay } from '../../render/pick.ts';
import { frustumPlanes, rayBox, rayThrough, viewProjection } from '../../render/camera.ts';
import { fmtBlock } from '../../engine/world.ts';
import { textureCanvas } from './glTextures.ts';
import { cellsIn, collectBlocks, linksOf } from './model.ts';
import type { Dimension } from '../../language/dimension.ts';
import { DimensionPicker } from './DimensionPicker.tsx';
import { chainBatches, numberBatches } from './scene3d.ts';
import { entityBatches } from '../../render/entities.ts';
import { boxFrame, type Batches } from '../../render/mesh.ts';
import { fillHeight } from './fillHeight.ts';
import { FOX, foxBatches, foxRig } from '../fmbe/forward.ts';
import { ARMOR_STAND } from '../sdbe/core.ts';
import { sdbeActive, sdbeBatches } from '../sdbe/forward.ts';
import { hasStandardOutputs } from '../fmbe/render.ts';

const DEFAULT_H = 420;
const BLOCK_LIMIT = 400000;
const SOLID_WHITE = 'solid:#ffffff';

type Picked = { kind: 'block'; key: string } | { kind: 'entity'; id: number };

/** The whole world as a textured 3D scene: blocks with their shapes, entities with their models. Needs a resource pack. */
export function SceneView({ ctx, pack }: { ctx: PluginContext; pack: PackState }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<GlView | null>(null);
  const drag = useRef<{ x: number; y: number; pan: boolean; moved: number } | null>(null);
  const [width, setWidth] = useState(480);
  const [H, setH] = useState(DEFAULT_H);
  const [loaded, setLoaded] = useState(0);
  const [glError, setGlError] = useState<string | null>(null);
  const saved = ctx.panelState.get('scene') as Orbit | undefined;
  const [orbit, setOrbit] = useState<Orbit | null>(saved ?? null);
  useEffect(() => void (orbit && ctx.panelState.set('scene', orbit)), [orbit, ctx.panelState]);
  const data = pack.data;
  const [dim, setDim] = useState<Dimension>(() => (ctx.panelState.get('dim') as Dimension | undefined) ?? 'overworld');
  const world = ctx.sim.world.viewOf(dim);

  const chunked = useRef(new ChunkedScene());
  const stats = data ? chunked.current.update(world, data, BLOCK_LIMIT) : null;
  const [picked, setPicked] = useState<(Picked & { lo?: Vec3; hi?: Vec3 }) | null>(null);
  const [revision, setRevision] = useState(0);
  const [marks, setMarks] = useState(true);
  void revision;

  const rig = useMemo(() => (data ? foxRig(data) : null), [data]);
  const entities: Batches = new Map();
  const entityBoxes: { id: number; lo: Vec3; hi: Vec3 }[] = [];
  let noModel = 0;
  if (data) {
    for (const e of world.entities) {
      const own: Batches = new Map();
      try {
      if (e.type === ARMOR_STAND && sdbeActive(e)) sdbeBatches(data, e, own);
      else if (e.type === FOX && rig && !('error' in rig) && (hasStandardOutputs(e.molang) || Object.keys(e.anims).length)) foxBatches(rig, data, e, own);
      else {
        if (entityBatches(data, e, own) === 'no-model') noModel++;
        else if (e.type === FOX && rig && !('error' in rig)) foxBatches(rig, data, e, own, false);
      }
      } catch {
        noModel++;
        own.clear();
      }
      const bb = batchBounds(own);
      if (bb) entityBoxes.push({ id: e.id, ...bb });
      for (const [k, v] of own) {
        const mine = entities.get(k);
        if (!mine) entities.set(k, v);
        else {
          mine.positions.push(...v.positions);
          mine.uvs.push(...v.uvs);
        }
      }
    }
  }

  const bounds = useMemo(() => {
    const pts: Vec3[] = [...world.blocks.keys()].slice(0, 5000).map((k) => k.split(',').map(Number) as Vec3);
    if (!pts.length) return { center: [0, 1, 0] as Vec3, radius: 6 };
    const lo = [0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i])));
    const hi = [0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i] + 1)));
    return { center: lo.map((v, i) => (v + hi[i]) / 2) as Vec3, radius: Math.max(4, Math.hypot(...hi.map((v, i) => v - lo[i])) / 1.6) };
  }, [world, world.version]);
  const cam: Orbit = orbit ?? { target: bounds.center, yaw: 0.7, pitch: 0.5, distance: bounds.radius * 2 };

  useEffect(() => {
    try {
      if (canvas.current) view.current = new GlView(canvas.current);
    } catch (e) {
      setGlError((e as Error).message);
    }
    return () => {
      view.current?.dispose();
      view.current = null;
    };
  }, [data]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      setWidth(Math.max(240, el.clientWidth - 4));
      const fh = fillHeight(el, canvas.current);
      if (fh !== null) setH((h) => (Math.abs(h - fh) < 4 ? h : fh));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const slot = el.closest('.sceneslot');
    if (slot) ro.observe(slot);
    return () => ro.disconnect();
  }, [data]);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setOrbit((o) => zoomOrbit(o ?? cam, e.deltaY));
    };
    c.addEventListener('wheel', wheel, { passive: false });
    return () => c.removeEventListener('wheel', wheel);
  });

  useTwoFingers(canvas, {
    start: () => { drag.current = null; },
    move: (ratio, dx, dy) => setOrbit((o) => pinchOrbit(panOrbit(o ?? cam, dx, dy, H), ratio)),
  });

  const THA = Math.tan(Math.PI / 8);
  /** The block or entity under a canvas position (CSS pixels), whichever is nearer along the ray. */
  const pickAt = (px: number, py: number): (Picked & { lo: Vec3; hi: Vec3; t: number }) | null => {
    const { origin, dir } = rayThrough(cam, THA, width, H, px, py);
    const hit = pickBlockRay(world, origin, dir);
    let best: (Picked & { lo: Vec3; hi: Vec3; t: number }) | null = hit ? { kind: 'block', key: hit.pos.join(','), lo: hit.lo, hi: hit.hi, t: hit.t } : null;
    for (const b of entityBoxes) {
      const t = rayBox(origin, dir, b.lo, b.hi);
      if (t !== null && (!best || t < best.t)) best = { kind: 'entity', id: b.id, lo: b.lo, hi: b.hi, t };
    }
    return best;
  };
  const selectionBox = (): { lo: Vec3; hi: Vec3 } | null => {
    if (!picked) return null;
    if (picked.kind === 'entity') return entityBoxes.find((b) => b.id === picked.id) ?? null;
    return world.blocks.has(picked.key) && picked.lo && picked.hi ? { lo: picked.lo, hi: picked.hi } : null;
  };

  const sel = selectionBox();
  const extra: Batches = new Map();
  if (sel) boxFrame(extra, sel.lo, sel.hi, SOLID_WHITE, eyeOf(cam));
  if (marks) {
    const cbs = collectBlocks(ctx.sim, dim);
    if (cbs.length) {
      const overlay = chainBatches(cbs, { links: linksOf(cbs), ran: new Set(cellsIn(ctx.sim.ranLastTick(), dim)), selected: null, step: dim === 'overworld' ? ctx.sim.lastStep?.pos?.join(',') ?? null : null, cubes: false });
      numberBatches(cbs, new Map(cellsIn(ctx.sim.ranOrderLastTick(), dim).map((k, i) => [k, i + 1])), cam, THA, width, H, overlay);
      for (const [k, v] of overlay) extra.set(k, v);
    }
  }
  const planes = frustumPlanes(viewProjection(cam, THA, width / H));
  const drawList = [...chunked.current.visibleBatches(planes), ...entities.values(), ...extra.values()];
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    for (const b of drawList) {
      if (v.hasTexture(b.texture) || b.texture.endsWith('__missing__')) continue;
      if (b.texture.startsWith('solid:') || b.texture.startsWith('num:')) {
        const c = textureCanvas(b.texture);
        if (c) v.setTexture(b.texture, c);
        continue;
      }
      void packImage(b.texture).then((img) => {
        if (img && view.current && !view.current.hasTexture(b.texture)) {
          view.current.setTexture(b.texture, img);
          setRevision((n) => n + 1);
          setLoaded((n) => n + 1);
        }
      });
    }
    v.draw(cam, drawList, gridAndAxes(Math.floor(cam.target[0]), Math.floor(bounds.center[1] - bounds.radius / 2), Math.floor(cam.target[2]), [0, 0, 0], 8), [0.08, 0.08, 0.08], THA);
  });

  const info = (() => {
    if (!picked) return null;
    if (picked.kind === 'block') {
      const b = world.blocks.get(picked.key);
      if (!b) return null;
      return `${t('sc.pickBlock', { block: fmtBlock(b).replace('minecraft:', ''), pos: picked.key.replace(/,/g, ', ') })}${b.cb ? `\n/${b.cb.command}` : ''}`;
    }
    const e = world.entities.find((x) => x.id === picked.id);
    return e ? t('sc.pickEntity', { type: e.type.replace('minecraft:', ''), name: e.name ?? '-', pos: e.pos.map((v) => Math.round(v * 100) / 100).join(', '), tags: [...e.tags].join(', ') || '-', health: e.health }) : null;
  })();

  if (!data) {
    return (
      <div className="nx">
        <div className="nxstatus warn">{pack.loading ? t('fm.packLoading') : t('sc.needPack')}</div>
        {pack.error && <div className="nxstatus bad">{pack.error}</div>}
        <button onClick={() => void choosePack()}>{t('fm.packChoose')}</button>
      </div>
    );
  }
  if (glError) return <div className="nxstatus bad">{glError}</div>;
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const untextured = stats ? [...stats.untextured].sort((a, b) => b[1] - a[1]) : [];
  return (
    <div className="nx" ref={box}>
      <div className="nxrow">
        <button onClick={() => setOrbit(null)}>{t('ch.reset')}</button>
        <DimensionPicker world={ctx.sim.world} value={dim} onChange={(d) => { ctx.panelState.set('dim', d); setDim(d); setPicked(null); }} />
        <label><input type="checkbox" checked={marks} onChange={(e) => setMarks(e.target.checked)} /> {t('sc.marks')}</label>
        <span className="muted">{t('sc.hint')}</span>
      </div>
      <canvas
        ref={canvas}
        width={Math.round(width * dpr)}
        height={Math.round(H * dpr)}
        style={{ width, height: H }}
        className="pcanvas scene-gl"
        data-loaded={loaded}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, pan: e.button === 1 || e.button === 2 || e.shiftKey, moved: 0 };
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
          setOrbit((o) => (d.pan ? panOrbit(o ?? cam, dx, dy, H) : dragOrbit(o ?? cam, dx, dy)));
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (!d || d.moved > 4) return;
          const r = e.currentTarget.getBoundingClientRect();
          setPicked(pickAt(((e.clientX - r.left) * width) / r.width, ((e.clientY - r.top) * H) / r.height));
        }}
        onPointerCancel={() => (drag.current = null)}
        onDoubleClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const hit = pickAt(((e.clientX - r.left) * width) / r.width, ((e.clientY - r.top) * H) / r.height);
          if (hit) setOrbit((o) => ({ ...(o ?? cam), target: [0, 1, 2].map((i) => (hit.lo[i] + hit.hi[i]) / 2) as Vec3 }));
        }}
      />
      {info && <div className="nxstatus ok" style={{ whiteSpace: 'pre-wrap' }}>{info}</div>}
      <div className="muted">
        {t('sc.stats', { blocks: stats?.blocks ?? 0, drawn: stats?.drawn ?? 0, entities: world.entities.length })}
        {stats && stats.skipped > 0 ? ` ${t('sc.limit', { n: BLOCK_LIMIT })}` : ''}
      </div>
      {noModel > 0 && <div className="muted">{t('sc.noModel', { n: noModel })}</div>}
      {untextured.length > 0 && (
        <div className="muted">{t('sc.untextured', { list: untextured.slice(0, 12).map(([id, n]) => `${id.replace('minecraft:', '')}×${n}`).join(', ') })}</div>
      )}
    </div>
  );
}
