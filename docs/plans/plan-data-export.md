# Plan — export visible data as CSV from charts and grids

**Outcome:** a chart panel can copy or save the plotted series as CSV, scoped to the current zoom window. A grid panel can copy or save its table as CSV in the current filter and sort order, including derived `valueGetter` columns. Offline CLI pages download the same CSV in the browser.

**Sequence:** implement after [`docs/fix-plan-2026-09.md`](../fix-plan-2026-09.md). Decimation is a separate follow-up; do not mix it in.

### Decisions (2026-09-03)

- **Enum columns:** export the **label only**, not the dense index and not a second numeric-code column.
- **Clipboard vs Save:** Copy is for glanceable slices. Confirm before copying more than **50k rows**; above **200k rows** refuse Copy and tell the user to **Save** (chunked stream). Save has no row cap beyond what the panel already holds. BOM on Save (`true`), not on clipboard (`false`).
- **`buildFilteredPlotFileDataForFields` sort skip:** **fix it.** Use `forEachNodeAfterFilterAndSort` so plot-from-grid matches the grid's current sort (same as CSV export).

**Why:** a chart can produce a PNG and nothing else. A grid can export its *settings* but never its *cells* — which means derived columns, the one thing the grid computes that the source file does not contain, cannot leave the panel. `enableCellTextSelection` is also off by default, so users cannot even select cells and copy manually.

---

## 1. Design decisions

### 1.1 Serialize in the webview, write on the host

Both panels hold data the host does not have: the chart knows its zoom window, the grid knows its filter/sort model and its `valueGetter` results. Round-tripping either to the host would mean re-implementing AG Grid's view model in TypeScript.

**Decision: build the CSV text in the webview and send it to the host to write**, mirroring the PNG seam (`saveChartAsPng` posts a `dataUrl`; the host shows a save dialog and writes bytes).

### 1.2 One shared serializer, in `media/`, unit-tested through `vm`

Both panels need identical quoting. Put it in a new **`media/csv-export.js`** exposing `window.VSPlotterCsvExport`, loaded by `media/chart.html` and `media/grid.html`.

Webview JS is testable here: `src/test/analysis-mirror.test.ts` and `src/test/dashboardHookRealm.test.ts` already load `media/*.js` into a Node `vm` and assert against it. Copy that harness.

Rejected: a TypeScript serializer in `src/`. The host never sees the rows (§1.1), so a TS implementation would be dead code for this feature.

### 1.3 Chunk the transfer

In 1.10.5 a dashboard payload that encoded rows *and* columns blew past V8's string limit and produced `Invalid string length`, breaking large dashboards entirely. A CSV of a large grid is exactly that hazard again: one string, unbounded, over `postMessage`.

**Decision: send the CSV in chunks** — the webview posts a `beginCsvExport` with metadata, then N × `csvChunk`, then `endCsvExport`; the host appends each chunk to an open write stream. Never materialize the whole document as one string on either side. Build the chunks from row batches (~5000 rows), not by slicing a finished string.

### 1.4 What "visible" means

Deliberately different per panel, because the panels mean different things by it:

- **Chart** — rows whose X falls inside the current x-scale window (`u.scales.x.min` … `max`), all plotted series, in plot order. Unzoomed, that is every row. A zoomed chart exporting the whole file would defeat the point of the feature.
- **Grid** — rows surviving the current filters, in the current sort order (`forEachNodeAfterFilterAndSort`), and only columns currently displayed (`getAllDisplayedColumns`), with derived columns evaluated. Pagination is *not* a filter: export every matching row, not just the visible page.

---

## 2. The shared serializer

**New file `media/csv-export.js`.** Follow the module pattern of `media/plot-decor.js` (attach to `window`, no build step, no imports).

```js
window.VSPlotterCsvExport = {
    escapeCsvValue(value, delimiter),   // RFC 4180 quoting
    serializeCsvRows(rows, options),    // rows: array of arrays → string (no trailing newline handling surprises)
    *csvChunks(headers, rowIterable, options)   // generator yielding ~5000-row strings
};
```

Quoting rules, all of which need a test case:

- `null` / `undefined` / `NaN` → empty field. Not `"null"`, not `"NaN"`.
- Wrap in double quotes when the value contains the delimiter, `"`, `\n`, or `\r`; escape embedded `"` by doubling it.
- Preserve leading/trailing whitespace by quoting it, so round-tripping through `parseCSVContent` is lossless.
- Numbers use `String(value)` — no locale formatting, no thousands separators. A CSV is for machines.
- Line terminator `\r\n` (RFC 4180); Excel and `parseCSV` both accept it.
- `options.delimiter` defaults to `,`. Honor `vsplotter.csvDelimiter` when the user set it explicitly, so exports match the dialect the workspace already reads. Pass it in from the host payload rather than reading settings in the webview.
- `options.bom` (default `true` on save, `false` on clipboard) prepends `\uFEFF` so Excel opens UTF-8 correctly.

