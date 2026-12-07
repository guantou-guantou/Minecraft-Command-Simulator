import { useEffect, useRef, useState } from 'react';
import type { Simulation } from '../../engine/simulation.ts';
import type { Vec3 } from '../../language/types.ts';
import type { PackData } from '../../resources/pack.ts';
import type { Batches } from '../../render/mesh.ts';
import { GlView, gridAndAxes } from '../../render/gl.ts';
import { dragOrbit, zoomOrbit, type Orbit } from '../../render/camera.ts';
import { packImage } from '../../ui/usePack.ts';
import { useT } from '../../ui/I18n.tsx';
import { ARMOR_STAND } from './core.ts';
import { sdbeBatches } from './forward.ts';

const W = 400;
const H = 300;

/** The SDBE preview computed from the resource pack: the blocks (or item icons) each hand of every armor stand shows. */
export function SdbeGL({ sim, pack }: { sim: Simulation; pack: PackData }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<GlView | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [orbit, setOrbit] = useState<Omit<Orbit, 'target'>>({ yaw: 0.7, pitch: 0.45, distance: 6 });
  const [showStand, setShowStand] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [glError, setGlError] = useState<string | null>(null);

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

  const stands = sim.world.entities.filter((e) => e.type === ARMOR_STAND);
  const batches: Batches = new Map();
  const notes = new Set<string>();
  for (const e of stands) {
    const r = sdbeBatches(pack, e, batches, showStand);
    for (const [hand, s] of [['main', r.main], ['off', r.off]] as const) if (s === 'none') notes.add(t('sd.glNoTexture', { hand }));
  }
  const target: Vec3 = stands.length ? ([0, 1, 2].map((i) => stands.reduce((s, e) => s + e.pos[i], 0) / stands.length) as Vec3) : [0, 0, 0];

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
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          drag.current = { x: e.clientX, y: e.clientY };
          setOrbit((o) => dragOrbit({ ...o, target }, e.clientX - d.x, e.clientY - d.y));
        }}
        onPointerUp={() => (drag.current = null)}
        onWheel={(e) => setOrbit((o) => zoomOrbit({ ...o, target }, e.deltaY))}
      />
      <label className="nxrow">
        <input type="checkbox" checked={showStand} onChange={(e) => setShowStand(e.target.checked)} /> {t('sd.glShowStand')}
      </label>
      <div className="muted">{stands.length ? t('sd.glStands', { n: stands.length }) : t('sd.glNoStand')} {t('fm.axes')}</div>
      <div className="muted">{t('sd.provisional')}</div>
      {[...notes].map((n) => <div key={n} className="muted">{n}</div>)}
    </div>
  );
}
