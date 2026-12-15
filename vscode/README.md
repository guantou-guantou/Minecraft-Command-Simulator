# MC Command Simulator for VS Code

Language support for `.mcsim` scripts of MC Command Simulator.

- Projects use the nearest `mcsim.json` for diagnostics, Go to Definition and test execution. Open a test file to discover its tests. Run and Debug still operate on individual scripts.
- Syntax highlighting
- Diagnostics: the same checks as the simulator's editor and `mcsim check`
- Completion, hover and signature help for commands and declarations
- Format document (wraps long `/execute` commands with backslashes)
- Run: `Run Script` (play button in the editor title, `Cmd/Ctrl+Alt+R`) runs the chains and writes the log to the *MC Command Simulator Log* output, every line as `file:line` (a link); `Run Command on This Line or Selection` runs just that command. Settings: `mcsim.run.ticks`, `mcsim.run.clearLog`, `mcsim.run.showState`.
- Tests: the `test name:` blocks show up in the Testing view and can be run

The language service reuses the simulator's own parser and checks (`src/language`, `src/engine`), so it never disagrees with the app.

## Develop

```
cd vscode
npm ci --ignore-scripts
npm run build      # bundles dist/extension.cjs and dist/server.cjs
npm run smoke      # starts the server and the debug adapter over stdio and checks the protocol answers
npm run test:integration   # starts a real VS Code with only this extension and runs test/*.test.ts inside it (VSCODE_EXECUTABLE picks the VS Code to use)
npm run package    # builds mcsim-vscode-<version>.vsix
```

Press F5 in VS Code with the `vscode` folder open to start an Extension Development Host.