Register the file in **`PLOT_MEDIA_ROOT`** (`src/cli/emitPlot.ts`) and **`GRID_MEDIA_ROOT`** (`src/cli/emitGrid.ts`).

---

## 3. Host seam

### 3.1 Streaming write

Add to the chart switch in `registerChartWebviewPanel` and the grid switch in `createAGGrid` (both in `src/extension.ts`). Factor the handler into one shared helper — the two panels need identical behavior:

| Message | Payload | Host action |
|---|---|---|
| `beginCsvExport` | `{ suggestedName, totalRows }` | `showSaveDialog` (default `${suggestedName}.csv`, CSV filter). Cancel → reply `csvExportResult { ok: false, cancelled: true }` and drop the session. Otherwise open a write stream and reply `csvExportReady` |
| `csvChunk` | `{ text, seq }` | append; reply `csvChunkAck { seq }` so the webview applies backpressure instead of flooding the channel |
| `endCsvExport` | `{}` | close the stream, toast `CSV saved to ${basename}`, reply `csvExportResult { ok: true, path }` |

Model the dialog and toast on the `saveGridSettings` handler, which already does `showSaveDialog` → write → `showInformationMessage`, with `showErrorMessage` on failure. Use a stream (`fs.createWriteStream`) rather than `writeFileSync`, since the whole point is not holding the document in memory.

Keep one in-flight session per panel keyed by the panel, and discard chunks that arrive after a cancel or an error so a stale session cannot append to a new file. Close the stream and delete the partial file if the panel is disposed mid-export.

### 3.2 Clipboard

The grid already has a `copyToClipboard` case (`{ text }` → `vscode.env.clipboard.writeText` + toast). The chart's switch does **not** — add the same case there.

In the webview, prefer `navigator.clipboard.writeText` and fall back to the host message, exactly as `copyChartToClipboard` does for images. A clipboard payload *must* be one string, so:

- **≤ 50k rows** — copy immediately.
- **50k–200k rows** — confirm, then copy.
- **> 200k rows** — do not copy; toast / dialog telling the user to use **Save data as CSV** (chunked, no row cap).

### 3.3 CLI / standalone

When `window.__VSPLOTTER_CLI_KIND__` is set there is no host. Fall back to a `Blob` + `<a download>`, the pattern `saveSettingsToFile` already uses for `grid-settings.json`. Name the file after the source: `${basename}-export.csv`.

---

## 4. Chart panel

**Toolbar** (`#export-toolbar` in `media/chart.html`, alongside the existing PNG buttons — these are *not* `data-ide-only`, since the CLI path works):

```html
<button onclick="copyChartDataAsCsv()">Copy data (CSV)</button>
<button onclick="saveChartDataAsCsv()">Save data as CSV</button>
```

**Assembling rows.** The payload is uPlot `AlignedData` — `lastChartPayload.data` is `[xs, ...ys]`, one shared x array. Column headers come from `lastChartPayload.opts.series[i].label`; strip the computed-column prefix for display the same way the legend does, so headers match what the user sees.

Filter by the live x window:

```js
const u = charts && charts.length ? charts[0] : chart;
const { min, max } = u.scales.x;   // full range when unzoomed
```

Include a row when `x >= min && x <= max`. Guard against a missing or non-finite scale range by exporting everything.

**Datetime X.** When `lastChartPayload.xIsDatetime`, x values are Unix **seconds**. Emit ISO 8601 strings rather than raw epoch numbers, honoring `datetimeTimezone` (`utc` / `local`) — reuse the formatting helpers in `src/datetime.ts` by mirroring their behavior, or export a small formatter for the webview if one is not already reachable. Raw epoch seconds in an export column labelled `Time` is a support ticket waiting to happen.

**Enum columns.** When `lastChartPayload.enumLabels` maps a series, export the **label only**, not the dense index. The index is an internal plotting artifact. Do not add a second numeric-code column.

**Subplots and overlays.** Subplot panels share the x array, so one CSV with every series is correct. For overlays, series labels already carry the filename prefix, which disambiguates columns; when overlay alignment is `interpolate` the exported x grid is the interpolated union, which is what the chart shows — document that in the README so nobody reads it as raw file data.

## 5. Grid panel

**Entry points**, matching where users already look:

- Context menu (`showContextMenu` in `media/plot-standalone.js`), near **Copy Selected Columns** — add **Export visible data as CSV…** and **Copy visible data as CSV**.
- Sidebar icon beside the existing save icons in `media/grid.html` (~line 521 block), `codicon-desktop-download`, titled "Export visible data as CSV".

