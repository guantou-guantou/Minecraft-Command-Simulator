import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

/** Starts a real VS Code with only this extension, opens a copy of test/fixtures as the workspace and runs dist-test/index.cjs inside it. */
const root = fileURLToPath(new URL('..', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'mcsim-it-'));
const workspace = join(work, 'workspace');
cpSync(join(root, 'test', 'fixtures'), workspace, { recursive: true });

const mac = '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
const vscodeExecutablePath = process.env.VSCODE_EXECUTABLE ?? (process.platform === 'darwin' && existsSync(mac) ? mac : undefined);

// The shell of an agent may export this; with it VS Code would start as plain Node.
delete process.env.ELECTRON_RUN_AS_NODE;

try {
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, 'dist-test', 'index.cjs'),
    launchArgs: [workspace, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', `--user-data-dir=${join(work, 'user')}`, `--extensions-dir=${join(work, 'ext')}`],
  });
} catch (e) {
  console.error(`Integration tests failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
