# Change Log

All notable changes to the "vsplotter" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [1.10.0]

### Changed
- **VSPlotter Plots sidebar**: The Plots tree (File Explorer / Saved Plots / Settings / Dashboards) now lives in its own **VSPlotter** activity-bar container instead of nested under the Explorer accordion, so the full tree is visible without competing for height with the file explorer.
- **Activity bar icon**: Use the built-in `$(graph)` codicon instead of the colorful marketplace PNG (which rendered as a solid mask blob in the activity bar).

### Added
- **Custom file formats**: Declare converters under `__formats__` in `.vscode/vsplotter.json` (or `vsplotter.formatHandlers`) that write CSV/JSON to a configured `${output}` path; VSPlotter runs them when the output is stale and feeds the existing plot/grid/dashboard pipeline. Bundled Parquet/HDF5 example scripts under `media/data/formats/`, freshness via output mtime + sidecar records, optional `deleteOutputAfterLoad`, **VSPlotter: Clean Converted Outputs**, workspace-trust + first-run consent, and discovery/menus aligned via `vsplotter.supportedExtensions`. See [`docs/custom-formats.md`](docs/custom-formats.md).
- **Grid Save to Config**: From an open grid, the sidebar **Save grid view to auto-plot config** action prompts for a name, then writes the current view (visible columns, filters, column defs) into workspace `.vscode/vsplotter.json` under the file’s auto-generated pattern, updates in place on later saves, and reloads the tree — no manual JSON merging. File-pattern saves are not duplicated under the global `""` key. Standalone **Save settings to file** is unchanged.
- **Global (`""`) grid presets are tree-only**: Like Saved Plot Settings, entries under the empty pattern appear in **Saved Grid Settings** and apply only when clicked — they are no longer silently merged into every grid you open (which previously injected unrelated `columnDefs` / `visibleColumns` onto files such as `GOOG.csv`).
- **Dashboard analysis helpers**: Temporal (`firstWhere` / `timeWhen` / `maxDwell` / `maxRegionWidth` / `timeUntil` / `statePath` / `matchesSequence`), series-shape (`uniformStep` / `stepViolations` / `isMonotonic` / `monotonicViolations` with optional uint wrap `modulus`), and implication (`implies` / `violationCount` / `violations`) — available in expr sandbox, `api.events` / `api.analysis`, and plot annotations.
- **Graded WARN severity**: `LimitSpec.warnMin` / `warnMax` (HTML `limits-warn-*`); check badges and plot corridors support amber **WARN** (hard fail still red; warn-only skips fail-interval bands). Freeform checks may return `'pass'|'warn'|'fail'` or use `severity="warn"`.
- **Declarative TimingSpec**: Check `timing` / HTML `timing-*` for enter+within, hold min/max, state `sequence`, and from→to `gapMax` (plus soft `timing-warn-*` twins).
- **Cross-file predicates**: Expr `src('basename')` (composite prefetches all matched files) and declarative `when` / HTML `when-*` window+measure gates (aggregate a measure column over intervals where another file’s column equals a value).
- **Feature Showcase / Split Run**: Expanded demos for warn limits, timing gates, series/implies helpers, `src()`, and `when` (see `docs/html-dashboards.md` requirement recipe map).
- **Dashboards**: A composition layer that summarizes one or many CSV files in a single customizable panel. Define dashboards under a reserved **`__dashboards__`** key in `.vscode/vsplotter.json` and open them from the **Dashboards** section in the **VSPlotter Plots** tree (always shown; one-click open), **VSPlotter: Open Dashboard** (`ctrl+alt+b`), the Plots view title bar, or by right-clicking a folder (**Open Dashboard** → summarize that folder). Widgets compose the existing plot/grid primitives: `markdown`, `stat`, `events`, `plot` (with detected-event **annotations**), and `grid`.
- **Dashboard tree actions**: **+** on the **Dashboards** root scaffolds from a template and registers under `__dashboards__`; **Duplicate Dashboard** (copy icon) clones a `__dashboards__` entry under a new unique name (same `html` / `hook` paths); trash on a leaf offers **Delete File** (unregister + delete HTML) or **Remove from Tree** (unregister only). JSON/hook leaves (no `html`) also get **Copy JSON Settings to Clipboard**. Export stays on the open dashboard toolbar / command palette (removed from the tree, where it needed an already-open panel).
- **Dashboard export**: Toolbar **Export** button and **VSPlotter: Export Dashboard** save a self-contained HTML snapshot of the rendered dashboard (uPlot charts as images, AG Grid widgets as static tables, CSS inlined). Open the file in a browser and use Print → Save as PDF for a PDF. For `per-file` / `both` dashboards with multiple files, a quick pick chooses **Current file** or **All files**.
- **Dashboards in the Plots tree**: A **Dashboards** root lists each definition from `__dashboards__`; clicking a node opens that dashboard without a quick pick (file resolution via `match`/`glob` still applies).
- **Folder modes**: Each dashboard runs in `per-file` (a file switcher, one section at a time), `aggregate` (overlaid plots + a one-row-per-file summary table built from `stat`/`events` expressions), `both`, **`sections`** (every matched file as its own stacked section on a single pane), or **`composite`** (one pane whose widgets bind to CSVs via optional **`source`** — basename / path suffix / absolute path — so a single logical run split across files needs **no join**). Files are matched by a `match` regex or `glob`, or picked interactively.
- **Analysis library** (`src/analysis.ts`): Reusable event/feature detectors over aligned `(x, y)` — `crossings`, `firstCross`/`lastCross`, `transitions`, `pulses`, `peaks`, `plateaus`, `outliers`, `dwell`, plus scalar reducers (`min`/`max`/`mean`/`median`/`std`/`sum`/`count`). Exposed to dashboard expressions via a sandboxed context (`col`, `x`, `stats`, `events`, `file`, `data`); the same trust boundary as computed columns (untrusted code runs in the webview, only the host reads disk).
- **Three authoring layers**: declarative JSON widgets (Layer 1), an HTML template with `<vsp-stat>` / `<vsp-plot>` / `<vsp-events>` / `<vsp-check>` / `<vsp-grid>` / `<vsp-markdown>` tags via a dashboard `html` field (Layer 2), and a sandboxed default-export JS module via a `hook` field with `ui.*` builders and a privileged `api.load` (Layer 3). HTML tags and JSON widgets accept optional **`source`** to bind to a matched CSV.
- **Pass/fail checks**: A `check` widget (and `<vsp-check label="…" expr="<boolean>" detail="…">` tag, plus `ui.check(label, pass, detail)` in hooks) evaluates a boolean expression into a green **PASS** / red **FAIL** badge with an optional measured-value detail and a colored accent border. In `aggregate`/`both` mode, check widgets become PASS/FAIL columns in the per-file summary table.
- **File path header**: Dashboards show a `File:` / `Files:` bar under the toolbar (matching charts and grids); it follows the file switcher in per-file mode and, in `aggregate` / `sections` / `composite`, lists all source basenames (full paths in the tooltip).
- **Plot annotations**: `plot` widgets accept an `annotations` expression returning event points; point events render as vertical lines and interval events (pulses/plateaus) as shaded bands over the uPlot chart.
- **Sample dashboards**: **VSPlotter: Show Sample Dashboard** opens bundled examples (single-file summary, per-file/aggregate/both/sections folder reports, HTML template, JS hook, split-run composite JSON/HTML over `media/data/dashboards/split/`, and **Feature Showcase** via `templates/feature-showcase.html`) against sample data in `media/data/dashboards/` (generated by `scripts/gen-dashboard-samples.py`).
- **Live refresh**: Open dashboards reload automatically when any of their source files change on disk (honoring `vsplotter.liveRefresh.enabled`).
- **Open in Grid**: A single toolbar button opens the current source file in a full AG Grid table straight from a dashboard. For multi-file modes (`aggregate` / `sections` / `composite`) it opens a multi-select quick pick so you can choose which files to open.
- **Condition counting**: New `countWhere(series, predicate)` counts samples that satisfy an arbitrary condition (e.g. `v => v === 0`, `v => v < 5`, `v => v > 10 && v < 15`), and `regions(series, predicate)` returns one event per contiguous episode where the condition holds (its `.length` is the episode count).
- **±σ bands**: `plot` widgets accept a `sigmaBounds` field (`{ column, k, mode? }`, default `k=2`, `mode: "control"`) that shades a mean ±k·σ horizontal process-control band, or with `mode: "series"` a curve-following tube at y ± k·σ; also available in HTML via `<vsp-plot sigma="2" sigma-column="…" sigma-mode="series">`.
- **Dashboard reference lines**: `plot` widgets accept a `referenceLines` field (`{ column?, stat?, value?, scale?, label?, color? }` or an array) that draws horizontal dashed lines at a column's global `min` / `max` / `mean` / `median`, or at an explicit constant (`value`). Available in HTML via `<vsp-plot refline="min,max" refline-column="…" refline-label="…" refline-color="…">` (comma-separated stats or a numeric constant). Skipped in aggregate/overlay mode (same as `sigmaBounds`).
- **Open as Dashboard**: Right-click an HTML template in the Explorer or editor title context → **VSPlotter: Open as Dashboard**. Resolves registered `__dashboards__` entries for that path (JSON wins per field), otherwise uses an embedded HTML manifest or prompts for CSVs. Exported static snapshots are rejected.
- **Embedded HTML manifest**: Templates may include `<script type="application/vnd.vsplotter+json" id="vsp-dashboard">` with optional `title`, `mode`, `x`, `match`, `glob`, `layout`, `columns`, and `files` (supports `{{EXTENSION}}` for bundled paths). The block is stripped before webview injection. JSON registration can omit fields to defer to the manifest.
- **`__templates__` + New Dashboard from Template**: Register workspace HTML starters under `__templates__` in `.vscode/vsplotter.json`. **VSPlotter: New Dashboard from Template** (command palette, Plots title bar, or **+** on the Dashboards tree section) quick-picks bundled catalog entries and workspace templates, copies HTML into `.vscode/dashboards/`, rewrites manifests for local editing, and registers the new file under `__dashboards__`.
- **Bundled HTML templates**: Starters under `media/data/dashboards/templates/` — **Blank** (minimal shell + commented widget examples), **Gate Card** (check↔plot recipe-card shell), Run Report, Split Run (composite), Finance Dashboard (with `media/data/finance/GOOG.csv`), and Feature Showcase (manager-view walkthrough of all `<vsp-*>` tags against bundled sample CSVs).
- **Gate Card template**: Minimal starter with copy-paste `.recipe` CSS + live max/warn/fail check↔plot examples against `run_001.csv`; card accent / status chip follow hydrated `check-pass|warn|fail` via CSS `:has()` (documented in [`docs/html-dashboards.md`](docs/html-dashboards.md)).
- **HTML `<vsp-plot>` layouts**: `subplots` / `subplot-groups` (linked cursor + X-zoom sync across panels) and `overlay-sources` / `overlay-align-mode` for multi-file overlays inside any dashboard mode (files must be in the manifest).
- **Dashboard authoring guide**: [`docs/html-dashboards.md`](docs/html-dashboards.md) reorganized with a top-level **Cookbook** (decision tree, sample-data schemas, recipes A–G for run report / gate cards / composite / aggregate / sections / finance / JS hook), clearer TOC, JSON `timing`/`when` examples, and event-point shape notes so agents can produce working dashboards from the doc alone. README Dashboards links use the absolute GitLab URL so the guide opens from the Marketplace / installed-extension Details page.
- **Declarative dashboard limits**: `check` and `plot` widgets accept a shared `limits` / `LimitSpec` (`column`, `min?`, `max?`, `label?`) so the same bounds drive PASS/FAIL and a plot corridor (dashed lines, green in-spec / red out-of-spec Y zones, fail-interval annotations). HTML: `limits-column` / `limits-min` / `limits-max` / `limits-label`. Hooks: `ui.check(label, { column, max })` and `ui.plot({ limits })`. Freeform boolean `value` / `expr` checks remain for non-limit gates.
- **Enum legend index**: New setting **`vsplotter.enumLegendShowIndex`** (boolean, default `true`) — when `true`, the live legend for enumerated series shows `LABEL (index)` (e.g. `PASS (2)`); when `false`, shows the label only (e.g. `PASS`). Axis ticks always show the label only. Applies to chart webviews and dashboard plots.
- **Agent-driven GUI regression harness**: [`docs/agent-gui-regression.md`](docs/agent-gui-regression.md) documents how a coding agent drives the Extension Development Host headlessly under Xvfb (commands, waits, screenshots, pass/fail signals) covering plots, grids, tree/explorer, dashboards (all modes), and the custom-format pipeline, with tiered runs (smoke / full / PR-scoped packs) and an agent bug-report template. A wired mocha screenshot suite [`src/test/guiRegression.screenshots.test.ts`](src/test/guiRegression.screenshots.test.ts) automates the reliably-headless subset (`xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'GUI regression screenshots'`).

