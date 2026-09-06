# VSPlotter CLI

Lightweight **Node.js** command-line tool that reuses the extension’s TypeScript plot, grid, and dashboard pipelines to write **offline HTML folders** (and run headless dashboard checks).

> Requires **Node.js 18+**. Does **not** require VS Code to run. Does **not** ship platform-specific binaries in v1 — you run `node out/cli.js` or the `vsplotter` bin after compile/install.

## Install / run

### From a clone (development)

```bash
npm install
npm run compile
node out/cli.js --help

# expose `vsplotter` on PATH (works from any cwd — root is the linked package)
npm link
vsplotter --help
vsplotter doctor
```

### From the VS Code / Cursor extension

After installing the Marketplace/VSIX build, the same CLI lives next to the extension as `out/cli.js`. Discovery finds the newest `rafaelarvelo.vsplotter-*` folder under common extension directories (VS Code, Insiders, Cursor), so you usually do **not** need `--extension-root` when invoking that `out/cli.js`.

```bash
# typical user install locations (version folder varies)
node ~/.vscode/extensions/rafaelarvelo.vsplotter-*/out/cli.js doctor
node ~/.cursor/extensions/rafaelarvelo.vsplotter-*/out/cli.js doctor

# optional: put a stable wrapper on PATH
printf '%s\n' '#!/usr/bin/env bash' \
  'exec node "$(ls -d "$HOME"/.vscode/extensions/rafaelarvelo.vsplotter-* 2>/dev/null | sort -V | tail -1)/out/cli.js" "$@"' \
  > ~/bin/vsplotter && chmod +x ~/bin/vsplotter
```

### Root discovery order

The CLI resolves its install root (directory with `media/chart.html` + `package.json`) in this order:

1. `--extension-root <dir>`
2. `VSPLOTTER_ROOT` or `VSPLOTTER_EXTENSION_ROOT`
3. Package root of this CLI binary (`out/cli.js` → install root) — covers `npm link`, a local clone, and the VSIX layout
4. Walk upward from cwd for a `vsplotter` package or `node_modules/vsplotter`
5. Newest matching install under VS Code / Cursor extension folders

```bash
export VSPLOTTER_ROOT=/path/to/vsplotter   # optional override
vsplotter doctor                           # print what was resolved
```

### From npm / `npx` (same package)

The Marketplace extension and the CLI share one npm package (`vsplotter`). After a registry publish:

```bash
# one-off (no global install)
npx vsplotter doctor
npx vsplotter --help
npx vsplotter plot path/to/file.csv --x Time --y Temp --out out/plot

# global
npm install -g vsplotter
vsplotter doctor
vsplotter list templates
```

`hyparquet` is an **optionalDependency** (built-in Parquet). If the optional install is skipped, the rest of the CLI still works; restore Parquet with `npm install hyparquet` (or `npm install -g hyparquet` alongside a global CLI).

For a local dry-run before publish: `npm run compile && npm pack`, then `npm install -g ./vsplotter-*.tgz`.

## What it generates

| Command | Output |
|---|---|
| `plot` | Folder with `index.html` + uPlot assets + prebuilt `PlotInfo` (from `createPlotInfo` / `createOverlayPlotInfo`) |
| `grid` | Folder with `index.html` + AG Grid assets + prebuilt grid payload |
| `dash` | Folder with `index.html` + dashboard runtime + embedded CSV tables |
| `plot` / `grid` / `dash --pdf` | Same emit, then Print → PDF via system Chrome/Chromium/Edge |
| `dash --check` | Exit code + PASS/WARN/FAIL for `when` / `timing` / `limits` / `expr` gates (HTML `<vsp-check>` **and** JSON `check` widgets; no browser required) |
| `list` | Discover dashboards, format converters, and HTML templates |
| `doctor` | Diagnose install root, Node, Chrome (PDF), catalogs, and formats |

Open `index.html` in a browser (`file://` or any static file server). CLI **plots** hide IDE-only toolbar actions (Settings / Refresh / Live); **Copy** and **Save as PNG** use browser APIs, and **Copy data (CSV)** / **Save data as CSV** download `${basename}-export.csv` the same way. CLI **dashboards** hide the IDE toolbar. CLI **grids** support in-browser Plot with enum/string axis labels (same path as `plot-standalone` — may open a popup window) and the same CSV copy/download as the IDE grid (filter + sort + displayed columns).

