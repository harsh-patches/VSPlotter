# Plan — lazy plots and dashboards

**Status: implemented in 1.11.0.** Grids already did this (1.10.8). Plots and dashboards still materialize selected columns in the host, then throw most of the points away for display. This plan applies the same idea: a byte-offset index, on-demand reads, and CLI sidecars plus `vsplotter serve`, with the small-file path left as it is.

Background and measurements: [`docs/large-files.md`](../large-files.md). Grid implementation to copy from: `src/csvRowIndex.ts`, `src/lazyGridHost.ts`, `src/cli/emitGrid.ts`, `src/cli/serveFolder.ts`.

## What is already true

| Surface | Host | Page / HTML | Zoom or scroll |
|---|---|---|---|
| IDE grid ≥ `lazyGridThresholdMb` | `CsvRowIndex` (8 B/row). No `rowData`. | AG Grid infinite model, blocks over `vsplotterGridGetRows`. | Host `readCsvRowBlock`. |
| CLI `grid` ≥ threshold | Index while emitting, then discarded. | `grid-chunks/NNNN.json` + small `index.html`. | `fetch` chunks. **Plot Selected** needs `vsplotter serve` (CSV index, else chunks). |
| IDE plot | Full selected columns in `PlotInfo.data` (`storeColumnar`). | Envelope of `plot.maxRenderPoints` (100k, minmax). | `vsplotterPlotViewport` slices the **in-memory** series and re-decimates (`extension.ts`). |
| CLI `plot` | Same full parse, then the envelope is inlined. | `hostViewportDecimate` stays false. | Zoom only sees embedded points. `--max-points 0` embeds everything and can hit the 512 MB string cap. |
| IDE dashboard | Full parse unless the user picks **Preview first N rows** (`maxFullEvalFileMb`). | Tables truncated to `maxTableRows`; plots to `maxPlotPoints`. | Plot widgets do not re-read the file on zoom. |
| CLI `dash` | Full columnar parse of the columns the widgets touch. | Caps inlined. `dash --check` walks the full table. | No serve hook for dashboard zoom or table scroll. |

The 300 MB plot bench survived only because few columns were projected. Five y-columns on that file peaked near the heap limit before `--max-points`. Decimation fixes the webview, not the host.

JSON, Parquet, HDF5, and subprocess converters have no offset index. They stay on the current parse. This plan is CSV / TSV / `.txt` only, same as lazy grids (`isCsvLikePath`).

## Goal

Above a size threshold:

- The host keeps an offset index and the list of columns it needs. It does not keep every sample.
- The first paint is the same minmax envelope users get today (`maxRenderPoints` / `maxPlotPoints`).
- Zoom, chart CSV export of the visible window, and dashboard table scroll read a row range from the index.
- CLI folders stay small. `vsplotter serve` answers those reads. If the original CSV is gone, emitted column chunks are the fallback (same split as `grid-chunks/`).
- Files under the threshold, and `--max-points 0` / explicit full load, keep today's behavior.

## Shared host module

New `src/lazyPlotHost.ts` (pure helpers + index reads). IDE (`extension.ts`) and CLI (`emitPlot.ts`, `emitDash.ts`, `serveFolder.ts`, `checkDash.ts`) both call it. No `vscode` import.

```ts
export type PlotLoadMode = 'eager' | 'lazy';

export function decidePlotLoadMode(
  filePath: string,
  sizeMb: number,
  thresholdMb: number
): PlotLoadMode;

/** One forward pass. Returns the envelope `decimatePlotData` would return
 *  for these columns, plus a coarse x index for window lookup. */
export function streamPlotEnvelope(
  index: CsvRowIndex,
  columns: { x: string; y: string[] },
  maxPoints: number,
  mode: DecimationMode
): { envelope: DecimateResult; coarseX: CoarseXIndex; monotonic: boolean };

export type CoarseXIndex = {
  /** Row ordinal sampled every `stride` rows (always includes 0 and last). */
  rows: Uint32Array;
  x: Float64Array;
  stride: number;
};

/** Map a zoom window to a half-open row range. Full `[0, rowCount)` when x is not monotonic. */
export function rowRangeForXWindow(
  coarse: CoarseXIndex,
  rowCount: number,
  xmin: number,
  xmax: number,
  monotonic: boolean
): { start: number; end: number };

/** Read that range for the plotted columns and run the existing decimator. */
export function readPlotWindow(
  index: CsvRowIndex,
  columns: { x: string; y: string[] },
  range: { start: number; end: number },
  maxPoints: number,
  mode: DecimationMode
): DecimateResult;
```

