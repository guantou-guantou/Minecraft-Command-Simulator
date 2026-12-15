import { configOf, DEFAULT_TARGETS, type Config } from '../project/project.ts';

export function settingsOf(config: Config) {
  const b = config.build;
  return {
    name: config.name ?? '',
    tests: config.tests ?? [],
    entry: config.entry,
    outDir: b?.outDir ?? 'build',
    dimension: b?.dimension ?? 'overworld',
    targets: b?.targets ?? DEFAULT_TARGETS,
    entityCommands: b?.bdx?.entityCommands ?? true,
    selfDestruct: b?.bdx?.selfDestruct ?? true,
    requireTests: b?.requireTests ?? false,
  };
}

export type Settings = ReturnType<typeof settingsOf>;

// Patch only the controls we expose, preserving test lists, names and extension fields.
export function withSettings(config: Config, s: Settings): Config {
  const { name, tests, entry, entityCommands, selfDestruct, ...fields } = s;
  const build = { ...config.build, ...fields, bdx: { ...config.build?.bdx, entityCommands, selfDestruct } };
  const next = { ...config, entry, build };
  if (name || config.name !== undefined) next.name = name;
  if (tests.length || config.tests !== undefined) next.tests = tests;
  return next;
}

export function checkConfig(text: string, files: { name: string }[], zh: boolean) {
  try {
    const c = configOf(text);
    for (const file of [c.entry, ...(c.tests ?? [])]) {
      if (!files.some(f => f.name === file)) return (zh ? '找不到脚本 ' : 'Missing script ') + file;
    }
    if (c.tests?.includes(c.entry)) return zh ? '入口不能同时用作测试文件' : 'Entry is also a test file';
    const out = (c.build?.outDir ?? 'build').toLowerCase() + '/';
    const source = files.find(f => f.name.toLowerCase().startsWith(out));
    if (source) return (zh ? '输出目录含有脚本 ' : 'Output contains script ') + source.name;
    return '';
  } catch (e) {
    const message = (e as Error).message;
    if (zh && message === 'Invalid build.outDir') return '请填写项目内的相对目录，例如 build 或 dist/maps';
    if (zh && message === 'Invalid build.targets') return '请至少选择一种构建目标，且不要重复';
    return message;
  }
}