### Fixed
- **Grid phantom columns from unrelated presets**: A global (`""`) grid preset whose `columnDefs` target a different dataset no longer injects phantom columns (or all-`Invalid Number` computed columns) when you open an unrelated file — preset columns are added only when their `field` exists in the data or their `valueGetter` references only present columns. A preset `visibleColumns` list that does not intersect the file's columns is ignored (in both the grid and the sidebar) instead of hiding every real column.
- **Save Auto-Plot Configuration tree race**: Overwriting workspace `.vscode/vsplotter.json` no longer storms the Plots tree with per-plot refreshes (and no longer races the config file watcher), which threw `Element with id explorer::… is already registered`. Reloads batch tree updates into a single refresh; deleting the last plot under a scanned file no longer drops it from the explorer map (which could recreate a duplicate root node with the same id).
- **Save Auto-Plot Configuration**: Defaults the save dialog to workspace `.vscode/vsplotter.json`, merges reserved `__dashboards__` / `__templates__` maps (not as preset arrays), includes loaded workspace dashboards/templates, and exports **Saved Plot Settings** / **Saved Grid Settings** tree presets under the empty pattern `""` (plain `toJSON()` objects) so they round-trip like on main.
- **Dashboard match / folder filter**: Invalid `match` regexes warn instead of crashing Open Dashboard; folder filters use a path-separator boundary so `/ws/data` does not match `/ws/data2`.
- **Dashboard delete order**: Unregistering a dashboard updates `.vscode/vsplotter.json` before deleting the HTML file.
- **New Dashboard from Template**: Requires an open workspace folder (no longer defaults the save dialog into the extension install tree).
- **transitions / region widths**: Consecutive `NaN` samples no longer emit spurious transitions; `regions`/`maxDwell` widths use the same forward-interval semantics as `dwell`.
- **Dashboard webview lifecycle**: Clearing/re-rendering destroys uPlot charts, disconnects `ResizeObserver`s, and tears down AG Grid instances; overlapping file-switch / live-refresh renders use a generation token so stale RPC results are dropped.
- **Dashboard template interpolation**: `{{file.*}}` / `{{data.headers}}` values are HTML-escaped before `innerHTML` insertion; timing gates fail closed when no finite X exists; annotation eval errors are surfaced in the widget.
- **Duplicate Dashboard tree race**: Writing `__dashboards__` (duplicate / register / delete) no longer races the `.vscode/vsplotter.json` file watcher into a second tree rebuild, which threw `Element with id dashboards::… is already registered`.
- **Enum legend preview**: Hovering an enumerated series now shows the string label with the index in parentheses (e.g. `PASS (2)`) in the live legend, matching axis tick labels — on both chart webviews and dashboard plots.
- **Dashboard layout**: The header is now a fixed bar over an independently scrolling body (no more content clipped under the top), and plots size to their container via a `ResizeObserver` (fixes the oversized right margin on full-width plots). Plot widgets no longer render a duplicate uPlot title.
- **HTML `<vsp-stat>` formatting**: The `format` attribute on `<vsp-stat>` is now applied (same decimal-places behavior as JSON `stat` widgets and `<vsp-check detail>`).
- **±σ control bands invisible**: Dashboard `sigmaBounds` defaulted to uPlot scale `y`, but single-chart plots use the shared `numeric` scale — the band plugin bailed out and drew nothing. Defaults to `numeric` now and falls back across `numeric`/`y` at draw time.
- **Grid pagination defaults**: `vsplotter.gridOptions.pagination` / `paginationPageSize` contribution defaults were still `true` / `100` after pagination was disabled in code (`false` / `100000`), so unset settings kept turning pagination on (including dashboard grids such as Signal Summary). Defaults now match `DEFAULT_GRID_OPTIONS`; dashboard grids also merge those same defaults before applying host settings.
- **Dashboard grid pagination**: Embedded dashboard grids no longer merge file-pattern auto-config grid presets (which often hard-code `pagination` / `paginationPageSize` in demo configs), so they follow `vsplotter.gridOptions.*` and optional widget `gridOptions` only. HTML `<vsp-grid>` now accepts `grid-options` / `user-options` JSON plus convenience `pagination` / `page-size` attributes.

