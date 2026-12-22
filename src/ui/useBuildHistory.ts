import { useState } from 'react';
import type { BuildProgress, BuildResult } from '../project/build.ts';
import type { DesktopApi } from './desktop.ts';

export interface BuildRun {
  id: string;
  started: number;
  events: BuildProgress[];
  result?: BuildResult;
}

/** Keep only short-lived log snapshots, never copies of source text or binary files. */
export function useBuildHistory(api: DesktopApi) {
  const [runs, setRuns] = useState<BuildRun[]>([]);
  const [currentId, setCurrentId] = useState('');
  const head = runs[0]?.id === currentId ? runs[0] : undefined;
  const reset = () => setCurrentId('');
  const clear = () => { reset(); setRuns([]); };

  async function execute(root: string, expected: Parameters<DesktopApi['buildProject']>[1]) {
    const started = Date.now();
    const id = `${started}-${Math.random()}`; // randomUUID is missing on plain http pages
    setCurrentId(id);
    setRuns(prev => [{id, started, events: []}, ...prev.slice(0, 4)]);
    const update = (fn: (run: BuildRun) => BuildRun) =>
      setRuns(prev => prev.map(run => run.id === id ? fn(run) : run));
    const off = api.onBuildProgress(event => {
      if (event.id === id) update(run => ({...run, events: [...run.events, event.progress]}));
    });
    let result: BuildResult;
    try {
      result = await api.buildProject(root, expected, id);
    } catch (error) {
      result = {ok:false, outDir:'', ms:Date.now()-started, warnings:[], tests:[],
        problems:[{file:'', line:0, message:String(error)}]};
    } finally { off(); }
    update(run => ({...run, result}));
    return result;
  }

  return { runs, head, execute, reset, clear };
}
