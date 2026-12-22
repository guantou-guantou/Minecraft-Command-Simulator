import { emptyResult, type BuildProgress, type BuildResult } from '../../project/generate.ts';
import type { Folder } from './folder.ts';
import { walk } from './folder.ts';
import type { BuildInput, BuildMessage } from './generate.ts';
import { publish, readText } from './ops.ts';
import { sha256 } from './sha256.ts';

/** Starts the computing half; `stop` ends it at once. */
export type Runner = (input: BuildInput, on: (m: BuildMessage) => void, fail: (e: Error) => void) => { stop(): void };

export interface BuildJob {
  result: Promise<BuildResult>;
  /** False once the outputs are being written: that is never interrupted. */
  cancel(): boolean;
}

/** A whole build: read the sources, compute in the worker, check that nothing changed meanwhile, write the outputs. */
export function startBuild(folder: Folder, expected: BuildInput['expected'], run: Runner, progress: (e: BuildProgress) => void): BuildJob {
  const start = Date.now();
  const ms = () => Date.now() - start;
  let state: 'computing' | 'publishing' | 'cancelled' = 'computing';
  let stop = () => {};
  const step = (phase: BuildProgress['phase'], detail: string) => { if (state !== 'cancelled') progress({ phase, detail, ms: ms() }); };

  const work = async (): Promise<BuildResult> => {
    step('load', 'mcsim.json');
    const raw = await readText(folder, 'mcsim.json');
    const names = (await walk(folder)).files.filter((n) => /\.mcsim$/i.test(n));
    const files = new Map(await Promise.all(names.map(async (n) => [n, await readText(folder, n)] as const)));
    if (state === 'cancelled') return { ...emptyResult(), cancelled: true };
    const { result, made } = await new Promise<Extract<BuildMessage, { result: BuildResult }>>((resolve, reject) => {
      const job = run({ raw, files, expected }, (m) => ('progress' in m ? step(m.progress.phase, m.progress.detail) : resolve(m)), reject);
      stop = () => { job.stop(); resolve({ result: { ...emptyResult(), cancelled: true } }); };
    });
    stop = () => {};
    if (!made) return result;
    try {
      step('verify', String(made.files.size));
      for (const [name, digest] of Object.entries(made.inputs)) {
        const now = await readText(folder, name);
        if (sha256(name === 'mcsim.json' ? now : now.replace(/^\uFEFF/, '')) !== digest) throw Error('构建期间源码发生变化 ' + name);
      }
      if ((state as string) === 'cancelled') return { ...result, cancelled: true };
      state = 'publishing';
      step('publish', result.outDir);
      result.receipt = await publish(folder, result.outDir, made.files, made.info);
      result.ok = true;
    } catch (e) {
      result.problems.push({ file: 'mcsim.json', line: 1, message: (e as Error).message });
    }
    return result;
  };
  return {
    result: work().catch((e: Error) => ({ ...emptyResult(), problems: [{ file: 'mcsim.json', line: 0, message: e.message }] })).then((r) => ({ ...r, ms: ms() })),
    cancel() {
      if (state !== 'computing') return false;
      state = 'cancelled';
      stop();
      return true;
    },
  };
}
