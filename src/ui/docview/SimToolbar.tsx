import { useEffect, useRef, useState } from 'react';
import type { FileActions } from '../DocView.tsx';
import { platform } from '../platform.ts';
import { DebugControls } from '../Debugger.tsx';
import { ChainPicker } from '../ChainPicker.tsx';
import { Icon } from '../Icon.tsx';
import { useT } from '../I18n.tsx';
import { MAX_TPS, MIN_TPS, sanitizeTps, saveTps } from '../tps.ts';
import type { SimState } from './useSimulation.ts';

interface Props {
  /** Phone layout: the everyday buttons in one row, the rest behind More. */
  compact: boolean;
  files: FileActions;
  find: () => void;
  s: SimState;
  jump: (line: number) => void;
  inspectorOpen: boolean;
  toggleInspector: () => void;
  bottomOpen: boolean;
  /** Something needs a look in the bottom panel: script problems or failed tests. */
  alert: boolean;
  toggleBottom: () => void;
  resetLayout: () => void;
}

export function SimToolbar({ compact, files, find, s, jump, inspectorOpen, toggleInspector, bottomOpen, alert, toggleBottom, resetLayout }: Props) {
  const t = useT();
  const { sim, program, checked, runChecked, act, playing, setPlaying, reset, tps, setTps } = s;
  // Browsers have no menu bar, so saving needs a button of its own.
  const save = platform?.caps.nativeShortcuts === false;
  const [more, setMore] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const close = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setMore(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [more]);
  const activateAll = act(runChecked((n) => sim.activate(n)));
  const deactivateAll = act(runChecked((n) => sim.deactivate(n)));
  const speed = (
    <label className="tpsbox" title={t('tb.tpsTip')}>
      <input
        type="number" min={MIN_TPS} max={MAX_TPS} step={1} style={{ width: 56 }} value={tps}
        onChange={(e) => { const v = sanitizeTps(e.target.value); setTps(v); saveTps(v); }}
      /> {t('tb.tps')}
    </label>
  );
  if (compact) {
    const item = (label: string, run: () => void, disabled = false) => <button disabled={disabled} onClick={() => { setMore(false); run(); }}>{label}</button>;
    return (
      <div className="toolbar" ref={box}>
        <div className="toolscroll">
          {!s.debugging && <button className="primary" disabled={s.invalid || !checked.length} onClick={s.run} title={t('tb.runOnceTip')}><Icon name="runOnce" /> {t('tb.runOnce')}</button>}
          <DebugControls/>
          {!s.debugging && <>
            <button className="iconbtn" disabled={s.blocked} aria-label={playing ? t('tb.pause') : t('tb.play')} title={playing ? t('tb.pause') : t('tb.play')} onClick={() => setPlaying(!playing)}><Icon name={playing ? 'pause' : 'play'} /></button>
            <button className="iconbtn" disabled={s.invalid} aria-label={t('tb.reset')} title={t('tb.reset')} onClick={reset}><Icon name="reset" /></button>
            <span className="muted">{t('tb.tick', { n: sim.tick })}</span>
          </>}
        </div>
        {save && <button className="iconbtn" aria-label={t('file.save')} title={t('file.save')} onClick={files.save}><Icon name="save" /></button>}
        <button className={`iconbtn${more ? ' on' : ''}`} aria-label={t('nav.more')} aria-expanded={more} onClick={() => setMore(!more)}>⋯</button>
        {more && (
          <div className="toolmore">
            {save && <>{item(t('start.open'), files.open)}{item(t('file.saveAs'), files.saveAs)}</>}
            {item(t('file.find'), find)}
            {!s.debugging && <>
              <ChainPicker chains={program.chains.map((c) => c.name)} unchecked={s.unchecked} onChange={s.setUnchecked} />
              {item(t('tb.step'), act(() => { const st = sim.step(); if (st.kind === 'block' && st.line > 0) jump(st.line); }), s.blocked)}
              {item(t('tb.activate'), activateAll, s.blocked || !checked.length)}
              {item(t('tb.deactivate'), deactivateAll, s.blocked || !checked.length)}
              {item(t('tb.tick1'), act(() => sim.advance(1)), s.blocked)}
              {item(t('tb.tick20'), act(() => sim.advance(20)), s.blocked)}
              {speed}
              <span className="muted">{t('tb.tick', { n: sim.tick })}</span>
            </>}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="toolbar">
      {save && <><button className="iconbtn" aria-label={t('file.save')} title={t('file.save')} onClick={files.save}><Icon name="save" /></button><span className="sep" aria-hidden="true" /></>}
      {!s.debugging && <>
      <ChainPicker chains={program.chains.map((c) => c.name)} unchecked={s.unchecked} onChange={s.setUnchecked} />
      <button className="primary" disabled={s.invalid || !checked.length} onClick={s.run} title={t('tb.runOnceTip')}><Icon name="runOnce" /> {t('tb.runOnce')}</button>
      </>}
      <DebugControls/>
      {!s.debugging && <>
      <span className="sep" aria-hidden="true" />
      <button disabled={s.blocked} onClick={() => setPlaying(!playing)}><Icon name={playing ? 'pause' : 'play'} /> {playing ? t('tb.pause') : t('tb.play')}</button>
      <button disabled={s.blocked} title={t('tb.stepTip')} onClick={act(() => { const st = sim.step(); if (st.kind === 'block' && st.line > 0) jump(st.line); })}><Icon name="step" /> {t('tb.step')}</button>
      <button disabled={s.invalid} onClick={reset}><Icon name="reset" /> {t('tb.reset')}</button>
      <span className="sep" />
      <button disabled={s.blocked || !checked.length} onClick={activateAll}>{t('tb.activate')}</button>
      <button disabled={s.blocked || !checked.length} onClick={deactivateAll}>{t('tb.deactivate')}</button>
      <span className="sep" />
      <button disabled={s.blocked} onClick={act(() => sim.advance(1))}>{t('tb.tick1')}</button>
      <button disabled={s.blocked} onClick={act(() => sim.advance(20))}>{t('tb.tick20')}</button>
      {speed}
      <span>{t('tb.tick', { n: sim.tick })}</span>
      {sim.lastStep && (
        <span className="muted" title={sim.lastStep.command ? `/${sim.lastStep.command}` : ''}>
          {sim.lastStep.kind === 'tick'
            ? t('tb.stepEnd', { n: sim.lastStep.tick })
            : t('tb.stepInfo', { chain: sim.lastStep.chain ?? '-', n: sim.lastStep.index + 1, line: sim.lastStep.line, result: t(sim.lastStep.skipped ? 'tb.stepSkipped' : sim.lastStep.ok ? 'tb.stepOk' : 'tb.stepFailed') })}
        </span>
      )}
      </>}
      <span className="grow" />
      <button className={`iconbtn${bottomOpen ? ' on' : ''}`} title={t('tb.bottomTip')} aria-label={t('tb.bottomTip')} aria-pressed={bottomOpen} onClick={toggleBottom}><Icon name="bottomPanel" />{alert ? <span className="alertdot" aria-label="!" /> : null}</button>
      <button className={`iconbtn${inspectorOpen ? ' on' : ''}`} title={t('tb.inspectorTip')} aria-label={t('tb.inspectorTip')} aria-pressed={inspectorOpen} onClick={toggleInspector}><Icon name="inspector" /></button>
      <button className="iconbtn" title={t('tb.resetLayout')} aria-label={t('tb.resetLayout')} onClick={resetLayout}><Icon name="layout" /></button>
    </div>
  );
}
