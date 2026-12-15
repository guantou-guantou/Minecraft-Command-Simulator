import { useEffect, useMemo, useRef, useState } from 'react';
import type { StructureTemplate } from '../../engine/structure.ts';
import { Simulation } from '../../engine/simulation.ts';
import type { Project } from '../../project/project.ts';
import { parse } from '../../language/parser.ts';
import type { PluginHost } from '../../plugins/host.ts';
import { loadTps, ticksDue } from '../tps.ts';

/** The parsed script, its live simulation and the play/pause loop of one document. */
export function useSimulation(text: string, host: PluginHost, active: boolean, project?: Project, unavailable = false) {
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [playing, setPlaying] = useState(false);
  const [tps, setTps] = useState(loadTps);
  const [rev, bump] = useState(0);
  const [logFrom, setLogFrom] = useState(0);
  const touched = useRef(false);
  const refresh = () => { touched.current = true; bump((n) => n + 1); };
  const single = useMemo(() => project ? undefined : parse(text), [project, text]);
  const program = project?.program ?? single!;
  const library = useRef(new Map<string, StructureTemplate>());
  const create = () => {
    const s = new Simulation(program, library.current);
    host.apply(s);
    return s;
  };
  const independent = useMemo(() => single && create(), [single, host]);
  // Keep the world and its original line map together across edits and tab changes.
  const [session, setSession] = useState<{ project: Project; sim: Simulation }>();
  const invalid = unavailable || !!project?.diagnostics.length;
  const updated = session?.project.version !== project?.version;
  const world = project && (!session || (!invalid && !touched.current && updated)
    ? { project, sim: create() } : session);
  if (world && world !== session) setSession(world);
  if (!project && session) setSession(undefined);
  const [debugging, setDebugging] = useState(false);
  const [pinned, pin] = useState<{sim: Simulation; version: string}>();
  const version = project?.version ?? text;
  const sim = pinned?.sim ?? world?.sim ?? independent!;
  const stale = pinned ? pinned.version !== version : !!world && touched.current && world.project.version !== project?.version;
  const blocked = stale || invalid || debugging;
  const checked = useMemo(() => program.chains.filter((c) => !unchecked.has(c.name)), [program, unchecked]);
  const runChecked = (f: (name: string) => void) => () => checked.forEach((c) => f(c.name));

  useEffect(() => {
    setPlaying(false);
    setLogFrom(0);
  }, [sim]);
  useEffect(() => { if (blocked) setPlaying(false); }, [blocked]);
  useEffect(() => {
    if (!playing || !active || blocked) return;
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
  }, [playing, active, sim, tps, blocked]);

  const act = (f: () => void) => () => {
    if (!blocked) { f(); refresh(); }
  };
  const restart = (run: boolean) => {
    if (invalid) return;
    setPlaying(false);
    setLogFrom(0);
    setDebugging(false);
    pin(undefined);
    const target = project ? create() : independent!;
    if (project) setSession({ project, sim: target });
    else target.reset();
    if (run) for (const c of checked) target.runChain(c.name);
    touched.current = run;
    bump((n) => n + 1);
  };
  const reset = () => restart(false);
  const startDebug = () => {
    const target = project ? create() : independent!;
    if (project) setSession({project,sim:target});
    else target.reset();
    setPlaying(false);
    setLogFrom(0);
    setDebugging(true);
    pin({sim: target, version});
    for (const c of checked) target.activate(c.name);
    refresh();
    return target;
  };
  const stopDebug = () => {
    setDebugging(false);
    if (!stale || project) pin(undefined);
    refresh();
  };
  const run = () => debugging ? undefined : stale ? restart(true) : act(runChecked((n) => sim.runChain(n)))();

  return { startDebug, stopDebug, debugging, run, blocked, invalid, stale, project, running: world?.project, unchecked, setUnchecked, playing, setPlaying, tps, setTps, rev, refresh, logFrom, setLogFrom, program, library, sim, checked, runChecked, act, reset };
}

export type SimState = ReturnType<typeof useSimulation>;