### Changed
- **Feature Showcase template**: Gallery-style redesign with collapsible folds (start **open**; TOC **Expand all** / **Collapse all** via `data-folds`); chart layout demos for multi-Y, linked subplots (`subplots="grid"`), peer-run Temp overlay (`overlay-sources` over `run_001…004`), and a sample-plot-style signal grid (`Sin(x),Cos(x)|EnumTest` with enum tick labels); live PASS/WARN/FAIL recipe accents via CSS `:has()`; timing / limits / series / `src()` / `when` walkthrough. Check labels/details favor plain language over bare API names.
- **HTML report example**: `report.html` is now organized into numbered sections with headings and lead text so it reads like a deliverable document, and demonstrates condition counts, a ±2σ band, and an **Acceptance checks** section (an overall gate plus per-metric PASS/FAIL cards).
- **Deliverable-style HTML samples**: `report.html` and `split-report.html` gained a hero banner with a headline PASS/FAIL verdict, a KPI band, a sticky **table of contents** with jump links (plus per-section "back to top" links), CSS-counter section numbering, and a `@media print` rule that hides navigation in the exported PDF. All pure authoring — no new extension features.
- **Dashboard "Open in grid"**: Removed the redundant per-section grid link; the single toolbar button now handles both single-file and aggregate (multi-select) cases.
- **Dashboard CSV fallback picker**: When `files` / `match` / `glob` find nothing, the prompt is a multi-select workspace QuickPick (checkbox UI, same pattern as plot/grid/overlay pickers). If the workspace has no data files (or you choose **Browse folder…**), you pick a folder to scan, then multi-select CSVs under it — avoids the native multi-file open dialog, which often cannot multi-select in remote/simple UI.
- **New Dashboard from Template manifests**: Every non-blank starter (Gate Card, Run Report, Split Run, Finance, Feature Showcase) keeps or restores `{{EXTENSION}}` sample `files` so scaffolding opens against bundled CSVs out of the box — including `source=` bindings to `telemetry.csv` / `process.csv` / `sampledata.csv`. **Blank** still uses workspace `match` only.

### Documentation
- **Dashboards user guide**: [`docs/html-dashboards.md`](docs/html-dashboards.md) is the comprehensive dashboards doc — HTML templates first (tag reference, layout patterns, full report examples), plus sections for JSON widgets and JS hooks (`api` / `ui`), shared config/modes (`sections` / `composite` / `source`), and the expression language; linked from the README Dashboards section. Updated for Open as Dashboard, embedded manifests, field-level JSON merge, `__templates__`, bundled starters (including Gate Card, Feature Showcase, and Finance Dashboard), and declarative **`limits`** / `LimitSpec` (HTML attrs, JSON, hooks).
- **Layout patterns**: New authoring recipes in the dashboards guide for a sticky **table of contents** (jump links via section `id`s + `scroll-margin-top`), a **hero banner + KPI band**, **auto-numbered sections** via CSS counters, and **gate / recipe cards** (check↔plot); the full report example now mirrors the upgraded `report.html`.
- **Sample workspace dashboards**: `data/.vscode/vsplotter.json` now includes a `__dashboards__` section (signal, equities, runs, overlay, sections, split-run composite) with JSON widgets plus HTML/JS examples under `data/.vscode/dashboards/` and sample CSVs in `data/runs/` / `data/split/`.
- **Config schema**: [`schemas/vsplotter.json`](schemas/vsplotter.json) documents reserved `__dashboards__` (map of `DashboardDef` + widget types, including `sections`/`composite` and widget `source`) and `__overlays__`, so `.vscode/vsplotter.json` validates in the editor instead of treating those keys as file-pattern plot/grid arrays.

## [1.9.0] - 2026-07-02

