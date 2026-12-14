import type { Key } from '../i18n.ts';
import { exportAllCommands, exportAllManifest, exportFunctionFiles } from '../../export.ts';
import type { PluginHost } from '../../plugins/host.ts';
import { ChainPicker } from '../ChainPicker.tsx';
import { desktop } from '../desktop.ts';
import { guardFunctions } from '../functionsGuard.ts';
import { useT } from '../I18n.tsx';
import { MAX_TPS, MIN_TPS, sanitizeTps, saveTps } from '../tps.ts';
import type { FileActions } from '../DocView.tsx';
import type { SimState } from './useSimulation.ts';

/** Plugin panel titles are registered in English; these keys give the shown name in the current language. */
export const PANEL_KEYS: Record<string, Key> = {'View': 'panel.view', 'FMBE': 'panel.fmbe', 'Import': 'panel.import', 'nx tree': 'panel.nxtree', 'Particles': 'panel.particles', 'Profile': 'panel.profile', 'Scoreboard': 'panel.scoreboard', 'SDBE': 'panel.sdbe', 'Structures': 'panel.structures', 'Tests': 'panel.tests'};

interface Props {
  s: SimState;
  host: PluginHost;
  files: FileActions;
  jump: (line: number) => void;
  panelId: string | null;
  setPanelId: (id: string | null) => void;
}

export function SimToolbar({ s, host, files, jump, panelId, setPanelId }: Props) {
  const t = useT();
  const { sim, program, checked, runChecked, act, playing, setPlaying, tps, setTps, reset } = s;
  const aiOpen = panelId === 'ai';
  return (
    <div className="toolbar">
      <ChainPicker chains={program.chains.map((c) => c.name)} unchecked={s.unchecked} onChange={s.setUnchecked} />
      <button disabled={!checked.length} onClick={act(runChecked((n) => sim.runChain(n)))} title={t('tb.runOnceTip')}>{t('tb.runOnce')}</button>
      <button disabled={!checked.length} onClick={act(runChecked((n) => sim.activate(n)))}>{t('tb.activate')}</button>
      <button disabled={!checked.length} onClick={act(runChecked((n) => sim.deactivate(n)))}>{t('tb.deactivate')}</button>
      <span className="sep" />
      <button onClick={act(() => sim.advance(1))}>{t('tb.tick1')}</button>
      <button onClick={act(() => sim.advance(20))}>{t('tb.tick20')}</button>
      <button title={t('tb.stepTip')} onClick={act(() => { const st = sim.step(); if (st.kind === 'block' && st.line > 0) jump(st.line); })}>{t('tb.step')}</button>
      <button onClick={() => setPlaying(!playing)}>{playing ? t('tb.pause') : t('tb.play')}</button>
      <label className="tpsbox" title={t('tb.tpsTip')}>
        <input
          type="number" min={MIN_TPS} max={MAX_TPS} step={1} style={{ width: 56 }} value={tps}
          onChange={(e) => { const v = sanitizeTps(e.target.value); setTps(v); saveTps(v); }}
        /> {t('tb.tps')}
      </label>
      <button onClick={act(reset)}>{t('tb.reset')}</button>
      <span>{t('tb.tick', { n: sim.tick })}</span>
      {sim.lastStep && (
        <span className="muted" title={sim.lastStep.command ? `/${sim.lastStep.command}` : ''}>
          {sim.lastStep.kind === 'tick'
            ? t('tb.stepEnd', { n: sim.lastStep.tick })
            : t('tb.stepInfo', { chain: sim.lastStep.chain ?? '-', n: sim.lastStep.index + 1, line: sim.lastStep.line, result: t(sim.lastStep.skipped ? 'tb.stepSkipped' : sim.lastStep.ok ? 'tb.stepOk' : 'tb.stepFailed') })}
        </span>
      )}
      <span className="sep" />
      <button disabled={!checked.length} onClick={async () => { if (await guardFunctions(program, checked.flatMap((c) => c.nodes.map((n) => n.command)), t)) files.exportText(checked.length === 1 ? `${checked[0].name}.txt` : 'chains.txt', exportAllCommands(checked)); }}>{t('tb.exportCommands')}</button>
      <button disabled={!checked.length} onClick={async () => { if (await guardFunctions(program, checked.flatMap((c) => c.nodes.map((n) => n.command)), t)) files.exportText(checked.length === 1 ? `${checked[0].name}.manifest.txt` : 'chains.manifest.txt', exportAllManifest(checked)); }}>{t('tb.exportManifest')}</button>
      {desktop && <button disabled={!program.functions.length} onClick={() => void desktop?.exportFolder(exportFunctionFiles(program))}>{t('tb.exportFunctions')}</button>}
      <span className="sep" />
      {host.panels.map((p) => (
        <button key={p.id} className={panelId === p.id ? 'on' : ''} onClick={() => setPanelId(panelId === p.id ? null : p.id)}>{PANEL_KEYS[p.title] ? t(PANEL_KEYS[p.title]) : p.title}</button>
      ))}
      <button className={aiOpen ? 'on' : ''} onClick={() => setPanelId(aiOpen ? null : 'ai')}>{t('ai.title')}</button>
      <span className="sep" />
      <button onClick={files.newDoc}>{t('tb.new')}</button>
      <button onClick={files.open}>{t('tb.open')}</button>
      <button onClick={files.save}>{t('tb.save')}</button>
      <button onClick={files.saveAs}>{t('tb.saveAs')}</button>
    </div>
  );
}
