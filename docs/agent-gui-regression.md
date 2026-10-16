# Agent-driven GUI regression testing

This doc is written for a **coding agent** (not a human QA tester). It tells you how to
drive the VSPlotter Extension Development Host **headlessly under Xvfb**, exercise the UI
through VS Code commands, capture screenshots, and report pass/fail against a coverage
matrix — for both classic VSPlotter features (plots, grids, tree, dashboards) and the
custom-format pipeline.

- **Source of truth:** this document. Run scenarios ad hoc when you need coverage a wired
  test does not have.
- **Already automated subset:** the mocha screenshot suite
  [`src/test/guiRegression.screenshots.test.ts`](../src/test/guiRegression.screenshots.test.ts)
  (broad GUI matrix) and [`src/test/formatDemo.screenshots.test.ts`](../src/test/formatDemo.screenshots.test.ts)
  (custom-format subset). Prefer extending the suite over inventing new harness code.

> Companion reading: [`AGENTS.md`](../AGENTS.md) (build/test commands),
> [`docs/custom-formats.md`](custom-formats.md) (formats contract),
> [`docs/html-dashboards.md`](html-dashboards.md) (dashboard hub; chapters cover `api.load`),
> [`docs/large-files.md`](large-files.md) (lazy grids, plot decimation, CLI sidecars),
> and the existing suites under [`src/test/`](../src/test/).
>
> **Handoff prompt for a runner agent:** paste [`docs/prompts/gui-regression-run.md`](prompts/gui-regression-run.md)
> into a new chat to execute this doc and produce a fix-ready report under `docs/reports/`.

---

## 1. Agent operating model

### 1.1 Why the mocha screenshot pattern (not `bin/code`)

The reliable way to launch VS Code **with the extension loaded and a real display** is the
existing `@vscode/test-cli` + mocha path. It:

- launches a real VS Code via `@vscode/test-electron`,
- opens the repo as the workspace (`.vscode-test.mjs` sets `workspaceFolder: '.'`),
- activates the extension, and
- lets your test call `vscode.commands.executeCommand(...)` directly (in-process),
  so you never fight the command palette or fuzzy matching.

Do **not** try to script the standalone `bin/code` binary: in this environment it can be
hijacked by the Cursor remote CLI and will not launch the Electron GUI you need. All GUI
regression runs go through `npm run test` (which runs `vscode-test`).

### 1.2 Launch commands

```bash
# Full suite (unit + screenshot suites). Downloads VS Code (~168 MB) on first run.
xvfb-run -a npm run test

# Screenshot suites need a real, sized framebuffer for `import -window root`:
xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'GUI regression screenshots'
xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'Format demo screenshots'

# Capture the full log for the pass/fail report:
xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'GUI regression screenshots' \
  2>&1 | tee /tmp/gui-regression.log | tail -120
```

Notes:

- `pretest` runs `compile` + `lint` automatically, so a TypeScript/lint error fails the run
  before any GUI launches. Fix those first.
