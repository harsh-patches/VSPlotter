# Change Log

All notable changes to the "vsplotter" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [1.11.0] - 2026-10-10

### Added
- **Lazy CSV plots**: Standalone charts at or above `vsplotter.largeFiles.lazyGridThresholdMb` keep a byte-offset index instead of the full series. The first paint is still the min/max envelope (`plot.maxRenderPoints`), read in the background with a progress notification. Zoom re-reads exactly the rows in the x-window. Numeric Y with a numeric or datetime X (epoch s/ms, ISO, `datetimeFormat`) streams; text (enum) columns, computed formula columns, rolling σ, `median` reference lines, expression annotations, and any X/Y name that is not a CSV header use a full parse so the chart matches a small file. σ bands and reference lines use whole-file statistics. Chart **Save CSV** writes the rows inside the visible window.
- **CLI plot sidecars**: `vsplotter plot` on a large CSV writes columnar `plot-series/` chunks plus a small `index.html` in one pass over the file. Opening the file shows the envelope. `vsplotter serve` answers `POST /vsp/viewport` from the original CSV while it still matches the manifest (size, modification time, rows), otherwise from the chunks, and fills subplot panels. `--max-points 0` still embeds every point.
- **Lazy dashboards**: A JSON dashboard whose widgets are plots, grids, stats, checks, and event tables opens from the offset index without the Preview / Load full prompt. Grids scroll with the infinite row model. Plot zoom uses the same window read. Limits, equals / latest, monotonic, uniform step, crossing counts, timing gates (enter, hold, sequence, gap), and `min` / `max` / `mean` / `std` / `count` aggregates scan the whole CSV in constant memory, one background pass per file, with full-parse semantics (blank cells are skipped). Percentile checks, `when` windows, and other expressions render from the preview and show a badge; in VS Code, **Evaluate on full file** loads that check after a confirm. `vsplotter dash` writes `dash-grids/` and `plot-series/` (one directory per file and column set) and bakes the streamed check results into the static page; grids scroll every row under `vsplotter serve`. `dash --check` streams only CSVs at or above the lazy threshold, reads each once, loads peer tables for `src()`, and parses a file only when a check cannot stream.

### Security
- **Restricted Mode: untrusted HTML dashboards.** Hardened the untrusted-workspace HTML scrubber (`sanitizeHtmlForUntrusted` and its webview mirror) to close known bypasses — `<img/onerror=…>` (no space before the handler), `</script >` with trailing space, nested `<scr<script></script>ipt>`, entity-/whitespace-obfuscated `javascript:`, and `<iframe>` / `<object>` / `<embed>` / `<meta refresh>` / `<form action>` vectors — so a script can no longer execute from an untrusted HTML dashboard.
- **Restricted Mode: host expression evaluation.** Dashboard `expr` / `value` checks on a large (truncated) file are now refused in untrusted workspaces instead of being evaluated as full-Node code in the extension host; the webview no longer routes them to the host when untrusted. Declarative `when` / `timing` / `limits` gates still run.
- **Restricted Mode: plot expressions.** Plot **computed-column** `expr`s and **annotation** expressions are also host-evaluated Node code; they are now refused (computed columns) or skipped (annotations) in untrusted workspaces via a shared trust gate wired to `workspace.isTrusted`. Declarative `source` / `transform` columns still work untrusted. Added an untrusted-workspace integration harness (`npm run test:untrusted`) that verifies this end-to-end in a real untrusted window.

### Fixed
- **Files that change under an index**: A lazy grid (and now a lazy plot or dashboard) whose CSV is truncated or rewritten stops with "changed on disk" instead of reading leftover memory as cells.
- **CLI dashboard grids**: A truncated table now shows "Showing first N of M rows".
- **CR-only line endings**: CSV/TSV files that use classic-Mac `\r` line endings now parse into rows (eager and lazy paths) instead of silently reading as zero rows.
- **`vsplotter plot` exit code**: A nonexistent `--x` / `--y` column now fails with a clear message and a non-zero exit instead of writing a broken empty-series plot and exiting 0.
- **Runaway dashboard expressions**: Expression evaluation is wrapped in a 5-second CPU timeout, so an accidental or hostile infinite loop can no longer hang `dash --check` or the extension host (compiled expressions are cached per expression).
- **Grid column resize default**: Fixed a copy-paste in the grid default options where `resizable` fell back to the `sortable` default.

### Changed
- **README**: The root README is a short overview with dashboard and chart screenshots. Commands, shortcuts, and examples moved to [`docs/usage.md`](docs/usage.md).
- **Front-door docs**: the README adds a Grids screenshot, the documentation index (`docs/README.md`) is reorganized into user vs. contributor sections, and the dashboard hub (`docs/html-dashboards.md`) leads with a screenshot, condenses its intro/troubleshooting, and drops the stale "Moved to…" redirect stubs.
- **CLI errors**: `--config` / `--settings` now report a missing file or invalid JSON with a clear message instead of a raw stack, and the `--max-points` / `--max-rows` error notes that a leading `-` is read as the next flag.
- **User guide**: `docs/usage.md` is restructured as an illustrated feature walkthrough (plots, grids, overlays, subplots, enums, computed columns, decorations, dashboards, large files, CLI) with per-feature screenshots, trimmed from a dense reference into a scannable guide; a Reference section keeps the commands, shortcuts, and settings tables.
- **Docs**: `docs/cli.md` no longer calls the Node expression evaluator a "sandbox" (it is trusted-code evaluation); `docs/usage.md` gains a settings reference table; the README quick-start no longer uses a repo-relative sample path.
- **Reference-doc navigation**: `docs/cli.md` gains a command jump-nav and breaks the "What it generates" paragraph into bullets; `docs/dashboard-cookbook.md` gets a Recipe A–K index; `docs/dashboard-json-widgets.md` gets an on-page TOC; `docs/large-files.md` marks where the user-facing section ends and design background begins. No content removed.

