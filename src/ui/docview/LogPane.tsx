import { useState, type RefObject } from 'react';
import type { SimEvent } from '../../engine/types.ts';
import type { Diagnostic } from '../../language/types.ts';
import { useT } from '../I18n.tsx';
import type { SimState } from './useSimulation.ts';

const MAX_ROWS = 500;

interface Props {
  s: SimState;
  diagnostics: Diagnostic[];
  jump: (line: number, span?: { from: number; to: number }) => void;
  paneRef: RefObject<HTMLDivElement | null>;
}

export function LogPane({ s, diagnostics, jump, paneRef }: Props) {
  const t = useT();
  const { sim, logFrom, setLogFrom } = s;
  const [logShow, setLogShow] = useState({ trace: true, change: true, effect: true });
  const rows = sim.events
    .slice(Math.min(logFrom, sim.events.length))
    .filter((e): e is Exclude<SimEvent, { type: 'chat' | 'screen' }> => e.type !== 'chat' && e.type !== 'screen')
    .filter((e) => logShow[e.type === 'trace' ? 'trace' : e.type === 'change' ? 'change' : 'effect'])
    .slice(-MAX_ROWS)
    .reverse();
  return (
    <div className="pane" ref={paneRef}>
      <h3>
        {t('log.title')}
        <span className="tools">
          {(['trace', 'change', 'effect'] as const).map((k) => (
            <label key={k}>
              <input type="checkbox" checked={logShow[k]} onChange={(e) => setLogShow({ ...logShow, [k]: e.target.checked })} /> {t(`log.${k}`)}
            </label>
          ))}
          <button onClick={() => setLogFrom(sim.events.length)}>{t('log.clear')}</button>
        </span>
      </h3>
      <div className="scroll">
        {rows.length === 0 && <div className="muted">{t('log.empty')}</div>}
        {rows.map((e, i) => (
          <div key={i} className={`row ${e.type === 'trace' ? (e.status ?? '') : e.type === 'change' ? 'change' : 'effect'}`} onClick={() => jump(e.line, e.type === 'trace' && e.status === 'syntax_error' ? diagnostics.find((d) => d.line === e.line && d.span)?.span : undefined)}>
            <span className="t">t{e.tick}</span>
            <span className="l">L{e.line}</span>
            {e.type === 'trace'
              ? `${e.branch ? `[${e.branch}] ` : ''}${e.message}`
              : e.type === 'change'
                ? `${e.target}: ${e.what}`
                : `particle ${e.id} at (${e.pos.map((n: number) => +n.toFixed(2)).join(', ')})`}
          </div>
        ))}
      </div>
    </div>
  );
}