`readCsvRowBlock` already accepts `columnsToInclude`. Use it. Do not add a second CSV parser.

### Envelope must match today's decimator

`decimatePlotData` picks min/max indices per bucket from a full array. `streamPlotEnvelope` uses the same bucket count (`rowCount` is known from the index) and the same index rules (endpoints, per-series min and max, then one projection). A unit test runs both on one fixture and asserts identical index sets. Zoom must not "pop" relative to a chart opened under the threshold with the same point budget.

### Coarse x index

Sample x every 1024 rows (tune in the test, keep it a named constant). Memory is ~12 B × (rows/1024). Binary search the samples to get a row range, then expand by one stride so the window cannot clip a sample that sits between probes.

If the samples are not non-decreasing, set `monotonic: false`. Viewport reads scan the file once per zoom and report progress. Do not build a sort permutation of x in v1.

### What the streaming pass also keeps

Computed in that same pass, stored as scalars on the panel (tiny):

- per-series min, max, count, and Welford mean/variance (global σ bands and the status line);
- x min/max for the home range (`rememberFullXRange` today scans the embedded array).

Per-point σ (`sigmaBounds.window`) is computed on the window read, not stored for the whole file.

### Computed columns

A plot with computed formula columns, or an X/Y name that is not a CSV header, does not use the index. The file is parsed in full, the same as a plot under the threshold. Lazy grids still skip formula columns on **Plot Selected**.

### Settings

Reuse `vsplotter.largeFiles.lazyGridThresholdMb` (default 25, `0` = always lazy for CSV). One threshold for "this CSV is large" avoids a second knob that drifts from the grid. Document that plot and dashboard lazy mode follow it. No new setting unless implementation shows grids and plots need different cutovers.

`--max-points 0` and dashboard **Load full file** stay explicit eager overrides.

## Phase A — host reads, no UI

Land `streamPlotEnvelope`, `rowRangeForXWindow`, and `readPlotWindow` with tests in `src/test/lazyPlotHost.test.ts`:

- envelope index set equals `decimatePlotData` on a few hundred rows and on a series with a one-sample spike;
- monotonic window includes the samples at both edges and the interior;
- a decreasing x column returns the full range;
- column projection does not parse unused headers into the envelope;
- empty file, single row, and all-null y do not throw.

No webview change in this phase.

## Phase B — IDE standalone plots