## [1.10.9] - 2026-09-30

### Added
- **CLI without system Node**: [`docs/cli.md`](docs/cli.md) documents running `out/cli.js` with VS Code or Cursor’s Electron binary (`ELECTRON_RUN_AS_NODE=1`) when Node is not on `PATH`. The bundled runtime must still be Node 18+.
- **Dashboard Refresh reloads the definition**: Toolbar **Refresh** re-reads widgets from `.vscode/vsplotter.json` and HTML/hook templates, not only the data cache. An unsaved **Edit layout** draft is left in place.
- **Plot axis home window**: A scale `range: [min, max]` is the home view. Drag-zoom still works (including enum domains); double-click returns to that range. On a decimated chart, reset and the first paint use that X interval. **Settings → Scales** and the dashboard plot/gate inspector (**Axis window**) edit Auto / min / max, or **From data** (`rangeFrom` on a column, optionally where another column matches). No match leaves the scale auto-ranged and shows a warning.
- **JSON Edit layout**: JSON dashboards (no `html` / `hook` / `include`) can **Edit layout**: toolbox, canvas, and inspector. **Dashboard** edits title, columns (1–4), match, and mode. Recipes add stats, checks, plots, gate cards, and event tables. Checks include ≤ max, ≥ min, band (optional warn), **Equals** and **Latest equals** (`==`, `!=`, `>`, `<`, `<=`, `>=`), enter-within, hold, sequence, gap, crossing count, monotonic, uniform step, percentile, and during-window. A selected Equals or Latest equals check edits **Operator** and **Value** (`==` / `!=` are exact; ordering compares numbers, or text in dictionary order; every sample must match). Min / Max / Warn appear on limits checks, gates, and plots, and on a check that already has `limits`. A `compare` table adds stat columns in place. Plot and gate **Overlays** edit markers, σ bands, and reference lines, including CSS color. **Save** writes the workspace dashboard; **Save as** registers samples and CSV starters; **Discard** restores the last snapshot. Leaving Edit while dirty asks Save, Discard, or Cancel. Export and plot pan/zoom stay off while Edit is on.
- **Open Dashboard from a data file**: Right-click a CSV/JSON/TSV → **Open Dashboard**. Matching defs first, then **Quick stats**, **Numeric overview**, and **Categories**.
- **Composite JSON widgets**: `gate` (check ↔ plot with shared limits), `verdict` (PASS/WARN/FAIL counts), and `kpis` (up to 8 stat/check items; drag to reorder, **Remove** drops one). Gate, verdict, and kpis default to width 3. HTML may use `<vsp-gate>` / `<vsp-verdict>`. Sample **Gate cards (JSON)**. `dash --check` includes nested gate and KPI checks.
- **Rollup widget**: PASS/WARN/FAIL card for a subset of checks. `widgets` names `check`, `gate`, or `kpis` ids. A bare rollup inside an include counts that include. `<vsp-include rollup="Title">` does the same for one HTML section. The page `verdict` stays whole-dashboard.
- **Save to workspace**: **Save to workspace** / **Save Plot to Workspace** writes one named plot into `.vscode/vsplotter.json` on a basename-anchored match (`myrun_001.csv` does not match `run_001.csv`) and removes that plot from every other matching pattern. Overlay charts are skipped. Grid **Save grid view** uses the same path.
- **Open Saved Plot**: Right-click a CSV/JSON/TSV for basename-matched plots and grids, then **Create Plot** / **Create Grid**.

### Changed
- **Chart toolbar on a narrow panel**: The plot toolbar stays one row. Below about 1200px, labels collapse to icons (hover for the name) and the file path ellipsizes. A very narrow panel scrolls that bar sideways.
- **Sections `compare`**: JSON `compare` widgets render once above the stacked file sections. They stay in the aggregate half of `both`, and stay omitted in `per-file` and `composite`.

### Fixed
- **Y-only axis home**: Double-click resets the X zoom again when the home window is only on Y (`range` / `rangeFrom` on `numeric`, such as Temp while State = RUN), then restores that Y window.
- **Narrow dashboard plots**: A plot whose card is narrower than 200px keeps that width instead of stretching to the window.
- **Dashboard tab icon**: Dashboard panels use the dashboard icon.

## [1.10.8] - 2026-09-07

