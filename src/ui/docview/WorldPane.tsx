import { clockText, dayNumber, daytime } from '../../engine/clock.ts';
import type { Simulation } from '../../engine/simulation.ts';
import { holderName } from '../../engine/scoreboard.ts';
import { fmtBlock } from '../../engine/world.ts';
import { useT } from '../I18n.tsx';
import { Inspector, type Selection } from '../Inspector.tsx';

const WEATHER_KEY = { clear: 'weather.clear', rain: 'weather.rain', thunder: 'weather.thunder' } as const;
const DIFF_KEY = { peaceful: 'diff.peaceful', easy: 'diff.easy', normal: 'diff.normal', hard: 'diff.hard' } as const;

const fmtPos = (p: number[]) => p.map((n) => +n.toFixed(2)).join(', ');

interface Props {
  sim: Simulation;
  sel: Selection;
  setSel: (s: Selection) => void;
}

export function WorldPane({ sim, sel, setSel }: Props) {
  const t = useT();
  return (
    <div className="pane">
      <h3>{t('world.title')}</h3>
      <div className="worldstatus">
        {t('world.status', {
          clock: clockText(daytime(sim.world)),
          tick: daytime(sim.world),
          day: dayNumber(sim.world),
          weather: t(WEATHER_KEY[sim.world.weather]),
          difficulty: t(DIFF_KEY[sim.world.difficulty]),
          spawn: sim.world.spawn ? t('world.spawn', { pos: sim.world.spawn.join(', ') }) : '',
        })}
      </div>
      <div className="scroll">
        <table>
          <thead><tr><th>{t('world.entity')}</th><th>{t('world.position')}</th><th>{t('world.rot')}</th><th>{t('world.tags')}</th></tr></thead>
          <tbody>
            {sim.world.entities.map((e) => (
              <tr key={e.id} className={sel?.kind === 'entity' && sel.id === e.id ? 'selrow' : ''} onClick={() => setSel({ kind: 'entity', id: e.id })}>
                <td>{e.handle && <b>{e.handle} </b>}{e.name ? <>"{e.name}" </> : null}<span className="muted">{e.type.replace('minecraft:', '')}</span></td>
                <td>{fmtPos(e.pos)}{e.dim !== 'overworld' && <span className="muted"> {e.dim}</span>}</td>
                <td>{fmtPos(e.rot)}</td>
                <td>{[...e.tags].map((tag) => <span className="tag" key={tag}>{tag}</span>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table>
          <thead><tr><th>{t('world.position')}</th><th>{t('world.type')}</th></tr></thead>
          <tbody>
            {[...sim.world.dimensions].flatMap(([dm, d]) => [...d.blocks].map(([cell, v]) => [dm === 'overworld' ? cell : `${dm}|${cell}`, v] as const)).map(([k, v]) => (
              <tr key={k} className={sel?.kind === 'block' && sel.key === k ? 'selrow' : ''} onClick={() => setSel({ kind: 'block', key: k })}>
                <td className="nowrap">{k.split('|').reverse().join(' ').split(',').join(', ')}</td>
                <td title={v.cb?.command ? `/${v.cb.command}` : undefined}>
                  {fmtBlock(v).replace('minecraft:', '')}
                  {v.cb && v.cb.command && <span className="muted"> : /{v.cb.command.length > 30 ? `${v.cb.command.slice(0, 30)}…` : v.cb.command}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <table>
          <thead><tr><th>{t('world.objective')}</th><th>{t('world.holder')}</th><th>{t('world.score')}</th></tr></thead>
          <tbody>
            {[...sim.world.scores].flatMap(([obj, m]) =>
              m.size === 0
                ? [<tr key={obj}><td>{obj}</td><td className="muted">-</td><td /></tr>]
                : [...m].map(([h, v]) => <tr key={`${obj}/${h}`}><td>{obj}</td><td>{holderName(sim.world, h)}</td><td>{v}</td></tr>),
            )}
          </tbody>
        </table>
        <h3>{t('world.inspector')}</h3>
        <div style={{ padding: 8 }}><Inspector sim={sim} sel={sel} /></div>
      </div>
    </div>
  );
}