### Added
- **Live plot refresh**: Open charts reload from disk via toolbar **Refresh** or **VSPlotter: Refresh Plot**. **`vsplotter.liveRefresh.enabled`** (default on) watches data files and throttles automatic plot/grid updates (`liveRefresh.throttleMs`, `liveRefresh.refreshGrids`, `liveRefresh.maxFileSizeMb`). Chart and grid toolbar **Live** toggles override per panel; grid-linked charts replot when the source grid reloads; overlay plots refresh when any overlay file changes.
- **Grid column type overrides**: `userOptions.columnTypes` in `.vscode/vsplotter.json` grid presets (and workspace setting `vsplotter.gridUserOptions.columnTypes`) overrides inferred number/text types after parse. Keys are exact column names or regex patterns (regex only when the key is not an exact header and contains metacharacters like `^` or `.*` — plain names with dots such as `C1.234` stay literal). Merge order is workspace defaults → global `""` presets → file-pattern presets → explicit saved grid. Auto-config presets merge options silently; the grid tab title stays the filename unless you open an explicit saved grid entry. Opening a grid from a file now auto-applies matching grid presets (filters, visibility, column types, etc.), not only when clicking a saved grid tree entry.
- **First-class datetime X columns**: ISO dates (e.g. `2004-09-01`), common timestamps, and epoch numeric columns can drive uPlot **time axes** (Unix seconds internally) instead of category/enum indices. Workspace setting **`vsplotter.datetimeColumns.enabled`** (default on) gates auto-detection; per-plot **`xColumnType`** (`auto` | `datetime` | `text` | `number`) and **`datetimeTimezone`** (`utc` | `local`) override in chart **Settings → Data**, **Edit Plot Settings**, and `.vscode/vsplotter.json`. Unsorted datetime X is sorted before plotting; overlay interpolate alignment works on parsed time values.
- **Plots sidebar — subplot layout**: Saved plot nodes with 2+ Y columns show the current layout as a description and a layout-specific icon (single-file plots). Use the inline **Subplot layout** submenu (horizontal, vertical, grid, none, or workspace default) to update `subplots` in saved JSON—the same field as **Edit Plot Settings** and the chart **Settings → Layout** tab.

### Fixed
- **Live plot refresh — grid-linked plots**: Charts created from an open grid now replot when the source grid reloads from a file change; the chart **Live** toggle controls whether each grid-linked plot follows those updates.
- **Live plot refresh — grids**: Grid toolbar **Refresh** / **Live** toggles (same per-panel override semantics as charts).
- **Chart Settings — column label text**: The Data tab X/Y pickers no longer use a native `<select>` for the X column (VS Code webviews could render garbled labels such as `Hig.h` or `Close.TEst..` when the data field and `headerName` differ). X is now a radio list like Y checkboxes, with full `headerName` text and hover tooltips.
- **Plots sidebar — subplot layout label**: Tree descriptions like `default (vertical)` now refresh when `vsplotter.openInSubPlots` changes or when subplot layout is updated from chart/edit settings (recomputed on each tree render).
- **Subplot Y-axis labels**: Grid, vertical, and horizontal subplots now show each panel’s own Y ruler label (and grouped panels show only that group’s columns), instead of repeating the combined full-chart numeric axis title on every subplot.
- **Plots sidebar tree IDs**: File and plot nodes now use section-scoped `TreeItem.id` values (e.g. `explorer::…` vs `saved-plots::…`) so the same CSV path can appear under **File Explorer** and **Saved Plots** without triggering VS Code’s “Element with id … is already registered” error.

### Changed
- **Live plot refresh**: File watchers now **throttle** reloads (steady cadence during streaming) instead of debouncing until writes pause; chart webviews reuse the existing uPlot instance via `setData` on compatible updates. **`vsplotter.liveRefresh.enabled`** defaults to **on**.
- **File Explorer refresh button**: The sidebar refresh control now switches to cancel while a workspace scan is in progress, instead of showing separate refresh and cancel buttons.
- **Incremental File Explorer Refresh**
  - File watchers now add/remove individual files instead of rebuilding the entire tree
  - Folder ancestor chains are created/pruned automatically on file add/delete
  - Expansion state preserved across refreshes via stable `TreeItem.id`
  - `.vscode/vsplotter.json` changes are watched per-workspace and auto-reload configs
  - `syncFileMetadata()` re-attaches saved plots and grid settings after any tree rebuild
  - Fixed bug: `_fileItemMap` was never cleared on rescan (stale entries for deleted files)

## [1.8.1] - 2026-04-06

### Fixed
- **Saved plot / create plot from saved settings — grid `nameBase_preset` columns**: Saved settings that reference **grid-only** derived columns (`Price_delta`, `Temp_abs`, **`<Row>_delta`**, etc. from **Add derived column…**) failed **Create new plot from saved settings** because **`appliesTo`** required those synthetic names in the CSV header line. The extension now recognizes **`source_preset`** names (same preset ids as the grid: **delta**, **diff**, unary **log**…**tan**, **min**…**std**), resolves **physical** CSV columns to the **source** field, parses those columns, and **hydrates** the derived series with the same built-in transforms as plot-side **`applyPlotComputedSeriesTransform`**. If a CSV literally contains a column with the same name as a synthetic derived key, that **literal** column is used. All-undefined columns are still treated as **numeric null** before hydration. **`<Row>_delta`** is covered by the generic **`&lt;Row&gt;` + `_delta`** rule. **Single combined charts** still **sanitize** saved `opts.series[].scale` and merge **`opts.scales.y` into `numeric`** when needed. Multi-file **overlay** column checks use the same **physical** key resolution.

## [1.8.0] - 2026-04-05