### Added
- **Large-file IDE grids**: CSV/TSV at or above `vsplotter.largeFiles.lazyGridThresholdMb` (25 MB) use an offset index + AG Grid infinite row model (`gridBlockSize`, `maxClientSideRows`, `clientSidePreviewRows`). Oversized client-side opens offer lazy / preview / cancel. **Plot Selected** reads chosen source columns from the host index (sort / quick filter apply; computed formula columns are skipped) and reports `Reading N rows from grid…`. **Filter rows…** stays enabled on IDE lazy grids (host-side). See [`docs/large-files.md`](docs/large-files.md).
- **Plot decimation**: Standalone charts honour `vsplotter.plot.maxRenderPoints` (100,000) and `vsplotter.decimationMode` (`minmax` / `stride` / `off`). Zoom re-decimates the window; double-click restores the full envelope; the row bar shows `N (drawn M)`.
- **Dashboard size gate**: Opening an IDE dashboard against a source at/above `vsplotter.dashboard.maxFullEvalFileMb` (25 MB) prompts Cancel / Preview first N rows / Load full file (plus Always preview / Always load full). Preview applies `clientSidePreviewRows` to parse, eval, plots, and events — not only table widgets. `vsplotter.dashboard.oversizeOpen` (`prompt` / `last` / `preview` / `full`) skips or locks the dialog; `maxFullEvalFileMb: 0` disables the gate. Table widgets stay capped at `maxTableRows` with a visible note. **Load full** still ships truncated table/plot payloads to the webview.
- **CLI large files**: `grid` on large CSV writes `grid-chunks/` (`vsplotter serve <dir>` for scroll + **Plot Selected**; `npx serve` is scroll-only). `plot` / `grid` / `dash` print load progress on files ≥ 5 MB (parse %, then chart/chunk/output phases) instead of sitting silent. `--pdf` logs when print starts. `plot` defaults to the point budget (`--max-points 0` = all). `--max-rows` / `--max-points` also override dashboard caps (`0` = unlimited). `dash --check` evaluates the full file. Oversize embeds report the file, row count, and 512 MB string cap instead of a bare `Invalid string length`. Chunked CLI sidecar grids disable **Filter rows…** (file-order slices only).
- **CLI `vsplotter serve`**: Host an emitted folder with Node's stdlib HTTP server (default bind `127.0.0.1:7788`). Sidecar **Plot Selected** reads the source CSV via the offset index, falls back to `grid-chunks/` if that file is gone, and returns a ~100k-point minmax envelope for the existing plot popup. `--host 0.0.0.0` is opt-in LAN. The process logs CSV indexing, column reads, and the point budget.
- **Chart decorations**: Standalone charts draw limit corridors, μ±kσ bands, reference lines, and annotation markers from **Settings → Decorations** (saved `PlotSettings.decor`). The same `decor` object on a **file-pattern** entry in `.vscode/vsplotter.json` applies to every matching run. Expression annotations evaluate host-side (same language as `dash --check`); enumerated columns compare as labels (`v === "FAIL"`); an annotation `series` field limits a marker to that subplot. Overlay plots skip σ bands; leftover `{{params}}` limit bounds are skipped (no chart params toolbar). Changing X/Y prunes decorations whose `column` no longer resolves and keeps the rest on Save. CLI `vsplotter plot` renders the same overlays. **Show Sample Plot** uses a light subset (in-spec sin corridor, Cos mean refline, Sin=Cos verticals, red **EnumTest FAIL** band). Examples: [`examples/cli/plot-decor.json`](examples/cli/plot-decor.json), [`examples/cli/plot-decor-rolling.json`](examples/cli/plot-decor-rolling.json).
- **Rolling σ bands**: Optional `window` (trailing sample count, ≥ 2) on `sigmaBounds`. `control` becomes a Bollinger-style rolling μ±kσ tube; `series` is y±k×rolling σ. Omit `window` for global μ/σ (previous behavior). HTML: `sigma-window`. **Settings → Decorations** has a Window field. Overlay plots still skip σ.
- **CSV export from charts and grids**: Copy or save visible data as CSV. Charts export the current x-scale zoom window (datetime X as ISO 8601 honoring timezone; one file for all subplot series; enum **labels** only). In the IDE, export uses the host’s full series sliced to the live x-window — not the decimated draw buffer. Grids export filtered, sorted, displayed columns including derived `valueGetter` values (every matching row, not just the current page); lazy IDE grids stream from the offset index. Copy confirms above 50k rows and refuses above 200k (use Save). Save streams in chunks with a UTF-8 BOM. Offline CLI plot/grid pages download `${basename}-export.csv` (CLI plots export embedded points only).
- **Sections table of contents**: Multi-file `sections` dashboards show a Contents nav linking to each file section by default. Set `"toc": false` on the dashboard def to hide it.
- **`vsplotter.collapseExplorerOnRefresh`**: Refresh Explorer recursively collapses every Plots-tree node, including nested File Explorer folders (default **true**). Config-file watcher reloads do not collapse. The Plots tree also starts collapsed on first load.
- **Y-axis significant figures**: Set `opts.axes[].precision` (integer 1–12) on saved plots, chart **Settings → Axes**, dashboard JSON / `ui.plot`, or `<vsp-plot precision="4">`. Applies to numeric Y tick labels and the live legend for series on that scale (trailing zeros kept, e.g. `0.500000` at 6 sig figs). Extra saved Y axes with their own scale keys are kept so dual-Y charts can show different precisions. Unset keeps auto formatting. X / datetime / enum axes ignore it. CSV export stays full precision.

### Changed
- **Grid column filters on by default**: `vsplotter.gridOptions.defaultColDef.filter` now defaults to **true**, matching `DEFAULT_GRID_OPTIONS`. Lazy/infinite grids still force column filters off.
- **Autofit on load**: `vsplotter.gridUserOptions.enableAutofitOnLoad` now defaults to **true**, matching the grid toolbar toggle and the `.vscode/vsplotter.json` schema.

