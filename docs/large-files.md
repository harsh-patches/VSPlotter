# Large files

**Shipped in 1.10.8:** lazy IDE CSV/TSV grids, CLI `grid-chunks/` sidecars, plot
min/max decimation with host zoom, and an IDE dashboard size-gate. Settings and
limits are in [Implemented behaviour](#implemented-behaviour) (first section).

**Shipped in 1.11.0:** the same offset index for CSV plots and for JSON
dashboards whose widgets are plots, grids, and single-pass aggregates.
See [lazy plots and dashboards](plans/plan-lazy-plots-dashboards.md).

Everything after that is the measured baseline and design notes behind those
defaults. Phase 1 (global `PlotFileData` rewrite) remains skipped; plots and
dashboards store selected columns instead. Numbers come from
[`scripts/large-file-bench.js`](../scripts/large-file-bench.js) and
[`scripts/large-file-spike/`](../scripts/large-file-spike/).

- [Implemented behaviour](#implemented-behaviour)
- [Summary](#summary)
- [Measured baseline](#measured-baseline)
- [Why it breaks](#why-it-breaks)
- [The AG Grid question: which row model?](#the-ag-grid-question-which-row-model)
- [Spike results](#spike-results)
- [Options](#options)
- [Recommendation](#recommendation)
- [Reproducing](#reproducing)

---

## Implemented behaviour

### Phase 0 — string-cap guards (CLI)

- Single-pass `escapeJsonForScript`; compact sidecars above 32 MB
- Actionable errors when a payload still exceeds the 512 MB string cap
- `--max-rows` / `--max-points` on `grid` / `plot` / `dash`

### Phase 2 — threshold-switched lazy grids (IDE)

CSV/TSV grids at or above `vsplotter.largeFiles.lazyGridThresholdMb` (default
**25 MB**) open with a host-side byte-offset index (`src/csvRowIndex.ts`) and AG
Grid Community `rowModelType: 'infinite'`. The webview requests blocks over
`vsplotterGridGetRows`; the host serves them via `readCsvRowBlock` (and a
permutation for sort / quick filter). Smaller files keep the classic client-side
row model.

| Setting | Default | Role |
|---|---|---|
| `vsplotter.largeFiles.lazyGridThresholdMb` | `25` | Size switch; `0` = always lazy for CSV |
| `vsplotter.largeFiles.gridBlockSize` | `100` | Rows per infinite-model block |
| `vsplotter.largeFiles.maxClientSideRows` | `2_000_000` | Refuse full in-memory opens above this |
| `vsplotter.largeFiles.clientSidePreviewRows` | `100_000` | Preview size offered on refuse |

**Refuse with opt-in (not silent truncate):**

- **IDE grids** over `maxClientSideRows` (JSON, or CSV under the lazy threshold)
  show a modal: *Open with lazy loading* (CSV) / *Open first N rows* / *Cancel*.
- **CLI `grid`** on CSV at/above the lazy threshold writes chunked sidecars
  (no refuse). The inline path (JSON, small CSV, or `--max-rows`) still refuses
  when rows exceed `maxClientSideRows` unless `--max-rows N` (or `0` for all)
  is passed.
- **Dashboard grids** (IDE + CLI) still honour `vsplotter.dashboard.maxTableRows`
  and show a visible truncation notice rather than refusing the whole dashboard.
  The IDE grid RPC sends those row objects only — never the host’s full
  columnar store — so **Load full file** cannot blow past the 512 MB
  `postMessage` string cap. Separately, IDE dashboard **open** prompts when any
  source is at/above `vsplotter.dashboard.maxFullEvalFileMb` (Preview / Load
  full / Always / Cancel), because `maxTableRows` does not bound host eval of
  stats/checks/events. `vsplotter.dashboard.oversizeOpen` can skip or lock that
  dialog.

Lazy-mode limits today: column filters are disabled in the infinite path. Header
sort honors `gridOptions.defaultColDef.sortable` (default **false**) and any
per-column override; when enabled, sort and quick filter run host-side via a
row permutation. **Filter rows…** stays enabled on IDE lazy grids (the host
scans for matches); chunked CLI sidecar grids disable the box because chunks
are unfiltered file-order slices. Column statistics are
skipped for lazy grids. **Plot Selected** (and grid-linked chart refresh) reads
the chosen source columns from the offset index into columnar arrays — not the
empty webview shell or the current scroll cache — and honors sort / quick filter.
The grid status line and VS Code window progress update while those columns are
read (`N` is `plotFileRowCount`, not the empty `rowData` shell). An empty
scroll-cache extract is not treated as a successful 0-row plot.
Computed formula columns are omitted with a warning (AG Grid `valueGetter`s are
not evaluated host-side). **Save / Copy CSV** streams from the offset index.

### Phase 3 — CLI grid sidecars

CSV at or above `lazyGridThresholdMb` emits `grid-chunks/NNNN.json` plus a small
`index.html`. The offline page uses the same infinite row model and `fetch`es
chunks. **`vsplotter serve <dir>`** hosts the folder (default `127.0.0.1:7788`)
and answers **Plot Selected**: it reopens the original CSV from
`lazyGrid.sourcePath` (or `filename`) when that file is still on disk, otherwise
walks `grid-chunks/`, then applies `plot.maxRenderPoints` (minmax) before the
plot popup (opened on the Plot click so the later fetch does not trip the
browser’s popup blocker; a blocked popup shows how to allow this site). A static server (`npx serve out/my-grid`) can scroll chunks
but Plot stays disabled. `--max-rows N` still embeds a preview. Sidecar emits log
CSV indexing and chunk-write progress; `serve` logs when it opens the CSV index
or falls back to chunks, then column-read progress on **Plot Selected**. `plot`
logs loading, parse progress, the point budget, and writing output.

### Phase 4 — plots

Standalone charts default to `vsplotter.plot.maxRenderPoints` (100,000) with
`minmax` decimation. The host keeps the full series and re-decimates the current
x-window on zoom; **double-click** restores the full-range envelope (not the
already-sliced window). Dashboard plots use `maxPlotPoints` (50,000) with the
same algorithm. `vsplotter.decimationMode` = `stride` restores the old every-n'th
sample. Plot/dashboard parses store columns, not row objects.

### Phase 5 — lazy plots and dashboards (1.11.0)

CSV/TSV plots and JSON dashboards above `lazyGridThresholdMb` use the same
offset index as grids (`src/lazyPlotHost.ts`). The host keeps the envelope, not
the series. Zoom calls `vsplotterPlotViewport` (IDE) or `POST /vsp/viewport`
(`vsplotter serve`) and decimates only the rows inside the x window. A static
HTML open shows the envelope.

**Which plots stream.** A plot reads from the index when every value converts
row by row, so the chart matches a full parse: numeric Y columns, and a numeric
or datetime X (epoch seconds or milliseconds, ISO strings, `datetimeFormat`).
σ bands and `min` / `max` / `mean` reference lines use whole-file statistics
from the same pass, not the envelope. These parse the file in full instead:
text (enum) Y or X columns, computed formula columns, rolling σ (`window`),
`median` reference lines, expression annotations, and limits under `stride`
decimation. The status bar says which reason applied.

**Zoom correctness.** X is checked for order on every row. A non-monotonic X
(merged logs, retransmits) makes each zoom scan the file instead of using the
coarse samples, so no row in the window is skipped.

**IDE responsiveness.** The envelope, zoom reads, chart **Save CSV**, and
dashboard checks run asynchronously and report progress; the extension host
is not blocked. All streamable checks and stats on one dashboard file share a
single pass. Chart **Save CSV** writes only the rows inside the visible x
window.

**Files that change.** If a CSV is truncated or rewritten while a chart,
dashboard, or `serve` holds its index, reads stop with "changed on disk"
instead of returning wrong rows. Refresh (or live refresh) re-indexes it.
`vsplotter serve` compares the source size, modification time, and row count
with `plot-series/manifest.json` and falls back to the chunks when they differ.

**CLI sidecars.** `plot` writes columnar `plot-series/` chunks during the same
pass that builds the envelope. `dash` writes `dash-grids/<file>-<hash>/` and
one `plot-series/<file>-<hash>/` per file and column set, so same-named files in
different folders and different plots on one file never share a directory.
Grid widgets scroll every row through `vsplotter serve` (or any HTTP server);
opened as `file://`, the page shows the embedded first `maxTableRows` rows with
a note, because browsers block `fetch` of local chunk files.

**Checks.** Limits, equals / latest, monotonic, uniform step, crossing counts,
timing gates, and `min` / `max` / `mean` / `std` / `count` aggregates scan the
full CSV in constant memory, with the same rules as a full parse (blank cells
are not numbers). Percentile checks, `when` windows, and other expressions use
the preview and show a badge; VS Code can evaluate that one check on the full
file after a confirm. `vsplotter dash` stores the streamed results so the
static page matches. `dash --check` streams only files at or above the lazy
threshold, reads each file once, and still loads every peer table that a
`src()` expression needs. Smaller files keep the full parse.

`oversizeOpen: full`, `--max-points 0`, JSON, and custom formats stay eager.
HTML and hook dashboards still use the size gate.

**Measured** (364 MB, 8M rows, 5 Y columns, CLI `plot`): 29 s and 387 MB peak
RSS, 327 MB folder; the first lazy build took 54 s, 496 MB, and 646 MB. The
IDE envelope pass now yields every block (longest event-loop stall 49 ms,
previously 14 s).

---

## Summary

Before 1.10.8, three separate things were conflated as "crashing on large files",
and they had different fixes:

1. **A hard ceiling at ~120–180 MB of CSV, unrelated to available RAM.** Both the
   CLI and the extension host serialize the whole table into a single JavaScript
   string. V8 caps strings at 512 MB (`buffer.constants.MAX_STRING_LENGTH` =
   536,870,888), so past a certain input the process throws
   `RangeError: Invalid string length` no matter how much memory the machine has.
   This is the actual crash people hit first, and it is the cheapest to fix.

2. **A memory amplification of roughly 3–4.5×** between file size on disk and the
   parsed `PlotFileData.rowData` that the host retains. Both the CLI (default
   ~4144 MB heap) and the VS Code extension host (measured 4096 MB heap) run out
   of headroom somewhere in the 300 MB–1 GB range even after (1) is fixed.

3. **Startup latency that makes large-but-working files feel broken.** A 150 MB
   CSV in a grid produces a 400 MB `index.html` that takes ~50 s to hydrate.
   Nothing has crashed; it is just unusable.

**The grid is not the bottleneck, and that is the most important finding here.**
AG Grid already virtualizes the DOM: at 2.5 M rows only 42 `.ag-row` elements
exist. Rendering was never the problem. The problem is that every row is parsed
into the host, serialized, shipped across the boundary, and materialized in the
page — so the answer to "is there an API for loading data as the user scrolls" is
yes, and it is the right answer, but the win comes from what it lets the *host*
stop doing, not from the grid drawing fewer rows.

---

---

> **The rest of this page is design background.** The sections above cover everything you need as a user — behaviour and settings. Below is the measured baseline, why the limits exist, the AG Grid row-model spike, and the options considered, kept for reference.

## Measured baseline

These numbers were recorded **before** the 1.10.8 mitigations. A 150 MB CSV
`grid` now writes `grid-chunks/` instead of failing with `Invalid string length`.
See [Implemented behaviour](#implemented-behaviour) for current settings.

Environment: Node v22.14.0 linux/x64, 15.6 GB RAM, V8 heap limit 4144 MB, max
string 512 MB. Fixture: synthetic CSV, 8 columns (5 numeric, 2 text, 1 index),
~16.6 k rows per MB.

```
node scripts/large-file-bench.js --sizes 50,150,300
```

| Input | Command | Result | Peak RSS | `index.html` |
|---|---|---|---|---|
| 50 MB | `grid` | ok, 6.2 s | 1852 MB | 134 MB (+ 210 MB sidecar) |
| 50 MB | `plot` (3 y-cols) | ok, 1.9 s | 519 MB | 27 MB |
| 50 MB | `dash` | ok, 1.5 s | 353 MB | 6.8 MB |
| 150 MB | `grid` | **FAIL** — `Invalid string length` | 4475 MB | 402 MB (orphaned) |
| 150 MB | `plot` (3 y-cols) | ok, 6.2 s | 1634 MB | 80 MB |
| 150 MB | `dash` | ok, 4.6 s | 854 MB | 6.8 MB |
| 300 MB | `grid` | **FAIL** — `Invalid string length` | 3005 MB | never written |
| 300 MB | `plot` (3 y-cols) | ok, 12.5 s | 2785 MB | 160 MB |
| 300 MB | `dash` | ok, 8.4 s | 1561 MB | 6.8 MB |

Reading this table:

- **`grid` is the worst path and the only one that fails outright.** It has no row
  cap of any kind, and it writes the payload twice — once inlined into
  `index.html`, once pretty-printed into the `grid-info.json` sidecar.
- **`plot` survives only because of column projection.** `createPlotInfo` passes
  `columnsToInclude`, so a 300 MB file with 3 y-columns parses ~4 of 8 columns.
  Ask for more columns and it degrades fast: the same 300 MB file with 5
  y-columns peaks at **3796 MB**, i.e. 92 % of the heap limit. It is not safe,
  it is lucky.
- **`dash` is already well behaved for widget payloads**, because it is the one surface with real
  limits: `vsplotter.dashboard.maxTableRows` (100 k) and
  `vsplotter.dashboard.maxPlotPoints` (50 k). Output stays at 6.8 MB regardless
  of input size. It truncates silently rather than failing, which is its own
  problem, but it does not crash the **CLI embed**.

**Caveat (IDE host):** table/plot caps do **not** bound host-side stats, checks,
events, or `createPlotInfo`. Opening a JSON dashboard against a multi-hundred-MB
CSV still fully parsed and re-walked every column until 1.10.8. IDE opens now
prompt via `vsplotter.dashboard.maxFullEvalFileMb` (default = lazy-grid
threshold): **Cancel** / **Preview first N rows** / **Load full file**, plus
**Always preview** / **Always load full**. Preview
applies `clientSidePreviewRows` to parse, eval, plots, and events.
`vsplotter.dashboard.oversizeOpen` (`prompt` / `last` / `preview` / `full`)
skips or locks the dialog; a one-shot Preview / Load full remembers the last
choice (`last`). Set `oversizeOpen` back to `prompt` to ask again. Host
`evalExpr` also shares ExprTable column refs (no per-call `.slice()` copies),
caps large event arrays (~10k), and serializes plot/grid RPCs on oversized
sources.

The extension host has the same ceiling. Probing from inside a real VS Code
instance (Electron 42.10.0 / Node 24.18.1) reports **heap limit 4096 MB, max
string 512 MB** — so no extension-side headroom advantage exists. Host-side
parse retains 3.3–4.4× the file size as `rowData` depending on row shape.

### Browser side, for contrast

Loading those same emitted folders in headless Chrome:

| Emitted from | `index.html` | Load time | Page JS heap | DOM `.ag-row` |
|---|---|---|---|---|
| 50 MB CSV (840 k rows) | 134 MB | 7.4 s | 434 MB | 42 |
| 150 MB CSV (2.49 M rows) | 402 MB | 49.5 s | 1325 MB | 42 |

Both *work*. The 2.5 M-row grid renders correctly and scrolls. It just takes 50
seconds to get there and holds 1.3 GB. DOM row count is constant at 42, which is
the proof that AG Grid's row virtualization is already doing its job.

---

## Why it breaks

### The 512 MB string cap, precisely

`vsplotter grid` on a 150 MB CSV does this, in order:

1. `parseFile` → `PlotFileData.rowData`, ~2.49 M row objects (`src/cli/emitGrid.ts`).
2. `JSON.stringify(payload)` → one ~380 MB string.
3. `escapeJsonForScript` → `.replace(/</g,…).replace(/>/g,…).replace(/&/g,…)`,
   three sequential passes, each allocating **another** full-size copy
   (`src/cli/serialize.ts`).
4. Template literal + `html.replace(…)` → two more full-size copies.
5. `fs.writeFileSync(index.html)` → 402 MB written. **Succeeds.**
6. `JSON.stringify(payload, null, 2)` for `grid-info.json` → indentation inflates
   the same data to ~630 MB. **`RangeError: Invalid string length`.**

That is why the 150 MB run leaves a complete-but-orphaned 402 MB `index.html`
behind and then exits 1. At 300 MB even step 2 exceeds the cap, so nothing is
written. The error surfaces as a bare `Invalid string length` with no file name,
no row count, and no suggested remedy.

Break-even, from ratios measured on this fixture shape:

| Serialization | Ratio to input | Fails above |
|---|---|---|
| `grid-info.json`, `JSON.stringify(…, null, 2)` | 4.19× | ~122 MB |
| `index.html` inlined payload (JSON + escaping) | 2.68× | ~190 MB |

So the pretty-printed sidecar — a debug artifact nothing reads at runtime — was
the binding constraint, failing at roughly half the input size of the file that
actually matters.

One non-obvious contributor to that 2.68×: `escapeJsonForScript` grows the payload
by **10 characters per row**, because `parseCSVHeaders` prepends a synthetic
`<Row>` column (`ROW_NUM_NAME`) and its name is a key in every row object. At
200 MB that is 6.6 M occurrences of `<` and `>` and 33 MB of pure escape growth on
a 528 MB payload — which makes escaping, not `JSON.stringify`, the step that
crosses the cap. Measured directly:

```
{ "rows": 3317043, "jsonLen": 528095822, "maxLen": 536870888,
  "escapeChars": 6634090, "growthFromEscaping": 33170450, "wouldOverflow": true }
```

### Sites that serialize the whole dataset

| Location | What it stringifies | Consequence |
|---|---|---|
| `src/cli/emitGrid.ts` | full `rowData`, twice (inline + pretty sidecar) | first and hardest failure |
| `src/cli/emitPlot.ts` | full `PlotInfo` series | large but survives via column projection |
| `src/cli/emitDash.ts` | tables bundle + payload + plot cache | bounded by `maxTableRows` |
| `src/cli/serialize.ts` | `escapeJsonForScript` triple `.replace` | 2 avoidable full-size copies |
| `src/extension.ts` `buildDashboardGrid` | full `PlotFileData` over `postMessage` | **uncapped**, unlike the table RPC |
| `src/dashboard.ts` `assembleInteractiveExportHtml` | uPlot + CSS + payload + body | gated by an 8 MB heuristic |
| `media/dashboard.js` `handleExport` | `JSON.stringify(acc)` | same gate |

`src/cli/cliTables.ts` already carries a comment about exactly this failure mode,
which is why dashboard tables are columnar-only — the fix was applied there and
not generalized.

### The row-object representation

```ts
// src/vsplotter.ts
export type RowItems = { [key: string]: string | number | null };
export type PlotFileData = {
    headers: string[],
    rowData: RowItems[],
    columnTypes?: { [key: string]: 'number' | 'text' | 'datetime' }
};
```

One plain object per row, keyed by column name. For *N* rows × *C* columns that
is *N* object headers plus *N*×*C* property slots plus boxed values — the source
of the 3–4.5× amplification. `parseCSVIncremental` streams the *read* for files
over 5 MB, which lowers the transient buffer, but it still accumulates every row
into `rowData`, so peak retention is unchanged. The parser already accepts
`storeInMemory: false`, and no caller in `src/` ever passes it.

---

## The AG Grid question: which row model?

The bundled library is **`ag-grid-community` 33.2.1, MIT**
(`media/lib/ag-grid-community.min.js`, `VERSION="33.2.1"`). It is vendored, not an
npm dependency. This matters because row-model availability is the main licensing
cliff in AG Grid:

| Row model | Edition | Loads on scroll? | Verdict here |
|---|---|---|---|
| **Client-side** (current) | Community | no — needs all rows up front | today's behaviour |
| **Infinite** | **Community** | yes, block-paged | **usable now, no license, module already in the bundle** |
| **Server-side (SSRM)** | Enterprise | yes, + grouping/aggregation | needs a paid license and a bundle swap |
| **Viewport** | Enterprise | yes, host pushes visible range | same |

The current grid never sets `rowModelType`, so it defaults to `clientSide`, and
`rowData` is handed the entire array — in `media/plot-standalone.js` `createGrid()`
and `media/dashboard.js` `renderGrid()`.

The infinite row model replaces `rowData` with a `datasource` whose `getRows`
callback is handed a `startRow`/`endRow` and calls back with just that block. I
confirmed `InfiniteRowModelModule` is present in the vendored bundle, so no
dependency change is required.

**What it costs.** The infinite model has no global view of the data, so anything
that currently scans all rows in the webview has to move host-side or be
reworked. From an audit of what the grid actually uses today:

| Feature | Today | Under infinite model |
|---|---|---|
| Row virtualization | already on (42 DOM rows) | unchanged |
| Sorting | client-side over all rows | must be host-side; grid sends sort state to `getRows` |
| Column filters | client-side | must be host-side |
| Quick filter (`#row-search`) | `quickFilterText` over all rows | must become a host-side predicate |
| Aggregate `valueGetter` presets (min/max/mean/std) | `forEachNodeAfterFilter` over all rows | must use host-computed statistics |
| Statistics panel | already host-computed | unchanged |
| Plot-from-grid with filters | ships `filteredData` from the page | must be host-side |
| Row grouping / aggregation | **not used** | not a blocker |
| Row selection | **not used** | not a blocker |
| AG Grid CSV export | **not used** | not a blocker |
| Pagination | optional, off by default | infinite model has its own paging |

The good news is that the two features that would be genuinely painful — row
grouping and row selection — are not used anywhere in the codebase. The
unavoidable work is sort, filter, and quick-filter moving behind the datasource.

**Where the blocks come from.** The grid webview has no `connect-src` and VS Code
webviews cannot call a local HTTP server, so `getRows` must round-trip over
`vscode.postMessage`. That seam already exists: `postGridRpc` /
`completeGridRpcRequest` in `src/extension.ts` do request/response over
`postMessage` with a `requestId`, and `sendGridDataChunked` already streams
10 k-row chunks. A block datasource is a smaller change than it looks.

But a lazy grid over a host that still holds every row in memory only fixes
problem (3), not (1) or (2). To get the full win the host needs random access to
rows *without* retaining them — which is what the spike below tests.

---

## Spike results

Two prototypes, both checked in under [`scripts/large-file-spike/`](../scripts/large-file-spike/).

### 1. Host-side offset index

[`rowIndex.js`](../scripts/large-file-spike/rowIndex.js) scans the CSV once,
quote-aware, and records the byte offset of every record start into a
`Float64Array` — **8 bytes per row, independent of row width**. Any row range is
then served by seeking to the recorded offsets and parsing only that slice.

```
node scripts/large-file-spike/rowIndex.js bench-300mb.csv
```

| | 300 MB CSV, 4,966,842 rows |
|---|---|
| Index build | **0.74 s** |
| Index memory | **37.9 MB** (8 B/row) |
| Process RSS | **125 MB** |
| Random 100-row block fetch | **0.12 ms** |

Against the current path for the same file — which crashes, but would need
~1.3 GB of `rowData` plus ~750 MB of JSON plus escape copies — this is roughly
**35× less host memory**, and it is O(1) to jump anywhere.

### 2. AG Grid Community infinite row model

[`server.js`](../scripts/large-file-spike/server.js) +
[`index.html`](../scripts/large-file-spike/index.html) point a real
`rowModelType: 'infinite'` grid at that index, with `cacheBlockSize: 100` and
`maxBlocksInCache: 20`. [`probe.js`](../scripts/large-file-spike/probe.js) drives
it headlessly and reports the numbers.

| Step | Page JS heap | DOM rows | Blocks fetched | Rows ever in page |
|---|---|---|---|---|
| Initial load (first paint **0.16 s**) | 8 MB | 31 | 1 | 100 |
| Jump to row 2,483,419 | 10 MB | 42 | 2 | 200 |
| Jump to row 4,966,840 (last) | 12 MB | 31 | 3 | 242 |
| After 40 random deep jumps | 7–28 MB | 42 | 58 | 5,742 |

Jumping to the last row of a 5 M-row file materialized **242 rows total** and
took no perceptible time. Compare to the client-side model on a *smaller* file
(2.49 M rows): 49.5 s to first paint and 1325 MB of page heap. That is roughly
**300× faster to interactive and ~100× less page memory**, on the same vendored
Community build, with no license change.

Both halves are needed. The offset index alone fixes host memory; the infinite
row model alone fixes page memory and latency. Together they remove the ceiling.

---

## Options

Grouped by what they cost and what they actually fix. "Fixes" refers to the three
problems in [Summary](#summary).

### Phase 0 — stop the bleeding (fixes 1, partially)

Small, local, no architecture change.

- ✅ **Single-pass `escapeJsonForScript`.** One regex with a replacer instead of
  three chained `.replace()` calls removes two full-size string copies.
- ✅ **Stop pretty-printing large sidecars.** `grid-info.json` / `plot-info.json` /
  `dashboard-payload.json` at `JSON.stringify(…, null, 2)` is 4.19× the input and
  is the *first* thing to fail. Compact above 32 MB, pretty below, so small-file
  DX is unchanged.
- ✅ **Actionable errors instead of `Invalid string length`.** Name the file, the
  row count, the 512 MB cap, and the flag to use. The guard wraps the whole
  payload → HTML assembly, not just `JSON.stringify`, since escaping and template
  concatenation each build another full-size string and any of them can overflow.
- ✅ **`--max-rows` on `grid` and `--max-points` on `plot`** (both also override
  `dash`'s `maxTableRows` / `maxPlotPoints`), plus an explicit truncation notice.
  Gives users a way through today instead of a dead end.
- ✅ **Align the uncapped dashboard grid RPC** (`buildDashboardGrid`) with the
  capped table RPC.

Measured after Phase 0, same fixtures and machine:

| Input | `grid` before | `grid` after |
|---|---|---|
| 150 MB | **FAIL** `Invalid string length` | **ok**, 18.2 s, `index.html` 421 MB |
| 175 MB | (not previously reached) | **ok**, 21.5 s, `index.html` 491 MB |
| 200 MB | **FAIL**, bare V8 message | **FAIL**, names the file, 3,317,043 rows, the 512 MB cap, and `--max-rows` |
| 300 MB | **FAIL**, bare V8 message | **ok with `--max-rows 500000`**, 10.9 s, peak RSS 2413 MB |

So the ceiling moves from ~122 MB to somewhere between 175 MB and 200 MB — about
1.5×, not a fix — and past it there is now a usable escape hatch instead of a dead
end. `plot` on a 300 MB file with 5 y-columns drops from 3796 MB peak RSS (92 % of
the heap limit) to 2096 MB with `--max-points 50000`, and its `index.html` from
241 MB to 2.5 MB.

Phase 0 deliberately does not raise the fundamental ceiling; it makes the failure
honest and survivable.

### Phase 1 — columnar host representation (fixes 2)

Replace `RowItems[]` with a columnar store: one typed array per numeric column,
one string array (or dictionary-encoded index) per text column.

- Numeric columns collapse from boxed properties to 8 B/value, a large constant
  factor on the 3–4.5× amplification.
- The dashboard wire format is **already** columnar (`CliTablePayload.cols`), and
  `cliTables.ts` already converts between the two, so the target shape is proven
  and partly built.
- Cost: `PlotFileData` is load-bearing across `vsplotter.ts`, `extension.ts`,
  `dashboard.ts`, all three CLI emitters, and the webviews. Either a wide
  mechanical refactor or an adapter that presents a row-like view over columns.
- Does not remove the 512 MB cap on its own — it just moves the wall further out.

### Phase 2 — offset index + infinite row model (fixes 1, 2, 3)

The spiked design. Host builds an offset index; grid switches to
`rowModelType: 'infinite'` with a datasource that requests blocks over the
existing `postGridRpc` seam.

- Removes the ceiling rather than moving it: host memory becomes O(rows × 8 B),
  page memory becomes O(cached blocks).
- Reuses infrastructure that already exists (`postGridRpc`, `sendGridDataChunked`,
  `computeColumnStatistics` host-side).
- Cost: sort, column filter, quick filter, and aggregate `valueGetter` presets
  must move host-side. Host-side sort on a multi-million-row file needs its own
  answer — sort an index permutation, not the rows, and spill if needed.
- Row grouping and row selection are unused today, so the expensive parts of the
  migration do not apply.

### Phase 3 — offline/CLI output without inline data (fixes 1 for emitted HTML) — implemented

Even with a lazy grid in the IDE, `vsplotter grid` writes a self-contained folder,
and a self-contained file cannot exceed the string cap. Implemented as chunked
`grid-chunks/` sidecars above the lazy threshold (inline `--max-rows` preview
still available). Design notes that shaped the work:

- **Emit data as a sidecar the page fetches.** The CLI already emits a *folder*,
  and dashboards already relax CSP to `default-src 'self'` in `emitDash.ts`. A
  `data.json`/NDJSON sidecar plus `fetch` keeps `index.html` small and lets the
  offline page use the same infinite datasource. Breaks the
  single-file-you-can-email property for grids (dashboards keep it).
- **Chunked sidecars** (`rows-000.json`, …) so no single file or fetch is huge,
  and the offline datasource maps blocks to chunks directly.
- **Write the payload as a stream**, never materializing one giant JS string —
  necessary regardless, since `fs.writeFileSync` of a >512 MB string cannot work.
- **Keep inline for small inputs**, switch to sidecars above a threshold. Mirrors
  the existing interactive-vs-static export decision in
  `INTERACTIVE_EXPORT_SIZE_THRESHOLD_BYTES`.

### Phase 4 — plots specifically — implemented

Plots have a different shape of problem: the output is *points*, not rows.

- Standalone plots now default to `vsplotter.plot.maxRenderPoints` (100,000);
  `--max-points 0` still embeds every sample. Dashboard plots keep
  `maxPlotPoints` (50 k).
- Min/max decimation per bucket replaced stride as the default so spikes survive;
  `vsplotter.decimationMode` can restore `stride` or disable thinning.
- Plot/dashboard parses store selected columns in arrays instead of one object
  per row. The host keeps the full series and re-decimates the current x-window
  on zoom (the webview does not receive every point for large files).

### Options considered and not recommended

- **Raise `--max-old-space-size`.** Buys a constant factor, does nothing about
  the 512 MB string cap (the actual first failure), and cannot be set for the VS
  Code extension host anyway. Worth doing for the CLI as a documented escape
  hatch, not as the fix.
- **AG Grid Enterprise SSRM.** Better than the infinite model — real grouping and
  aggregation over lazy data — but it is a paid license and a bundle swap, and the
  Community infinite model already covers every feature this codebase uses.
- **SQLite / DuckDB as a backing store.** Genuinely the right answer for
  filtering and sorting hundreds of millions of rows, and DuckDB-WASM would give
  real SQL pushdown. But it adds a heavy native/WASM dependency to an extension
  whose selling point is being lightweight, and the offset index gets most of the
  benefit for ~200 lines. Revisit only if host-side sort/filter proves inadequate.
- **IndexedDB in the webview.** Moves page memory to disk, but the data still has
  to cross `postMessage` once in full, so it does not fix (1) or (2).
- **Sample-on-open (read the first N rows only).** Cheap and honest, and worth
  having as a fallback, but it is a different product: users open large files to
  find the anomaly at row 3 million.

---

## Recommendation

**Shipped:** Phase 0, Phase 2, Phase 3 (CLI sidecars), and Phase 4 (minmax + host
zoom). Phase 1 as a global `PlotFileData` rewrite was skipped; plots and
dashboards use a narrow columnar store instead.

**Original sequencing (kept for context):**

**Do Phase 0 now, then Phase 2, and treat Phase 1 as optional.**

The reasoning: Phase 0 is where the reported crash actually lives, and it is
cheap. Phase 2 is the only option that removes the ceiling instead of moving it,
and the spike shows it works on the library already vendored, with the
request/response seam already built. Phase 1 (columnar) is appealing and partly
pre-built, but if Phase 2 lands, the host stops holding all rows at all — which
makes the row-object representation much less important. Doing Phase 1 first
would be a wide refactor whose main benefit Phase 2 subsumes.

Sequencing within Phase 2:

1. Extract the offset index into `src/` with tests (quoting, CRLF, no trailing
   newline, custom delimiters, multi-byte UTF-8 — the spike's `splitRecord` is
   deliberately minimal and must be reconciled with `parseCSV`'s delimiter
   detection and type inference).
2. Add a block-read RPC alongside the existing grid messages, keeping
   `createGrid` for small files. Threshold-switch, so small files keep today's
   fully-featured client-side behaviour and nothing regresses.
3. Switch the grid webview to `rowModelType: 'infinite'` only above the threshold.
4. Move sort/filter/quick-filter host-side behind the datasource.
5. Then Phase 3 for the CLI/offline emitters, which can reuse the same datasource
   with chunked sidecars instead of `postMessage`.

Two things worth deciding early, because they shape the design:

- **Threshold or always-lazy?** Threshold-switching preserves every current
  feature for the common case and confines risk to large files, at the cost of
  two code paths to maintain. Given how much of the grid's feature set assumes
  full in-memory data, two paths is probably the right trade.
- **Truncate or refuse?** `dash` silently truncates at 100 k rows today. Silent
  truncation on a grid whose whole purpose is inspecting raw data seems worse
  than a clear message plus a `--max-rows` opt-in. Phase 0 takes the explicit
  route.

---

## Reproducing

```bash
npm run compile

# Baseline: where each CLI command fails, with peak RSS and failure signature.
node scripts/large-file-bench.js --sizes 50,150,300
node scripts/large-file-bench.js --sizes 300 --cases grid --json

# Host-side offset index, self-measuring.
node scripts/large-file-spike/rowIndex.js /tmp/vsplotter-large-file-bench/bench-300mb.csv

# AG Grid Community infinite row model over that index.
node scripts/large-file-spike/server.js /tmp/vsplotter-large-file-bench/bench-300mb.csv
# then open the printed URL, or drive it headlessly:
node scripts/large-file-spike/probe.js --shots /tmp/spike-shots
```

`large-file-bench.js` writes fixtures to `$TMPDIR/vsplotter-large-file-bench` and
reuses them across runs; delete that directory to reclaim disk. Generating
50/150/300 MB takes a few seconds and ~500 MB.

The spike probe prefers Playwright (already used by
[`cli-dash-screenshots.js`](../scripts/cli-dash-screenshots.js)) and falls back to
`puppeteer-core` plus the Chrome that `vsplotter doctor` discovers.

## See also

- [CLI guide](cli.md) — `serve`, `--max-rows` / `--max-points`, and the emitted folder layout
- [Dashboard configuration](dashboard-configuration.md) — `maxTableRows` / `maxPlotPoints` / `maxFullEvalFileMb`
- [CLI baseline and deferred items](cli-plan.md)