### Added
- **Sample overlays** (`media/data/vsplotter.sampledata.comprehensive.json`): Top-level **`__overlays__`** with two saved overlays on **`media/data/overlay_align_dense.csv`** and **`media/data/overlay_align_sparse.csv`** (shipped under **`media/data/`**) — same **`X`** / **`Signal`** columns, different X grids — demonstrating **`overlayAlignMode`: `interpolate`** vs **`index`**. Paths are absolute (devcontainer-style **`/workspaces/vsplotter/...`**); use your VSIX install **`…/extensions/.../media/data/…`** paths when importing elsewhere.
- **Workspace default overlay alignment**: New setting **`vsplotter.defaultOverlayAlignMode`** (`interpolate` | `index`, default `interpolate`) — used when a multi-file overlay’s saved JSON **omits** `overlayAlignMode`. Per-plot `overlayAlignMode` still overrides. **`createOverlayPlotInfo`**, tree tooltips, the overlay wizard, and chart **Settings → Data** respect it; the webview receives the resolved default for the overlay alignment control.
- **Multi-file overlay alignment**: Optional `overlayAlignMode` on overlay plot settings — **`interpolate`** (default when omitted) merges files on a sorted union of **numeric X** with **linear interpolation** per series (`null` outside each series’ X range; no extrapolation); **`index`** keeps the legacy behavior (first file’s X, row-aligned Y, with padding/truncation when lengths differ and console hints when X columns diverge). Chart **Settings → Data**, **Edit Plot Settings → Overlay alignment**, and `.vscode/vsplotter.json` / `__overlays__` support the field; JSON schema documents it. If interpolation is impossible (no usable numeric X), the extension falls back to index mode and warns.
- **Grid-linked chart Settings**: Charts opened via **Plot** from a grid table stay linked to that grid. The chart **Settings** dialog lists **currently displayed grid columns** (with header labels), hides the chart **Computed columns** block (grid formulas stay in the grid), and **Save** re-extracts data from the live grid (`forEachNodeAfterFilter` + valueGetters) so filters and computed columns match plotting again from the grid. If the source grid panel is closed, column refresh and save show a clear error instead of falling back to CSV-only headers.
- **Plot/grid computed expressions**: Shared TypeScript helpers (`compilePlotComputedExpr`, `compileGridValueGetterExpr`, `extractPlotComputedExprReferences`, `buildDependsOnFromExpr`) power **Edit Plot Settings** (unified Add flow: Expression vs Source; expression path validates and prefills **dependsOn**) and a **chart/grid webview bridge** (`analyzePlotComputedExpr` / `plotExprAnalyzed`) so the computed-column modal shows compile errors, warnings for unknown refs, and syncs **dependsOn** when enabled. The modal adds **Ctrl+Space** / **Cmd+Space** and **`@`** autocomplete for columns and snippets.
- **Grid context menu — Hide Column**: Right-click a column **header or cell** to hide the column (updates column state and the sidebar checkbox); show it again from the sidebar like other columns.
- **Grid context menu — Hide Other Columns**: With one or more plot-selected columns, hide every **other** leaf column so only the selection stays visible (inverse of **Hide Selected Columns**); sidebar visibility checkboxes and plot selection stay consistent.
- **Sample data**: `media/data/vsplotter.sampledata.comprehensive.json` includes an **AG Grid** saved-settings example with extra columns whose `valueGetter` strings match built-in grid formula presets (delta vs displayed order, unary transforms, min/max/mean/std over filtered rows), plus **AG Grid: several computed columns (simple valueGetter expressions; plot-from-grid)** — five expression-style computeds (`Cmp_*`) alongside `X`, **Sin(x)**, and **Cos(x)** for exercising multi-column plot-from-grid.
- **Plot settings → Axes tab**: Placeholders and short hints for Label, Scale key, and Stroke; card titles **Axis 0 (X)** / **Axis n (Y)**; notes that the legend follows **Series** labels and that with subplot groups the shared bottom title can be set on **Axis 0** or the first **Series** row.
- **Plot settings: Select all / Unselect all columns**: On the chart **Settings** dialog **Data** tab, Y-axis checkboxes have **Select all** and **Unselect all**. When subplot layout uses **Subplot groups**, each group row has the same actions for its Y checkboxes. Saving with no Y columns selected now persists an empty Y list when headers are present (was previously ignored).
- **Edit Plot Settings → Overlay files**: For saved overlay plots, the quick-pick editor includes **Overlay files** to reselect two or more workspace CSV/JSON files (each must contain the current X and Y columns).
- **Overlay plot persistence**: Creating an overlay from **VSPlotter: Overlay Plot from Multiple Files** now saves it under **Saved Plots → Overlays** and **Saved Plot Settings**, and registers it for **Save Auto-Plot Configuration** under the reserved JSON key `"__overlays__"` (array of objects with `overlayFiles`, `x`, `y`, optional `opts`).
- **Open Saved Overlay Plot** command (`vsplotter.openOverlayPlot`) for tree items and scripting; **Create new plot from saved settings** opens overlays directly when the saved settings include `overlayFiles`.
- **Edit / Duplicate / Delete / Copy JSON** context menu support for overlay tree items (`overlayPlot`).
- **Plot settings dialog in the chart webview**: Toolbar button **Settings** (gear) opens a tabbed modal (Data, Layout, Series, Axes, Scales, Legend / Cursor, Advanced JSON) styled like the grid column editor, with Codicons and VS Code theme variables. **Save** updates saved plot entries the same way as **VSPlotter: Edit Plot Settings**, then reloads the chart in the same panel. **Cancel** discards changes. Overlay plots use the first overlay file for column headers when picking X/Y columns.
- **`createPlotInfo(..., skipTreeAdd)`**: Optional flag to build `PlotInfo` without calling `plotTreeDataProvider.addItem` (used for in-place webview refresh after saving settings from the chart).
- **`SavedPlotsRootItem.findOverlayPlotItemBySettingsJson`**: Locates an overlay tree item by settings JSON for shared save logic.
- **Plot computed columns and transforms**: Synthetic series live under **`plotComputedColumns`**: each definition uses **`expr`** *or* **`source`**, plus optional **`transform`**: **`diff`** (alias of **`delta`**), unary **`log`**, **`log10`**, **`log1p`**, **`sqrt`**, **`abs`**, **`exp`**, **`sin`**, **`cos`**, **`tan`** (radians), **`min`** / **`max`** / **`mean`** / **`std`** (constant series: global min, max, mean, or population std over finite values). The synthetic id prefix defaults to **`__vp:`** and is configurable via VS Code **`vsplotter.plotComputedColumnPrefix`** (must be non-empty) or per-plot **`plotComputedColumnPrefix`** in JSON. **Y** delta/diff uses a leading **`0`** (not `null`) so uPlot Y auto-scale and ticks stay sane when X is not delta; **X** delta/diff still omits the first chart row. **Edit Plot Settings** and the chart **Settings** dialog expose these; **Overlay** validation uses raw column dependencies. **Grid** column editor **Formula preset** and column context menu include the same built-in transforms: **delta** / **diff** (display order), unary **log** through **tan**, and **min** / **max** / **mean** / **std** (constants over **filtered** visible rows). JSON schema documents **`PlotComputedColumnDef`**.

### Changed
- **Saved Plots → Overlays**: Opening an overlay from **Saved Plot Settings** (template) or **Open** now registers it under **Saved Plots → Overlays** and `__overlays__` like the multi-file overlay command; saving chart settings also adds that entry when it was missing (e.g. template-only workflow).
- **Saved Plot Settings — Overlays folder**: Overlay templates are grouped under **Saved Plot Settings → Overlays**, matching **Saved Plots → Overlays**.
- **Saved overlay templates**: Under **Saved Plot Settings**, multi-file overlays are stored as **`overlayTemplate`** settings **without `overlayFiles`** (no absolute paths). Clicking a template runs the same **pick 2+ files** flow as creating a new overlay from settings; **Saved Plots → Overlays** still reopens using concrete paths. **Edit Plot Settings** on a template offers alignment (not file paths); saving a chart opened from a template updates both the template and any matching Saved Plots / `__overlays__` entry by column fingerprint.
- **Multi-metric overlays**: Multi-file overlays support **`subplots`** and **`subplotGroups`** when there are **two or more Y columns**—each subplot stacks the same metrics across files (plot Settings **Layout**; **Edit Plot Settings** quick pick). Chart **Settings → Data** adds **Overlay files** (**Add files…** / **Remove**, minimum 2 files) with column checks. Saved `PlotSettings` preserve subplot fields on overlay round-trip. Shared‑scale overlay panels (multiple Y metrics in one group) use one Y axis; enum tick parity across overlay files is not in this release.
- **Bundled sample assets**: `sampledata.csv`, `overlay_align_*.csv`, and `vsplotter.sampledata.comprehensive.json` now live under **`media/data/`** (commands and docs point at the new paths).
- **Grid — column selection**: **Shift+click** a column **header** or sidebar **name label** to add every **visible** column from the previous non-Shift click through the clicked column to the plot selection (same selection used for **Plot**; range order follows displayed grid columns). **Clear Selected Columns** resets that anchor. Context menu **Copy Selected Columns**, **Hide Selected Columns**, **Hide Other Columns**, and **Delete Selected Columns** apply to the current plot selection (right-click column only sets focus for **Edit** / **Add derived column…** / insert position). **Delete** still affects only computed or copied columns in that selection. Column copies insert after each source column with correct placement in nested **columnDefs** groups.
- **Grid context menu — derived columns**: Built-in transforms are grouped in an **Add derived column…** flyout (saves vertical space). Choosing one inserts a new column named `columnName_preset` (e.g. `Temp_log`, or `Temp_log_2` if needed) immediately to the right of the column you opened the menu from (**header or cell**); the source column is unchanged. (**Edit Column Settings → Formula preset** still edits the selected column in place.)
- **Overlay auto-title**: When X is the built-in `<Row>` column, the default overlay title is `Overlay: …` (Y columns only), matching single-file plots that omit `vs <Row>`.
- **Sample plot** (`VSPlotter: Show Sample Plot` / `Ctrl+Alt+D`): Y columns **Sin(x)**, **Cos(x)**, and **EnumTest** with **vertical** subplots and **subplot groups** `[["Sin(x)","Cos(x)"],["EnumTest"]]` so the demo shows grouped panels plus **string/enum** tick labels on the second panel. Saved `opts` include series styling and legend/cursor (axes/scales come from `toPlotOptions`). Schema examples, `schemas/vsplotter.json`, and `media/data/vsplotter.sampledata.comprehensive.json` are aligned; sample grid presets still include **EnumTest** where relevant.
- **Plot computed column evaluation order**: Synthetic columns now evaluate in topological **column-major** order—each column is fully materialized and its **`transform`** applied before any later column runs. **`params.getValue`** / **`expr`** chains therefore see **post-transform** values (e.g. **`mean` / `std`** broadcast series), enabling **μ ± 2σ**-style bands from dependent **`expr`** columns. **Breaking:** chained columns that used **`getValue`** on a dependency with **`delta` / `diff`** (or other transforms) previously saw **pre-transform** staging values; they now match the final plotted series.

