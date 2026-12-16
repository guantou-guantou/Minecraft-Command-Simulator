import { DebugControls } from '../Debugger.tsx';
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
  /** Something needs a look in the bottom panel: script problems or failed tests. */
  alert: boolean;
  toggleBottom: () => void;
  resetLayout: () => void;
}

export function SimToolbar({ s, jump, aiOpen, toggleAi, inspectorOpen, toggleInspector, bottomOpen, alert, toggleBottom, resetLayout }: Props) {
  const t = useT();
  const { sim, program, checked, runChecked, act, playing, setPlaying, reset, tps, setTps } = s;
  return (
    <div className="toolbar">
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
      <button disabled={s.blocked || !checked.length} onClick={act(runChecked((n) => sim.activate(n)))}>{t('tb.activate')}</button>
      <button disabled={s.blocked || !checked.length} onClick={act(runChecked((n) => sim.deactivate(n)))}>{t('tb.deactivate')}</button>
      <span className="sep" />
      <button disabled={s.blocked} onClick={act(() => sim.advance(1))}>{t('tb.tick1')}</button>
      <button disabled={s.blocked} onClick={act(() => sim.advance(20))}>{t('tb.tick20')}</button>
      <label className="tpsbox" title={t('tb.tpsTip')}>
        <input
          type="number" min={MIN_TPS} max={MAX_TPS} step={1} style={{ width: 56 }} value={tps}
          onChange={(e) => { const v = sanitizeTps(e.target.value); setTps(v); saveTps(v); }}
        /> {t('tb.tps')}
      </label>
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
      <button className={aiOpen ? 'on' : ''} onClick={toggleAi}><Icon name="ai" /> {t('ai.title')}</button>
      <button className={`iconbtn${bottomOpen ? ' on' : ''}`} title={t('tb.bottomTip')} aria-label={t('tb.bottomTip')} aria-pressed={bottomOpen} onClick={toggleBottom}><Icon name="console" />{alert ? <span className="alertdot" aria-label="!" /> : null}</button>
      <button className={`iconbtn${inspectorOpen ? ' on' : ''}`} title={t('tb.inspectorTip')} aria-label={t('tb.inspectorTip')} aria-pressed={inspectorOpen} onClick={toggleInspector}><Icon name="inspector" /></button>
      <button className="iconbtn" title={t('tb.resetLayout')} aria-label={t('tb.resetLayout')} onClick={resetLayout}><Icon name="layout" /></button>
    </div>
  );
}
