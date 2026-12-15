import { useT } from '../../ui/I18n.tsx';
import type { PluginContext } from '../host.ts';

const fmt = (n: number) => (n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(2) : n.toFixed(3));

/** Which script lines cost the most: how often they ran, failed, branched and how long they took, and how many blocks every tick used. */
export function ProfilePanel({ ctx }: { ctx: PluginContext }) {
  const t = useT();
  const { sim, program } = ctx;
  const commandOf = new Map<number, string>();
  for (const c of program.chains) for (const n of c.nodes) if (n.command) commandOf.set(n.line, `/${n.command}`);
  const rows = [...sim.profile.lines].map(([line, s]) => ({ line, ...s })).sort((a, b) => b.ms - a.ms || b.runs - a.runs);
  const total = rows.reduce((x, r) => x + r.ms, 0) || 1;
  const ticks = sim.profile.ticks;
  const max = ticks.reduce((m, x) => Math.max(m, x.jobs), 0);
  const cap = Number(sim.world.gamerules.maxcommandchainlength);
  return (
    <div className="nx">
      <div className="nxrow">
        <button onClick={() => { sim.resetProfile(); ctx.refresh(); }}>{t('pf.reset')}</button>
      </div>
      {ticks.length > 0 && <div className={max > cap * 0.8 ? 'nxstatus warn' : 'nxstatus ok'}>{t('pf.ticks', { n: ticks.length, max, cap })}</div>}
      {rows.length === 0 ? (
        <div className="nxstatus warn">{t('pf.empty')}</div>
      ) : (
        <table className="pftable">
          <thead>
            <tr>{(['pf.line', 'pf.command', 'pf.runs', 'pf.fail', 'pf.branches', 'pf.ms', 'pf.avg', 'pf.share'] as const).map((k) => <th key={k}>{t(k)}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.line} onClick={() => ctx.jump(r.line)} style={{ cursor: 'pointer' }}>
                <td>{ctx.sourceLabel?.(r.line) ?? r.line}</td>
                <td className="pfcmd" title={commandOf.get(r.line) ?? ''}>{commandOf.get(r.line) ?? '-'}</td>
                <td>{r.runs}</td>
                <td>{r.fail || ''}</td>
                <td>{r.leaves || ''}</td>
                <td>{fmt(r.ms)}</td>
                <td>{fmt(r.ms / r.runs)}</td>
                <td><span className="pfbar" style={{ width: `${Math.max(1, Math.round((r.ms / total) * 60))}px` }} /> {Math.round((r.ms / total) * 100)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{t('pf.hint')}</div>
    </div>
  );
}