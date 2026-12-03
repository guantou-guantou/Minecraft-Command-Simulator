# MC Command Simulator for VS Code

Language support for `.mcsim` scripts of MC Command Simulator.

- Syntax highlighting
- Diagnostics: the same checks as the simulator's editor and `mcsim check`
- Completion, hover and signature help for commands and declarations
- Format document (wraps long `/execute` commands with backslashes)
- Tests: the `test name:` blocks show up in the Testing view and can be run

The language service reuses the simulator's own parser and checks (`src/language`, `src/engine`), so it never disagrees with the app.

## Develop

```
cd vscode
npm ci --ignore-scripts
npm run build      # bundles dist/extension.cjs and dist/server.cjs
npm run smoke      # starts the server over stdio and checks the protocol answers
npm run package    # builds mcsim-vscode-<version>.vsix
```

Press F5 in VS Code with the `vscode` folder open to start an Extension Development Host.