**Enumeration** — the grid instance is the module-level `gridInstance` (created via `agGrid.createGrid`, `media/plot-standalone.js` ~1262):

```js
const cols = gridInstance.getAllDisplayedColumns();
const headers = cols.map(c => c.getColDef().headerName || c.getColId());
const colIds = cols.map(c => c.getColId());
gridInstance.forEachNodeAfterFilterAndSort(node => {
    emit(colIds.map(id => getColumnValue(id, node)));
});
```

`getColumnValue(columnId, node)` (~478) already calls `colDef.valueGetter({...})` when present and falls back to `node.data[field]`, so derived columns come out evaluated. Use it rather than reading `node.data` directly — that is the whole point of the feature.

Note that `buildFilteredPlotFileDataForFields` (~742) uses `forEachNodeAfterFilter`, **without** sort. Do not copy that call for export. **Also fix the plot-from-grid path** to `forEachNodeAfterFilterAndSort` so a "plot visible rows" action matches the grid's current sort. Own commit, `### Fixed` changelog bullet.

Exclude the row-number column unless it is explicitly displayed. Include the current row count in the toast so the user can sanity-check the filter took effect.

## 6. Tests

| Test | File | Assertions |
|---|---|---|
| Serializer | new `src/test/csvExport.test.ts` (vm harness copied from `analysis-mirror.test.ts`) | every quoting rule in §2, including `"` doubling, embedded newlines, delimiter-in-value, null/NaN → empty, whitespace preservation, BOM on/off, custom delimiter, `\r\n` terminators |
| Round-trip | same file | `serializeCsvRows` output parsed back by `parseCSVContent` from `src/vsplotter.ts` (it takes a string; `parseCSV` takes a filename) yields the original values. This is the assertion that actually protects users |
| Chunking | same file | `csvChunks` concatenated equals the single-shot output; headers appear exactly once; a zero-row table still yields a header line |
| CLI media | `src/test/cli.test.ts` | `csv-export.js` is copied by both `emitPlot` and `emitGrid` and referenced from the emitted HTML |

Grid and chart wiring is webview DOM behavior — cover it with the screenshots in §7 rather than forcing a unit test through AG Grid.

## 7. Manual verification and screenshots

1. Open `media/data/sampledata.csv` as a grid, filter rows, sort a column, add a derived column via **Add derived column…**, hide a column, then export. Confirm the CSV has the filtered row count, the sort order, the derived column with values, and no hidden column.
2. Plot `Sin(x)` and `Cos(x)`, drag-zoom to a sub-range, export, and confirm the row count matches the window and the endpoints match the visible edges.
3. Plot a datetime-X file and confirm ISO timestamps.
4. `node out/cli.js grid media/data/sampledata.csv --out out/csv-grid`, open it in a browser, and confirm the download path works with no extension host.

Screenshots into `media/gifs/gui-regression-shots/` via the `shot(name)` helper in `src/test/guiRegression.screenshots.test.ts`, continuing the existing ordinal naming: `NN-grid-export-csv-menu`, `NN-chart-export-csv-toolbar`, and a shot of the saved CSV opened in an editor tab (`NN-grid-export-csv-result`) — the last one is the only artifact that proves content rather than chrome.

## 8. Docs

- `README.md` — extend **Chart Export** to cover data export, and add a grid export bullet to the features list; state the zoom-window and filter/sort semantics explicitly, plus the interpolated-x caveat for overlays.
- `docs/cli.md` — note that offline plot/grid pages export CSV through a browser download.
- `CHANGELOG.md` — run the release check first (see [plans README](README.md#conventions-that-apply-to-every-plan)).

## 9. Risks

**Memory and message size.** The mitigation is §1.3; the failure mode without it is the 1.10.5 `Invalid string length` bug, which took a patch release to fix. Test with a genuinely large file (≥ 1M rows), not a 100-row sample.

**Partial files on cancel or crash.** A stream that is opened and never closed leaves a truncated CSV that looks complete. Delete the partial file on error or panel disposal.

**Silent divergence from the view.** If the export uses `forEachNodeAfterFilter` (no sort) or reads `node.data` (no derived columns), it produces a *plausible* CSV that does not match the screen. Both are one-token mistakes; call them out in review.

## 10. Definition of done

Chart and grid panels each copy and save CSV; grid output honors filters, sort, column visibility, and derived columns; chart output honors the zoom window, datetime formatting, and enum labels; a 1M-row export completes without exhausting memory; CLI pages download without a host; round-trip test through `parseCSV` passes; screenshots captured and linked.
