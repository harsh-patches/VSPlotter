# VSPlotter CLI

Lightweight **Node.js** command-line tool that reuses the extension’s TypeScript plot, grid, and dashboard pipelines to write **offline HTML folders** (and run headless dashboard checks).

> Requires **Node.js 18+**. Does **not** require VS Code to run. Does **not** ship platform-specific binaries in v1 — you run `node out/cli.js` or the `vsplotter` bin after compile/install.

**Commands:** [`plot`](#vsplotter-plot) · [`grid`](#vsplotter-grid) · [`serve`](#vsplotter-serve) · [`dash`](#vsplotter-dash) · [`list`](#vsplotter-list) · [`doctor`](#vsplotter-doctor) — also [Install & run](#install--run) · [What it generates](#what-it-generates) · [Config overrides](#configuration-overrides) · [Format converters](#format-converters) · [Large inputs](#large-inputs) · [Exit codes](#exit-codes).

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

### Without a system Node install

The CLI is plain Node (`out/cli.js`). If Node is not on `PATH`, VS Code or Cursor’s Electron binary can run that same file. `ELECTRON_RUN_AS_NODE=1` makes Electron behave as Node. This does **not** replace Node for `npm` / `npx`, and the bundled runtime must still be **Node 18+**:

```bash
ELECTRON_RUN_AS_NODE=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Electron" -p "process.version"
```

Point the binary at the extension’s `out/cli.js` (same locations as above):

```bash
# macOS — use the binary inside the app. A `code` shell wrapper may drop the env var.
ELECTRON_RUN_AS_NODE=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Electron" \
  ~/.vscode/extensions/rafaelarvelo.vsplotter-*/out/cli.js doctor

ELECTRON_RUN_AS_NODE=1 "/Applications/Cursor.app/Contents/MacOS/Cursor" \
  ~/.cursor/extensions/rafaelarvelo.vsplotter-*/out/cli.js doctor

# Linux — `code` / `cursor` on PATH is usually the Electron binary
ELECTRON_RUN_AS_NODE=1 code ~/.vscode/extensions/rafaelarvelo.vsplotter-*/out/cli.js doctor
ELECTRON_RUN_AS_NODE=1 cursor ~/.cursor/extensions/rafaelarvelo.vsplotter-*/out/cli.js doctor

# Windows (cmd)
set ELECTRON_RUN_AS_NODE=1
"%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe" %USERPROFILE%\.vscode\extensions\rafaelarvelo.vsplotter-*\out\cli.js doctor
```

Inside the extension, custom-format handlers with `"command": "node"` already fall back to that runtime when the extension host has no `node` on `PATH`. See [Custom formats](custom-formats.md).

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
| `serve` | Host an emitted folder over HTTP; sidecar grids can **Plot Selected** |
| `dash` | Folder with `index.html` + dashboard runtime + embedded CSV tables |
| `plot` / `grid` / `dash --pdf` | Same emit, then Print → PDF via system Chrome/Chromium/Edge |
| `dash --check` | Exit code + PASS/WARN/FAIL for `when` / `timing` / `limits` / `expr` gates (HTML `<vsp-check>` **and** JSON `check` / nested `gate` / `kpis` checks; no browser required). Page `verdict` and `rollup` cards do not change the exit code |
| `list` | Discover dashboards, format converters, and HTML templates |
| `doctor` | Diagnose install root, Node, Chrome (PDF), catalogs, and formats |

Open `index.html` in a browser (`file://` or any static file server). How the offline pages differ from the IDE:

- **Plots** — hide the IDE-only toolbar actions (Settings / Refresh / Live); on a narrow window the rest collapse to icons on one row.
  - **Copy** writes a PNG via the browser clipboard (needs a [secure context](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts) — `http://127.0.0.1` from `vsplotter serve` is reliable; some browsers block image writes on `file://`); **Save as PNG** downloads.
  - **Copy / Save data as CSV** use the browser clipboard / `${basename}-export.csv`. Offline export only includes points embedded in the page — use `--max-points 0` for every sample.
- **Dashboards** — hide the IDE toolbar.
- **Grids** — support in-browser **Plot** with enum/string axis labels (opens a popup; allow popups if blocked) and the same CSV copy/download as the IDE grid (filter + sort + displayed columns).
  - **Sidecar** (large-CSV) grids need `vsplotter serve <dir>` for Plot Selected; a static server (`npx serve`) can scroll chunks but has no plot host.

## Commands

### `vsplotter plot`

```bash
vsplotter plot <file> [file...] --x <col> --y <col> [col...] [--out dir] [--title text] [--settings plot.json] [--max-points n] [--pdf file.pdf]
```

- One file → single plot via `createPlotInfo`
- Two or more files → overlay via `createOverlayPlotInfo`
- `--settings` accepts saved plot JSON (`x`, `y`, `opts`, `subplots`, …) — same shape as Saved Plot Settings. Use `opts.axes[].precision` (1–12) for Y-axis significant figures; omit for auto tick/legend formatting.
- `--max-points <n>` caps embedded points per series (minmax envelope by default; `0` = all). Default is `vsplotter.plot.maxRenderPoints` (100,000) — see [Large inputs](#large-inputs)
- Large files log loading (size), parse progress, applying the point budget, and writing output (TTY: one updating line; non-TTY: every ~5%)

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
# Rolling ±2σ tube (3-sample window on sampledata sine)
vsplotter plot media/data/sampledata.csv --settings examples/cli/plot-decor-rolling.json --out out/decor-rolling
```

### `vsplotter grid`

```bash
vsplotter grid <file> [--out dir] [--settings grid.json] [--title text] [--max-rows n] [--pdf file.pdf]
```

- `--max-rows <n>` caps an **inlined** preview (`0` = all). Without the flag, large
  CSV uses chunked sidecars; JSON still refuses above `maxClientSideRows` — see [Large inputs](#large-inputs)
- Large sidecar emits log CSV indexing and chunk-write progress (TTY: one updating line; non-TTY: every ~5%). Inlined grids log loading, parse progress, and writing output.

Examples:

```bash
vsplotter grid media/data/sampledata.csv --out out/sample-grid
vsplotter grid media/data/dashboards/runs/run_001.csv --settings examples/cli/grid-settings.json --out out/run-grid

# Large CSV: chunked sidecars (`vsplotter serve` for Plot Selected)
vsplotter grid /data/telemetry-300mb.csv --out out/telemetry-grid
vsplotter serve out/telemetry-grid
# Or embed a preview in one HTML file
vsplotter grid /data/telemetry-300mb.csv --max-rows 500000 --out out/telemetry-grid-preview
```

### `vsplotter serve`

```bash
vsplotter serve <dir> [--port 7788] [--host 127.0.0.1]
```

Host an emitted folder (`index.html` required) with Node's built-in HTTP server — no extra packages. Default bind is **127.0.0.1** (not the LAN); pass `--host 0.0.0.0` to opt in. Prints `http://127.0.0.1:<port>/` and runs until Ctrl-C. On start it logs whether **Plot Selected** will read the original CSV (row count) or fall back to `grid-chunks/`. **Plot Selected** logs column-read progress and the drawn/total point count. A lazy plot folder (`plot-series/manifest.json`) also answers `POST /vsp/viewport` with `{ xmin, xmax }` so zoom can reload detail; a static open keeps the embedded envelope. The server reads the original CSV only while its size, modification time, and row count still match the manifest; otherwise it answers from the chunks and logs why. A full-range (home) answer is computed once per folder and then reused.

For **sidecar** grids (`grid-chunks/` + empty `rowData`), this is the CLI analogue of the IDE host:

1. Browser `GET /vsp/meta` — `{ plot, source: 'csv'|'chunks'|null }`. Plot stays enabled only when `plot` is true.
2. **Plot Selected** `POST /vsp/plot` with `{ x, y[] }`. The server reads the original CSV via the offset index when `lazyGrid.sourcePath` / `filename` still exists, otherwise walks `grid-chunks/`.
3. Response is decimated to `vsplotter.plot.maxRenderPoints` (minmax by default, same as `vsplotter plot`) and materialized as ~100k `rowData` objects for the existing plot popup.

**Plot Selected** opens a new browser window. The page opens that window on the **Plot** click (before the `/vsp/plot` fetch) so the request is not treated as a blocked popup. If the browser still blocks it, the grid shows how to allow popups for this site (Chrome/Edge: address-bar blocked-popup icon → Always allow; Firefox: address-bar icon → Allow popups; Safari: Settings → Websites → Pop-up Windows → Allow), then click Plot again.

Embedded (small-file) grids still plot entirely in the browser — `serve` is optional there (any static server, or `file://`, still works). Filter rows / host sort are not implemented for sidecar Plot Selected.

```bash
vsplotter serve out/telemetry-grid
vsplotter serve out/telemetry-grid --port 7790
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
  - **expr** runs in the Node process with the same *context* as the webview (`col`, `src()`, stats/detectors from `analysis.ts`, `params` defaults), under a 5-second CPU timeout. This is **not** a security sandbox: `dash` treats the dashboard — like any workspace file — as trusted code with full Node reach, so do not run `dash --check` on dashboards you do not trust. HTML entities in `expr=` attributes are decoded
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

- `--pdf <file.pdf>` works on **`plot`**, **`grid`**, and **`dash`**: emits the offline HTML folder, serves it on localhost, and prints to PDF with a **system** Chrome / Chromium / Edge binary. Logs when print starts (`[pdf] printing …`).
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
vsplotter dash examples/cli/json-gate.json --check --json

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
| `grid` | CSV ≥ lazy threshold → chunked sidecars; else embed up to `maxClientSideRows` | `--max-rows <n>` | `--max-rows N` embeds a preview. JSON still refuses above `maxClientSideRows` unless `--max-rows` is set. Use `vsplotter serve <dir>` so chunk `fetch` and Plot Selected work. |
| `plot` | CSV ≥ lazy threshold, more points than `plot.maxRenderPoints`, numeric Y, numeric or datetime X → `plot-series/` envelope; else a full parse that embeds the budget | `--max-points <n>` | `0` embeds every point. Text (enum) columns, computed columns, rolling σ, and `median` reference lines use the full parse. `vsplotter serve` refines zoom (`POST /vsp/viewport`) from the CSV or the chunks. |
| `dash` | 100,000 rows / 50,000 points; large CSV tables also get `dash-grids/` and plot `plot-series/` (one directory per file and column set) | `--max-rows`, `--max-points` | Grids scroll every row under `vsplotter serve`; a `file://` open shows the first `--max-rows` rows. On CSVs at or above the lazy threshold, streamable checks (limits, timing, equals, monotonic, step, crossings, and `min`/`max`/`mean`/`std`/`count` of `col()`) are read in one pass per file with full-parse semantics (blank cells are skipped). Smaller files and other expressions use the full parse. |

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

- Plan notes: [`docs/cli-plan.md`](cli-plan.md) (shipped baseline / deferred)
- Large files: [`docs/large-files.md`](large-files.md) (lazy grids, sidecars, `serve`, measurements)
- Dashboard authoring: [`docs/html-dashboards.md`](html-dashboards.md)
- Custom formats: [`docs/custom-formats.md`](custom-formats.md)
- Extension README: [`README.md`](../README.md)