### Fixed
- **CLI grid Plot popup**: Sidecar **Plot Selected** opens the plot window on the button click (before the `/vsp/plot` fetch) so browsers do not treat it as a blocked popup. If the window is still blocked, an alert explains how to allow popups for the site (Chrome/Edge, Firefox, Safari) and retry.
- **Plot Copy to Clipboard**: Chart PNG copy no longer claims success when `clipboard.write(image/png)` fails (CLI stub / text-only host cannot put a PNG on the clipboard). `clipboard.write` now runs in the click turn with a ClipboardItem Promise, then falls back to a Blob, `text/html` `<img>`, and `execCommand('copy')`. CSV copy is unchanged.
- **HTML `<vsp-include>` widget span**: Span clamping uses the include island’s `columns` (not the parent dashboard’s default `columns: 2`), so packs with `span: 4` inside `columns="4"` stay full-bleed again (1.10.7 regression).
- **Dashboard `source` binding**: `source: "data.csv"` in `sections` / per-file rendering prefers the section's own file when that file matches, so peer runs that share a basename no longer all bind the first hit. Aggregate markdown/grid widgets honor `source` instead of always using `files[0]`. Ambiguous matches surface an error instead of a silent pick. Overlay dashboard plots use per-file parse options.
- **CLI `--check` per file**: For `sections` / `aggregate` / `both` with more than one matched file, gates run once per file (rows print as `label @ file`); the exit code is the worst verdict, matching the IDE.
- **Explorer dashboard nesting**: Composite / `source` / `baseline` / extra-file HTML dashboards no longer nest under a single File Explorer file (a nested leaf can only bind that one file). `"fileExplorer": true` still forces nesting. Catalog entries under **Dashboards** are unchanged.
- **Auto-plot reload**: Reloading `.vscode/vsplotter.json` replaces config-derived plot/grid tree nodes in place instead of appending duplicates; deleted entries disappear.
- **Plot from grid sort**: Plotting visible grid rows follows the grid's current sort, not only the filter.
- **Chart Settings enumMap**: Saving the plot-settings modal keeps `enumMap` on the draft posted to the host.
- **Grid formulas**: Computed columns can reference other computed columns via `params.getValue` (unknown refs warn-and-keep). A second **Add derived column → Delta** (or min/max/mean/std of a computed column) no longer produces empty cells. **Edit Column Settings → Value Formula** uses the same **Ctrl+Space** / **@** suggestions as **Insert Custom Column…**. A column copy is now its own field whose getter reads the source column's **visible** cell values, so Formula presets on the copy transform what you see. Saved formulas that still call removed `api.getValue(col, node)` are rewritten on load.
- **Small-float Y-axis ticks**: Numeric axes and the live legend keep increment-aware decimals (scientific notation for |v| < 1e-3 or ≥ 1e6) so values like `1.23e-5` no longer collapse to `0`. Enum and datetime axes are unchanged.
- **Grid `defaultColDef` flags**: Dashboard widgets and lazy (large-file) grids honor `vsplotter.gridOptions.defaultColDef.sortable` / `filter` / `resizable` (product default sortable **false**). Column filters stay off on the infinite path.
- **Live-refresh dashboard banner**: Incremental dashboard reloads no longer flash the “Loading dashboard…” / “Preparing…” bar (and toolbar status) on every file tick. First paint still shows progress.
- **Decimated plot blank after Copy/Save CSV**: Viewport updates call `redraw()` after `setData(..., false)`. Copy/Save pause viewport RPC while the confirm dialog is open, and ignore tiny (0×0) resize events from the modal so axes stay intact.
- **Extension packaging**: The VSIX excludes local CLI leftovers at `out/` (PDF/PNG/`fake-chrome-bin`), review PNGs under `media/gifs/*-shots/`, and compiled `out/cli/*.map` source maps.

## [1.10.7] - 2026-07-30

### Added
- **PlotSettings `enumMap`**: Map integral column codes to axis/legend strings (optional `default` fallback). Codes are dense-remapped to `0…n-1` for even spacing (like string enums); JSON still declares original codes. Available in chart Settings → Data, Edit Plot Settings (JSON), saved plot JSON, and dashboard plot widgets (`PlotEnumMap` schema).

### Fixed
- **Enum axis ticks**: Dense (string) enum axes use integer-only splits so labels stay unique; `enumMap` axes no longer stretch to raw sparse codes.
- **CLI dashboard subplots**: Offline `vsplotter dash` honors `subplots` / `subplotGroups` (and HTML attrs) with the same layout as the IDE — including horizontal/grid flex sizing and restoring a missing `subplotLayout` from the widget’s `subplots` (no silent vertical stack). Feature Showcase adds a horizontal example.
- **CLI dashboard datetime X**: Offline dashboards plot ISO/date columns on a uPlot time scale and honor per-widget `xColumnType` / `datetimeTimezone` (HTML: `x-column-type` / `datetime-timezone`). Numeric sample-index columns (e.g. run `Time`) stay linear.
- **Dashboard plot host width**: Plot-only dashboards no longer freeze subplot canvases at ~90px. Heavy widgets mount into live grid placeholders, horizontal panels use growable flex, uPlot sizing floors against `window.innerWidth`, and `html`/`body`/`#dashboard-root` stay `width: 100%` so uPlot `min-content` cannot shrink-wrap the page. Widget `span` is clamped to the dashboard `columns` count.

### Changed
- **CLI dashboard progress**: `vsplotter dash` logs cyan `[dash]` phase lines while loading sources (row counts; incremental % for files ≥ 5 MB), prebuilding plot widgets, and embedding output. Suppressed when `--json` owns stdout.

## [1.10.6] - 2026-07-29

### Fixed
- **CLI `--check` source matching**: Resolves widget/check/`src()` sources with the same precedence as the IDE webview and export (`resolveMatchedSource`): exact path → path suffix → basename → loose `endsWith` → basename-stem suffix (so `data_002` binds `run_20260729_data_002.csv`).
- **PDF multi-page**: Print/PDF unlocks `html` / `body` / `#dashboard-root` height and overflow so Chromium paginates tall dashboards instead of capturing only the first scrollport. CLI injects the same layout rules when print stylesheets are disabled for theme capture.
- **CLI PDF grids**: Flattens live AG Grid hosts to static HTML tables before `Page.printToPDF` (same as IDE export). Avoids `height:auto` on live `.dash-grid-host`, which collapsed virtualized row viewports to empty pagination bars.
- **`both` mode grids**: Grid widgets no longer mount against the first file in the aggregate half; they appear only for the selected file in the per-file half. File-switch remounts call `flushDeferredMounts()` so deferred AG Grid inits run after the section is attached.
- **Plot Copy / Save PNG legend**: Export paints title + legend from series opts onto the canvas (Chromium often fails to rasterize SVG `foreignObject` HTML). Multi-subplot Copy/Save preserves on-screen layout (`grid` / horizontal / vertical) while keeping per-subplot legends.

