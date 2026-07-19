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
| Pack standalone dashboard | `./scripts/pack-dashboard.sh <template-id\|path.html> [--out dir] [--check] [--allow-warn]` (Bash; ships in the VSIX) |

### Testing caveats

- Tests launch a real VS Code instance via `@vscode/test-electron`. On headless Linux you **must** use `xvfb-run -a` (a virtual framebuffer) to provide a display.
- The first test run downloads VS Code (~168 MB) into `.vscode-test/`; subsequent runs reuse it.
- DBus errors in test output (e.g. `Failed to connect to the bus`) are harmless noise from the headless environment and do not affect test results.
- The `pretest` script runs both `compile` and `lint` automatically before tests.

### Visual regression handoff

After implementing a feature and running regression tests that produce PNG screenshots:

- Include clickable, workspace-relative links to every generated PNG in the final response.
- Identify the screenshots most relevant to the feature.
- Explicitly ask the user to review the linked screenshots and confirm the visual regression looks correct.
- Do not treat automated assertions as a substitute for the user's visual review.

### Documentation

When adding user-facing features, update `README.md` with documentation (commands, settings, keyboard shortcuts, etc.). For dashboards, update the hub [`docs/html-dashboards.md`](docs/html-dashboards.md) and the relevant chapter under `docs/dashboard-*.md` (see [`docs/README.md`](docs/README.md)). For custom formats, update [`docs/custom-formats.md`](docs/custom-formats.md).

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
- `src/test/` — Mocha test suites
- `media/` — webview HTML, CSS, bundled JS libraries (uPlot, AG Grid)
- `media/data/` — shipped sample CSVs, auto-plot JSON, and dashboard samples (`dashboards/runs/`, `dashboards/split/`, HTML/JS templates)
- `media/dashboard-standalone.html` / `dashboard-standalone.js` / `dashboard-data-local.js` — browser-only dashboard entry (see below)
- `scripts/pack-dashboard.sh` — Bash packer (cp/sed/awk; no Node); writes an offline `index.html` folder; included in the VSIX
- `docs/` — documentation index ([`README.md`](docs/README.md)); dashboard hub + chapters; custom formats; releasing
- `out/` — compiled JS output (git-ignored)

### Dashboard standalone — reuse vs duplication

HTML dashboards have two runtimes that must stay behavior-compatible for `<vsp-*>` templates:

| Path | Entry | Data |
|---|---|---|
| **IDE** | `media/dashboard.html` + `media/dashboard.js` | Extension host RPC (`dashRequest` → `table` / `plot` / `grid` / `overlayPlot`) |
| **Standalone** | `media/dashboard-standalone.html` + `dashboard-standalone.js` | `window.__vsplotterDashProvider` from `dashboard-data-local.js` (FileReader or packer-embedded tables) |

**Reused (do not fork):**

- `media/dashboard.js` hydrate / render / params / checks / plots / grids (shared; IDE vs standalone differs only via provider + `hostPost`)
- `media/dashboard-analysis.js`, `media/plot-decor.js`, `media/export-uplot.js`, uPlot, AG Grid
- HTML template fragments under `media/data/dashboards/templates/` (same authoring for both paths)

**Intentionally local / duplicated (maintain with care):**

| Piece | Why it exists | When you change the IDE path… |
|---|---|---|
| `dashboard.js` provider seam (`__vsplotterDashProvider`, `hostPost`, guarded `acquireVsCodeApi`) | Minimal dual-mode without rewriting Live/Export/hooks | Keep the IDE `dashRequest` branch byte-stable; only extend the provider hook |
| `media/dashboard-data-local.js` | Browser stand-in for host `buildDashboardPlot` / `parseFile` / grid resolve | If RPC **result shapes** change (`table` / `plot` / `grid` / `overlayPlot`), update the local provider to match |
| CSV parse in `dashboard-data-local.js` **and** awk in `scripts/pack-dashboard.sh` | Packer is pure Bash (no Node) for VSIX / Git Bash CI | Keep column/row JSON shape aligned (`{ headers, rows }`); fix both if parse bugs appear |
| Simple plot builder in `dashboard-data-local.js` | Host uses full `createPlotInfo` (enums, datetime, computed cols, overlay interpolate) | New plot features used by HTML templates need a local counterpart or an explicit “IDE-only” docs note |
| `media/dashboard-standalone.html` chrome | File picker / drop zones; hides Open in Grid, Export, Live, Refresh | Don’t reintroduce IDE toolbar actions that call missing host commands |
| `scripts/pack-dashboard.sh` | Resolves template + CSVs from disk, embeds payload into `index.html` (Bash: cp/sed/awk) | Manifest fields (`files`, `source=`) and `{{EXTENSION}}` resolution must stay consistent with template docs; keep portable (Linux + Git Bash); do **not** add Node/Python |

**Maintenance rules for agents:**

1. Prefer extending **shared** `dashboard.js` hydrate behavior over copying widget logic into `dashboard-data-local.js`.
2. Never bolt standalone onto `media/plot-standalone.js` (separate product surface).
3. After changing host dashboard RPC payloads in `src/extension.ts`, update `dashboard-data-local.js` in the same change when standalone should keep parity.
4. Smoke-pack after template or packer changes: `./scripts/pack-dashboard.sh gate-card` and `./scripts/pack-dashboard.sh split-run` (auto-embeds CSVs from the manifest).
5. User docs: [`docs/html-dashboards.md`](docs/html-dashboards.md#standalone-no-vs-code).
