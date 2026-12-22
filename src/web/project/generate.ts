import { emptyResult, generateProject, type BuildProgress, type BuildResult, type Generated } from '../../project/generate.ts';
import { configOf, resolveProject } from '../../project/project.ts';
import { bdxFile } from '../bdx.ts';
import { sha256 } from './sha256.ts';

export interface BuildInput {
  raw: string;
  /** Every script of the project as stored. */
  files: Map<string, string>;
  expected: { raw: string; files: Record<string, string> };
}

export type BuildMessage = { progress: Pick<BuildProgress, 'phase' | 'detail'> } | { result: BuildResult; made?: Generated };

/** The computing half of a build; it runs in a worker, which has no access to the folder. */
export function generate({ raw, files, expected }: BuildInput, post: (m: BuildMessage) => void): void {
  const result = emptyResult();
  let made: Generated | undefined;
  try {
    const config = configOf(raw);
    const project = resolveProject(config, (name) => {
      const text = files.get(name);
      if (text === undefined) throw Error('File missing or outside project');
      return text;
    });
    made = generateProject({ raw, config, project }, expected, { hash: sha256, bdx: bdxFile }, result, (phase, detail = '') => post({ progress: { phase, detail } }));
  } catch (e) {
    result.problems.push({ file: 'mcsim.json', line: 0, message: (e as Error).message });
  }
  post({ result, made });
}
