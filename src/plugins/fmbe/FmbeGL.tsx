import { useTwoFingers } from '../../ui/twoFinger.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Simulation } from '../../engine/simulation.ts';
import type { Vec3 } from '../../language/types.ts';
import type { PackData } from '../../resources/pack.ts';
import type { Batches } from '../../render/mesh.ts';
import { GlView, gridAndAxes } from '../../render/gl.ts';
import { dragOrbit, panOrbit, pinchOrbit, zoomOrbit, type Orbit } from '../../render/camera.ts';
import { packImage } from '../../ui/usePack.ts';
import { useT } from '../../ui/I18n.tsx';
import { FOX, foxBatches, foxRig } from './forward.ts';

const W = 400;
const H = 300;

/** The FMBE preview computed from the resource pack: the fox model posed by the animations it plays, holding its item. */
export function FmbeGL({ sim, pack }: { sim: Simulation; pack: PackData }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<GlView | null>(null);
  const drag = useRef<{ x: number; y: number; pan: boolean } | null>(null);
  const [offset, setOffset] = useState<Vec3>([0, 0, 0]);
  const [orbit, setOrbit] = useState<Omit<Orbit, 'target'>>({ yaw: 0.7, pitch: 0.45, distance: 9 });
  const [showFox, setShowFox] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [glError, setGlError] = useState<string | null>(null);
  const rig = useMemo(() => foxRig(pack), [pack]);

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
  }, []);

  const foxes = sim.world.entities.filter((e) => e.type === FOX);
  const batches: Batches = new Map();
  const notes = new Set<string>();
  if (!('error' in rig)) {
    for (const e of foxes) {
      const r = foxBatches(rig, pack, e, batches, showFox);
      if (r.missing.length) notes.add(t('fm.glMissingAnims', { list: r.missing.join(', ') }));
      if (r.item === 'none') notes.add(t('fm.glNoItemTexture', { id: e.items['slot.weapon.mainhand:0']?.id ?? '' }));
    }
  }
  const centre: Vec3 = foxes.length ? ([0, 1, 2].map((i) => foxes.reduce((s, e) => s + e.pos[i], 0) / foxes.length) as Vec3) : [0, 0, 0];
  const target: Vec3 = [centre[0] + offset[0], centre[1] + offset[1], centre[2] + offset[2]];

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    for (const b of batches.values()) {
      if (v.hasTexture(b.texture)) continue;
      void packImage(b.texture).then((img) => {
        if (img && view.current && !view.current.hasTexture(b.texture)) {
          view.current.setTexture(b.texture, img);
          setLoaded((n) => n + 1);
        }
      });
    }
    v.draw({ ...orbit, target }, batches.values(), gridAndAxes(Math.floor(target[0]) + 0.5, Math.floor(target[1]), Math.floor(target[2]) + 0.5, target));
  });

  if (glError) return <div className="muted">{glError}</div>;
  if ('error' in rig) return <div className="muted">{rig.error}</div>;
  const pan = (dx: number, dy: number) => setOffset((off) => panOrbit({ ...orbit, target: [centre[0] + off[0], centre[1] + off[1], centre[2] + off[2]] }, dx, dy, H).target.map((c, i) => c - centre[i]) as Vec3);
  useTwoFingers(canvas, {
    start: () => { drag.current = null; },
    move: (ratio, dx, dy) => {
      pan(dx, dy);
      setOrbit((o) => pinchOrbit({ ...o, target }, ratio));
    },
  });
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  return (
    <div>
      <canvas
        ref={canvas}
        width={Math.round(W * dpr)}
        height={Math.round(H * dpr)}
        style={{ width: W, height: H }}
        className="pcanvas fmbe-gl"
        data-loaded={loaded}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, pan: e.button === 1 || e.button === 2 || e.shiftKey };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          drag.current = { ...d, x: e.clientX, y: e.clientY };
          if (d.pan) pan(dx, dy);
          else setOrbit((o) => dragOrbit({ ...o, target }, dx, dy));
        }}
        onPointerUp={() => (drag.current = null)}
        onWheel={(e) => setOrbit((o) => zoomOrbit({ ...o, target }, e.deltaY))}
      />
      <div className="nxrow">
        <button onClick={() => setOffset([0, 0, 0])}>{t('fm.camReset')}</button>
        <span className="muted">{t('fm.camHint')}</span>
      </div>
      <label className="nxrow">
        <input type="checkbox" checked={showFox} onChange={(e) => setShowFox(e.target.checked)} /> {t('fm.glShowFox')}
      </label>
      <div className="muted">{foxes.length ? t('fm.glFoxes', { n: foxes.length }) : t('fm.glNoFox')} {t('fm.axes')}</div>
      <div className="muted">{t('fm.glProvisional')}</div>
      {[...notes].map((n) => <div key={n} className="muted">{n}</div>)}
    </div>
  );
}
