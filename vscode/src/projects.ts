import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadProject } from '../../src/project/node.ts';
import { hasInclude } from '../../src/project/project.ts';
import { runTests } from '../../src/engine/testrun.ts';

export type Buffer = { uri: string; getText(): string };

export function openedProject(uri: string, text: string, buffers: Buffer[]) {
  if (!uri.startsWith('file:')) return;
  const file = fileURLToPath(uri);
  const overlay = new Map(buffers.filter((b) => b.uri.startsWith('file:')).map((b) => [fileURLToPath(b.uri), b.getText()]));
  overlay.set(file, text);
  let dir = path.dirname(file);
  while (dir !== path.dirname(dir) && !fs.existsSync(path.join(dir, 'mcsim.json'))) dir = path.dirname(dir);
  const configured = fs.existsSync(path.join(dir, 'mcsim.json'));
  if (!configured && !hasInclude(text)) return;
  const data = loadProject(configured ? dir : file, overlay);
  if (!data) return;
  const relative = path.relative(data.root, file).split(path.sep).join('/');
  if (!data.project.sources.has(relative)) return;
  const uriOf = (p: string) => pathToFileURL(path.resolve(data.root, p)).href;
  return { ...data, relative, uriOf };
}

export function projectTests(data: NonNullable<ReturnType<typeof openedProject>>, only?: string[]) {
  const { project, relative } = data;
  if (project.diagnostics.length) {
    const first = project.diagnostics[0];
    throw Error(project.label(first.line) + ' ' + first.message);
  }
  const names = project.program.tests.filter((t) => project.locate(t.line)?.file === relative && (!only || only.includes(t.name)));
  const physical = (line: number) => (project.locate(line)?.physical ?? 1) - 1;
  return runTests(project.program, undefined, new Set(names.map((t) => t.name))).map((r) => ({
    ...r, line: physical(r.line), failures: r.failures.map((f) => ({ ...f, line: physical(f.line) })),
  }));
}