## Commands

### `vsplotter plot`

```bash
vsplotter plot <file> [file...] --x <col> --y <col> [col...] [--out dir] [--title text] [--settings plot.json] [--max-points n] [--pdf file.pdf]
```

- One file → single plot via `createPlotInfo`
- Two or more files → overlay via `createOverlayPlotInfo`
- `--settings` accepts saved plot JSON (`x`, `y`, `opts`, `subplots`, …) — same shape as Saved Plot Settings
- `--max-points <n>` caps embedded points per series (minmax envelope by default; `0` = all). Default is `vsplotter.plot.maxRenderPoints` (100,000) — see [Large inputs](#large-inputs)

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

# Chart decorations (limits / σ bands / reflines / annotations)
vsplotter plot media/data/sampledata.csv --settings examples/cli/plot-decor.json --out out/decor-plot
```

### `vsplotter grid`

```bash
vsplotter grid <file> [--out dir] [--settings grid.json] [--title text] [--max-rows n] [--pdf file.pdf]
```

- `--max-rows <n>` caps an **inlined** preview (`0` = all). Without the flag, large
  CSV uses chunked sidecars; JSON still refuses above `maxClientSideRows` — see [Large inputs](#large-inputs)

Examples:

```bash
vsplotter grid media/data/sampledata.csv --out out/sample-grid
vsplotter grid media/data/dashboards/runs/run_001.csv --settings examples/cli/grid-settings.json --out out/run-grid

# Large CSV: chunked sidecars (serve the folder over HTTP)
vsplotter grid /data/telemetry-300mb.csv --out out/telemetry-grid
# Or embed a preview in one HTML file
vsplotter grid /data/telemetry-300mb.csv --max-rows 500000 --out out/telemetry-grid-preview
```

### `vsplotter dash`

```bash
vsplotter dash <template-id|path.html|path.json|name> \
  [--settings catalog.json] [--name Name] [--out dir] [--files csv...] \
  [--pdf file.pdf] [--pdf-theme light|dark] [--pdf-mode live|static] \
  [--pdf-landscape] [--pdf-paper-width in] [--pdf-paper-height in] [--pdf-margin in] \
  [--max-rows n] [--max-points n] \
  [--copy-source] [--check] [--allow-warn] [--strict] [--json]
```

`--max-rows` / `--max-points` override `vsplotter.dashboard.maxTableRows` (100,000)
and `vsplotter.dashboard.maxPlotPoints` (50,000) for this emit; `0` means unlimited.
When `--max-rows` is **unset**, CSV grid widgets at or above
`vsplotter.largeFiles.lazyGridThresholdMb` (`0` = always) emit `dash-chunks/<id>/`
and the offline page `fetch`es them — serve the folder over HTTP (`file://` fetch
is blocked). Passing `--max-rows N` keeps the truncated table embed and skips
sidecars.

**What `<ref>` can be**

| Ref | Meaning |
|---|---|
| Template **id** | Bundled `media/data/dashboards/templates/<id>.html` (e.g. `gate-card`), or a sample shell next to the catalog (e.g. `runs-include-shell`) |
| `path.html` | Any HTML dashboard with an embedded manifest. `<vsp-include src="…">` / `dashboard="Name">` resolve against peer `__dashboards__` catalogs (bundled example or `--settings`) |
| `path.json` | A `__dashboards__` catalog, bare name→def map, or **single** dashboard object (file stem becomes the name). Multi-entry catalogs need `--name` |
| Dashboard **name** | Looked up in `--settings`, else `.vscode/vsplotter.json`, `vsplotter.json`, or the **bundled** example catalog shipped with the install (`<extensionRoot>/media/data/dashboards/vsplotter.dashboards.example.json`). Relative `html` / include paths on a named def are **workspace-relative** (same as the IDE)—e.g. `"html": ".vscode/dashboards/finance-dashboard.html"` from `.vscode/vsplotter.json` |

**Checks & files**

