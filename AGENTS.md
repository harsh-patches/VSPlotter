# AGENTS.md

## Cursor Cloud specific instructions

This is a VS Code extension (VSPlotter) — a single-package TypeScript project, not a web app or monorepo.

### Key commands

| Task | Command |
|---|---|
| Install deps | `npm install` |
| Build | `npm run compile` |
| Lint | `npm run lint` |
| Test | `xvfb-run -a npm run test` |
| Watch mode | `npm run watch` |

### Testing caveats

- Tests launch a real VS Code instance via `@vscode/test-electron`. On headless Linux you **must** use `xvfb-run -a` (a virtual framebuffer) to provide a display.
- The first test run downloads VS Code (~168 MB) into `.vscode-test/`; subsequent runs reuse it.
- DBus errors in test output (e.g. `Failed to connect to the bus`) are harmless noise from the headless environment and do not affect test results.
- The `pretest` script runs both `compile` and `lint` automatically before tests.

### Documentation

When adding user-facing features, update `README.md` with documentation (commands, settings, keyboard shortcuts, etc.).

### Versioning

When making changes, update **all three** of these in the same commit:
- `CHANGELOG.md` — add entry under a new version heading
- `package.json` — bump the `"version"` field
- `package-lock.json` — bump both `"version"` fields (root and `packages[""]`)

### Project structure

- `src/extension.ts` — extension entry point
- `src/vsplotter.ts` — core library (CSV parsing, plot/grid data models, tree view providers)
- `src/test/` — Mocha test suites
- `media/` — webview HTML, CSS, bundled JS libraries (uPlot, AG Grid)
- `out/` — compiled JS output (git-ignored)