Threshold switch at the plot open path (the `parseFile` / `createPlotInfo` call in `extension.ts`, and the chart panel's `loadOnInit`).

**Lazy open**

1. `buildCsvRowIndex` (delimiter from settings, same as grids).
2. `streamPlotEnvelope` for the plot's x and y columns (overlay: one index per file).
3. Build a `PlotInfo` whose `data` is the envelope, with `downsampled`, `totalPoints`, `drawnPoints`, and `hostViewportDecimate: true` — the flags `chart.html` already understands.
4. Panel state holds the index, column list, coarse x index, and scalars. It does not hold the full series.
5. Close the index fd in the panel `onDidDispose` (grids already do this).

**`vsplotterPlotViewport`**

Replace the `sliceAlignedByX(info.data)` path when the panel is lazy:

1. `rowRangeForXWindow`.
2. `readPlotWindow`.
3. Post `vsplotterPlotViewportResult` with the same payload shape as today (data, subplots, bands, drawn/total, `fullRange`).

Double-click home already posts the full x span. That call returns the original envelope (or re-reads and decimates the full range — prefer returning the stored envelope so home is instant).

**Chart CSV export**

`csvChartExport.ts` slices `PlotInfo.data` today, and the comment says the host has the full series. On a lazy panel, export calls `readPlotWindow` with `maxPoints: 0` for the live x window (no decimation — export is the real samples). Cap and confirm dialogs stay as they are. A full-range export of a multi-million-row file streams to the save path in blocks; it does not allocate one array for the whole column. Copy still refuses above 200k rows.

**Progress**

Reuse the grid wording pattern: status bar `Reading plot window…` during a non-monotonic scan. Monotonic window reads of a narrow zoom should be a single `readCsvRowBlock` and need no dialog.

**Out of this phase**

Dashboard widgets, CLI emit, decorations that need expression evaluation over the full series (expression annotations keep working only for columns that were streamed into scalars, or they show the existing skip warning). Enumerate-strings and datetime conversion run inside the block read, using `index.columnTypes` and the same converters `createPlotInfo` uses — pull those into a shared helper if they are currently closed over the full `PlotFileData`.

## Phase C — CLI plots and `serve`

`emitPlot.ts` branches on `decidePlotLoadMode` after the file-size check, before `parseFile`.

**Under the threshold:** unchanged (`loadPlotFileData` → inline payload).

**At or above the threshold:**

1. Build the index, stream the envelope, write `index.html` with that envelope only (the string-cap path already used when `maxRenderPoints` is on).
2. Stream the plotted columns to `plot-series/`:
   - one JSON file per chunk of 100_000 data rows, columnar (`{ start, x, ys: { col: number[] } }`), written with a streaming `JSON.stringify` of that chunk only;
   - `plot-series/manifest.json` with `sourcePath`, `rowCount`, `chunkRows`, column names, `monotonic`, coarse x samples.
3. Boot payload sets `lazyPlot: { enabled, chunkBase: './plot-series/', ... }` analogous to `lazyGrid` in `emitGrid.ts`.
4. Copy list in `PLOT_MEDIA_ROOT` stays the media files the page already loads. Viewport logic lives in `chart.html` (already in the copy) plus a small branch in `cli-webview-boot.js`.

**Page behavior**

- Opened as a static file (`file://` or `npx serve`): draw the envelope. Zoom does not refine. The row bar title says zoom detail needs `vsplotter serve` (same honesty as grid **Plot Selected**).
- `vsplotter serve <dir>`: `chart.html` posts viewport ranges the way it posts to VS Code. `cli-webview-boot.js` turns `vsplotterPlotViewport` into `POST /vsp/viewport`. The handler in `serveFolder.ts`:
  1. if `manifest.sourcePath` still exists, `buildCsvRowIndex` once and `readPlotWindow`;
  2. otherwise slice `plot-series/` chunks that overlap the row range, then `decimatePlotData`.
  Log the same progress lines `serve` already logs for Plot Selected.

`POST /vsp/plot` (grid **Plot Selected**) stays as it is. `/vsp/viewport` is only for an emitted plot (or dashboard plot) that was opened lazy.

`--max-points 0` forces the eager inline path and the existing string-cap error. It does not write `plot-series/`.

## Phase D — dashboard plots and grids

Dashboard open already knows file size (`maxFullEvalFileMb` prompt in `extension.ts`).

**IDE**

- Build one `CsvRowIndex` per oversized CSV and keep it on the dashboard parse cache (`dashboardParseCache.ts`) instead of a full `PlotFileData`, refcounted, closed when the panel disposes.
- **Plot widgets** call `streamPlotEnvelope` and ship the envelope with `hostViewportDecimate`. Zoom uses the same `vsplotterPlotViewport` handler, keyed by widget id so several plots share one index. Point budget stays `dashboard.maxPlotPoints`.
- **Grid widgets** stop embedding `maxTableRows` objects for oversized CSVs. Send the lazy shell (`lazyGridShellData` / infinite datasource) and serve blocks with the existing `vsplotterGridGetRows` path. `maxTableRows` still applies under the threshold and to JSON. The truncation notice is replaced, on the lazy path, with the row count from the index.
- Preview and **Load full file** remain for sources this plan cannot stream (Phase E). When every widget on that file is a lazy plot, a lazy grid, or a streamable stat/check, skip the modal and open lazy. `oversizeOpen: full` still forces the eager parse.

**CLI `dash`**

- Plots: embed envelopes plus a `plot-series/` (or `dash-series/<widgetId>/`) manifest, same contract as Phase C. `serve` resolves widget ids to manifests.
- Grids: reuse the `emitGrid` chunk writer (`dash-grids/<widgetId>/NNNN.json`) instead of silently cutting at `maxTableRows`. The widget shows the full row count and scrolls via `fetch` when served; static open still scrolls chunks (grids already do this without `serve`). Put a one-line note in the widget caption.
- Small sources stay inlined in `dashboard-payload.json`.

`media/dashboard.js` plot mount must honor `hostViewportDecimate` and post viewport messages. Today only `chart.html` does. The CLI boot shim forwards them when `__vsplotterDashProvider` / `serve` is present, and no-ops with the caption note when it is not.

## Phase E — stats, checks, events

Arbitrary dashboard expressions read column arrays (`plotFileDataToExprTable` shares `data.cols`). That cannot be lazy in general.

**v1 streamable subset** (one forward pass, no retained column):

- stat widgets whose expression is a single aggregate over one column: count, min, max, mean, std (the helpers in `src/analysis.ts` that reduce);
- check widgets that are row-local compares against constants (`<=`, `>=`, `==`, band) and only need pass/fail counts plus a capped sample of failing rows (the existing ~10k event cap in `evalDashExpr.ts`);
- `events` widgets that are `where` / crossings on one column, stored only up to that cap, with a visible "truncated" flag when the cap hits.

Detection is a whitelist on the expression AST (or the structured check fields the JSON editor already writes), not "try it and see". If any widget on a file is outside the whitelist (`corr`, `src()` joins, rolling windows stored as series, custom hooks), that file uses today's prompt: **Preview** / **Load full** / **Cancel**.

`dash --check` uses the same split: stream the whitelist, eager-parse only files that need it, and still exit non-zero on a failing check. Do not silently preview in `--check`.

Global σ decorations on a lazy plot read the Welford scalars from Phase A. Expression annotations that need a full column follow the Phase E whitelist or show the skip warning.

## CLI and IDE parity checklist

| Action | IDE | CLI static HTML | `vsplotter serve` |
|---|---|---|---|
| Open large CSV plot | Envelope from index | Envelope inlined | Same HTML |
| Zoom in | `vsplotterPlotViewport` → index | Envelope only, caption explains | `POST /vsp/viewport` → CSV or `plot-series/` |
| Double-click home | Stored envelope | Envelope | Envelope |
| Save CSV of x window | Stream from index | Embedded points only (document this; same as today for decimated CLI plots) | Stream from CSV or chunks |
| Dashboard table scroll | Infinite model + grid RPC | `fetch` `dash-grids/` chunks | Same |
| Dashboard plot zoom | Same as IDE plot | Caption, no refine | `/vsp/viewport` |
| `dash --check` | n/a | Streams whitelist; eager only when required | n/a |
| File under threshold | Unchanged | Unchanged | Unchanged |

New `media/*.js` files must be added to the copy lists in `emitPlot.ts` and `emitDash.ts` or the offline page 404s.

## Tests

- `src/test/lazyPlotHost.test.ts` — Phase A (required before UI).
- Extend `src/test/cli.test.ts`: a generated CSV above the threshold emits an `index.html` under a few MB, a `plot-series/manifest.json`, and at least one chunk; `serve` viewport for a tight x window returns more points than the envelope's bucket and includes a known spike planted in that window.
- Dashboard emit test: a grid widget on that CSV writes `dash-grids/` and does not inline every row; a stat widget on the whitelist matches an eager eval.
- IDE: a unit-level test that a lazy chart state answers a viewport message from the index without a `PlotFileData` column array. Full Electron GUI shots are optional; if added, follow [`docs/agent-gui-regression.md`](../agent-gui-regression.md) and link the PNGs for visual review. Suggested ids: plot lazy open, plot zoom restore, dashboard lazy grid.

Do not require the 300 MB bench in CI. Keep `scripts/large-file-bench.js` as a manual check: lazy `plot` and `dash` peak RSS should stay near the grid's index-only footprint (order of 100–200 MB on the 300 MB fixture, not multiple GB).

## Docs to update when implementing

- [`docs/large-files.md`](../large-files.md) — new "Phase 5" under Implemented behaviour once it ships.
- [`docs/cli.md`](../cli.md) — `plot-series/`, `dash-grids/`, `/vsp/viewport`, static vs `serve`.
- [`docs/dashboard-configuration.md`](../dashboard-configuration.md) — when the size-gate modal appears vs automatic lazy open.
- [`README.md`](../../README.md) — Current limits: lazy plots skip formula columns; CLI zoom refinement needs `serve`.
- `CHANGELOG.md` — merge into the in-progress version after the release check in `AGENTS.md`. Do not bump if that version is untagged.

## Sequencing and non-goals

1. Phase A tests.
2. Phase B IDE plots (proves the RPC on the existing chart page).
3. Phase C CLI + `serve` (folder is self-contained when the CSV is deleted).
4. Phase D dashboard plots and grids (reuse B and C).
5. Phase E whitelist streaming, and only then narrow the size-gate modal.

Each phase is independently shippable. Stop after C and dashboards are no worse than today.

**Not in this plan**

- Rewriting `PlotFileData` to columns everywhere (large-files Phase 1). Lazy mode never builds that object.
- DuckDB / SQLite, AG Grid Enterprise, IndexedDB.
- Lazy open for JSON or custom formats.
- Host-side computed formula columns.
- Sorting a non-monotonic x axis into a full permutation.
- Changing the minmax algorithm or the default point budgets.
