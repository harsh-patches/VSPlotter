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

When adding user-facing features, update `README.md` with documentation (commands, settings, keyboard shortcuts, etc.). For dashboards, also update [`docs/html-dashboards.md`](docs/html-dashboards.md).

### Commit messages

Use **short imperative subjects** that describe the change precisely, and **vary the leading verb** so history is scannable. Do not default every commit to "Enhance …" (or similar filler). Pick a verb that matches the work: *add*, *fix*, *refactor*, *remove*, *tighten*, *wire*, *restore*, *document*, *test*, *rename*, *extract*, *guard*, *defer*, *bump*, etc. Subjects should read like a changelog line for that commit alone.

### Versioning

Always record what changed in `CHANGELOG.md`. **Bump the extension version only when `CHANGELOG.md` had no local edits before you document this work** (nothing unstaged or staged for that file—check `git status`). That keeps one semver bump per release batch instead of inflating the version on every small follow-up.

1. **`CHANGELOG.md` already modified** in the working directory or staging area: **merge** your new bullets into the **existing top** `## [version]` section (same heading as the in-progress release). Do **not** add a second heading for the same version, and **do not** bump `package.json` / `package-lock.json`.

2. **`CHANGELOG.md` was clean** (no unstaged or staged changes to it before your edits): add a new `## [x.y.z]` section (semver bump from the current `package.json` as appropriate), list the changes there, and bump **`package.json`** and **`package-lock.json`** in **both** places (root and `packages[""]`).

3. Never leave duplicate `## [x.y.z]` blocks for one version; consolidate under a single heading.

### Project structure

- `src/extension.ts` — extension entry point
- `src/vsplotter.ts` — core library (CSV parsing, plot/grid data models, tree view providers)
- `src/dashboard.ts` — dashboard model / validation
- `src/test/` — Mocha test suites
- `media/` — webview HTML, CSS, bundled JS libraries (uPlot, AG Grid)
- `media/data/` — shipped sample CSVs, auto-plot JSON, and dashboard samples (`dashboards/runs/`, `dashboards/split/`, HTML/JS templates)
- `docs/html-dashboards.md` — dashboards authoring guide
- `out/` — compiled JS output (git-ignored)