### Fixed
- **Grid — Show / Hide All vs plot selection**: Unchecking **Show / Hide All** hid columns so header highlights disappeared, but **`selectedColumns`** and sidebar **selected-label** styling stayed set. After bulk or per-column visibility changes (and column quick-filter hides), plot selection and the Shift+click anchor are pruned to **currently displayed** columns and the UI is refreshed.
- **Plot delta/diff Y-axis**: Built-in **delta**/**diff** now pads the first sample with **`0`** instead of **`null`** so uPlot Y auto-scale and ticks stay stable when Y uses the transform and X does not; X-axis delta/diff still drops the first chart row for correct step alignment.
- **Grid delta/diff preset**: **Add derived column…** / **Formula preset** **delta**/**diff** (display order) now returns **`0`** for the first visible row instead of **`null`**, matching plot-side Y delta and avoiding a null leading value when plotting from the grid.
- **Chart Settings → Scales tab**: The UI always seeded and edited a `y` scale, but single-chart and grouped-subplot layouts use uPlot’s shared **`numeric`** scale for non-enum Y series, so min/max/auto had no effect. The Scales tab now uses **`y` vs `numeric`** to match the current layout (overlay and ungrouped subplots → `y`; single plot and grouped subplots → `numeric`), migrates the other key into the active one, and adds scale cards for **enum Y columns** on single charts when `enumLabels` are present.
- **Grid-linked chart Settings column names**: The Data tab and other Settings tabs (Series card titles, default series labels, subplot group checkboxes) now prefer each column’s **`headerName`** from grid `columnDefs` (with flattened `children` groups), not only AG Grid’s runtime `getColDef()`, so labels like `|sin − cos|` appear instead of the internal `field` key (`Cmp_abs_sin_minus_cos`).
- **Grid context menu — Add derived column…**: The flyout was only enabled when the menu was opened from a **column header**; a body-cell right-click left no column id, so the submenu stayed disabled and looked broken. The menu now resolves the column from **header or data cells** (`ag-header-cell` / `ag-cell`). The flyout also toggles on **click** (in addition to hover) for touch and click-to-open.
- **Grid context menu — Delete Column**: Deleting a column had no visible effect because AG Grid did not always apply in-place `columnDefs` mutations when the **array reference** was unchanged; `setGridOption('columnDefs', …)` now passes a **new array** (`slice()`). Removal walks nested **`children`** groups so the header `col-id` matches. Confirmation and errors use an in-webview **modal** instead of `window.confirm` / `alert`, which VS Code’s sandboxed webview **blocks** (`allow-modals` is not set).
- **Computed column editor (chart / grid)**: Opening the shared modal called a non-existent `chartTransformSelectOptionsHtml` method; the presets module exposes `chartTransformSelectOptionsHTML`, which threw and blocked the dialog. The call now matches the correct name.
- **Overlay plot title vs columns**: Changing X or Y on a saved overlay left the previous auto-generated `Overlay: … vs …` title in `opts` because the first render bakes it into settings. Column changes now refresh that title only when it was blank or still matched the auto title for the **previous** columns; a customized title is kept.
- **Subplot groups + multiple enum Y columns**: A grouped subplot panel with two (or more) string/enum Y series omitted enum tick metadata (`enumAxisConfig` was only set for a single enum column), and the chart webview always wired enum formatting to `axes[1]` / scale `y` even though grouped panels use each column name as its scale. Panels now carry `enumAxisConfigs` for every enum column in the group, and the webview applies label conversion per scale like the single-chart path.
- **Plot settings column changes**: Changing X or Y from the chart webview or **Edit Plot Settings** left stale `opts.axes`, `opts.scales`, and misaligned `opts.series`, which broke axis/scale keys and legend labels relative to the data. Saves now call `realignPlotSettingsAfterColumnChange` to drop axes and scales (rebuilt in `toPlotOptions`), remap series styling by matching Y column names, and prune invalid subplot groups. Plots that never had saved `opts` skip series remapping and only strip stray `series` / `axes` / `scales` from the incoming draft.
- **Chart plot settings dialog**: Series, Axes, Scales, and Legend/Cursor tabs are always available (removed “light” mode that hid them until **Advanced** had JSON). **Save** may persist structured `opts` from those forms even for plots that previously had no saved `opts`; clear unwanted keys in **Advanced** or delete `opts` in saved JSON if you want the extension to rebuild defaults.
- **Grid webview scrolling**: `grid.html` used `body` centering and `#top-layout { height: 100vh }` above the info bar, so content could extend past the panel without a proper scroll region. The page now fills the webview with a flex column, `min-height: 0` on the main row, and `overflow: auto` on `#grid-container` (and horizontal overflow on the sidebar and info bar when needed).
- **Chart webview toolbar vs plot height**: After restoring `main`-style scrolling, `#chart` still used `height: calc(100% - 10px)` (full body height), so the plot competed with the info bar and the top could look clipped when the panel was short; the toolbar row also stayed on one line, so **Settings** and export actions could sit outside the useful horizontal scroll width. The body is now a column flex with `min-height: 100%`, `#chart` grows only in the remaining space (`flex: 1`), and the info bar / export toolbar wrap. Single-plot `ResizeObserver` sizing again uses `offsetWidth` / `offsetHeight` to match `createSinglePlot`.

## [1.7.1] - 2026-03-26