- `--files` overrides `files` / `{{EXTENSION}}` / `match` resolution
- Without `--files`: uses `files` on the def, else scans cwd + extension `media/data` for paths matching `match` (CLI does not resolve `glob` — pass `--files` instead)
- `--check` evaluates gates with the same precedence as the IDE: **`when` > `timing` > `limits` > `expr`/`value`**
  - **limits** / **timing** / **when** use the shared evaluators in `dashboard.ts` (`evalLimitGate` / `evalTimingGate` / `evalWhenGate`)
  - **expr** runs in a Node sandbox mirroring the webview (`col`, `src()`, stats/detectors from `analysis.ts`, `params` defaults). HTML entities in `expr=` attributes are decoded
  - Parameterized limit bounds (`{{params.name}}`) resolve via `paramDefaults` + `interpolateParamsInLimit`
  - For **`sections` / `aggregate` / `both`**, the check set is evaluated **once per matched file**. Rows print as `label @ file`. The overall verdict is the worst result (FAIL > WARN > SKIP > PASS), matching the IDE. `per-file` and `composite` still use a single default file (or explicit `source`)
- Checks with no evaluable gate remain **SKIP**; use `--strict` to fail on SKIP
- With `--check` alone, HTML is not written (CI-friendly). Pass `--out` or `--pdf` with `--check` to emit as well
- Offline **emit** supports HTML templates and JSON widget dashboards; hook-only defs need the IDE

### `vsplotter list`

```bash
vsplotter list [dashboards|formats|templates|all] [--settings catalog.json] [--json]
```

- **dashboards** — names from `--settings`, `.vscode/vsplotter.json`, `vsplotter.json`, and the bundled example catalog
- **formats** — registered converters (builtin Parquet + workspace / `--formats` / `--settings`)
- **templates** — bundled HTML template ids from `media/data/dashboards/templates/index.json`, plus workspace `__templates__`
- Default kind is **`all`**. `--json` prints a machine-readable object

### `vsplotter doctor`

```bash
vsplotter doctor [--extension-root dir] [--json]
```

Prints install / environment diagnostics: Node version, resolved root (+ how it was found), package version, `out/cli.js`, Chrome/Chromium/Edge for `--pdf`, dashboard catalog candidates, and registered format handlers. Exit **0** when healthy, **1** when the root is missing or a required check fails. Use this first when the CLI cannot find `media/` from an arbitrary cwd.

**PDF export (`--pdf`)**

- `--pdf <file.pdf>` works on **`plot`**, **`grid`**, and **`dash`**: emits the offline HTML folder, serves it on localhost, and prints to PDF with a **system** Chrome / Chromium / Edge binary
- Requires a browser on the machine (or in the CI image). Override discovery with `VSPLOTTER_CHROME` or `CHROME_PATH` pointing at the executable. Discovery also checks PATH, common install locations, and a local Playwright Chromium cache when present
- Prefers **Chrome DevTools Protocol** print: waits for `window.__VSPLOTTER_PDF_READY__` (set after dashboard `renderComplete` / plot·grid paint), then `Page.printToPDF`. Falls back to `--print-to-pdf` + `--virtual-time-budget` when CDP is unavailable
- **Multi-page**: PDF capture expands `html` / `body` / `#dashboard-root` (`height: auto; overflow: visible`) so Chromium paginates the full dashboard document instead of clipping to the first scrollport. Tall widgets may split across pages; `.export-page` sections still force page breaks
- **Theme**: `--pdf-theme light` (default) forces white page/plot chrome and remaps white uPlot axis ink to dark for the disposable capture page; `--pdf-theme dark` forces dark chrome via always-on CSS + CDP background override (`print-color-adjust: exact`). Interactive HTML Ctrl+P still uses `media/dashboard-print.css` (dark plot tiles).
- **Mode** (dashboards): `--pdf-mode live` (default) hydrates uPlot/AG Grid then prints; `--pdf-mode static` flattens chart canvases to PNG images first (closer to IDE static export)
- **Page**: `--pdf-landscape`, `--pdf-paper-width` / `--pdf-paper-height` (inches, default letter 8.5×11), `--pdf-margin` (inches, default 0.4). Applied via CDP `Page.printToPDF`; the `--print-to-pdf` fallback injects matching `@page` CSS (best-effort — Chromium headless may still use letter sheet size)
- Check / widget **`source`** strings use the same resolver as the IDE (exact path → path suffix → basename → loose `endsWith` → stem suffix), so `--check` with `--files …/run_20260729_data_002.csv` binds `source: "data_002"` the same way the GUI does
- Dashboards use the **offline CLI dashboard HTML** (not the IDE interactive/static Export HTML)
- Headless Chrome is launched with `--no-sandbox` / `--disable-dev-shm-usage` so Print → PDF works in containers running as root
- For `dash`, implies emit even when combined with `--check` and no `--out` (default `out/<stem>-dash`)
- Offline table embed is columnar + single-copy (`payloads` / `aliases`); pass `--copy-source` if you also want raw CSVs under `out/data/`
- Combined `--check --pdf` / `--out` shares one `parseFile` cache; `--check` expands `<vsp-include>` packs so included JSON checks run

