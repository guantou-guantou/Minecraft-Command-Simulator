import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { buildProject } from './project/build.ts';
import { loadProject } from './project/node.ts';
import { hasInclude, type Project } from './project/project.ts';
import { parse } from './language/parser.ts';
import { diagnose, type FullDiagnostic } from './diagnose.ts';
import { formatEvent } from './eventlog.ts';
import { Simulation } from './engine/simulation.ts';
import { snapshot } from './engine/snapshot.ts';
import type { SimEvent } from './engine/types.ts';
import { exportAllCommands, exportAllManifest, exportCommands, exportFunctionFiles, exportManifest, functionWarning } from './export.ts';
import { runTests, type TestResult } from './engine/testrun.ts';

const USAGE = `mcsim: offline Minecraft Bedrock command simulator

Usage:
  mcsim build  <directory|mcsim.json> [--json]
  mcsim check  <file|-> [--json]
  mcsim run    <file|-> [chain...] [--chain name]... [--all] [--ticks N] [--command "/cmd"]... [--state] [--json]
  mcsim test   <file|-> [--only a,b] [--jobs N] [--json]
  mcsim export <file|-> [chain...] [--chain name]... [--format commands|manifest|functions] [--out dir]

  <file|-> can be a project directory (.), mcsim.json, a .mcsim file, or - to read the script from standard input.
  Exit codes: 0 everything fine, 1 diagnostics / command errors / failed tests, 2 usage or file errors.

Legacy form (still supported):
  node src/cli.ts <file.mcsim> [chain] [--ticks N] [--export commands|manifest] | --test [--only a,b]`;

const SUBCOMMANDS = new Set(['check', 'run', 'test', 'export']);

/** A worker thread started by `--jobs`: runs the given tests of a script and sends the results back. */
if (!isMainThread && workerData?.mcsimTests) {
  const job = workerData.mcsimTests as { program: ReturnType<typeof parse>; names: string[] };
  parentPort!.postMessage(runTests(job.program, undefined, new Set(job.names)));
  process.exit(0);
}

/** Runs the tests in `jobs` worker threads (every test has its own simulation, so they do not depend on each other); the results come back in script order. */
function runTestsParallel(program: ReturnType<typeof parse>, names: string[], jobs: number): Promise<TestResult[]> {
  const n = Math.min(jobs, names.length);
  const groups = Array.from({ length: n }, (_, i) => names.filter((_name, k) => k % n === i));
  return Promise.all(
    groups.map(
      (g) =>
        new Promise<TestResult[]>((resolve, reject) => {
          const w = new Worker(fileURLToPath(import.meta.url), { workerData: { mcsimTests: { program, names: g } } });
          w.once('message', resolve);
          w.once('error', reject);
          w.once('exit', (code) => code && reject(new Error(`test worker exited with code ${code}`)));
        }),
    ),
  ).then((all) => all.flat().sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name)));
}

function fail(message: string, code = 2): never {
  console.error(message);
  process.exit(code);
}

/** `parseArgs` that reports an unknown option or a missing value as a usage error (exit code 2) instead of a stack trace. */
function strictArgs<T extends ParseArgsConfig>(config: T): ReturnType<typeof parseArgs<T>> {
  try {
    return parseArgs(config);
  } catch (e) {
    return fail(`${(e as Error).message}\n\n${USAGE}`);
  }
}

function readSource(path: string | undefined): { text: string; label: string; project?: Project } {
  if (!path) fail(USAGE);
  try {
    const loaded = path === '-' ? undefined : loadProject(path);
    if (loaded) return { project: loaded.project, text: loaded.project.text, label: path };
    return path === '-' ? { text: readFileSync(0, 'utf8'), label: '<stdin>' } : { text: readFileSync(path, 'utf8'), label: path };
  } catch (e) {
    return fail(`Cannot read ${path}: ${(e as Error).message}`);
  }
}

const eventsOf = (events: SimEvent[]) => events.filter((e) => e.type === 'chat' && e.kind === 'error').length;

const printEvent = (e: SimEvent): void => console.log(formatEvent(e));

const printDiagnostics = (label: string, ds: FullDiagnostic[]) =>
  ds.forEach((d: FullDiagnostic & { file?: string }) => console.error(`${d.file ?? label}:${d.line}${d.column ? `:${d.column}` : ''}: ${d.message}`));

const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));