### Changed
- **Overlay wizard subplot layout**: **VSPlotter: Overlay Plot from Multiple Files** asks for subplot layout when 2+ Y columns are selected. The quick pick lists **`vsplotter.openInSubPlots`** first; choosing that default omits `subplots` from saved JSON (same inherit pattern as overlay alignment).
- **CLI `list dashboards`**: Flat `|`-separated table (NAME | KIND | MODE | TITLE) with shell-quoted names for copy-paste into `vsplotter dash …`.
- **Dashboard parse projection**: JSON dashboards whose widgets declare a known column set parse only those columns — plots (`x`/`y`, computed deps, `limits` / `sigmaBounds` / `referenceLines` columns, scannable annotation `col("…")`), grids with `visibleColumns`, and scannable `col("…")` exprs elsewhere. Same optimization standalone plots already used. HTML/hook dashboards and unscannable consumers still full-parse.

## [1.10.5] - 2026-07-27

### Fixed
- **Large dashboards (Invalid string length)**: IDE table RPC no longer dual-encodes both `rows` and `cols` in `postMessage` (a 1.10.4 regression). Host sends columnar-only payloads like the CLI embed; webview still materializes row objects lazily. Multi-include / large JSON dashboards that failed to load after 1.10.3 work again.

## [1.10.4] - 2026-07-26

### Added
- **CLI PDF export**: `vsplotter plot|grid|dash … --pdf out.pdf` via system Chrome/Chromium/Edge (`VSPLOTTER_CHROME` / `CHROME_PATH`). Options: `--pdf-theme`, `--pdf-mode`, landscape, paper size, margins. Docs: [`docs/cli.md`](docs/cli.md).
- **CLI install & tooling**: `npx vsplotter` / `npm install -g vsplotter`; `list` and `doctor`; root discovery (`--extension-root` / `VSPLOTTER_ROOT` / npm / VS Code·Cursor extensions). `hyparquet` is an optionalDependency (Marketplace VSIX still ships it).
- **CLI dashboards, checks & formats**: `dash` accepts catalog names, `__dashboards__` JSON, or HTML; `--check` evaluates `when` / `timing` / `limits` / `expr` (incl. `src()`); format converters match the IDE. HTML `<vsp-include dashboard="…">` resolves offline. Samples: [`examples/cli/`](examples/cli/).
- **Dashboard `where(series, pred)`**: Event detector for every matching sample (`EventPoint[]`) in expressions and the hook API.
- **Events widget `columns`**: Optional `#` / `x` / `kind` / `y` / `from` / `to` (HTML: `columns="#,x,y"`). Default omits `kind` when every row shares the same kind.

### Changed
- **CLI offline embeds**: Columnar table embed (once per file); `--copy-source` for CSV copies; shared parse cache with `--check`; honors `dashboard.maxTableRows`.
- **CLI PDF on Node 18+**: CDP print works without global `WebSocket`; stronger `--print-to-pdf` fallback.

### Fixed
- **CLI named HTML dashboards**: Presets in `.vscode/vsplotter.json` with `html: ".vscode/dashboards/….html"` resolve from the workspace root (same as the IDE), not `.vscode/.vscode/…`.
- **CLI PDF capture**: Pass numeric CDP print margins (strings caused `Invalid parameters` → silent `--print-to-pdf` fallback that often captured “Loading dashboard…”); create a CDP page target when `/json/list` is empty; reject PDFs that still show the loading banner; force high-contrast uPlot axis ink for light/dark `--pdf-theme`.
- **CLI format progress color**: Converter progress (`[formats] …`) logs to stdout in cyan instead of stderr (red), so successful conversions no longer look like errors. Real failures still use stderr.
- **Light print / PDF plot axes**: Light print keeps dark uPlot tiles (with `print-color-adjust`) so white canvas axis ink stays visible; page chrome stays white. Prefer on-screen HTML fidelity over fully white chart printouts.
- **HTML export**: Legible Print → PDF from dark chrome; `cellClassRules` / styles / `columnFilters` survive export; full-width export layout (GUI shots `08h`, `08k`). Static export plot images and interactive remounts fill the browser width instead of freezing the IDE panel pixel width.
- **Dashboard layout & binding**: Embedded grids apply `columnFilters`; composite/multi-file plots use the widget’s own `x` on its bound source; `rows` layouts stretch to panel width.
- **Explorer Create Plot / Grid**: Menus appear after startup without opening the Plots view first.
- **CLI install / checks**: Catalog from package root; safer source matching; check/embed row-cap parity; format extensions in `match`; reject non-executable Chrome overrides.
- **Packaging**: VSIX vs npm pack no longer conflict (`.vscodeignore` / `.npmignore`); VSIX includes `hyparquet`.
- **CSV / table performance**: Faster parse materialization; webview prefers columnar payloads.

## [1.10.3] - 2026-07-22