### Fixed
- **PlotSettings hydration**: Added `PlotSettings.fromJSON()` so rehydrating from `toJSON()` / config objects always passes `subplots` and `subplotGroups`. Auto-apply config, **Edit Plot Settings → Save**, and **Duplicate Plot Settings** use it; **Plot from Grid** forwards optional `subplots` / `subplotGroups` from the webview when present.
- **Duplicate plot settings**: `VSPlotter: Duplicate Plot Settings` now copies `subplotGroups` into the new `PlotSettings` (same gap as auto-plot load previously had).
- **Grid summary statistics labels**: The statistics panel now lists columns in the same order as the loaded grid data and uses AG Grid `headerName` when set, so labels match the column headers shown in the grid (e.g. “Sine” vs `Sin(x)`).
- **Grid column regex toggle**: After loading grid `userOptions` (saved settings, auto-config, or JSON), the webview no longer calls `toggleRegexMode()`, which was flipping the regex button and disabling regex even when `columnFilterRegex` was `true`. Dependent UI (whole-word toggle) is synced without toggling regex.
- **Auto-plot subplot groups**: Applying `.vscode/vsplotter.json` (or imported auto-plot JSON) now passes `subplotGroups` into `PlotSettings`; previously only `x`, `y`, `opts`, and `subplots` were read, so grouped subplot layouts from config were ignored.
- **Grid pagination**: Removed client-side logic that turned on pagination (500 rows/page) for datasets over 10K rows whenever `pagination` was `false`. That condition treated “pagination off” as “please enable pagination”, so large grids ignored `vsplotter.gridOptions.pagination`, `paginationPageSize`, and per-file grid JSON. Pagination now follows settings and merged options only.
- **Subplot groups X-axis**: Grouped subplots no longer reuse `opts.axes` / `opts.scales` from the full-chart options inside `toPlotOptions`, so a stale bottom-axis label (often `<Row>`) no longer overrides the real X label and first legend entry; axes are recomputed per group from `x` and rebuilt `series`.

## [1.7.0] - 2026-03-26

### Added
- **Keyboard Shortcuts** (`Ctrl+Alt` on all platforms, conflict-free with VS Code defaults)
  - `Ctrl+Alt+P` — Create Plot from active file, or plot selected columns when a grid is focused
  - `Ctrl+Alt+G` — Create Grid Table from active CSV/JSON file
  - `Ctrl+Alt+O` — Overlay Plot from Multiple Files
  - `Ctrl+Alt+D` — Show Sample Chart
  - `Ctrl+Alt+T` — Show Sample Grid Table
  - `Ctrl+Alt+R` — Refresh File Explorer
  - Shortcuts fall back to the active editor when invoked without a file argument
- **Resizable Grid Sidebar**
  - Drag handle between sidebar and grid to resize the controls pane
  - Collapse/expand (☰) preserves the user's resized width
- **Plot from Grid Shortcut**
  - New `VSPlotter: Plot Selected Grid Columns` command
  - `Ctrl+Alt+P` is context-sensitive: plots selected columns when a grid panel is active
- **Subplot Groups**
  - Group Y-axis columns into subplot panels where each group shares one subplot
  - Each group renders identically to a `subplots: "none"` plot for those columns
  - Global continuous color indexing across groups
  - Configurable via JSON (`subplotGroups` field) or interactive Quick Pick in Edit Plot Settings
  - Ungrouped columns automatically go into a catch-all panel

### Changed
- **Progressive Grid Loading**
  - Large datasets (>50K rows) now load progressively: the grid appears immediately and rows stream in with a live progress indicator ("Loading X of Y rows...")
  - Uses AG Grid's `applyTransaction` API to add rows in 10K-row batches without blocking the UI
- **Overlay Plot Legend Disambiguation**
  - Iterative path disambiguation: progressively adds parent directory segments until all labels are unique (e.g. two `output/file` → `run1/data/output/file` vs `run2/data/output/file`)
  - Overlay file-info bar now shows "N files overlaid" with a tooltip listing all full paths on hover
- **Grid Sidebar UX**
  - Long column labels truncate with ellipsis and show full name on hover
- **PlotInfo API**
  - `filename` field replaced with `filenames` (string array) to support multi-file overlay plots

## [1.6.0] - 2026-03-18

### Added
- **Chart Export**
  - Copy chart to clipboard as PNG image directly from the plot panel
  - Save chart as PNG file via file dialog
  - Works with single plots and subplot layouts

- **Custom CSV Delimiter Support**
  - Auto-detect delimiter from file content (comma, tab, semicolon, pipe)
  - New `vsplotter.csvDelimiter` setting to override delimiter manually
  - Full support for TSV files and European-style semicolon-delimited files

- **Multi-File Overlay Plot**
  - New command `VSPlotter: Overlay Plot from Multiple Files`
  - Select 2+ files and overlay their data on a single chart
  - Series labeled with filename prefix for easy comparison

- **Summary Statistics Panel**
  - Collapsible statistics panel in grid view showing per-column metrics
  - Displays Count, Nulls, Min, Max, Mean, Median, and Std Dev for numeric columns
  - Null values highlighted in the statistics table

- **Edit Plot Settings UX Improvements**
  - Y-axis columns are now pre-selected when editing existing plot settings, making it easy to add or remove columns without re-selecting from scratch
  - New `vsplotter.autoOpenAfterEdit` setting (default: `true`) automatically opens a plot window with the updated settings after saving

### Changed
- Bumped version to 1.6.0
- **Grid Performance Optimizations for Large Files**
  - Debounced row and column filter inputs (200ms) to prevent excessive re-rendering during typing
  - Debounced cell class rules preview (300ms) with row sampling (max 10,000 rows) for instant feedback
  - Pre-compiled `cellClassRules` functions once per rule instead of per-cell-render
  - Auto-enabled pagination (page size 500) for datasets exceeding 10,000 rows
  - Increased default `rowBuffer` from 10 to 20 for smoother scrolling
  - Large CSV files (>5MB) now automatically use streaming incremental parser to reduce peak memory usage

## [1.5.0] - 2025-11-11

### Added
- **Advanced Grid Filtering and Column Management**
  - Row and column filter text settings (`rowFilterText`, `columnFilterText`) with regex, case-sensitive, and whole-word matching support for column search.
  - Visible columns configuration (`visibleColumns`) to control which columns are shown when opening a grid
  - AG Grid Filter Model API support (`columnFilters`) for per-column filtering
  - Column filter UI controls with VS Code-style codicon toggle buttons for regex, case sensitivity, and whole-word matching
  - Grid Context menu with various actions

- **Cell Styling and Class Rules**
  - Interactive column class rules editor with color-preview dropdown
  - Additional color-based cell style aliases: `cell-green`, `cell-red`, `cell-blue`, `cell-yellow`, `cell-orange`, `cell-purple`, `cell-pink`, `cell-cyan`, `cell-gray`, `cell-lightgreen`, `cell-lightblue`, `cell-lightgray`, `cell-darkred`
  - Grouped class names with identical styles in the dropdown for easier selection
  - Real-time preview showing how many cells match each rule
  - Support for full JavaScript expressions in `cellClassRules` including regex, functions, and access to other columns via `params.data`

- **Column Editor and Management**
  - Column settings editor with tabbed interface (Properties and Class Rules tabs)
  - Editable column properties: field, headerName, width, valueGetter formula, sortable, editable, resizable, cellDataType
  - "Copy Column" context menu action to create multiple views of the same data with different formatting
  - "Insert Custom Column" to create computed columns with JavaScript formulas
  - "Delete Column" to remove computed or copied columns
  - Field dropdown populated from available data columns
  - Auto-sync of display name when changing field selection
  - Support for custom column formulas with access to `params.data.ColumnName`, `params.getValue()`, `Math.*`, etc.

