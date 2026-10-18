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
| CLI help | `node out/cli.js --help` (after `compile`) |
| CLI smoke | `./examples/cli/plot-sample.sh`, `./examples/cli/dash-check.sh`, or `npm run test:cli` |

### Testing caveats

- Tests launch a real VS Code instance via `@vscode/test-electron`. On headless Linux you **must** use `xvfb-run -a` (a virtual framebuffer) to provide a display.
- The first test run downloads VS Code (~168 MB) into `.vscode-test/`; subsequent runs reuse it.
- DBus errors in test output (e.g. `Failed to connect to the bus`) are harmless noise from the headless environment and do not affect test results.
- The `pretest` script runs both `compile` and `lint` automatically before tests.
- Containers often give Electron only **64 MB of `/dev/shm`**. `.vscode-test.mjs` passes `--disable-dev-shm-usage` and points `--user-data-dir` at `/tmp/vsplotter-vscode-user-data` (Unix sockets on the workspace bind-mount can fail with `ENOTSUP`). If a run dies early with `No space left on device` in `font_data`, clear orphan Chromium shm holders (`gsettings` processes with deleted `/dev/shm/.org.chromium.*` fds) and retry.

### Visual regression handoff

After implementing a feature and running regression tests that produce PNG screenshots:

- Include clickable, workspace-relative links to every generated PNG in the final response.
- Identify the screenshots most relevant to the feature.
- Explicitly ask the user to review the linked screenshots and confirm the visual regression looks correct.
- Do not treat automated assertions as a substitute for the user's visual review.

### Documentation

When adding user-facing features, document commands, settings, and keyboard shortcuts in [`docs/usage.md`](docs/usage.md) (the root `README.md` is a short feature overview; add a line there only for a headline feature). For dashboards, update the hub [`docs/html-dashboards.md`](docs/html-dashboards.md) and the relevant chapter under `docs/dashboard-*.md` (see [`docs/README.md`](docs/README.md)). For custom formats, update [`docs/custom-formats.md`](docs/custom-formats.md).

### Commit messages

Use **short imperative subjects** that describe the change precisely, and **vary the leading verb** so history is scannable. Do not default every commit to "Enhance …" (or similar filler). Pick a verb that matches the work: *add*, *fix*, *refactor*, *remove*, *tighten*, *wire*, *restore*, *document*, *test*, *rename*, *extract*, *guard*, *defer*, *bump*, etc. Subjects should read like a changelog line for that commit alone.

### Versioning

Always record what changed in `CHANGELOG.md`. Before bumping the extension version, **check whether the current `package.json` version has already been released** — do not assume a clean `CHANGELOG.md` means you should open a new semver section.

**Release check (required before any bump):**

```bash
git tag -l 'v*' --sort=-v:refname | head -20
# also compare to package.json version, e.g. 1.10.0 → look for v1.10.0
```

1. **Current `package.json` version is not tagged yet** (e.g. `1.10.0` in package.json but no `v1.10.0` tag): treat that version as the **in-progress release**. **Merge** new bullets into the existing top `## [that-version]` section. **Do not** bump `package.json` / `package-lock.json`, and **do not** add a newer `## [x.y.z]` heading.

2. **`CHANGELOG.md` already modified** in the working directory or staging area (even if a tag exists for an older release): **merge** into the **existing top** `## [version]` section. Do **not** add a second heading for the same version, and **do not** bump version files.

3. **Only when both are true** — (a) `CHANGELOG.md` was clean before your edits, **and** (b) the current `package.json` version **already has** a matching git tag (`vX.Y.Z`) — add a new `## [x.y.z]` section (semver bump), list the changes there, and bump **`package.json`** and **`package-lock.json`** in **both** places (root and `packages[""]`).

4. Never leave duplicate `## [x.y.z]` blocks for one version; consolidate under a single heading.

### Release preparation

See [`docs/releasing.md`](docs/releasing.md) for the agent preparation checklist and the human publication checklist. Agents may prepare and verify a release; they must not tag, push, publish, or create an external release unless a human explicitly requests it.

### Project structure

- `src/extension.ts` — extension entry point
- `src/vsplotter.ts` — core library (CSV parsing, plot/grid data models, tree view providers)
- `src/dashboard.ts` — dashboard model / validation
- `src/cli.ts` / `src/cli/` — Node CLI (`vsplotter` bin → `out/cli.js`); vscode stub + plot/grid/dash emitters
- `src/test/` — Mocha test suites
- `media/` — webview HTML, CSS, bundled JS libraries (uPlot, AG Grid); `cli-webview-boot.js` / `cli-dashboard-provider.js` for offline CLI HTML
- `media/data/` — shipped sample CSVs, auto-plot JSON, and dashboard samples (`dashboards/runs/`, `dashboards/split/`, HTML/JS templates)
- `examples/cli/` — CLI shell scripts and sample JSON
- `docs/` — documentation index ([`README.md`](docs/README.md)); [`cli.md`](docs/cli.md); dashboard hub + chapters; custom formats; releasing
- `out/` — compiled JS output (git-ignored)

### CLI notes

- Install the vscode stub **before** importing `vsplotter.ts` (see `src/cli.ts` dynamic imports).
- Do **not** add Bash `pack-dashboard.sh`; offline dashboards are emitted by `vsplotter dash`.
- Dashboard.js keeps a thin `hostPost` / `__vsplotterDashProvider` seam for CLI; IDE path unchanged when the provider is unset.
- User guide: [`docs/cli.md`](docs/cli.md).