### Fixed
- **Dashboard parse status bar**: Loading tables, plots, overlay plots, and embedded grids in a dashboard now reports progress in the VS Code status bar. Files **≥ 5 MB** use incremental `onProgress` (`Dashboard: parsing …`); smaller files keep the fast single-`readFile` path with a brief `Dashboard: loading …` message (attaching `onProgress` always forced the slow incremental parser). Helpers `formatDashboardParseStatusMessage` / `createDashboardParseProgressReporter` / `shouldUseDashboardParseProgress` cover wording and the size gate in unit tests.
- **Dashboard multi-file parse efficiency**: Per-panel host cache (`DashboardParseCache`) dedupes table/plot/grid/overlay parses by path+mtime, caps concurrent parses (2–4), and warms all matched files when a multi-file dashboard opens. Overlay plots reuse cached tables. Live refresh / Reload invalidate the cache.
- **Dashboard progressive load UX**: Toolbar/banner show live status as soon as a dashboard opens. Cold starts paint into the live DOM (KPIs and section chrome appear before charts finish). Multi-file modes prefetch tables in parallel with `N/M` progress; plot/grid placeholders fill in parallel while preserving widget document order. Status updates are generation-gated so superseded renders cannot leave a stuck “Loading…” banner. Live refresh still double-buffers to avoid blank strobing.
- **Dashboard parse cache correctness**: Cache epochs abandon in-flight sharing after live refresh / Reload so stale parses cannot re-commit; superseded awaiters resolve to fresh cache data (or retry) instead of abandoned bytes; plot/overlay/grid paths clone cached tables before mutation; aggregate loads honor render generation cancellation; `quiet` warm skips `onProgress` for small files only (large-file warms keep parsing progress so RPC joiners still see it); fatal errors clear the load banner.

## [1.10.2] - 2026-07-20

### Added
- **Dashboard `events` widget `x`**: Optional X column override for detectors (`"x": "timestamp"` / `<vsp-events x="timestamp">`). Falls back to dashboard `x`, then sample index. Aggregate summary event counts honor the override. Docs: JSON widgets, HTML templates, expressions.
- **HTML `<vsp-include>`**: HTML dashboard templates can mount JSON widget packs (`src="fragments/….json"` or `dashboard="Name"`) as islands inside section chrome. Host resolves packs; webview hydrates. Restrictions documented (no HTML→HTML, no aggregate via includes, no top-level `html`+`include`). Sample **Runs (HTML include shell)**; GUI shot `08j-dashboard-html-include-shell`.
- **Dashboard `include` composition**: JSON dashboards may declare `"include": ["Other Dashboard", "fragments/pack.json"]` to compose shared widget packs (registered names or fragment files) without duplicating lists. Parent owns match/mode/layout; includes expand at config load. Samples: `media/data/dashboards/fragments/`, **Runs (include pack)**. Docs: configuration Includes, cookbook Recipe J. GUI regression shot `08i-dashboard-runs-include-pack`.
- **Dashboard JS hook realm**: Hooks compile in a curated stdlib (`Math`, `JSON`, `Array`, `Object`, `Date`, `Map`, `Set`, `Promise`, …) with host/DOM/network globals shadowed (`document`, `fetch`, `vscode`, …). New `media/dashboard-hook-realm.js` (IDE + CLI offline dashboards).
- **Hook API parity**: `params` argument; `api.params`, `api.x`, `api.mode`, `api.title`, `api.src(name)`, `api.baseline` / `api.baselineFile` / `api.loadBaseline()`; `ui.grid` accepts JSON-style `gridOptions` / `userOptions` aliases.
- **Dashboard Analysis API docs**: [`docs/dashboard-analysis-api.md`](docs/dashboard-analysis-api.md) — every scalar/detector with expression vs hook signatures, args, returns, and examples. Expanded [`docs/dashboard-js-hooks.md`](docs/dashboard-js-hooks.md) (primer, stdlib, full `api`/`ui`, recipes). HTML/expr polish (`{{params.*}}` token table, plot `id`, fold controls, `forwardDelta`).
- **Dashboards under File Explorer**: Dashboards whose `files` / `match` / `glob` hit scanned explorer paths also appear under those file nodes in the Plots tree (same as plots/grids). Opening a nested leaf binds to that file only; the **Dashboards** catalog entry still resolves the full set. Opt out with `"fileExplorer": false` in `__dashboards__` or the HTML embedded manifest (Blank starter sets this). GUI regression shot `06c-explorer-dashboard-nest`. Nested explorer leaves use a dedicated bind path and serializable open args (`name`, optional source file). Relative sample `html` / `hook` paths (e.g. `report.html`, `summary.vsplotter.js`) also resolve under `media/data/dashboards` when opened from the Plots tree.
- **Open Dashboard on Plots tree folders**: Folder and workspace-folder nodes in the Plots **File Explorer** tree offer **Open Dashboard** (inline + context), matching VS Code Explorer folder right-click — scopes resolved sources to that folder. GUI regression shot `06d-explorer-folder-open-dashboard`.
- **`vsplotter.gridAutoApplyFilePatternPresets`**: Opt-in (default **false**) to merge file-path-regex grid presets from `.vscode/vsplotter.json` when opening a matching file (e.g. **Create Grid Table from file**). When off, those presets apply only when clicked in the Plots tree — same as global `""` Saved Grid Settings. Workspace `vsplotter.gridUserOptions` / `gridOptions` and explicitly opened saved grids are unchanged. GUI regression shots `11`–`13`.
- **Dashboard `withColor(events, color)`**: Expression / hook helper that shallow-copies event points with a canvas CSS `color` for plot annotations (e.g. `withColor(stepViolations(col('Cnt'), 1), 'red')`). Featured in Feature Showcase under Series shape & implication.
- **Per-file summary File tint**: In aggregate / both, the File cell is tinted PASS/WARN/FAIL from the worst check on that row. Runs (aggregate) uses a peak warn band so `run_002` is WARN in screenshot `08e`.
- **Dashboard check detail by outcome**: Opt-in `detailPass` / `detailFail` / `detailWarn` (HTML: `detail-pass` / `detail-fail` / `detail-warn`) pick a detail expression by PASS/FAIL/WARN; string `detail` remains the shared fallback.
- **Show Sample Dashboard grouping**: Quick pick sections are **JSON samples**, **JS hooks**, then **HTML samples** (example-json HTML + remaining bundled templates). Live Refresh and Feature Showcase stay last under HTML; catalog duplicates by path/name are skipped.