- DBus errors (`Failed to connect to the bus`) are **harmless** headless noise — ignore them.
- Prefer `--grep` to scope to the pack you need (see [§4 Tiered runs](#4-tiered-runs-for-agents)).
- The `-s '-screen 0 1600x900x24'` flag matters: without a sized 24-bit screen, `import`
  produces empty/black PNGs.

### 1.3 Screenshot tooling & convention

Screenshots are taken with ImageMagick's `import` against the **whole X root window** (the
whole Electron window fills the Xvfb screen):

```bash
import -window root -quality 90 <out>.png
```

- **Directory:** `media/gifs/gui-regression-shots/` (the wired suite writes here; the format
  subset writes to `media/gifs/format-demo-shots/`). These PNGs are ignored local/CI review
  artifacts, not committed golden baselines. Create the dir if missing.
- **Naming:** zero-padded ordinal + kebab scenario, e.g. `03-plot-multi-y.png`,
  `12-dashboard-runs-html.png`. Ordinals give a deterministic gallery order.
- **When to capture:** after each GUI-facing scenario reaches a settled state. Always
  `await sleep(...)` first (webviews render async — uPlot/AG Grid need ~2–4 s; dashboards
  ~4 s) so the shot is not blank.
- **Guard for no display:** if `process.env.DISPLAY` is unset, skip the shot (log a warning)
  rather than crash — this keeps the same test usable under plain `npm run test`.
- **Use a dark theme (recommended):** dashboards and charts read against VS Code theme
  variables and render with much higher contrast in dark mode (the default light theme washes
  out cards, corridors, and grid styling). Force it in `suiteSetup` and reset in
  `suiteTeardown` — use the **Global** target so you never touch the repo's
  `.vscode/settings.json`:
  ```ts
  // suiteSetup — after ext.activate()
  // Gotcha: the @vscode/test-electron host sets window.autoDetectColorScheme=true, which
  // ignores workbench.colorTheme and follows the (light) headless OS scheme. Disable it first.
  await vscode.workspace.getConfiguration('window').update(
    'autoDetectColorScheme', false, vscode.ConfigurationTarget.Global);
  await vscode.workspace.getConfiguration('workbench').update(
    'colorTheme', 'Default Dark Modern', vscode.ConfigurationTarget.Global);
  await sleep(1500); // let the theme apply before the first shot
  // suiteTeardown — reset both
  await vscode.workspace.getConfiguration('workbench').update(
    'colorTheme', undefined, vscode.ConfigurationTarget.Global);
  await vscode.workspace.getConfiguration('window').update(
    'autoDetectColorScheme', undefined, vscode.ConfigurationTarget.Global);
  ```
  Both wired suites already do this. `Default Dark Modern` ships with VS Code (no theme
  extension needed).

Reuse the `shot(name)` helper already in `formatDemo.screenshots.test.ts`; it handles the
directory, the `DISPLAY` guard, and logs `SHOT <name>: <bytes>` so the log records artifact
sizes for the report.

### 1.4 Activation, workspace & consent (avoiding blockers)

- **Activate explicitly:** `const ext = vscode.extensions.getExtension('RafaelArvelo.vsplotter'); await ext.activate();`
  then `await sleep(500)`.
- **Workspace trust:** run under a trusted workspace. Under `@vscode/test-electron` the test
  workspace is trusted by default; custom-format converters (arbitrary code) only run when
  trusted. If you inject a `FormatConversionHost`, make `isTrusted: () => true`.
- **Format consent prompt:** workspace-declared converters prompt Allow/Deny on first run.
  In tests, bypass it by providing a conversion host whose `ensureConsent: async () => true`
  (see `formatDemo.screenshots.test.ts`), or register handlers via the
  `vsplotter.formatHandlers` **setting** (settings-based handlers skip the consent prompt).
- **Supported extensions context:** after registering formats call
  `await updateSupportedExtensionsContext(vscode)` so menu `when`-clauses
  (`resourceExtname in vsplotter.supportedExtensions`) evaluate correctly.
  The extension also activates on `onStartupFinished` and seeds that context during
  `activate`, so Explorer Create Plot/Grid menus work without opening the Plots view first.

### 1.5 Non-interactive UI rules (never hang on a modal)

Quick picks / input boxes have **no keyboard** under Xvfb and will hang the test until the
mocha timeout. Follow these rules:

1. **Prefer commands with explicit args over interactive flows.**
   - Plot: `executeCommand('vsplotter.createChart', vscode.Uri.file(file), plotSettings)` —
     passing `PlotSettings` skips the X/Y column quick picks.
   - Grid: `executeCommand('vsplotter.createAGGrid', vscode.Uri.file(file))`.
2. **Seed configuration / pins first**, so no prompt is needed:
   - `PlotSettings` (X, Y, title, subplots) passed into `createChart`.
   - `.vscode/vsplotter.json` written with `__dashboards__` / `__formats__` before opening.
   - For multi-dataset formats (HDF5 `--dataset`) pin the dataset by opening once with a
     seeded param, or via `resolveParams` on the injected host — dashboards never prompt.
3. **When a command unavoidably opens a quick pick** (e.g. `openDashboard`,
   `showSampleDashboard` with several entries), race it and accept the default:
   ```ts
   const p = Promise.resolve(vscode.commands.executeCommand('vsplotter.openDashboard'));
   await sleep(1500);
   await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem')
     .then(() => undefined, () => undefined);
   await withTimeout(p, 15000, 'openDashboard'); // resolves the value or logs a timeout
   ```
   `withTimeout(promise, ms, label)` (already in the harness) prevents an indefinite hang and
   records which step stalled.
4. **Never rely on ambiguous fuzzy matches**: use exact command IDs, exact file Uris, and
   exact `PlotSettings` — do not type into the palette.

### 1.6 How to assert success

An agent should treat a scenario as PASS only when it can point to **evidence**. Combine:

| Signal | How to check | Strength |
|---|---|---|
| Command resolved | `executeCommand(...)` returns (not timed out via `withTimeout`) | required |
| Parsed data | `const d = await parseFile(file, { allowPrompt: false })` → assert `d.headers` / `d.rowData.length` | strong |
| File artifact | converted CSV exists: `.vsplotter/converted/<name>.csv` (custom formats) | strong |
| Panel registered | `panelRegistry.getDashboards()` / active webview panel id | medium |
| Screenshot exists & non-trivial | file present and `size > ~5 KB` (black frame is tiny) | medium |
| Output channel | `VSPlotter Formats` channel lines (conversion diagnostics) | supporting |

Prefer at least one **strong** signal per scenario; use the screenshot as a visual
corroboration and as the artifact a human reviews. When a webview DOM assertion is needed and
not exposed, fall back to (a) the host-side `parseFile` result the widget would render, plus
(b) a screenshot.

---

## 2. Coverage matrix (executable)

Each scenario lists **preconditions/fixtures**, **exact commands**, **expected observable
results**, an optional **screenshot** checkpoint, and **failure signals**. Fixtures are all
bundled under `media/data/` (no external downloads). File paths below are relative to the
repo root; in a test, resolve them from `context.extensionPath` / the workspace folder.

Fixture quick reference:

| Fixture | Path | Columns / notes |
|---|---|---|
| Signal lab | `media/data/sampledata.csv` | `X`, `Sin(x)`, `Cos(x)`, `EnumTest`, … |
| Comprehensive auto-plot | `media/data/vsplotter.sampledata.comprehensive.json` | load via Load Config |
| Overlay dense/sparse | `media/data/overlay_align_{dense,sparse}.csv` | overlay align modes |
| Runs | `media/data/dashboards/runs/` (`run_001.csv`, `run_002.csv`, `run_003/data.csv`, `run_004/data.csv`) | `Time,Temp,Pressure,State` |
| Split | `media/data/dashboards/split/{telemetry,process}.csv` | composite `source` |
| Finance | `media/data/finance/GOOG.csv` | `Date,Adj Close,Volume` (datetime X) |
| HTML samples | `media/data/dashboards/{report,split-report}.html` | HTML dashboards |
| JS hook | `media/data/dashboards/summary.vsplotter.js` | hook dashboard |
| Sample defs | `media/data/dashboards/vsplotter.dashboards.example.json` | `showSampleDashboard` |
| Custom format | `media/data/format-demo/{run.parquet,run.vspexample,vspexample_to_table.js,vsplotter.formats.example.json}` | built-in Parquet + `.vspexample` reference |
| Parquet/HDF5 | `format-demo/run.parquet` (built-in) + `media/data/sample.h5` + `formats/hdf5_to_csv.py` | Parquet always; HDF5 needs `h5py` |
| Decimation spike | generated in-test (`.vsplotter/gui-test-exports/decimate-spike.csv`) | `Time,Signal` sine + one-sample spike; do **not** commit a 1M-row fixture |

### 2.1 Parsing / file types

| ID | Fixture | Commands | Expected | Shot | Failure signal |
|---|---|---|---|---|---|
| P1 CSV comma | `sampledata.csv` | `parseFile(f,{allowPrompt:false})` | `headers` includes `X`,`Sin(x)`; `rowData.length>0` | — | throw / empty headers |
| P2 delimiter auto | any TSV/`;`/`\|` file | set `vsplotter.csvDelimiter='auto'`; `parseFile` | columns split correctly | — | single-column rows |
| P3 forced delimiter | TSV | set `csvDelimiter='\t'`; `parseFile` | forced split used | — | wrong column count |
| P4 JSON table | any `.json` array-of-objects | `parseFile` | object keys → headers | — | throw |
| P5 custom format | `format-demo/run.parquet` | built-in; `parseFile('run.parquet')` | `headers` = `time,temp,pressure`; `.vsplotter/converted/run.csv` exists | `02-converted-csv` | no converted file / throw |
| P6 enumerate strings | `sampledata.csv` (`EnumTest`) | `parseFile`; plot EnumTest | discrete numeric mapping, not NaN | — | NaN series |
| P7 datetime X | `finance/GOOG.csv` (`Date`) | plot with `x:'Date'` (`datetimeColumns.enabled` default) | time-scaled X axis | `finance-plot` | numeric/enum X |

### 2.2 Plots, overlays, subplot layouts

| ID | Fixture | Commands | Expected | Shot | Failure signal |
|---|---|---|---|---|---|
| PL1 sample plot | — | `executeCommand('vsplotter.showSampleChart')` | chart webview opens (Sin/Cos + EnumTest) with a light in-spec sin corridor, Cos mean refline, verticals where Sin(x) = Cos(x), and a red EnumTest FAIL band | `sample-plot` | no panel / blank / missing decor |
| PL2 single Y | `sampledata.csv` | `createChart(uri, PlotSettings.fromJSON({x:'X',y:['Sin(x)']}))` | one series + axes | `plot-single-y` | timeout / blank |
| PL3 multi Y | `sampledata.csv` | `…y:['Sin(x)','Cos(x)']` | 2 colored series | `plot-multi-y` | missing series |
| PL4 default X | `sampledata.csv` | `PlotSettings` with no `x` | row-index X | — | throw |
| PL5 subplots grid | `sampledata.csv` | `…opts subplots:'grid'` or `setSubplotLayout.grid` | panels split, cursor sync | `plot-subplots` | overlaid single plot |
| PL6 subplot groups | `sampledata.csv` | settings with `subplotGroups:[['Sin(x)','Cos(x)'],['EnumTest']]` | enum on own panel | `plot-subplot-groups` | wrong grouping |
| PL7 decorations | `sampledata.csv` | `createChart` with `decor.limits` / `sigmaBounds`+`referenceLines` / Settings tab (`openChartPlotSettings`) / subplot-routed limits / expression-only annotations / rolling series σ | corridors, μ±kσ, Decorations tab, Detector expression help, per-subplot overlays, thin rolling tube | `14-chart-decor-limits`, `15-chart-decor-sigma-refline`, `16-chart-decor-settings-tab`, `17-chart-decor-subplots`, `22-chart-decor-detector-expr`, `26-chart-decor-sigma-rolling` | missing band / settings tab blank / detector help missing / fat global tube on rolling shot |
| PL8 Y precision | `sampledata.csv` | `createChart` with `opts.axes[].precision` 6 on Sin; dual-Y Sin 4 / Cos 6; Axes tab | left ticks show trailing zeros (`0.500000` / `1.00000`); dual chart left 4 sf vs right 6 sf; Axes tab Precision field is 6 | `23-plot-y-precision-ticks`, `24-plot-settings-axes-precision`, `25-plot-y-precision-dual` | ticks look like `0.5` / `1` (1 sf); dual missing right axis |
| PD1 minmax spike | generated spike CSV (20k rows, spike=42) | set `plot.maxRenderPoints=2000`, `decimationMode=minmax`; `createChart(uri, {x:'Time',y:['Signal']})` | spike visible at full zoom-out; file-info bar `20,000 (drawn N)` | `18-plot-decimation-spike-visible`, `19-plot-decimation-row-count-note` | flat sine / no `(drawn N)` |
| PD2 zoom restore | same fixture (or 1M-row `/tmp` file) | after PD1, drag-zoom into the spike neighborhood; double-click to reset | trace sharpens; drawn-count rises toward local samples; double-click restores the full envelope | `plot-decimation-zoomed-detail` (**ad-hoc** — needs drag-zoom) | envelope stays coarse; double-click stays zoomed |
| PD3 stride hatch | same fixture | `decimationMode=stride`; reopen | spike **absent** (contrast with PD1) | — (ad-hoc) | spike still visible (still on minmax) |
| PD4 lazy plot open | generated spike CSV (20k rows, spike=42, `sigmaBounds` k=2) and an epoch-ms CSV | set `largeFiles.lazyGridThresholdMb=0`, `plot.maxRenderPoints=2000`; `createChart` on each | spike visible; σ band at about ±1.5 (whole-file 2σ = 1.54, spike included); time axis in Nov 2023, not year 55,000 | `29-plot-lazy-open-spike-sigma`, `30-plot-lazy-datetime-ms` | flat sine / band near ±2.4 (σ from envelope rows) / empty or far-future time axis |
| O1 overlay | `overlay_align_{dense,sparse}.csv` | `executeCommand('vsplotter.overlayPlot')` opens picker → seed via saved `__overlays__` instead | multi-file series | `overlay` | quick-pick hang |
| O2 align interpolate/index | overlay files | saved overlay JSON with `overlayAlignMode` | alignment matches mode | — | misaligned |

> Overlay via the interactive `overlayPlot` command opens a multi-select quick pick — seed an
> `__overlays__` entry in `.vscode/vsplotter.json` and open it with `openOverlayPlot`, or
> construct overlay `PlotSettings` and call `createChart`, to stay non-interactive.

### 2.3 Grids + grid→plot

| ID | Fixture | Commands | Expected | Shot | Failure signal |
|---|---|---|---|---|---|
| G1 sample grid | — | `executeCommand('vsplotter.showSampleGrid')` | AG Grid webview with columns | `sample-grid` | no panel |
| G2 grid from file | `sampledata.csv` | `executeCommand('vsplotter.createAGGrid', uri)` | grid renders rows/cols; with pattern preset present and `gridAutoApplyFilePatternPresets=false`, all columns still show | `grid-from-file` / `11-grid-pattern-no-autoapply` | timeout / blank / unexpected narrow columns |
| G3 grid from custom format | `format-demo/run.parquet` | `createAGGrid(uri)` (built-in) | grid over converted data | `grid-from-parquet` | no rows |
| G4 grid→plot | open grid | `executeCommand('vsplotter.plotFromGrid')` | posts `triggerPlotSelectedColumns` to active grid | — | warning "No active grid" |
| G5 summary stats | `sampledata.csv` | `computeColumnStatistics=true`; open grid | stats present | — | missing stats |
| G6 file-pattern auto-apply | `sampledata.csv` + pattern preset (`visibleColumns`) | toggle `vsplotter.gridAutoApplyFilePatternPresets`; `createAGGrid(uri)`; also explicit `GridSettings` arg | off → full columns; on → narrow columns; explicit click applies while off | `11-grid-pattern-no-autoapply`, `12-grid-pattern-autoapply`, `13-grid-pattern-explicit-click` | auto-apply ignores setting / click ignored |
| G7 lazy infinite | `sampledata.csv` (or any CSV) | set `largeFiles.lazyGridThresholdMb=0`; `createAGGrid(uri)` | grid paints via offset index + infinite model (`decideGridLoadMode` → `lazy`). **Filter rows…** stays enabled (host permutation); must not leave the grid blank | `21-grid-lazy-infinite` | hang / blank / refuse modal / filter blanks all cells |
| G8 lazy Plot Selected | lazy grid from G7 | select source columns in the webview; `plotFromGrid` | chart opens from host column read (not the empty shell) | — (**ad-hoc** — column select not headless) | empty series / "No active grid" |
| G9 lazy / client CSV export | open grid | toolbar **Save CSV** (Copy refuses >200k) | file written from host stream (lazy) or filtered rows (client) | — (**ad-hoc** — save dialog) | "CSV export unavailable" / hang |
| G10 refuse modal | JSON or CSV under threshold with `rowCount > maxClientSideRows` | `createAGGrid` | modal: lazy (CSV) / preview first N / cancel — never a silent full load | — (**ad-hoc** — modal) | hang / silent load |

> `plotFromGrid` requires an active grid panel and column selection in the webview (not
> scriptable headlessly). Assert the command dispatches without the "No active grid" warning;
> use a screenshot of the grid for visual coverage. Lazy-mode Plot Selected skips computed
> formula columns (host does not evaluate AG Grid `valueGetter`s).

### 2.4 Tree / explorer / auto-plot / saved settings

| ID | Fixture | Commands | Expected | Shot | Failure signal |
|---|---|---|---|---|---|
| E1 focus tree | — | `executeCommand('vsplotterPlots.focus')` | Plots view reveals (File Explorer, Saved Plots, Dashboards) | `plots-tree` | view absent |
| E2 refresh explorer | workspace CSVs | `executeCommand('vsplotter.refreshExplorer')`; then inspect `plotTreeDataProvider` | supported files listed; roots/folders **collapsed** (`collapseExplorerOnRefresh` default) | `06-explorer-refreshed` | empty tree / still fully expanded |
| E3 include/exclude regex | — | set `fileExplorerIncludePattern`/`ExcludePattern`; refresh | filtered listing | — | filter ignored |
| E4 load auto-plot config | `vsplotter.sampledata.comprehensive.json` | copy to `.vscode/vsplotter.json`; `plotTreeDataProvider.reloadAutoPlotConfigs(vscode)` | saved plots/grids/dashboards appear | `autoplot-loaded` | tree unchanged |
| E5 save auto-plot config | tree with presets | `executeCommand('vsplotter.saveConfigToFile', target)` (pass path to avoid save dialog) | valid JSON written | — | dialog hang / invalid JSON |
| E6 explorer dashboard nest | `__dashboards__` with `files`/`match`/`glob` hitting explorer CSVs | after reload, expand a matching file in File Explorer | dashboard leaves under the file (catalog still under Dashboards); `"fileExplorer": false` stays catalog-only | `06c-explorer-dashboard-nest` | no nested leaves / duplicate ids |
| E7 folder Open Dashboard | Plots **File Explorer** `runs/` folder | `openDashboard(folderItem)`; pick a **runs-only** def (`Runs (HTML report)`), not Feature Showcase | dashboard opens; Sources are `runs/*`; no `source not found` | `06d-explorer-folder-open-dashboard` | `source not found: process.csv` / sampledata (wrong def for folder filter) |
| E8 Save to workspace | `sampledata.csv` chart | stub `showInputBox`; `savePlotToWorkspace` on the session plot | `.vscode/vsplotter.json` gains `sampledata\\.csv$` with **one** plot; `__dashboards__` unchanged | `27-save-plot-workspace` | full auto-plot dump / dashboards dropped |
| E9 Open Saved Plot | same CSV after E8 | stub `showQuickPick` to the named plot; `openSavedPlot(uri)` | chart opens; picker also lists Create Plot/Grid | `28-open-saved-plot` | hang / empty pick / overlay-only |

> `saveConfigToFile`/`loadConfigFromFile` open native file dialogs when no path arg is given.
> Seed/read `.vscode/vsplotter.json` directly and call
> `plotTreeDataProvider.reloadAutoPlotConfigs(vscode)` to avoid the dialog.

### 2.5 Live refresh

| ID | Fixture | Commands | Expected | Shot | Failure signal |
|---|---|---|---|---|---|
| L1 plot live | plot open on a CSV copy | `liveRefresh.enabled=true`; append rows to the CSV; wait > `throttleMs` | plot data grows | `live-refresh` | no update |
| L2 grid live | grid open | `liveRefresh.refreshGrids=true`; append rows | grid rows grow | — | stale grid |
| L3 disabled | plot open | `liveRefresh.enabled=false`; append rows | no auto update | — | unexpected update |

> Use a **copy** of a fixture in a temp/workspace-writable path so appends don't dirty the
> repo. Assert via re-`parseFile` of the changed file plus the panel still being registered.

### 2.6 Commands & keybindings

Exercise each command ID at least once via `executeCommand`. Keybindings themselves aren't
dispatchable headlessly, but the underlying command is — assert the command runs. Command
inventory (from `package.json`): see [§6 Appendix](#appendix-a-command-inventory). Spot-check
the keybound set: `createChart` (`ctrl+alt+p`), `createAGGrid` (`ctrl+alt+g`), `overlayPlot`
(`ctrl+alt+o`), `showSampleChart` (`ctrl+alt+d`), `openDashboard` (`ctrl+alt+b`),
`refreshExplorer` (`ctrl+alt+r`), `showSampleGrid` (`ctrl+alt+t`), `plotFromGrid`
(`ctrl+alt+p` when grid active).

### 2.7 Settings spot checks

Change one setting, reopen the panel, screenshot. High-value checks: `seriesColors` /
`seriesWidth` (line appearance), `plotWidth`/`plotHeight` null vs fixed, `openInSubPlots`
default, `fileExtensions` (add `.tsv`), grid option cluster (`pagination`, `defaultColDef.*`),
`enumLegendShowIndex`, `plot.maxRenderPoints` / `decimationMode` (PD1),
`largeFiles.lazyGridThresholdMb` (G7), `dashboard.maxTableRows` (D16). Assert by reading back
the config and by a screenshot of the panel. Always restore Global overrides in `finally` so
later shots are not truncated or unexpectedly lazy.

### 2.8 Dashboards (deep)

Preconditions: write a `.vscode/vsplotter.json` with the relevant `__dashboards__` entry (or
use `showSampleDashboard`, which reads bundled defs and needs no workspace config). After
writing config, call `plotTreeDataProvider.reloadAutoPlotConfigs(vscode)` and `await sleep(800)`.

| ID | Scenario | Commands | Expected | Shot | Failure signal |
|---|---|---|---|---|---|
| D1 sample dashboard | `showSampleDashboard` | run; race+accept quick pick (default = first entry) | dashboard webview renders KPIs/plot | `dash-sample` | quick-pick hang / blank |
| D2 open registered | `__dashboards__` written | `openDashboard`; if entry binds `files`/`match`, no picker | webview renders | `dash-open` | timeout |
| D3 per-file | Runs def, `mode:per-file` | open; File switcher present | one file section + switcher | `dash-per-file` | no switcher |
| D4 aggregate | Runs def, `mode:aggregate` | open | overlay plot + one-row-per-file summary; File labels use shortest unique path suffix | `08e-dashboard-runs-aggregate` | no summary table |
| D5 both | `mode:both` | open | aggregate block + per-file below | `08f-dashboard-runs-both` | missing block |
| D6 sections | `mode:sections` | open | every file stacked with full-path section headings, no switcher | `08g-dashboard-runs-sections` | switcher present / basename-only heading |
| D7 composite | Split def, `mode:composite` | open | one pane; `source`-bound widgets (telemetry+process) | `dash-composite` | unresolved `source` err |
| D8 HTML template | `report.html` | register + open (or `openHtmlAsDashboard` on the file) | `<vsp-*>` hydrated, `{{tokens}}` filled | `dash-html` | raw tags / `{{…}}` left |
| D9 JS hook | `summary.vsplotter.js` | register hook def + open | `ui.*` cards render via `api.load` | `dash-hook` | empty pane |
| D10 widgets: stat/check/events/plot/grid | any Runs def | open | each widget renders; checks show PASS/WARN/FAIL | `dash-widgets` | `err: …` in widget |
| D11 plot subplot layouts | sampledata JSON widgets with `subplots` horizontal/grid/vertical + `subplotGroups` | open / export | panels arranged side-by-side / grid / stacked (not always vertical); export HTML has `dash-subplots-*` wrappers | `08d-dashboard-subplot-layouts` | all plots stacked full-width |
| D11b grid cellClassRules + columnFilters | sampledata grid widget with string `cellClassRules` on `X` and `columnFilters` (`X < 12`) | open / export | colored cells in live AG Grid; static export has `class="cell-info"` etc., ~30 filtered rows (not full 111), embedded styles; interactive payload carries `columnClassRules` + `styles` | `08h-dashboard-grid-cell-class-rules` (live), `08k-dashboard-grid-cell-class-rules-export` (static export webview preview) | unstyled cells / export missing classes / export keeps all rows (filters ignored) |
| D17 Edit layout | JSON **Signal Summary** | `exportDashboardTo` then `vsplotter.dashboardEditorAction` `enter` / `moveDown` / `deselect` / `inspectColumn` / `select` | split toolbox/canvas/inspector; dashboard title, columns, mode, and match fields; column recipes; width radios; gripper handles | `08l-dashboard-edit-reorder-buttons`, `08m-dashboard-edit-drag`, `08n-dashboard-edit-outline`, `08o-dashboard-edit-palette`, `08p-dashboard-edit-inspector` | Edit hidden / blank rails |
| D18 Open Dashboard from CSV | `openDashboard` on `sampledata.csv`, pick **Quick stats** | matching defs + generic starters | KPI band + grid for that file | `06e-explorer-file-open-dashboard`, `08q-dashboard-generic-stats` | empty pick / nested under every explorer file |
| D19 JSON composites | **Gate cards (JSON)** | `exportDashboardTo` | `.dash-gate-card` / `.dash-verdict` / `.dash-kpis` / `.dash-rollup-card` in export HTML | `08r-dashboard-json-gate-card`, `08s-dashboard-verdict-widget`, `08t-dashboard-kpis-band` | missing card chrome |
| D19c KPI items | **Gate cards (JSON)** in Edit layout | `dashboardEditorAction` `enter` / `probeKpiItems` | each item has a gripper; inspector has **Remove** per item | `08v-dashboard-kpis-edit` | grippers missing / no Remove |
| D19b section rollup | **Runs (HTML include shell)** | `exportDashboardTo` | KPI `<vsp-include rollup="Thermal">` card; charts section has no rollup | `08j-dashboard-html-include-shell`, `08u-dashboard-section-rollup` | Thermal card missing / charts section also rolled up |
| D11 declarative limits | plot+check `limits-*` | open | green/red corridor + PASS/FAIL badge | `dash-limits` | no corridor |
| D12 api.load custom format | Format Demo (`run.parquet` / `run.vspexample`) | open dashboard | widgets over converted custom-format data | `dash-format` | load error |
| D13 export | open dashboard | `executeCommand('vsplotter.exportDashboard')`; accept format pick (interactive/static), then for multi-file race+accept current/all | self-contained `.html` written | — | no file / hang |
| D14 new from template | — | `newDashboardFromTemplate` opens a quick pick (bundled + workspace) | scaffolds HTML into `.vscode/dashboards/` + registers | `dash-template` | quick-pick hang |
| D15 errors | bad `col('Typo')` / missing html path | open | widget shows `err:` but rest renders; missing template → clear message | `dash-error` | whole webview blank/crash |
| D16 table truncate + host-eval | `sampledata.csv` grid+`max(col('X'))` stat; set `dashboard.maxTableRows=20` | `exportDashboardTo` / open | note `Showing first 20 of 111 rows`; stat is full-file `43.59` (not prefix ~8) | `20-dashboard-table-truncated` | note missing / stat equals truncated max |
| X1 chart CSV export | open chart (incl. decimated large file) | toolbar Copy / Save CSV after zoom | IDE: host source series in x-window (full resolution, not draw envelope); datetime X as ISO; Copy confirms >50k and refuses >200k | — (**ad-hoc** — save dialog) | empty file / hang / only envelope points after zoom |

Widget/mode reference lives in the dashboard docs ([`html-dashboards.md`](html-dashboards.md) hub); mirror its
column names exactly (`Time`, `Temp`, `Pressure`, `State` for runs; `Date`, `Adj Close` for
finance) or checks report `err:`.

### 2.9 Custom formats (convert → plot/grid/dashboard)

| ID | Scenario | Commands | Expected | Shot | Failure signal |
|---|---|---|---|---|---|
| F1 config visible | `format-demo/vsplotter.formats.example.json` | open as text doc | `__formats__` shown | `formats-config` | — |
| F2 convert | `run.parquet` | `parseFile('run.parquet',{allowPrompt:false})` | `.vsplotter/converted/run.csv` created; `headers=time,temp,pressure` | `converted-csv` | no output file |
| F3 plot | `run.parquet` | `createChart(uri, settings x:'time' y:['temp','pressure'])` | chart over converted data | `plot-from-parquet` | timeout |
| F4 grid | `run.parquet` | `createAGGrid(uri)` | grid over converted data | `grid-from-parquet` | no rows |
| F5 dashboard | Format Demo (`run.parquet` / `run.vspexample`) | `openDashboard` | widgets over converted data | `dashboard-format-demo` | load error |
| F6 freshness | after F2 | re-`parseFile`; check converter not re-run when output newer than source (sidecar match) | no reconvert (log quiet) | — | needless reconvert |
| F7 delete-after-load (optional) | set `formats.deleteOutputAfterLoad=true` (or per-handler) | `parseFile` | output deleted post-parse; next open reconverts | — | file lingers |
| F8 clean outputs | after conversions | `executeCommand('vsplotter.cleanConvertedOutputs')` | recorded `${output}` files deleted; info message with count | — | files remain |
| F9 output channel | after conversions | `channel = createOutputChannel('VSPlotter Formats'); channel.show(true)` | conversion diagnostics visible | `formats-output` | — |
| F10 hdf5 (env-gated) | `sample.h5` | register python handler; `parseFile` | converted CSV if `h5py` present; else skip with clear log | — | crash instead of skip |

> F10 depends on Python libs that may be absent. Guard: probe `python3 -c "import pyarrow"`
> and **skip (not fail)** when unavailable — note it in the report.

### 2.10 Large files (IDE vs CLI)

IDE lazy grids and plot decimation are in §2.2–§2.3 and §2.8 (PD*, G7–G10, D16). Do **not**
commit hundred-MB fixtures. Generate them when an ad-hoc step needs one:

```bash
node scripts/large-file-bench.js --sizes 50 --cases grid --keep
# or a 1M-row spike (see docs/plans/plan-plot-decimation.md §5)
```

| ID | Scenario | Commands | Expected | Shot | Failure signal |
|---|---|---|---|---|---|
| LF1 CLI grid sidecars | CSV ≥ `lazyGridThresholdMb` | `node out/cli.js grid <file> --out dir` | `grid-chunks/*.json` + small `index.html`; `vsplotter serve dir` for Plot Selected | — (browser, not this harness) | giant inlined HTML / `file://` fetch fail |
| LF2 CLI plot budget | spike CSV | `node out/cli.js plot … --x Time --y Signal` | stdout embeds ≤ `plot.maxRenderPoints`; `--max-points 0` = all | — | unlimited embed by default |
| LF3 CLI dash `--check` | any def + large CSV | `node out/cli.js dash <def> --check` | checks use the **full** file, not `maxTableRows` | — | verdict matches a silently truncated prefix |

Offline CLI plot zoom does **not** restore detail (no host RPC). Offline dashboard stats still
eval on the truncated table. Those are documented limits, not GUI harness failures.

---

## 3. Implementation guidance

**Hybrid, as recommended:** this doc is the source of truth; the wired mocha suite automates
the reliably-headless subset.

- Extend [`src/test/guiRegression.screenshots.test.ts`](../src/test/guiRegression.screenshots.test.ts)
  for new GUI scenarios. It reuses the format-demo scaffolding (conversion host injection,
  `shot()`, `withTimeout()`, `sleep()`).
- Keep interactive-only scenarios (real quick-pick selection, PNG-to-clipboard, Print→PDF,
  grid column-select→plot, chart/grid **Save CSV** dialogs, plot **drag-zoom**, the oversized
  grid refuse modal) in this doc as **manual/agent-ad-hoc** steps with a screenshot
  checkpoint — do not force them into the automated suite where they hang.

### 3.1 Adding a new scenario without hanging on a modal

1. Register the fixture/config first (write `.vscode/vsplotter.json`, register format handler,
   build `PlotSettings`).
2. Call the command with **explicit args** (Uri + settings). If the command opens a picker
   anyway, wrap it: start the promise, `sleep`, dispatch
   `workbench.action.acceptSelectedQuickOpenItem` (swallow errors), then `withTimeout(...)`.
3. `await sleep(...)` for the webview to settle (plots ~3–4 s, grids ~3 s, dashboards ~4 s).
4. `shot('NN-scenario')`.
5. Assert a **strong** signal (parsed data / artifact file) plus the screenshot exists.
6. Clean up config/handlers in `suiteTeardown` so later tests start clean.

### 3.2 Skeleton (copy for a new scenario)

```ts
test('NN plot multi-y from sampledata', async () => {
  const f = path.join(EXT_ROOT, 'media', 'data', 'sampledata.csv');
  const d = await parseFile(f, { allowPrompt: false });     // strong signal
  assert.ok(d.headers.includes('Sin(x)'));
  const settings = PlotSettings.fromJSON({ x: 'X', y: ['Sin(x)', 'Cos(x)'],
    opts: { title: 'Sin/Cos' } as any });
  await withTimeout(Promise.resolve(
    vscode.commands.executeCommand('vsplotter.createChart', vscode.Uri.file(f), settings)
  ), 25000, 'createChart');
  await sleep(4000);
  shot('03-plot-multi-y');
});
```

---

## 4. Tiered runs for agents

Scope with `--grep` and mocha `test`/`suite` names. The wired suite tags scenario names with
pack prefixes so a single grep selects a pack.

### Smoke (≈10–15 min) — must-pass release gate

Minimum viable GUI proof. Run:

```bash
xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'GUI regression screenshots'
```

Scenarios: PL1 sample plot, PL7 decorations, PD1 decimation spike, PD4 lazy plot open, G1 sample grid,
G2 grid from file, G7 lazy grid, E1/E2 tree+refresh, D1 sample dashboard (HTML),
D8 HTML template, D16 truncation note, F2/F3 custom format convert+plot.
**Gate:** run exits 0; each smoke shot exists and is > ~5 KB.

### Full GUI regression — broad matrix

```bash
xvfb-run -a npm run test          # whole suite incl. unit + both screenshot suites
```

Covers §2.1–§2.10 (skip env-gated F10 when Python libs absent; skip PD2/G8–G10/X1/LF*
ad-hoc unless the change under test needs them).

### PR-scoped packs (mirror Scripts A/B/C)

| Pack | When | Grep | Matrix |
|---|---|---|---|
| **Dashboard-only** (Script B) | dashboard PRs | `--grep 'GUI regression.*dashboard'` | §2.8 D1–D16 + D-export + templates + `dashboard.test.ts` |
| **Plot/grid-only** (Script C) | plot/grid PRs | `--grep 'GUI regression.*(plot\|grid)'` | §2.2–§2.3 (incl. PD1, G7) + one dashboard canary (D1) |
| **Formats-only** | formats PRs | `--grep 'Format demo screenshots'` | §2.9 F1–F9 (+F10 if libs) |

Always run the relevant unit suites too (`dashboard.test.ts`, `formats.test.ts`,
`extension.test.ts`, `analysis.test.ts`, `fileExplorerRootItem.test.ts`,
`liveRefresh.test.ts`, `panelRegistry.test.ts`, `plotDecimate.test.ts`,
`lazyGridHost.test.ts`, `cli.test.ts` when CLI emit/check changed) — they are the
fast first gate.

---

## 5. Exit criteria & reporting

### 5.1 Exit criteria

- [ ] `pretest` clean (compile + lint) — no TS/lint errors.
- [ ] Chosen tier's `npm run test` exits **0** (DBus noise ignored).
- [ ] Every scenario in the tier has a **strong** pass signal (parsed data / artifact) **or**
      is explicitly marked skipped (env-gated) with a reason.
- [ ] Screenshots present for all GUI-facing scenarios and non-trivial (> ~5 KB, not black).
- [ ] No unresolved P0/P1 regressions (or waived with an issue link).
- [ ] `CHANGELOG.md` / docs updated if user-facing behavior changed (per `AGENTS.md`).

### 5.2 Agent bug/report template

Report per failed scenario so a human can triage without rerunning:

```text
Scenario: <ID + name, e.g. D7 composite dashboard>
Pack / tier: <smoke | full | dashboard-only | plot-grid-only | formats-only>
Command run: xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep '<...>'
Fixtures: <paths under media/data/…>
Step that failed: <exact executeCommand / assertion>
Expected: <observable result>
Actual: <what happened — timeout? empty headers? err: in widget?>
Evidence:
  - screenshot: media/gifs/gui-regression-shots/<NN-scenario>.png
  - log excerpt: <10–20 lines around the failure from /tmp/gui-regression.log>
  - artifact: <e.g. .vsplotter/converted/run.csv missing>
Suspected area: <parseFile | webview render | quick-pick hang | format converter | config>
Repro notes / workaround: <if any>
```

Include a short **summary table** in the final report: scenario ID · PASS/FAIL/SKIP ·
evidence link.

---

## Appendix A. Command inventory

`showSampleGrid`, `showSampleChart`, `openDashboard`, `showSampleDashboard`,
`exportDashboard`, `openHtmlAsDashboard`, `newDashboardFromTemplate`, `deleteDashboard`,
`duplicateDashboard`, `cleanConvertedOutputs`, `createChart`, `refreshPlot`, `createNewChart`,
`createNewGrid`, `deleteItem`, `createAGGrid`, `refreshExplorer`, `saveConfigToFile`,
`loadConfigFromFile`, `openSettings`, `cancelRefresh`, `openAllSavedPlots`, `openSavedPlot`, `savePlotToWorkspace`, `copyFilePath`,
`copyJSONSettings`, `editPlotSettings`, `duplicatePlotSettings`, `overlayPlot`,
`openOverlayPlot`, `plotFromGrid`, `setSubplotLayout` (+ `.horizontal` / `.vertical` /
`.grid` / `.none` / `.default`). All are under the `vsplotter.` namespace.

Commands safe to call headlessly with explicit args (no modal): `createChart(uri, settings)`,
`createAGGrid(uri)`, `showSampleChart`, `showSampleGrid`, `refreshExplorer`,
`vsplotterPlots.focus`, `cleanConvertedOutputs`, `plotFromGrid` (needs active grid),
`refreshPlot`. Commands that open a picker/dialog (race+accept or seed config instead):
`openDashboard`, `showSampleDashboard`, `newDashboardFromTemplate`, `exportDashboard`
(multi-file), `overlayPlot`, `saveConfigToFile`/`loadConfigFromFile` (no path arg).

## Appendix B. Exported helpers you can import in a suite

From [`../src/vsplotter`](../src/vsplotter.ts): `parseFile`, `PlotSettings`, `UserSettings`,
`plotTreeDataProvider`, `syncFormatRegistry`, `updateSupportedExtensionsContext`,
`getFormatRegistry`, `getFormatConversionHost`, `setFormatConversionHost`.
From [`../src/formats`](../src/formats.ts): `FormatConversionHost`, `ConversionSidecarRecord`.
From [`../src/lazyGridHost`](../src/lazyGridHost.ts): `decideGridLoadMode` (assert G7 without
opening a 25 MB file). From [`../src/plotDecimate`](../src/plotDecimate.ts): `decimatePlotData`
(unit coverage lives in `plotDecimate.test.ts` / `plotDecimate.mirror.test.ts` — do not
re-implement the algorithm in the GUI suite).
See [`formatDemo.screenshots.test.ts`](../src/test/formatDemo.screenshots.test.ts) for the
canonical conversion-host injection used to run converters non-interactively.
