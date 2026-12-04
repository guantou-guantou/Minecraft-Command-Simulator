import * as vscode from 'vscode';

/** A small runner: the extension host loads one file, so there is no test framework, just named async functions. */
const tests: { name: string; fn: () => Promise<void> }[] = [];
export const test = (name: string, fn: () => Promise<void>) => void tests.push({ name, fn });

export async function runAll(): Promise<void> {
  const failed: string[] = [];
  for (const t of tests) {
    const start = Date.now();
    try {
      await t.fn();
      console.log(`  ok   ${t.name} (${Date.now() - start} ms)`);
    } catch (e) {
      failed.push(t.name);
      console.log(`  FAIL ${t.name}: ${e instanceof Error ? e.stack ?? e.message : e}`);
    }
  }
  console.log(`${tests.length - failed.length}/${tests.length} integration tests passed`);
  if (failed.length) throw new Error(`${failed.length} failed: ${failed.join('; ')}`);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, probe: () => T | undefined | false | Promise<T | undefined | false>, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

export const workspaceUri = (name: string) => vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, name);

export async function open(name: string): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument(workspaceUri(name));
  return vscode.window.showTextDocument(doc);
}

export const api = async () => {
  const ext = vscode.extensions.getExtension('mc-command-sim.mcsim-vscode')!;
  return (ext.isActive ? ext.exports : await ext.activate()) as import('../src/extension.ts').McsimApi;
};