Examples:

```bash
# Offline dashboard from bundled Gate Card template
vsplotter dash gate-card --out out/gate-card

# Print → PDF (needs Chrome/Chromium/Edge)
vsplotter dash gate-card --pdf out/gate-card.pdf
vsplotter dash gate-card --pdf out/gate-card-dark.pdf --pdf-theme dark
vsplotter dash gate-card --pdf out/gate-static.pdf --pdf-mode static
vsplotter plot media/data/sampledata.csv --x X --y "Sin(x)" --pdf out/sample-plot.pdf
vsplotter grid media/data/sampledata.csv --pdf out/sample-grid.pdf
vsplotter dash gate-card --out out/gate-card --pdf out/gate-card.pdf --check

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

# JSON / __dashboards__ (same gates users author in .vscode/vsplotter.json)
vsplotter dash examples/cli/ci-gate-pass.json --check --json
vsplotter dash examples/cli/ci-gates.json --name "CI Gate FAIL" --check --json
vsplotter dash "CI Gate WARN" --settings examples/cli/ci-gates.json --check --allow-warn --json
vsplotter dash examples/cli/ci-gate-expr.json --check --json
vsplotter dash examples/cli/ci-gate-when.json --check --json

# Discover what the CLI can open (names are shell-quoted for copy-paste into `dash`)
vsplotter list dashboards
vsplotter list dashboards --json
vsplotter list formats
vsplotter list templates

# Named dashboard from the bundled example catalog + explicit CSV
vsplotter dash "Runs (per file)" \
  --settings media/data/dashboards/vsplotter.dashboards.example.json \
  --files media/data/dashboards/runs/run_001.csv \
  --check --json

# HTML shell with <vsp-include src=…> + dashboard="Runs (charts pack)"
# Peer catalog loads named JSON packs so includes work without opening via --name
vsplotter dash runs-include-shell \
  --files media/data/dashboards/runs/run_001.csv \
  --out out/cli-include-html-direct

# Minimal PASS / WARN / FAIL HTML templates (examples/cli) — good CI smoke:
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

## Format converters

The CLI uses the same conversion pipeline as the IDE (`ensureConvertedFile` → CSV/JSON → `parseFile`).

| Source | How it loads |
|---|---|
| **Built-in Parquet** | On by default when optional `hyparquet` is installed (`vsplotter.builtinFormats.parquet`); skipped cleanly if missing |
| **Workspace `__formats__`** | Auto from `--workspace` / cwd: `.vscode/vsplotter.json`, `vsplotter.json` |
| **`--formats file.json`** | Explicit `__formats__` (or bare handler map); repeatable |
| **`--settings file.json`** | Also harvests `__formats__` when present (same file as dashboards) |
| **`--config`** | `formatHandlers` / `builtinFormats.parquet` / `formats.deleteOutputAfterLoad` |
| **`--no-formats`** | Disables all converters (escape hatch) |

Outputs write under `${workspaceFolder}/.vsplotter/converted/` (override root with `--workspace`). Freshness sidecars persist in `.vsplotter/cli-sidecars.json`. Workspace converters are **auto-allowed** (no IDE consent modal). Handlers that require `params` need `--format-param key=value`.

```bash
# Built-in Parquet
vsplotter plot media/data/format-demo/run.parquet --x time --y temp pressure --out out/parquet-plot