function subcommand(name: string, argv: string[]): never {
  const { values, positionals } = strictArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' }, ticks: { type: 'string' }, chain: { type: 'string', multiple: true }, all: { type: 'boolean' },
      command: { type: 'string', multiple: true }, state: { type: 'boolean' }, only: { type: 'string' }, format: { type: 'string' }, out: { type: 'string' }, jobs: { type: 'string' },
    },
  });
  const { text, label, project } = readSource(positionals[0]);
  const named = [...positionals.slice(1), ...(values.chain ?? [])];

  const program = project?.program ?? parse(text);
  if (label === '<stdin>' && hasInclude(text)) program.diagnostics.unshift({ line: 1, message: 'Save the script before using include' });
  const all = project ? project.diagnostics.map(({ source, message }) => ({
    file: source.file, line: source.physical, column: source.column, message, span: { from: source.from, to: source.to },
  })) : diagnose(text, program).all;
  const where = (line: number) => project?.label(line) ?? `line ${line}`;
  const located = <T extends { line: number }>(item: T) => {
    const src = project?.locate(item.line);
    return src ? { ...item, file: src.file, line: src.physical } : item;
  };
  if (name === 'check') {
    if (values.json) json({ ok: all.length === 0, diagnostics: all });
    else printDiagnostics(label, all);
    process.exit(all.length ? 1 : 0);
  }

  if (program.diagnostics.length || (project && all.length)) {
    if (values.json) json({ ok: false, diagnostics: all });
    else printDiagnostics(label, project ? all : program.diagnostics);
    process.exit(1);
  }
  const pick = (): typeof program.chains => {
    if (values.all) return program.chains;
    if (!named.length) return program.chains.slice(0, 1);
    return named.map((n) => program.chains.find((c) => c.name === n) ?? fail(`No such chain: ${n}`));
  };

  if (name === 'test') {
    const only = values.only ? new Set(values.only.split(',').map((n) => n.trim())) : undefined;
    const unknown = [...(only ?? [])].filter((n) => !program.tests.some((t) => t.name === n));
    if (unknown.length) fail(`No such test: ${unknown.join(', ')}`);
    const jobs = values.jobs === undefined ? 1 : Number(values.jobs);
    if (!Number.isInteger(jobs) || jobs < 1) fail('--jobs must be a whole number of at least 1');
    const names = program.tests.map((t) => t.name).filter((n) => !only || only.has(n));
    const report = (results: TestResult[]): never => {
      const failed = results.filter((r) => !r.passed).length;
      if (values.json) json({ ok: failed === 0, total: results.length, passed: results.length - failed, failed, tests: results.map((r) => ({ ...located(r), failures: r.failures.map(located) })) });
      else {
        for (const r of results) {
          console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.name} (${r.checks} checks)`);
          for (const f of r.failures) console.log(`  ${where(f.line)}: ${f.message}`);
        }
        console.log(results.length ? `${results.length - failed}/${results.length} tests passed` : 'no tests');
      }
      process.exit(failed ? 1 : 0);
    };
    if (jobs > 1 && names.length > 1) {
      runTestsParallel(program, names, jobs).then(report, (e: Error) => fail(`test worker failed: ${e.message}`));
      return undefined as never;
    }
    report(runTests(program, undefined, only));
  }

  if (name === 'export') {
    const format = values.format ?? 'commands';
    if (format !== 'commands' && format !== 'manifest' && format !== 'functions') fail('--format must be commands, manifest or functions');
    if (format === 'functions') {
      if (!values.out) fail('--format functions needs --out <directory>');
      const files = exportFunctionFiles(program);
      if (!files.length) fail('The script defines no functions');
      for (const f of files) {
        const target = path.join(values.out, ...f.path.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, f.content);
      }
      console.error(`wrote ${files.length} function file(s) to ${values.out}`);
      process.exit(0);
    }
    const chains = pick();
    if (!chains.length) fail('No such chain');
    const warn = functionWarning(program, chains.flatMap((c) => c.nodes.map((n) => n.command)));
    if (warn.defined.length) console.error(`warning: the script defines ${warn.defined.length} function(s) (${warn.defined.join(', ')}); the exported commands do not contain them. Export them with --format functions.`);
    process.stdout.write(format === 'commands' ? exportAllCommands(chains) : exportAllManifest(chains));
    process.exit(0);
  }

  const chains = pick();
  if (!chains.length && !values.command?.length) fail('No such chain');
  const ticks = values.ticks === undefined ? 0 : Number(values.ticks);
  if (!Number.isInteger(ticks) || ticks < 0) fail('--ticks must be a whole number of at least 0');
  const sim = new Simulation(program);
  if (values.ticks !== undefined) {
    for (const c of chains) sim.activate(c.name);
    sim.advance(ticks);
  } else for (const c of chains) sim.runChain(c.name);
  for (const c of values.command ?? []) sim.runCommand(c, null, [0, 0, 0]);
  const errors = eventsOf(sim.events);
  if (values.json) json({ ok: errors === 0, errors, ticks, diagnostics: all, events: sim.events.map((e) => 'line' in e ? located(e) : e), ...(values.state ? { world: snapshot(sim) } : {}) });
  else {
    sim.events.forEach(project ? (e) => console.log(formatEvent(e, where)) : printEvent);
    if (values.state) console.log(JSON.stringify(snapshot(sim), null, 2));
    if (errors) console.error(`${errors} command error(s)`);
  }
  process.exit(errors ? 1 : 0);
}

const [first, ...rest] = process.argv.slice(2);
if (first === '--help' || first === '-h' || first === 'help') {
  console.log(USAGE);
  process.exit(0);
}
if (first === 'build') {
  const { values, positionals } = strictArgs({ args: rest, allowPositionals:true, options:{json:{type:'boolean'}} });
  if (positionals.length !== 1) fail(USAGE);
  const result = buildProject(positionals[0]);
  if (values.json) json(result);
  else {
    for (const p of result.problems) console.error(`${p.file}:${p.line}: ${p.message}`);
    for (const w of result.warnings) console.error('warning: ' + w);
    const r = result.receipt;
    if (r) console.log(`${result.outDir} · ${Object.keys(r.files).length} files · ${r.chains} chains · ${r.blocks} command blocks · ${result.tests.length} tests · ${result.ms} ms`);
    else console.error('Build failed. Previous outputs unchanged.');
    for (const {helper} of r?.scenes ?? []) {
      if (helper) console.log(`BDX · ${helper.entities} entities · ${helper.commandBlocks} extra command blocks · press the stone button at offset (${helper.button.join(', ')}) after import`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}
if (first && SUBCOMMANDS.has(first)) {
  subcommand(first, rest);
  await new Promise(() => {});
}

const { values, positionals } = strictArgs({
  allowPositionals: true,
  options: { ticks: { type: 'string' }, export: { type: 'string' }, test: { type: 'boolean' }, only: { type: 'string' } },
});
const [file, chainName] = positionals;
if (!file) {
  console.error(USAGE);
  process.exit(2);
}

const source = readSource(file);
const program = source.project?.program ?? parse(source.text);
const legacyLabel = (line: number) => source.project?.label(line) ?? `line ${line}`;
for (const d of program.diagnostics) console.error(`${legacyLabel(d.line)}: ${d.message}`);
if (program.diagnostics.length) process.exit(1);

if (values.test) {
  const only = values.only ? new Set(values.only.split(',').map((n) => n.trim())) : undefined;
  const unknown = [...(only ?? [])].filter((n) => !program.tests.some((t) => t.name === n));
  if (unknown.length) {
    console.error(`No such test: ${unknown.join(', ')}`);
    process.exit(2);
  }
  const results = runTests(program, undefined, only);
  for (const r of results) {
    console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.name} (${r.checks} checks)`);
    for (const f of r.failures) console.log(`  ${legacyLabel(f.line)}: ${f.message}`);
  }
  const failed = results.filter((r) => !r.passed).length;
  console.log(results.length ? `${results.length - failed}/${results.length} tests passed` : 'no tests');
  process.exit(failed ? 1 : 0);
}

const chain = program.chains.find((c) => c.name === (chainName ?? program.chains[0]?.name));
if (!chain) {
  console.error('No such chain');
  process.exit(1);
}

if (values.export) {
  if (values.export !== 'commands' && values.export !== 'manifest') {
    console.error('--export must be commands or manifest');
    process.exit(2);
  }
  process.stdout.write(values.export === 'commands' ? exportCommands(chain) : exportManifest(chain));
  process.exit(0);
}

const sim = new Simulation(program);
if (values.ticks) {
  if (!/^\d+$/.test(values.ticks)) fail('--ticks must be a whole number');
  sim.activate(chain.name);
  sim.advance(Number(values.ticks));
} else {
  sim.runChain(chain.name);
}
sim.events.forEach(source.project ? (e) => console.log(formatEvent(e, legacyLabel)) : printEvent);
const errors = eventsOf(sim.events);
if (errors) {
  console.error(`${errors} command error(s)`);
  process.exit(1);
}