### Fixed
- **Programmatic dashboard export**: `exportDashboardTo` writes via temp file + rename so pollers never observe a truncated HTML file; screenshot helpers wait for export size to stabilize above 5 KB before asserting content.
- **Dashboard plot subplot layouts**: `subplots` (`vertical` / `horizontal` / `grid` / `none`) and `subplotGroups` now arrange panels like normal charts. The dashboard RPC previously dropped `subplotLayout`, so multi-Y plots always stacked full-width (vertical). Serialize now includes `subplotLayout`; `dashboard.js` wraps panels in layout-specific flex containers (cursor/zoom sync unchanged). GUI shot `08d`.
- **Multi-file path labels**: Aggregate / both summary and `compare` `File` columns, the per-file File switcher, and sections-mode headings use the shortest unique path suffix (full path in the tooltip) when peer runs share a basename. Sample runs use nested `run_003/data.csv` / `run_004/data.csv` so this is exercised. GUI shots `08e`–`08g`.
- **Dashboard grid `cellClassRules`**: Embedded dashboard grids now compile string `cellClassRules` to predicates (same `value` / `params` language as standalone grids) and inject `userOptions.styles` as CSS. Previously rules were left as strings and never applied. GUI shot `08h`.

## [1.10.1] - 2026-07-19

### Added
- **`vsplotter` CLI**: Node command (`out/cli.js` / package `bin`) to emit offline HTML **plots**, **grids**, and **dashboards** from files and arguments, reusing `createPlotInfo` / `parseFile` / dashboard gate evaluators. Commands: `plot`, `grid`, `dash` (with `--check` / `--allow-warn` / `--strict` / `--json`). Docs: [`docs/cli.md`](docs/cli.md); samples: [`examples/cli/`](examples/cli/). Thin `dashboard.js` host seam + `media/cli-webview-boot.js` / `cli-dashboard-provider.js` for offline dashboard RPC (IDE path unchanged).
- **CLI Feature Showcase sample**: [`examples/cli/dash-feature-showcase.sh`](examples/cli/dash-feature-showcase.sh) emits the bundled Feature Showcase dashboard offline (`vsplotter dash feature-showcase`).
- **CLI check PASS/WARN/FAIL samples**: [`examples/cli/ci-gate-pass.html`](examples/cli/ci-gate-pass.html) / [`ci-gate-warn.html`](examples/cli/ci-gate-warn.html) / [`ci-gate-fail.html`](examples/cli/ci-gate-fail.html) plus [`dash-check.sh`](examples/cli/dash-check.sh) show `dash --check` exit codes (**PASS → 0**, **WARN → 1** or **0** with `--allow-warn`, **FAIL → 1**) after evaluating `<vsp-check>` limits.

### Changed
- **CLI plot HTML**: Hide IDE-only toolbar controls (Settings / Refresh / Live). **Save as PNG** downloads in the browser; **Copy** still uses the clipboard API when available.
- **CLI dashboard HTML**: Hide the IDE toolbar (Open in Grid / Export / Refresh / Live); params bar and file info remain when present.

### Fixed
- **CLI dashboard tables**: Offline `table` RPC returns `{ headers, rows }` (matching the IDE). Previously it returned PlotFileData `{ rowData }`, which crashed gate-card with `t.rows.map`.
- **CLI / standalone grid Plot enums**: `plot-standalone` now enumerates non-numeric columns (sorted unique labels → indices) and wires axis/legend tick labels — same idea as IDE `processFileData`. Fixes blank enum series when plotting from a CLI grid or standalone grid.
- **CLI grid Plot**: Offline grids no longer post `plotFromGrid` to the stubbed host; they use the existing standalone `openPlotInNewTab` path (same as `plot-standalone`).
- **Subplot datetime X**: Grouped subplot panels honor datetime X scales (`xIsDatetime` passed into `toPlotOptions`).
- **Extension packaging**: Exclude all CLI emit/check/test HTML under `out/<subdir>/` (keep only compiled `out/cli/` + top-level `out/*.js`) so local CLI runs cannot bloat the VSIX.

## [1.10.0] - 2026-07-18