# Custom JS converter from the format demo catalog
vsplotter plot media/data/format-demo/run.vspexample \
  --formats media/data/format-demo/vsplotter.formats.example.json \
  --x time --y temp --out out/vspex-plot
```

Full converter authoring: [`docs/custom-formats.md`](custom-formats.md).

## Architecture (reuse)

```
argv → out/cli.js
         → vscode stub (no extension host)
         → initCliFormats (host + syncFormatRegistry)
         → createPlotInfo / parseFile / dashboard.ts gates
         → copy media/* shells + embed JSON payload
         → out/<name>/index.html
```

| Keep | Avoid |
|---|---|
| TypeScript parsers and plot builders | Second CSV parser in Bash |
| `media/chart.html`, `grid.html`, `dashboard.js` | Forking uPlot option builders in the CLI |
| Thin `cli-webview-boot.js` / `cli-dashboard-provider.js` | `pack-dashboard.sh` (not used; killed in favor of this CLI) |

Dashboard offline **widget** plots use a **local browser provider** for RPC (`table` / `plot` / `grid`). Tables are embedded from Node `parseFile`. At emit time, plot/overlay responses are **prebuilt** with `createPlotInfo` / `createOverlayPlotInfo` (subplots, `subplotGroups`, datetime X, enums) and embedded as `__VSPLOTTER_CLI_PLOT_CACHE__`; the provider looks up that cache first. A simplified in-browser `buildPlot` remains only as a fallback for uncached widgets. CLI **grid → Plot** and true standalone grids **do** enumerate string columns (axis labels). For standalone single charts outside a dashboard, prefer `vsplotter plot`.

## Large inputs

Each command emits a self-contained folder, so the whole payload has to fit in a
single JavaScript string — and V8 caps strings at **~512 MB**
(`buffer.constants.MAX_STRING_LENGTH`) regardless of how much RAM the machine has.
Past that limit the emit fails with a message naming the file, the row count, and
the flag to use:

```
$ vsplotter grid /data/telemetry-300mb.csv --out out/g
Grid payload for telemetry-300mb.csv (4,966,842 rows) is too large to serialize:
it exceeds the 512 MB maximum length of a single JavaScript string.
Re-run with --max-rows <n> to cap the embedded rows. See docs/large-files.md.
```

Guidance by command:

| Command | Default | Knob | Notes |
|---|---|---|---|
| `grid` | CSV ≥ lazy threshold → chunked sidecars; else embed up to `maxClientSideRows` | `--max-rows <n>` | `--max-rows N` embeds a preview. JSON still refuses above `maxClientSideRows` unless `--max-rows` is set. Serve sidecar folders over HTTP so `fetch` works. |
| `plot` | `plot.maxRenderPoints` (100,000), minmax | `--max-points <n>` | `0` embeds every point. Only the X/Y columns are parsed. |
| `dash` | Tables/stats 100,000 rows / plots 50,000 points; CSV grids ≥ lazy threshold → `dash-chunks/` | `--max-rows`, `--max-points` | `--max-rows N` keeps truncated table/grid embeds (no sidecars). Plots use the full file then minmax. `--check` evaluates the full file. Serve sidecar folders over HTTP. |

IDE CSV grids above `vsplotter.largeFiles.lazyGridThresholdMb` use lazy
(infinite) loading instead of embedding — see [`docs/large-files.md`](large-files.md).

Emitted sidecar grids stay small (`index.html` + `grid-chunks/`). Older fully
inlined grids from a 150 MB CSV were ~400 MB HTML and took ~50 s to hydrate.

For the analysis behind these limits, measured numbers, and the design options for
removing them, see [`docs/large-files.md`](large-files.md).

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
- Large files: [`docs/large-files.md`](large-files.md) (limits, measurements, design options)
- Dashboard authoring: [`docs/html-dashboards.md`](html-dashboards.md)
- Custom formats: [`docs/custom-formats.md`](custom-formats.md)
- Extension README: [`README.md`](../README.md)
