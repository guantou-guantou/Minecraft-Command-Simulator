import { runTestsInSteps } from '../../engine/testrun.ts';
import type { TestResult } from '../../engine/testrun.ts';
import { useT } from '../../ui/I18n.tsx';
import type { PluginContext } from '../host.ts';

const EXAMPLE = `test counts:
    run main
    expect score alice n == 1
    expect tag @a has ready
    expect entity @e[type=fox] count 2
    expect block 0 64 0 gold_block
    expect chat contains "hello"
    expect particles >= 64`;

/** A run under way; kept in the panel state, so it survives switching panels. */
interface Run { done: number; total: number; stop: boolean }

export function TestsPanel({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const results = ctx.testRun.results;
  const version = ctx.sourceVersion ?? ctx.scriptText;
  const stale = Object.keys(results).length > 0 && ctx.testRun.text !== version;
  const names = ctx.program.tests.map((x) => x.name);
  const { unchecked, set } = ctx.testSelection;
  const checked = names.filter((n) => !unchecked.has(n));

  const running = ctx.panelState.get('tests-run') as Run | undefined;
  const blocked = ctx.testsBlocked || !!running;
  const run = async (only: ReadonlySet<string>) => {
    if (ctx.panelState.get('tests-run')) return;
    const kept = stale ? {} : results;
    const state: Run = { done: 0, total: only.size, stop: false };
    ctx.panelState.set('tests-run', state);
    ctx.testRun.set(kept, version);
    const show = (list: TestResult[]) => {
      state.done = list.length;
      ctx.testRun.set({ ...kept, ...Object.fromEntries(list.map((r) => [r.name, r])) }, version);
    };
    let last: TestResult[] = [];
    try {
      await runTestsInSteps(ctx.program, () => ctx.newSim(), only, (list) => {
        show(last = list);
        return !state.stop;
      });
    } finally {
      ctx.panelState.delete('tests-run');
      show(last);
    }
  };
  const toggle = (name: string) => {
    const next = new Set(unchecked);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    set(next);
  };
  const shown = names.flatMap((n) => (results[n] ? [results[n]] : []));
  const passed = shown.filter((r) => r.passed).length;

  return (
    <div className="nx">
      <div className="nxrow">
        <button disabled={blocked || !names.length} onClick={() => void run(new Set(names))}>{t('tests.run')}</button>
        <button disabled={blocked || !checked.length} onClick={() => void run(new Set(checked))}>{t('tests.runChecked', { n: checked.length, total: names.length })}</button>
        <button disabled={!names.length} onClick={() => set(new Set())}>{t('tests.all')}</button>
        <button disabled={!names.length} onClick={() => set(new Set(names.filter((n) => !unchecked.has(n))))}>{t('tests.invert')}</button>
      </div>
      {running && <div className="nxrow"><span className="muted" role="status">{t('tests.running', { done: running.done, total: running.total })}</span> <button onClick={() => { running.stop = true; }}>{t('tests.stop')}</button></div>}
      {stale && <div className="nxstatus warn">{t('tests.stale')}</div>}
      {shown.length > 0 && <div className="nxrow"><b className={passed === shown.length ? 'tests-ok' : 'tests-bad'}>{t('tests.summary', { passed, total: shown.length })}</b></div>}
      {!names.length && (
        <>
          <div className="muted">{t('tests.empty')}</div>
          <pre className="nxbox">{EXAMPLE}</pre>
        </>
      )}
      {ctx.program.tests.map((test) => {
        const r = results[test.name];
        return (
          <div key={test.name} className={`test-row ${r ? (r.passed ? 'ok' : 'bad') : ''}`}>
            <div className="test-head">
              <input type="checkbox" checked={!unchecked.has(test.name)} onChange={() => toggle(test.name)} />{' '}
              <span className="test-mark">{r ? (r.passed ? '\u2713' : '\u2717') : '\u00b7'}</span>
              <b onClick={() => ctx.jump(test.line)} style={{ cursor: 'pointer' }}>{test.name}</b>
              <span className="muted"> {r ? t('tests.checks', { n: r.checks }) : t('tests.notRun')}</span>{' '}
              <button disabled={blocked} title={t('tests.runOne')} onClick={() => void run(new Set([test.name]))}>{'\u25b6'}</button>
            </div>
            {r?.failures.map((f, i) => (
              <div key={i} className="test-fail" onClick={() => !stale && ctx.jump(f.line)}>
                <span className="muted">{(!stale && ctx.sourceLabel?.(f.line)) || t('tests.line', { n: f.line })}</span> {f.message}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}