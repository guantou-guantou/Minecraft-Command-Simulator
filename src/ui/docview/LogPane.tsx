import { DebugContext } from '../Debugger.tsx';
import { useContext, useState } from 'react';
import type { SimEvent } from '../../engine/types.ts';
import type { Diagnostic } from '../../language/types.ts';
import { Icon, type IconName } from '../Icon.tsx';
import { gameText } from '../gameText.ts';
import { useLang, useT } from '../I18n.tsx';
import { FAILED } from './runFailures.ts';
import type { SimState } from './useSimulation.ts';

const MAX_ROWS = 500;

const STATUS: Record<string, { icon: IconName; key: 'status.failed' | 'status.syntax_error' | 'status.unimplemented' | 'status.no_targets' | 'status.condition_false' }> = {
  failed: { icon: 'error', key: 'status.failed' },
  syntax_error: { icon: 'error', key: 'status.syntax_error' },
  unimplemented: { icon: 'warning', key: 'status.unimplemented' },
  no_targets: { icon: 'info', key: 'status.no_targets' },
  condition_false: { icon: 'info', key: 'status.condition_false' },
};

interface Props {
  s: SimState;
  diagnostics: Diagnostic[];
  jump: (line: number, span?: { from: number; to: number }) => void;
}

export function LogPane({ s, diagnostics, jump }: Props) {
  const t = useT();
  const [lang] = useLang();
  const debug=useContext(DebugContext);
  const { sim, logFrom, setLogFrom } = s;
  const [logShow, setLogShow] = useState({ trace: true, change: true, effect: true });
  const [failedOnly, setFailedOnly] = useState(false);
  const rows = sim.events
    .slice(Math.min(logFrom, sim.events.length))
    .filter((e): e is Exclude<SimEvent, { type: 'chat' | 'screen' }> => e.type !== 'chat' && e.type !== 'screen')
    .filter((e) => logShow[e.type === 'trace' ? 'trace' : e.type === 'change' ? 'change' : 'effect'])
    .filter((e) => !failedOnly || (e.type === 'trace' && e.status !== null && FAILED.has(e.status)))
    .slice(-MAX_ROWS)
    .reverse();
  return (
    <>
      {debug?.driver && <div className="dbgStatus">{debug.status} · {sim.tick} {debug.location}</div>}
      <div className="bottombar">
        {(['trace', 'change', 'effect'] as const).map((k) => (
          <label key={k}>
            <input type="checkbox" checked={logShow[k]} onChange={(e) => setLogShow({ ...logShow, [k]: e.target.checked })} /> {t(`log.${k}`)}
          </label>
        ))}
        <label><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /> {t('log.failedOnly')}</label>
        <button onClick={() => setLogFrom(sim.events.length)}>{t('log.clear')}</button>
        <span className="muted" title={t('log.title')}>{t('log.runNote')}</span>
      </div>
      <div className="scroll">
        {rows.length === 0 && <div className="muted">{t('log.empty')}</div>}
        {rows.map((e, i) => (
          <div key={i} className={`row ${e.type === 'trace' ? (e.status ?? '') : e.type === 'change' ? 'change' : 'effect'}`} onClick={() => !s.stale && jump(e.line, e.type === 'trace' && e.status === 'syntax_error' ? diagnostics.find((d) => d.line === e.line && d.span)?.span : undefined)}>
            <span className="t">t{e.tick}</span>
            <span className="l">{s.running?.label(e.line) ?? `L${e.line}`}</span>
            {e.type === 'trace' && e.status && STATUS[e.status] && <span className="statusmark"><Icon name={STATUS[e.status].icon} size={13} /> {t(STATUS[e.status].key)}</span>}
            {e.type === 'trace'
              ? `${e.branch ? `[${e.branch}] ` : ''}${gameText(e.message, lang)}`
              : e.type === 'change'
                ? `${e.target}: ${e.what}`
                : `particle ${e.id} at (${e.pos.map((n: number) => +n.toFixed(2)).join(', ')})`}
          </div>
        ))}
      </div>
    </>
  );
}