- **Grid Settings Management**
  - "Load Settings from File", "Copy Settings to Clipboard", and "Save Settings to File" buttons with codicons
  - Works offline in standalone mode and integrates with VS Code file picker/clipboard in extension mode
  - Settings properly serialize computed columns and class rules as strings for JSON export

- **Display Name Support**
  - Custom `headerName` values now reflected in sidebar checkbox labels, X-axis dropdown, plot legends, plot titles, and axis labels
  - Plot commands use display names instead of field names for better readability
  - Tooltip and tab titles show custom display names

- **UI/UX Improvements**
  - Theme-aware tab icons: blue codicons (graph and table) for dark theme, gray for light theme
  - Expandable row search input matching column search styling
  - Filter toggle buttons use VS Code codicon style with active state highlighting
  - Context menu with proper opacity for standalone HTML mode
  - Codicons added to "Autofit" and "Plot" buttons for visual consistency

- **TypeScript and Schema Support**
  - TypeScript definitions for all AG Grid filter types: `TextFilterModel`, `NumberFilterModel`, `DateFilterModel`, `SetFilterModel`, `CombinedFilterModel`
  - Enhanced JSON schema with comprehensive examples for `GridOptions`, `columnDefs`, `cellClassRules`, and all new user options
  - IntelliSense support for all grid configuration options

### Changed
- Added Grid Settings to plotTreeDataProvider (VSPlotter Plots tree)
- Column filtering now operates only on visible column text (headerName) instead of including field names

### Fixed
- Grid now correctly displays fields with "." in header name
- Grid correctly detects numeric vs text data for proper filtering

## [1.4.0] - 2025-11-04

### Added
- New setting `openInSubPlots` to display multiple Y-axes as separate stacked subplots with synced cursors and X-axis zoom (defaults to shared y-axis)
- Explicit width and height options in the plot settings editor for easy dimension control
- File info label to chart webview to display file path

### Changed
- Charts automatically resize when the webview panel is resized using ResizeObserver for proper VSCode webview support
- Non-enumerated Y-axes are now consolidated into a single axis with comma-separated labels for cleaner visualization
- Axis configuration logic moved from HTML to TypeScript for better testability and maintainability
- Plot title and axis labels now scale responsively with the panel size for optimal readability
- File parsing now happens in parallel with plot selection dialog for improved performance

## [1.3.0] - 2025-10-27

### Added
- Support for opening multiple plots at once for a single file
- New setting `retainPlotContextWhenHidden` to control whether plot webviews retain context when hidden (defaults to true)
- New setting `retainGridContextWhenHidden` to control whether grid webviews retain context when hidden (defaults to true)
- New setting `defaultOpenAllPlotsMax` to configure the maximum number of plots to automatically open without prompting (defaults to 4)
- Edit plot settings command: Right-click any saved plot to modify its X/Y axis configuration, title, or uPlot options
- Duplicate plot settings command: Easily create variations of existing plot settings with automatic naming

### Changed
- When opening saved plots, if there are more than `defaultOpenAllPlotsMax` plots, a multi-select dialog will appear to choose which plots to open
- Updated plot panel creation to use configurable context retention settings

## [1.2.0] - 2025-10-21

### Added
- File Explorer Include and Exclude patterns to settings UI
- Enhanced file filtering capabilities for better workspace organization
- Restored Saved Plots view under File Explorer in Tree View

### Fixed
- Automatic row number computation fixed

## [1.1.0] - 2025-10-21

### Added
- Auto-Plot Configuration Support
  - Save and load auto-plot configurations to/from JSON files
  - Automatic plot generation based on file patterns and saved settings
  - Support for `.vscode/vsplotter.json` configuration files in workspace
- File Explorer Integration
  - Added File Explorer to VSPlotter Plots tree view
  - Automatic file discovery and organization
  - Support for auto-refresh when files change (configurable)
- Enhanced Settings Management
  - New "Open Settings" command for quick access to VSPlotter configuration
  - Improved settings organization and accessibility
- Incremental CSV Parsing
  - Better performance for large CSV files
  - Improved memory usage and parsing speed
- Enhanced User Experience
  - Better contrast for uPlot drag selection
  - Improved chart webview organization
  - Disabled pagination by default for better performance

### Changed
- Moved chart webview to dedicated `chart.html` file for better organization
- Cleaned up grid HTML and plot logic for improved maintainability
- Updated default grid options for better performance

### Fixed
- Fixed unnecessary parsing in `vsplotter.createNewChart` command
- Better error handling and user feedback

## [1.0.0] - 2025-07-05

### Added
- Added usage examples and walkthrough
- Added automatic row num column

### Changed
- Updated default user grid options

### Fixed
- Fixed width of sidebar

## [0.6.1] - 2025-04-18

### Added
- Significantly improved grid performance and configuration options.

## [0.6.0] - 2025-04-09

### Added
- Support for creating AG Grid Tables from CSV files.
- New commands to generate grid table directly from the extension.

### Changed
- Updated commands to include AG Grid functionality.
- Added "delete all" functionality in VS Plotter Tree View

## [0.5.2] - 2024-10-03

### Fixed
- Fixed bug where '0' was being replaced with null when coverting strings to numbers

### Changed
- Allow selection of the same column for X and Y
- Removed .json extension from default file extensions (can still be added manually in settings)
- Updated 'plot.html' file to use equivalent parsing logic to extension

## [0.5.1] - 2024-09-20

### Fixed
- Fixed typo in README 
- Added missing file extension settings

## [0.5.0] - 2024-09-20

### Added
- Enhanced TreeView user interface for plot customization
- Configuration settings for default plot parameters

## [0.4.1] - 2024-09-06

### Fixed
- Fixed bug where files larger than ~50MB would not render correctly

## [0.4.0] - 2024-09-06

### Added
- Added support for JSON files
- Improved CSV parsing capabilities
  - Support for line breaks, quoted strings, and empty cells
- Continuous Integration (CI) pipeline
  - Automated unit testing using npm test

## [0.3.1] - 2024-09-04

### Added
- Added application Icon and repository URL for VSCode Extension Package Release

## [0.3.0] - 2024-09-03

### Added
- Tree view to display and manage plots
  - File nodes show all plots for a given CSV file
  - Plot nodes show individual plots within each file
- Context menu actions for tree view items
  - "Create Chart" action for file nodes
  - "Delete" action for both file and plot nodes
- Icons for tree view items
  - File icon for CSV files
  - Graph icon for individual plots
  - Trash can icon for delete action
- Click callback functionality on tree view items to open plots
- Improved error handling and user feedback

### Changed
- Refactored `createChart` command to handle both file explorer and tree view contexts
- Updated UI to integrate new tree view functionality

### Fixed
- Various bug fixes and performance improvements

## [0.2.0] - 2024-08-30

### Added
- Support for plotting multiple Y-axes against a single X-axis
- Custom plot creation dialog for selecting X and Y columns
- Enum support for non-numeric data columns
- Dark theme support for plots

### Changed
- Improved plot rendering and styling
- Enhanced CSV parsing capabilities

## [0.1.0] - 2024-08-29

### Added
- Initial release
- Basic CSV file parsing
- Simple line plot creation from CSV data
- Sample chart display functionality