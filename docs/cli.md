# VSPlotter CLI

Lightweight **Node.js** command-line tool that reuses the extension’s TypeScript plot, grid, and dashboard pipelines to write **offline HTML folders** (and run headless dashboard checks).

> Requires **Node.js 18+**. Does **not** require VS Code to run. Does **not** ship platform-specific binaries in v1 — you run `node out/cli.js` or the `vsplotter` bin after compile/install.

## Install / run

From a clone of this repo:

```bash
npm install
npm run compile
node out/cli.js --help

# optional: expose the `vsplotter` command on your PATH while developing
npm link
vsplotter --help
```

After installing the published extension VSIX, the compiled CLI still lives next to the extension as `out/cli.js` (same package). Point `--extension-root` at the extension install directory if you are not running from the repo.

```bash
node /path/to/vsplotter/out/cli.js plot data.csv --x Time --y Temp --out out/p
```

## What it generates

| Command | Output |
|---|---|
| `plot` | Folder with `index.html` + uPlot assets + prebuilt `PlotInfo` (from `createPlotInfo` / `createOverlayPlotInfo`) |
| `grid` | Folder with `index.html` + AG Grid assets + prebuilt grid payload |
| `dash` | Folder with `index.html` + dashboard runtime + embedded CSV tables |
| `dash --check` | Exit code + PASS/WARN/FAIL for declarative `<vsp-check>` gates (no HTML required) |

Open `index.html` in a browser (`file://` or any static file server). CLI **plots** hide IDE-only toolbar actions (Settings / Refresh / Live); **Copy** and **Save as PNG** use browser APIs. CLI **dashboards** hide the IDE toolbar. CLI **grids** support in-browser Plot with enum/string axis labels (same path as `plot-standalone` — may open a popup window).

## Commands

### `vsplotter plot`

```bash
vsplotter plot <file> [file...] --x <col> --y <col> [col...] [--out dir] [--title text] [--settings plot.json]
```

- One file → single plot via `createPlotInfo`
- Two or more files → overlay via `createOverlayPlotInfo`
- `--settings` accepts saved plot JSON (`x`, `y`, `opts`, `subplots`, …) — same shape as Saved Plot Settings

Examples:

```bash
# Sample CSV
vsplotter plot media/data/sampledata.csv --x X --y "Sin(x)" "Cos(x)" --out out/sample-plot

# Finance datetime series
vsplotter plot media/data/finance/GOOG.csv --x Date --y Close --out out/goog

# Overlay two files
vsplotter plot media/data/overlay_align_dense.csv media/data/overlay_align_sparse.csv \
  --x x --y y --out out/overlay

# From settings JSON (see examples/cli/plot-settings.json)
vsplotter plot media/data/sampledata.csv --settings examples/cli/plot-settings.json --out out/from-settings
```

### `vsplotter grid`

```bash
vsplotter grid <file> [--out dir] [--settings grid.json] [--title text]
```

Examples:

```bash
vsplotter grid media/data/sampledata.csv --out out/sample-grid
vsplotter grid media/data/dashboards/runs/run_001.csv --settings examples/cli/grid-settings.json --out out/run-grid
```

### `vsplotter dash`

```bash
vsplotter dash <template-id|path.html> [--out dir] [--files csv...] [--check] [--allow-warn] [--strict] [--json]
```

- Template **id** resolves under `media/data/dashboards/templates/<id>.html` (e.g. `gate-card`)
- Or pass a path to any HTML dashboard with an embedded manifest
- `--files` overrides manifest `files` / `{{EXTENSION}}` samples
- `--check` evaluates declarative `<vsp-check>` **limits-*** and **timing-*** gates with the real TypeScript evaluators (`evalLimitGate` / `evalTimingGate`) and CSV parse from `parseFile`
- `expr` / `when` checks are **SKIP** in the CLI (browser sandbox); use `--strict` to fail on SKIP
- With `--check` alone, HTML is not written (CI-friendly). Pass `--out` with `--check` to do both

Examples:

```bash
# Offline dashboard from bundled Gate Card template
vsplotter dash gate-card --out out/gate-card

# Feature Showcase (composite gallery; intentional FAIL on tight Pressure gate)
vsplotter dash feature-showcase --out out/feature-showcase

# Split-run template with explicit CSVs
vsplotter dash split-run \
  --files media/data/dashboards/split/telemetry.csv media/data/dashboards/split/process.csv \
  --out out/split-run

# CI gate (Gate Card sample is intentionally FAIL on the tight Temp≤120 check)
vsplotter dash gate-card --check
echo $?   # 1

vsplotter dash gate-card --check --json
vsplotter dash gate-card --check --allow-warn   # still fails on FAIL; WARN alone would exit 0

# Minimal PASS / WARN / FAIL templates (examples/cli) — good CI smoke:
#   PASS           → exit 0
#   WARN           → exit 1  (default)
#   WARN+--allow-warn → exit 0
#   FAIL           → exit 1  (even with --allow-warn)
vsplotter dash examples/cli/ci-gate-pass.html --check --json; echo $?
vsplotter dash examples/cli/ci-gate-warn.html --check --json; echo $?
vsplotter dash examples/cli/ci-gate-warn.html --check --allow-warn --json; echo $?
vsplotter dash examples/cli/ci-gate-fail.html --check --json; echo $?
./examples/cli/dash-check.sh
```

## Configuration overrides

`--config overrides.json` supplies flat keys matching `vsplotter.*` settings (without the prefix), for example:

```json
{
  "enumerateStrings": true,
  "datetimeColumns.enabled": true,
  "seriesWidth": 2,
  "dashboard.maxPlotPoints": 50000
}
```

These feed the CLI `vscode` stub used by `UserSettings` inside `createPlotInfo` / grid builders.

## Architecture (reuse)

```
argv → out/cli.js
         → vscode stub (no extension host)
         → createPlotInfo / parseFile / dashboard.ts gates
         → copy media/* shells + embed JSON payload
         → out/<name>/index.html
```

| Keep | Avoid |
|---|---|
| TypeScript parsers and plot builders | Second CSV parser in Bash |
| `media/chart.html`, `grid.html`, `dashboard.js` | Forking uPlot option builders in the CLI |
| Thin `cli-webview-boot.js` / `cli-dashboard-provider.js` | `pack-dashboard.sh` (not used; killed in favor of this CLI) |

Dashboard offline **widget** plots use a **local browser provider** for RPC (`table` / `plot` / `grid`). Tables are embedded from Node `parseFile`. That local plot builder is still simpler than full `createPlotInfo` (datetime / computed columns are best-effort). CLI **grid → Plot** and true standalone grids **do** enumerate string columns (axis labels). For IDE-parity single charts, prefer `vsplotter plot`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success; or `--check` verdict PASS (or WARN with `--allow-warn`) |
| 1 | Runtime error, or `--check` verdict FAIL/WARN/SKIP (per flags) |
| 2 | Bad argv / unknown command |

## More examples

Shell scripts and sample JSON live under [`examples/cli/`](../examples/cli/).

## Related

- Plan notes: [`docs/cli-plan.md`](cli-plan.md) (direction / non-goals)
- Dashboard authoring: [`docs/html-dashboards.md`](html-dashboards.md)
- Extension README: [`README.md`](../README.md)
