import { useEffect, useRef, useState } from 'react';
import { ChainPicker } from '../ChainPicker.tsx';
import { Icon } from '../Icon.tsx';
import { useT } from '../I18n.tsx';
import { MAX_TPS, MIN_TPS, sanitizeTps, saveTps } from '../tps.ts';
import type { SimState } from './useSimulation.ts';

interface Props {
  s: SimState;
  jump: (line: number) => void;
  aiOpen: boolean;
  toggleAi: () => void;
  inspectorOpen: boolean;
  toggleInspector: () => void;
  bottomOpen: boolean;
  toggleBottom: () => void;
  resetLayout: () => void;
}

function SimControls({ s }: { s: SimState }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { sim, checked, runChecked, act, tps, setTps } = s;
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className="simctl" ref={box}>
      <button className={open ? 'on' : ''} title={t('tb.simControlTip')} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="sliders" /> {t('tb.simControl')} <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div className="simctllist">
          <button disabled={!checked.length} onClick={act(runChecked((n) => sim.activate(n)))}>{t('tb.activate')}</button>
          <button disabled={!checked.length} onClick={act(runChecked((n) => sim.deactivate(n)))}>{t('tb.deactivate')}</button>
          <button onClick={act(() => sim.advance(1))}>{t('tb.tick1')}</button>
          <button onClick={act(() => sim.advance(20))}>{t('tb.tick20')}</button>
          <label className="tpsbox" title={t('tb.tpsTip')}>
            <input
              type="number" min={MIN_TPS} max={MAX_TPS} step={1} style={{ width: 56 }} value={tps}
              onChange={(e) => { const v = sanitizeTps(e.target.value); setTps(v); saveTps(v); }}
            /> {t('tb.tps')}
          </label>
        </div>
      )}
    </div>
  );
}

export function SimToolbar({ s, jump, aiOpen, toggleAi, inspectorOpen, toggleInspector, bottomOpen, toggleBottom, resetLayout }: Props) {
  const t = useT();
  const { sim, program, checked, runChecked, act, playing, setPlaying, reset } = s;
  return (
    <div className="toolbar">
      <ChainPicker chains={program.chains.map((c) => c.name)} unchecked={s.unchecked} onChange={s.setUnchecked} />
      <button className="primary" disabled={!checked.length} onClick={act(runChecked((n) => sim.runChain(n)))} title={t('tb.runOnceTip')}><Icon name="play" /> {t('tb.runOnce')}</button>
      <button onClick={() => setPlaying(!playing)}><Icon name={playing ? 'pause' : 'play'} /> {playing ? t('tb.pause') : t('tb.play')}</button>
      <button title={t('tb.stepTip')} onClick={act(() => { const st = sim.step(); if (st.kind === 'block' && st.line > 0) jump(st.line); })}><Icon name="step" /> {t('tb.step')}</button>
      <button onClick={act(reset)}><Icon name="reset" /> {t('tb.reset')}</button>
      <SimControls s={s} />
      <span>{t('tb.tick', { n: sim.tick })}</span>
      {sim.lastStep && (
        <span className="muted" title={sim.lastStep.command ? `/${sim.lastStep.command}` : ''}>
          {sim.lastStep.kind === 'tick'
            ? t('tb.stepEnd', { n: sim.lastStep.tick })
            : t('tb.stepInfo', { chain: sim.lastStep.chain ?? '-', n: sim.lastStep.index + 1, line: sim.lastStep.line, result: t(sim.lastStep.skipped ? 'tb.stepSkipped' : sim.lastStep.ok ? 'tb.stepOk' : 'tb.stepFailed') })}
        </span>
      )}
      <span className="grow" />
      <button className={aiOpen ? 'on' : ''} onClick={toggleAi}><Icon name="ai" /> {t('ai.title')}</button>
      <button className={`iconbtn${bottomOpen ? ' on' : ''}`} title={t('tb.bottomTip')} aria-label={t('tb.bottomTip')} aria-pressed={bottomOpen} onClick={toggleBottom}><Icon name="console" /></button>
      <button className={`iconbtn${inspectorOpen ? ' on' : ''}`} title={t('tb.inspectorTip')} aria-label={t('tb.inspectorTip')} aria-pressed={inspectorOpen} onClick={toggleInspector}><Icon name="inspector" /></button>
      <button className="iconbtn" title={t('tb.resetLayout')} aria-label={t('tb.resetLayout')} onClick={resetLayout}><Icon name="layout" /></button>
    </div>
  );
}
