import { useEffect, useMemo, useRef, useState } from 'react';
import type { StructureTemplate } from '../../engine/structure.ts';
import { Simulation } from '../../engine/simulation.ts';
import { parse } from '../../language/parser.ts';
import type { PluginHost } from '../../plugins/host.ts';
import { loadTps, ticksDue } from '../tps.ts';

/** The parsed script, its live simulation and the play/pause loop of one document. */
export function useSimulation(text: string, host: PluginHost, active: boolean) {
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [playing, setPlaying] = useState(false);
  const [tps, setTps] = useState(loadTps);
  const [rev, bump] = useState(0);
  const [logFrom, setLogFrom] = useState(0);
  const refresh = () => bump((n) => n + 1);
  const program = useMemo(() => parse(text), [text]);
  const library = useRef(new Map<string, StructureTemplate>());
  const sim = useMemo(() => {
    const s = new Simulation(program, library.current);
    host.apply(s);
    return s;
  }, [program, host]);
  const checked = useMemo(() => program.chains.filter((c) => !unchecked.has(c.name)), [program, unchecked]);
  const runChecked = (f: (name: string) => void) => () => checked.forEach((c) => f(c.name));

  useEffect(() => {
    setPlaying(false);
    setLogFrom(0);
  }, [sim]);
  useEffect(() => {
    if (!playing || !active) return;
    let last = performance.now();
    let carry = 0;
    const id = setInterval(() => {
      const now = performance.now();
      const due = ticksDue(carry, tps, now - last);
      last = now;
      carry = due.carry;
      if (due.ticks > 0) {
        sim.advance(due.ticks);
        refresh();
      }
    }, 25);
    return () => clearInterval(id);
  }, [playing, active, sim, tps]);

  const act = (f: () => void) => () => {
    f();
    refresh();
  };
  const reset = () => {
    setPlaying(false);
    setLogFrom(0);
    sim.reset();
  };

  return { unchecked, setUnchecked, playing, setPlaying, tps, setTps, rev, refresh, logFrom, setLogFrom, program, library, sim, checked, runChecked, act, reset };
}

export type SimState = ReturnType<typeof useSimulation>;