### Added
- **Dashboards**: Multi-file reports in one panel (`per-file` / `aggregate` / `both` / `sections` / `composite`). Author with JSON widgets, HTML `<vsp-*>` templates (embedded manifest), or sandboxed JS hooks; scaffold from bundled/workspace templates. Checks (`limits` / `timing` / `when`), analysis helpers, `params` toolbar + Save params, `baseline` / `compare`, `report` metadata (including logo), Problems diagnostics, workspace-trust gating, and performance settings (`dashboard.maxTableRows` / `maxPlotPoints`). **Export** is size-aware (~8 MB): interactive HTML (uPlot remount, light tables, Print) by default when small enough; otherwise static PNG/table snapshot (print/CI). `vsplotter.exportDashboardTo` accepts optional `format`. Authoring guide hub: [`docs/html-dashboards.md`](docs/html-dashboards.md) (split into cookbook / configuration / HTML / JSON / hooks / expressions chapters).
- **Market Comparison sample**: Bundled aggregate dashboard over fictional [`media/data/finance/market/`](media/data/finance/market/) tickers (normalized price + daily-return overlays, risk gates, `baseline` / `compare`). Open via **Show Sample Dashboard → Market Comparison (aggregate)**; cookbook Recipe H documents the pattern.
- **Custom file formats**: `__formats__` / `formatHandlers` converters into the plot/grid/dashboard pipeline (in-process JS `module` plugins with optional `ctx.reportProgress`, freshness sidecars, cleanup, trust consent). See [`docs/custom-formats.md`](docs/custom-formats.md).
- **Built-in Parquet**: Default-on in-process converter using bundled [`hyparquet`](https://www.npmjs.com/package/hyparquet) (`vsplotter.builtinFormats.parquet`). Appears under the Formats tree as **built-in** unless overridden. No Python/`pyarrow` required. JS plugins can load ESM packages via `ctx.importModule` (used by the Parquet converter).
- **`.vspexample` reference format**: Shipped pipe-delimited sensor log + JS plugin under `media/data/format-demo/` for documentation and the Format Demo dashboard (alongside `run.parquet`).
- **Formats sidebar node**: The VSPlotter Plots tree lists every registered custom-format converter (extensions, source — built-in / workspace / settings — command or module, output); shows an explicit hint when none are registered.
- **Grid Save to Config**: From an open grid, **Save grid view to auto-plot config** writes the current view into workspace `.vscode/vsplotter.json` under the file’s pattern.
- **Enum legend index**: Setting **`vsplotter.enumLegendShowIndex`** (default `true`) shows `LABEL (index)` in the live legend for enumerated series; axis ticks always show the label only.
- **Edit Dashboard Settings**: Context-menu action on a Plots-tree dashboard leaf opens the HTML template for HTML dashboards, or the `__dashboards__` entry in `.vscode/vsplotter.json` for JSON dashboards.
- **Open in VSCode Editor**: Context-menu action on File Explorer nodes in the VSPlotter Plots tree opens the file in a regular editor tab.
- **Live Refresh Dashboard sample**: **Show Sample Dashboard** can create a writable workspace CSV and open a dashboard that visibly updates its stats, plots, and grid when that file is saved. The CSV shares its schema with `scripts/live-refresh-demo.py`, so the same dashboard also works with `stream --smooth --output vsplotter-live-refresh-demo.csv` for continuous streaming.
- **Overlays "+" action**: The **Overlays** groups under **Saved Plots** and **Saved Plot Settings** have an inline **+** button that runs **VSPlotter: Overlay Plot from Multiple Files**, so new overlays can be created directly from the tree.

### Changed
- **Documentation**: Dashboard authoring split into focused chapters under [`docs/`](docs/) with a stable [`html-dashboards.md`](docs/html-dashboards.md) hub; custom-formats guide reorganized; navigation index at [`docs/README.md`](docs/README.md). JSON schema `CompareWidget` now accepts column `format` and array `limits` (matching runtime); format-handler schema forbids `module` + `args`.
- **Live refresh throttle**: **`vsplotter.liveRefresh.throttleMs`** defaults to **100** (was 500) so ~10 Hz streams look smooth out of the box, and the allowed minimum drops from 100 to **50** for faster streams.
- **Show Sample Dashboard ordering**: The sample picker now runs simplest to most complex — **Live Refresh Dashboard** moved to second-to-last, just before **Feature Showcase**.
- **VSPlotter activity bar**: The Plots tree lives in its own **VSPlotter** activity-bar container instead of nested under Explorer.
- **Global (`""`) grid presets**: Apply only when clicked in Saved Grid Settings — they are no longer silently merged into every open grid.
- **Extension packaging**: Release VSIX files exclude development dependencies, tests and fixtures, generated test output, local exports, scripts, and previously built packages. The release guide now includes copy-paste test-build, archive validation, isolated installation, and smoke-test instructions.

### Fixed
- **Extension packaging**: Local visual-regression review PNGs under `media/gifs/*-shots/` are excluded from the VSIX (they were already gitignored and are not product assets).
- **Live refresh during streaming**: Continuous appends (e.g. `scripts/live-refresh-demo.py stream --smooth`) often never reached open charts/grids/dashboards until the writer exited, because VS Code's `FileSystemWatcher` misses inotify events for an open append handle on Docker/LinuxKit and some remote hosts. Live refresh now also **polls mtime/size** of files owned by open live panels (at `liveRefresh.throttleMs`), so streams update while the writer is still running. Dashboard renders are serialized so rapid payloads no longer cancel every mid-flight re-render; throttle setting changes apply immediately.
- **Grid pagination contribution defaults** now match runtime (`false` / `100000`).
- **JSON Explorer/editor context menus**: Default `vsplotter.fileExtensions` is `[".csv", ".json"]` so `.json` files appear in VSPlotter menus without a manual settings change.
- **Feature Showcase** narrative: the intentional default FAIL is a tight **Pressure** gate (max 2.4). The hero **Primary run gates** card includes that bound so it also shows FAIL (labeled expected), matching the page verdict; temperature stays on the accepted 125° story and the parameterized `tempLimit` section is interactive sensitivity.
- **Interactive dashboard HTML export**: remounted uPlot charts now keep series stroke colors, numeric X scales, and limit-corridor overlays (serialized at mount time). Fixes blank/invisible plot lines in exports such as Parameterized Rolling Checks.
- **Custom formats — `node` converters on GUI-launched VS Code**: Handlers with `command: "node"` failed with `` `node` not found `` when the extension host's `PATH` lacked Node (typical for nvm/fnm installs when VS Code is started from the dock/launcher instead of a terminal). Bare `node` now falls back to VS Code's own Node runtime (`process.execPath` with `ELECTRON_RUN_AS_NODE`), mirroring the existing `python` → `python3` fallback.
- **Load Auto-Plot Configuration — reserved sections**: Loading a config file that declares `__formats__`, `__dashboards__`, or `__templates__` previously applied only plot/overlay patterns in memory, so the Formats tree stayed on "No custom formats registered". The command now merges the loaded file into workspace `.vscode/vsplotter.json` and reloads through the normal config pipeline, registering converters, dashboards, and templates.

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