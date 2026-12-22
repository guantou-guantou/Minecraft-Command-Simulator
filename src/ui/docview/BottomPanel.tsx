import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import type { Diagnostic } from '../../language/types.ts';
import type { PluginContext, PluginHost } from '../../plugins/host.ts';
import { arrowKeys } from '../arrowKeys.ts';
import { Icon, type IconName } from '../Icon.tsx';
import { useT } from '../I18n.tsx';
import { countFailures } from './runFailures.ts';
import { ConsolePane } from './ConsolePane.tsx';
import { LogPane } from './LogPane.tsx';
import type { SimState } from './useSimulation.ts';

import { BuildLog } from './ProjectBuild.tsx';
import { useLang } from '../I18n.tsx';
type Tab = 'build' | 'problems' | 'log' | 'tests' | 'console' | 'inspector';
const TABS: { id: Exclude<Tab,'build'>; icon: IconName; key: 'bottom.problems' | 'bottom.log' | 'bottom.tests' | 'bottom.console' | 'world.inspector' }[] = [
  { id: 'problems', icon: 'warning', key: 'bottom.problems' },
  { id: 'log', icon: 'log', key: 'bottom.log' },
  { id: 'tests', icon: 'tests', key: 'bottom.tests' },
  { id: 'console', icon: 'console', key: 'bottom.console' },
  { id: 'inspector', icon: 'inspector', key: 'world.inspector' },
];

interface Props {
  request?: { tab: 'build' | 'problems' };
  rebuild: () => void;
  group?:import('../project.ts').ProjectView;
  /** The inspector as a tab, for windows too narrow for the side column; null when the column is shown. */
  inspector: ReactNode | null;
  /** Counts up whenever something is selected, to bring the inspector tab forward. */
  focusInspector: number;
  s: SimState;
  host: PluginHost;
  ctx: PluginContext;
  diagnostics: Diagnostic[];
  testsFailed: number;
  testsRan: number;
  testsStale: boolean;
  jump: (line: number, span?: { from: number; to: number }) => void;
  hidden: boolean;
  height: number | undefined;
  panelRef: RefObject<HTMLDivElement | null>;
}

export function BottomPanel({ request, rebuild, group, inspector, focusInspector, s, host, ctx, diagnostics, testsFailed, testsRan, testsStale, jump, hidden, height, panelRef }: Props) {
  const t = useT();
  const [tab, setTab] = useState<Tab>('console');
  useEffect(() => {
    if (inspector && focusInspector > 0) setTab('inspector');
  }, [focusInspector]);
  useEffect(() => {
    if (!inspector && tab === 'inspector') setTab('console');
  }, [inspector, tab]);
  const zh=useLang()[0]==='zh';
  useEffect(()=>{
    if (request) setTab(request.tab);
  }, [request]);
  const tests = host.panels.find((p) => p.id === 'tests:panel');
  const runFailed = countFailures(s.sim.events, s.logFrom);
  const badge = (id: Tab) => {
    if (id === 'problems' && diagnostics.length > 0) return <span className="badge">{diagnostics.length}</span>;
    if (id === 'log' && runFailed > 0) return <span className="badge">{runFailed}</span>;
    if (id === 'tests' && testsFailed > 0) return <span className="badge">{testsFailed}</span>;
    if (id === 'tests' && testsRan > 0) return <span className={`badge okbadge${testsStale ? ' stale' : ''}`}><Icon name="ok" size={12} /></span>;
    return null;
  };
  const body = (id: Tab, node: ReactNode) => <div className="bottomtab" style={{ display: tab === id ? 'flex' : 'none' }}>{node}</div>;
  return (
    <div className="bottompanel" ref={panelRef} style={{ height, display: hidden ? 'none' : 'flex' }}>
      <div className="bottomtabs" role="tablist" onKeyDown={arrowKeys(false, true)}>
        {TABS.filter((x) => x.id !== 'inspector' || inspector).map((x) => (
          <button key={x.id} role="tab" data-tab={x.id} aria-selected={tab === x.id} className={tab === x.id ? 'on' : ''} onClick={() => setTab(x.id)}>
            <Icon name={x.icon} size={15} /> {t(x.key)}{badge(x.id)}
          </button>
        ))}
        {group&&<button role="tab" data-tab="build" aria-selected={tab==='build'} className={tab==='build'?'on':''} onClick={()=>setTab('build')}><Icon name="deliver" size={15}/>{zh?'构建':'Build'}
          {group.building ? <span className="buildspin"/> : group.build && <span className={group.build.cancelled?'muted':group.build.ok?'buildok':'buildfail'}>{group.build.cancelled?'–':group.build.ok?'✓':'×'}</span>}
        </button>}
      </div>
      <div className="bottombody">
        {group&&tab==='build'&&body('build',<BuildLog key={group.history.head?.id} g={group} rebuild={rebuild}/>)}
        {body('problems', (
          <div className="scroll">
            <div className="bottomnote">{t('problems.note')}</div>
            {diagnostics.length === 0 && <div className="muted">{t('problems.empty')}</div>}
            {s.project ? [...new Set(s.project.diagnostics.map((d) => d.source.file))].map((file) => (
              <section key={file} className="projectissues">
                <strong>{file}</strong>
                {s.project!.diagnostics.filter((d) => d.source.file === file).map((d, i) => (
                  <button key={i} className="diagrow" onClick={() => jump(d.line, d.span)}>
                    <Icon name="error" size={14} />{d.source.physical}:{d.source.column} · {d.message}
                  </button>
                ))}
              </section>
            )) : diagnostics.map((d, i) => <div key={i} className="diagrow" onClick={() => jump(d.line, d.span)}><Icon name="error" size={14} /> line {d.line}: {d.message}</div>)}
          </div>
        ))}
        {body('log', <LogPane s={s} diagnostics={diagnostics} jump={jump} />)}
        {tab === 'tests' && body('tests', <div className="scroll testsbody">{tests?.render({ ...ctx, jump, program: s.program, sourceLabel: s.project?.label, scriptText: s.project?.text ?? ctx.scriptText })}</div>)}
        {inspector && body('inspector', inspector)}
        {body('console', <ConsolePane problems={() => setTab('problems')} s={s} jump={ctx.jump} visible={tab === 'console'} />)}
      </div>
    </div>
  );
}
