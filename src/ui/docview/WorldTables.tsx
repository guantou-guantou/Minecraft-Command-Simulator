import { clockText, dayNumber, daytime } from '../../engine/clock.ts';
import type { Simulation } from '../../engine/simulation.ts';
import type { BlockData } from '../../engine/types.ts';
import { holderName } from '../../engine/scoreboard.ts';
import { fmtBlock } from '../../engine/world.ts';
import { useState } from 'react';
import { useT } from '../I18n.tsx';
import type { Selection } from '../Inspector.tsx';

const WEATHER_KEY = { clear: 'weather.clear', rain: 'weather.rain', thunder: 'weather.thunder' } as const;
const DIFF_KEY = { peaceful: 'diff.peaceful', easy: 'diff.easy', normal: 'diff.normal', hard: 'diff.hard' } as const;

const fmtPos = (p: number[]) => p.map((n) => +n.toFixed(2)).join(', ');

interface Props {
  sim: Simulation;
  sel: Selection;
  setSel: (s: Selection) => void;
}

export function WorldStatus({ sim }: { sim: Simulation }) {
  const t = useT();
  return (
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
  );
}

export function EntityTable({ sim, sel, setSel }: Props) {
  const t = useT();
  return (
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
  );
}

/** Rows of the block list shown at first, and added each time more are asked for. */
const BLOCK_ROWS = 500;

export function BlockTable({ sim, sel, setSel }: Props) {
  const t = useT();
  const [limit, setLimit] = useState(BLOCK_ROWS);
  const rows: [string, BlockData][] = [];
  let total = 0;
  for (const [dm, d] of sim.world.dimensions) {
    total += d.blocks.size;
    if (rows.length >= limit) continue;
    for (const [cell, v] of d.blocks) {
      if (rows.length >= limit) break;
      rows.push([dm === 'overworld' ? cell : `${dm}|${cell}`, v]);
    }
  }
  return (
    <>
    <table>
      <thead><tr><th>{t('world.position')}</th><th>{t('world.type')}</th></tr></thead>
      <tbody>
        {rows.map(([k, v]) => (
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
    {total > rows.length && (
      <div className="nxrow">
        <span className="muted">{t('world.blocksShown', { n: rows.length, total })}</span>
        <button onClick={() => setLimit(limit + BLOCK_ROWS)}>{t('world.blocksMore', { n: Math.min(BLOCK_ROWS, total - rows.length) })}</button>
      </div>
    )}
    </>
  );
}

export function ScoreTable({ sim }: { sim: Simulation }) {
  const t = useT();
  return (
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
  );
}
