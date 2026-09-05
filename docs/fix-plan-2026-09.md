# Fix plan — dashboard file binding, grid formula chaining, tree-view refresh

Status: **plan only, nothing implemented**. Written for a follow-up agent. Every diagnosis below was
reproduced in this repo; the reproduction commands are in [Appendix A](#appendix-a--reproduction-harness)
and the raw transcripts are quoted inline.

**Implement this plan first.** Chart decorations, CSV export, and plot decimation wait until these
fixes land. Decimation is a follow-up plan entirely — see [`plans/README.md`](plans/README.md).

### Decisions (2026-09-03)

| Topic | Decision |
|---|---|
| Sequencing | Fixes in this file first; decorations + CSV after; decimation deferred |
| §1d `--check` exit codes | **Ship as a fix** — CI matches the IDE. Changelog `### Fixed`. See [§1d](#1d--cli---check-only-ever-evaluates-the-first-file). |
| §3 collapse on refresh | Collapse **all** `vsplotterPlots` nodes recursively. Gate it with a user setting that **defaults to true** (see [§3](#3--collapse-the-tree-recursively-when-the-file-explorer-refreshes)). |
| §4 sections TOC | **Default on** for `sections` mode with more than one file; `toc: false` opts out. Update README / dashboard-configuration / schema. Regenerates `08g-dashboard-runs-sections`. |
| §6 HTML nesting | Belt-and-suspenders: `mode === 'composite'` is always multi-file, **and** scan the resolved HTML body for `source="` / `src(` so non-composite HTML that binds extra files is also excluded. Composite must never nest. |
| §6 `fileExplorer: true` | Keep as an explicit override that **forces nesting** even when the predicate says no. Document it. |

Seven requests are covered, in the numbering the reporter used:

| # | Request | Kind | Verdict after investigation |
|---|---|---|---|
| 1 | Aggregate / sections dashboards use the wrong file's data | bug | **Reproduced** — four distinct defects, see [§1](#1--dashboards-bind-the-wrong-file-in-aggregate--sections-mode) |
| 2 | Grid custom formulas are not recursive | bug | **Reproduced** — three layers block it; AG Grid itself already supports chaining, see [§2](#2--grid-custom-formulas-cannot-reference-other-computed-columns) |
| 3 | Collapse the tree recursively on refresh | change | Straightforward; proven mechanism already used by tests, see [§3](#3--collapse-the-tree-recursively-when-the-file-explorer-refreshes) |
| 4 | Table of contents for `sections` mode | feature | Feasible; reuse existing slug/scroll/TOC-CSS pieces, see [§4](#4--table-of-contents-for-sections-mode) |
| 5 | "Rendering" label flashes per file in `sections` mode | bug | **Reproduced** — label is rewritten 2×N times and left stale, see [§5](#5--rendering-status-label-flashes-once-per-file-in-sections-mode) |
| 6 | Don't nest composite (multi-file) dashboards under single files | bug | **Confirmed** — `Split run (composite)` nests under both of its files today, see [§6](#6--stop-nesting-multi-file-dashboards-under-single-explorer-files) |
| 7 | Update plot settings in place when `vsplotter.json` changes | change | **Confirmed** — nodes are appended, stale ones never pruned, see [§7](#7--update-plot-settings-in-place-on-vsplotterjson-reload) |

## How to work this plan

Build / verify (see [`AGENTS.md`](../AGENTS.md) for the full table and the headless caveats):

```bash
npm run compile          # tsc
npm run lint             # eslint src
xvfb-run -a npm run test # Mocha in a real VS Code instance (downloads VS Code on first run)
npm run test:cli         # CLI check + cli.test.js
```

Webview code (`media/*.js`) is **not** covered by `tsc` or `eslint`; the only automated coverage is the
VS Code suite plus the GUI screenshot suite. Use the headless harness in
[Appendix A](#appendix-a--reproduction-harness) to verify `media/dashboard.js` and
`media/plot-standalone.js` behaviour changes before and after each fix.

Suggested commit order — earlier items are self-contained and de-risk the later ones:

1. §5 status label (smallest, no behaviour change beyond the banner)
2. §1c label disambiguation (makes the remaining §1 work observable)
3. §1a / §1b / §1f source resolution and aggregate binding
4. §1d CLI `--check` per-file evaluation (**exit-code-visible change**)
5. §2 grid formula chaining
6. §6 explorer nesting predicate (**visible tree change**)
7. §3 collapse on refresh
8. §7 in-place settings updates
9. §4 sections TOC (last — it rewrites screenshot baselines)

Follow the AGENTS.md commit-message rule (short imperative subject, varied verb) and make one commit per
logical change.

### Versioning

`## [1.10.8]` is already open on `feat/v1.10.8_updates` (`package.json` is `1.10.8`). Merge every
user-facing bullet into that section. Do not bump the version again and do not add a second heading.
Re-run the release check before editing `CHANGELOG.md`; this plan document does not bump anything.

### Documentation to update

- `README.md` — new `toc` dashboard option (§4, default on), the explorer-nesting rule plus
  `fileExplorer: true` override (§6), `vsplotter.collapseExplorerOnRefresh` (§3)
- `docs/dashboard-configuration.md` — `toc` in the def table (default on for multi-file `sections`),
  `mode` table for sections TOC, and the `fileExplorer` row (currently documents nesting for every
  matched file, which §6 narrows; mention the `true` override)
- `docs/dashboard-json-widgets.md` — how `source` resolves relative to a section (§1a) and aggregate
  widget binding (§1b)
- `docs/cli.md` — `--check` now evaluates every matched file for multi-file modes (§1d)
- `schemas/vsplotter.json` — `toc` property (§4)

---

## 1 — Dashboards bind the wrong file in aggregate / sections mode

Reported as "data from run 1 would still be used when selecting run 7". Investigation found four separate
defects that all present that way, plus two latent hazards. Fix them together; each has its own test.

The sample catalog is a ready-made reproduction: `Runs (sections)` matches
`media/data/dashboards/runs/run_001.csv`, `run_002.csv`, `run_003/data.csv` and `run_004/data.csv`, so two
of the four peers share the basename `data.csv`. Ground-truth `max(Temp)` per file is
`124.03 / 124.80 / 125.08 / 125.23`.

### 1a — `source` resolves globally, ignoring the section that is rendering (root cause)

`resolveFile(source)` in `media/dashboard.js:565` walks `payload.files` with fixed precedence (exact path →
path suffix → basename → loose `endsWith` → basename stem) and returns the **first** hit. It has no notion
of "the file this section/selection is currently rendering". `sections` mode renders the same widget list
once per file (`renderSectionsMode`, `media/dashboard.js:3807`), so a widget declaring
`source: "data.csv"` binds `run_003/data.csv` in **every** section — including inside `run_004`'s own
section.

Reproduced (`--eval` output; "Peak (section file)" has no `source`, the other two do):

```
#0 | heading=…/runs/run_001.csv     | Peak (section file) 124.03 | Peak (source=data.csv) 125.08
#1 | heading=…/runs/run_002.csv     | Peak (section file) 124.80 | Peak (source=data.csv) 125.08
#2 | heading=…/runs/run_003/data.csv| Peak (section file) 125.08 | Peak (source=data.csv) 125.08
#3 | heading=…/runs/run_004/data.csv| Peak (section file) 125.23 | Peak (source=data.csv) 125.08
```

Section `#3` should read `125.23` for `source: "data.csv"`; it reads run_003's `125.08`.

Call sites that inherit the defect:

- `media/dashboard.js:644` — `tableForWidget(widget, defaultTable)`: a widget with `source` bypasses the
  section's `defaultTable` entirely.
- `media/dashboard.js:3149` — `tableForSourceAttr(node, defaultTable)`: same path for HTML
  `<vsp-* source="…">` tags inside `renderHtmlTemplate`.
- `src/dashboard.ts:2968` — `resolveMatchedSource(...)`: the host-side mirror, used by the column-projection
  planner and the CLI.
- `src/dashboardParseColumns.ts:39` — `widgetAppliesToFile()` uses `resolveMatchedSource`, so the parse
  plan for a file can also be computed against the wrong widget set.
- `src/cli/checkDash.ts:506` — `resolveSource()`, same precedence (deliberately mirrored in 1.10.6).

**Fix.** Thread a context file through resolution instead of resolving against the whole set:

1. Change `resolveFile(source)` → `resolveFile(source, contextFile)`. When `contextFile` is provided,
   first test *only* `contextFile` against the same precedence ladder; if it matches, return it. Otherwise
   fall back to today's global scan. This keeps `composite` mode (which has no context file) unchanged and
   makes `sections` / per-file rendering resolve `data.csv` to the section's own `data.csv`.
2. Pass the context file from `renderWidgetsForFile` (`media/dashboard.js:2680`) →`tableForWidget` and from
   `renderHtmlTemplate` → `tableForSourceAttr`, and to check-widget `when.window.source` /
   `when.measure.source` resolution.
3. Add the same optional `preferred` argument to `resolveMatchedSource` (`src/dashboard.ts:2968`) and pass
   it from `widgetAppliesToFile` and from `checkDash.resolveSource` so host, CLI and webview agree —
   1.10.6 deliberately unified these three, so they must stay unified.
4. Surface ambiguity instead of hiding it: when a `source` matches more than one file at the same
   precedence tier and no context file disambiguates it, render the widget with a visible warning (reuse
   `sourceErrorWidget`'s styling at `media/dashboard.js:638`) and log it from `--check`. Duplicate
   basenames across peer runs are the normal case for this repo's users.

**Tests.** `src/test/dashboard.test.ts` already covers `resolveMatchedSource` precedence around line 1464;
add duplicate-basename cases with and without `preferred`. Add a CLI check test that a sections dashboard
with `source: "data.csv"` reports each section against its own file.

### 1b — Aggregate mode hardwires `files[0]` for `grid` and `markdown` widgets

In `renderAggregateSection` (`media/dashboard.js:2850`):

- `media/dashboard.js:2893` — markdown interpolates `tables[payload.files[0]]`, so `{{file.basename}}` and
  `{{data.*}}` always describe the first file, with no caption saying so.
- `media/dashboard.js:2923` — grid widgets always request `file: payload.files[0]` and append
  `Showing <basename> (first file)`.
- `widget.source` is **ignored** in this branch, so an aggregate dashboard cannot pin a widget to a chosen
  file even explicitly.

Reproduced: the per-file summary table is correct (`run_001 124.03 … run_004/data.csv 125.23`) while the
same page shows `md file = run_001.csv` and `Showing run_001.csv (first file)`.

**Fix.** Route the aggregate markdown/grid branches through `tableForWidget(widget, tables[files[0]])` so
`source` is honoured, keep first-file behaviour as the default, and label it consistently: give markdown
the same `check-detail` caption the grid gets, and build both captions from `disambiguateFilePaths`
(`media/dashboard.js:528`) rather than `basenameOf`. Note `both` mode already excludes grids from the
aggregate half (`media/dashboard.js:2902`, added in 1.10.6) — leave that alone.

### 1c — File labels are ambiguous exactly when peers share a basename

`renderSourceList` (`media/dashboard.js:621`) prints raw basenames, and the per-file section heading
(`media/dashboard.js:3786`) uses `basenameOf(file)`. The file bar for the sample runs therefore reads:

```
Files: 4 files: run_001.csv, run_002.csv, data.csv, data.csv
```

and switching between `run_003/data.csv` and `run_004/data.csv` in `both` / `per-file` mode shows the
heading `data.csv` both times. The switcher (`media/dashboard.js:4226`) and the aggregate summary table
already disambiguate. This alone can make correct data look like wrong data, and it is almost certainly
part of what was reported.

**Fix.** Use `disambiguateFilePaths` for the file bar and for per-file section headings, keeping the full
path in the `title` attribute (the switcher already does exactly this).

### 1d — CLI `--check` only ever evaluates the first file

`src/cli/checkDash.ts:506` returns `files[0]` whenever a check has no explicit `source`, for every mode.
For `sections` / `aggregate` / `both` the IDE evaluates checks per file, so the CLI verdict silently
ignores every other run:

```
$ node out/cli.js dash 'Runs (sections)' --check
[dash] checking 4 source files…
…
Dashboard check: PASS
  [PASS] Peak ≤ 125° — 124.0
  [PASS] ≤ 5 crossings — 3 crossings
```

`run_003/data.csv` (125.08) and `run_004/data.csv` (125.23) both violate `Peak ≤ 125°`, and the sample's
own sections dashboard renders those as **FAIL** in the browser. CI wired to `--check` is green on failing
runs.

**What the exit-code change actually means (read before implementing).** Today a script or CI job that
runs `vsplotter dash 'Runs (sections)' --check` gets **exit 0 / PASS** because only `run_001.csv`
(124.03 ≤ 125) is evaluated. After this fix the same command evaluates all four files, prints FAIL for
`run_003` and `run_004`, and the process exits **non-zero**. Anyone already using `--check` as a gate on
multi-file dashboards will see builds that were green turn red — which matches the IDE, but it is a
breaking change to the CLI contract. Options:

1. **Ship as a fix** (plan's original recommendation) — CI starts matching the browser. Changelog
   `### Fixed`. Update `docs/cli.md`, `examples/cli/dash-check.sh`, and `test:cli`.
2. **Warn but keep exit 0** until a later version — print the per-file FAILs, add a note that a future
   release will fail the process, leave the exit code alone.
3. **Flag** — e.g. `--check-all-files` / `--check-first-file` so existing scripts stay green until they
   opt in.

**Decision (2026-09-03): option 1 — ship as a fix.** Per-file evaluation and a worst-verdict exit code
are the correct CLI contract; existing multi-file `--check` CI that was green on a first-file-only PASS
will start failing, which matches the IDE.

**Fix.** For `sections`, `aggregate` and `both`, evaluate the check set once per matched file, print
`file → check` rows, and reduce the overall verdict to the worst result across all files (FAIL > WARN >
SKIP > PASS). Keep `per-file` and `composite` behaviour as-is: `per-file` has a single selected file, and
`composite` binds by `source`. Changelog `### Fixed`, update `docs/cli.md`, and check
`examples/cli/dash-check.sh` plus the `test:cli` script (which asserts `gate-card --check` exits 1).

### 1e — Missing generation guard after heavy widget mounts (hardening)

`appendWidgetsToContainer` (`media/dashboard.js:2776`) awaits `mountOne(w, ph)` inside a per-widget async
job and then mutates the DOM and `plotCharts` **without** re-checking
`generation !== renderGeneration`. `cancelPendingRequests()` (called from `renderSelectedFileSection`)
covers in-flight RPCs but not RPCs that already resolved. A rapid `both`-mode switch probe did **not**
reproduce stale content, so this is latent rather than confirmed — add the guard anyway, since every other
async step in that file has one.

### 1f — Overlay cache misses parse peers with another file's parse options

`buildDashboardOverlayPlot` (`src/extension.ts:1306`) builds one `dashboardParseOptions(largest, …)` and
hands it to `createOverlayPlotInfo`, which on a preloaded-cache miss calls
`parseFile(filePath, parseOptions)` for a *different* file (`src/vsplotter.ts:7442`–`7448`). Parse options
carry per-file concerns (custom-format converter, format params such as an HDF5 dataset), so a miss can
parse a peer with the wrong options. Warming usually populates the cache first, which is why this has not
been reported.

**Fix.** Pass a `(filePath) => ParseOptions` factory (or a per-path map) into `createOverlayPlotInfo`
instead of a single options object, keeping the progress-label behaviour for the largest file.

---

## 2 — Grid custom formulas cannot reference other computed columns

Reported: "apply a formula on column 1 to create column 2, you can't then create column 3 from column 2;
`plotComputedColumns` works in JSON settings."

**Key finding: AG Grid already supports the chain.** A `valueGetter` receives a native `params.getValue`,
and it resolves a computed column. Verified in a real grid page (`Double = params.data["Temp"] * 2`,
`ChainViaGetValue = params.getValue("Double")`):

```
headers=["Time","Temp","Double","Chain Via Get Value"]
  Time=0 | Temp=92    | Double=184    | ChainViaGetValue=184
  Time=1 | Temp=93.83 | Double=187.66 | ChainViaGetValue=187.66
```

So **no evaluator, dependency graph or multi-pass row materialization is needed** — do not port
`evaluateAndMergePlotComputedColumns` / `topologicalSortPlotComputedKeys` into the grid. Three VSPlotter
layers are what break chaining:

### 2a — Chained columns are silently dropped at load

`gridPresetColumnAppliesToFile` (`media/plot-standalone.js:550`) keeps a computed column only when every
statically extracted reference is a **CSV header**:

```js
const refs = extractValueGetterColumnRefs(getterExpr);
// Keep only if it references at least one real column and no missing ones.
return refs.length > 0 && refs.every(name => headerSet.has(name));
```

`createGrid` applies it at `media/plot-standalone.js:1170`. Reproduced — the chained columns do not even
appear as headers:

```
columnDefs: Time, Temp, Double=params.data['Temp']*2,
            QuadViaData=params.data['Double']*2, QuadViaGetValue=params.getValue('Double')*2
headers=["Time","Temp","Double"]
```

**Fix.** Make the known-name set `CSV headers ∪ fields of the other computed columnDefs being merged`. That
needs two passes in `createGrid`: collect candidate computed fields from the incoming `columnDefs` first,
then filter. Reject only genuinely unknown references and dependency cycles. The guard exists to stop
phantom columns leaking in from the global `""` preset, so keep that property — but prefer
**warn-and-keep** over silent drop (see 2d).

### 2b — `params.data` never contains computed values

Same probe, reading the real AG Grid params:

```
Probe = gv=function chainedInData=false dataKeys=<Row>/Time/Temp
```

`typeof params.getValue === 'function'`, but `params.data` holds only CSV fields, so every
`params.data["<computed>"]` reference evaluates to `undefined`. Everything VSPlotter generates uses
`params.data[...]`:

- `media/plot-standalone.js:42`–`116` — `makeDisplayedRowDeltaValueGetterExpression`,
  `makeUnaryColumnValueGetterExpression`, `makeAggregateColumnValueGetterExpression`
- `media/plot-standalone.js:141` — `getGridFormulaPresetExpression`
- `media/plot-standalone.js:208` — `applyGridTransformPresetAsNewColumn` (context-menu "Add derived column")
- `media/plot-standalone.js:2430` — `saveColumnSettings`
- `media/plot-standalone.js:2686` — `insertCustomColumn`

`media/grid.html:756` already documents `params.getValue` in the formula editor, so the docs are ahead of
the code.

**Fix.** Emit `params.getValue("X")` whenever `X` is a computed column (keep `params.data["X"]` for real
CSV fields — it is cheaper and is what `_valueGetterString` ref extraction understands best). Add a single
helper used by every generator and by the load path, and consider rewriting legacy
`params.data["<computed>"]` references to `params.getValue(...)` on load so already-saved broken settings
start working.

One caveat: the row-delta preset reads `prevRow.data[f]` (`media/plot-standalone.js:42`–`49`), which cannot
work for a computed source. Either resolve the previous node's value through the source column's own getter
(`getColumnValue(columnId, node)` at `media/plot-standalone.js:478` is the existing pattern) or explicitly
reject computed sources for that preset with a clear message.

### 2c — The editor never offers computed columns as inputs

`insertCustomColumn` passes `computedIdChoices: []` (`media/plot-standalone.js:2709`) and builds
`columnChoices` from `gridData.headers` only; `openColumnSettingsEditor`
(`media/plot-standalone.js:2034`) builds its field dropdown the same way. The shared editor uses
`columnChoices ∪ computedIdChoices` for autocomplete and for its "unknown refs" warning
(`media/computed-column-editor.js:86`, `266`), so referencing a computed column is both undiscoverable and
flagged as an error. The chart side does this correctly — `media/chart.html:1253` and `1300` pass the other
computed ids.

**Fix.** Pass `flattenGridColumnDefs(gridOptions.columnDefs).filter(c => c._valueGetterString).map(c => c.field)`
as `computedIdChoices` from both grid entry points, and exclude the column currently being edited so a
self-reference is still reported.

### 2d — The reference extractor matches inside string literals

`extractValueGetterColumnRefs` (`media/plot-standalone.js:523`) is two regexes over raw source. While
building the probes above, the expression `'getValue(' + k + ')='` produced the phantom reference `+k+`,
which failed the header check and made the whole column vanish with no message. Tighten the patterns
(require identifier-shaped names, ignore matches that cannot be column names) and make
`gridPresetColumnAppliesToFile` fail open — keep the column and surface a warning rather than dropping it.

### Persistence (no change expected)

`getCurrentGridSettings` (`media/plot-standalone.js:1482`) already serializes `_valueGetterString` into
`gridOptions.columnDefs[].valueGetter`, and `params.getValue` is order-independent at evaluation time, so
only the load-time filter needs the two-pass fix. Verify a full round-trip: create col2 from col1, col3
from col2, save settings, reopen the grid.

**Tests.** There is no automated coverage of grid `valueGetter` behaviour today (all computed-column tests
in `src/test/extension.test.ts` are plot-side). Add unit tests for the extracted helpers —
`extractValueGetterColumnRefs` (including the string-literal case) and the applies-to-file predicate with a
chained column — and verify the rendered chain with the harness in Appendix A.

---

## 3 — Collapse the tree recursively when the file explorer refreshes

`vsplotter.refreshExplorer` (`src/extension.ts:4829`) only calls `plotTreeDataProvider.initialize()`:

```ts
vscode.commands.registerCommand('vsplotter.refreshExplorer', async () => {
    await plotTreeDataProvider.initialize();
})
```

Every `PlotTreeItem` gets a stable `id` from `buildPlotTreeItemId` (`src/vsplotter.ts:2036`, assigned at
`2151`), so VS Code restores the previous expansion state after the refresh — which is why nothing
collapses. Setting `collapsibleState = Collapsed` during rebuild does not win against the persisted state,
and changing ids would break `getParent`/`reveal` (`src/vsplotter.ts:4075`).

**Fix.** Execute the view's built-in collapse-all after the refresh completes, gated by a user
setting that **defaults to true**:

```ts
if (getUserSettings().collapseExplorerOnRefresh !== false) {
    await vscode.commands.executeCommand('workbench.actions.treeView.vsplotterPlots.collapseAll');
}
```

Add `vsplotter.collapseExplorerOnRefresh` (boolean, default `true`) to `contributes.configuration` in
`package.json` and to `UserSettings` in `src/vsplotter.ts`. Document it in `README.md` under tree /
explorer settings. Default-on matches the request: refresh collapses **all** `vsplotterPlots` nodes
recursively (File Explorer, Saved Plots, Saved Settings, Dashboards, Formats). Set the setting to
`false` to keep today's restore-expansion behaviour.

The view id is `vsplotterPlots` (`package.json:524`, created at `src/extension.ts:4735` with
`showCollapseAll: true`), and `src/test/guiRegression.screenshots.test.ts:345` already drives this exact
command, so the mechanism is proven in this repo.

Placement matters: `FileExplorerRootItem.initializeExplorer` (`src/vsplotter.ts:2885`) fires tree-data
changes **progressively** while scanning, so collapse after `initialize()` resolves, not inside it, and
confirm a late scan fire cannot re-expand. Two consequences to note in the CHANGELOG: this collapses the
whole `vsplotterPlots` view when the setting is on, and it only applies to the explicit **Refresh**
action, not to `reloadAutoPlotConfigs` triggered by a config write (see §7).

**Tests.** `src/test/extension.test.ts` has refresh coverage around lines 3359–3406; add a case asserting
the collapse command is issued once after a refresh when the setting is true (stub `executeCommand`), and
a case that it is **not** issued when the setting is false.

---

## 4 — Table of contents for `sections` mode

`sections` mode renders `<div class="dash-section">` per file with a `.section-heading` containing a plain
`<span>` and **no `id`** (`sectionHeading`, `media/dashboard.js:3734`; loop at `3819`–`3834`). CSS lives in
`media/dashboard.html:93`–`102`.

Pieces to reuse rather than reinvent:

- `slugify(s)` — `media/dashboard.js:941`
- `scrollToWidget(id)` — `media/dashboard.js:1090`, smooth scroll plus a flash highlight
- `disambiguateFilePaths(filePaths)` — `media/dashboard.js:528`, for short unique TOC labels
- `.report-toc` / `.back-top` CSS and markup patterns already hand-written in the HTML templates, e.g.
  `media/data/dashboards/templates/run-report.html:79`–`172`

**Implementation.**

1. Add `toc?: boolean` to `DashboardDef` (`src/dashboard.ts:406`–`461`), validate it in
   `dashboardValidationError` (near the `mode` check at `src/dashboard.ts:1498`), add it to
   `schemas/vsplotter.json` beside the `mode` enum at line 1523, forward it in `buildDashboardPayload`
   (`src/extension.ts:1498`), and include it in the embedded-HTML manifest merge so
   `effectiveDashboardDefForTree` sees it.
2. Give each section a stable anchor: extend `sectionHeading` to set
   `id = 'sec-' + slugify(disambiguatedLabel)` and a `scroll-margin-top` (the templates use `56px`).
3. In `renderSectionsMode`, build the TOC once before the file loop (labels come from
   `disambiguateFilePaths(payload.files)`, so no need to wait for tables), append it to the staging
   container, and wire clicks through the existing smooth-scroll helper.
4. **Default on (confirmed).** Default `toc` to true for `sections` mode with more than one file;
   `toc: false` opts out. Update `README.md`, `docs/dashboard-configuration.md` (def table + `mode`
   table), and `schemas/vsplotter.json`. That intentionally changes the
   `08g-dashboard-runs-sections` screenshot baseline — regenerate it in the same commit.
5. Print / PDF: `media/dashboard-print.css:17`–`18` hides `.report-toc` and `.back-top`. A stacked
   multi-run PDF benefits from a TOC, so give the generated nav its own class instead of reusing a
   print-hidden one, and check `src/cli/printPdf.ts` still paginates (it waits for
   `.dash-widget-pending` to clear, which a static TOC does not affect).

Export needs no special handling: self-contained export replays the same renderer.

**Tests.** `src/test/dashboard.test.ts` for `toc` validation and manifest merge; regenerate the sections
screenshot in `src/test/guiRegression.screenshots.test.ts` and verify with the Appendix A harness that the
anchors scroll to the right sections.

---

## 5 — "Rendering" status label flashes once per file in `sections` mode

Two writers fight over one banner. `renderSectionsMode` sets a message **per file**
(`media/dashboard.js:3824`):

```js
setDashStatus('Rendering section ' + (i + 1) + '/' + files.length + '…', generation);
```

and `appendWidgetsToContainer`, called once per section, immediately overwrites it with a count scoped to
that one section (`media/dashboard.js:2760`–`2768`):

```js
setDashStatus('Rendering ' + heavyTotal + ' chart(s)/grid(s)…', generation);
```

So a 4-file × 1-chart dashboard rewrites the label 8 times, always showing `1 chart(s)/grid(s)` instead of
the 4 it is really doing. Both probes also captured the banner **still set after the render finished**
(`status=Rendering section 4/4…` and `status=Rendering 1 chart(s)/grid(s)…`), so the clear path from
`finishRender` (`media/dashboard.js:4083`) → `hideDashStatus` (`media/dashboard.js:92`) needs checking too —
verify whether the text is merely left behind on a hidden element or the banner really stays visible.

For contrast, file loading is already aggregated properly in `loadTablesParallel`
(`media/dashboard.js:111`), and `renderAggregateSection` has the same per-section pattern but only one
section, so it looks smooth.

**Fix.**

1. In `renderSectionsMode`, compute the total heavy-widget count once
   (`files.length × heavyCount(payload.widgets)`, or the sum when sections differ) before the loop.
2. Pass a shared mutable progress object (`{ done, total }`) into `appendWidgetsToContainer` so it
   *increments* rather than resetting, and emit one monotonic message such as
   `Rendering 7/16 charts/grids (file 2/4)…`.
3. Drop the per-file `Rendering section i/N…` write, and only call `setDashStatus` when the rendered text
   actually changes.
4. Confirm `finishRender()` clears the banner in `sections` mode.

**Tests.** No unit coverage exists for `setDashStatus`. Verify with the Appendix A harness that the final
`#dash-load-banner` text is empty/hidden and that intermediate messages are monotonic.

---

## 6 — Stop nesting multi-file dashboards under single explorer files

`attachFileExplorerDashboards` (`src/vsplotter.ts:3664`) nests a dashboard under every explorer file its
`files` / `glob` / `match` selects, gated only by `shouldShowDashboardInFileExplorer`
(`src/dashboard.ts:2682`), which is just `def.fileExplorer !== false`. Opening a nested leaf forces a
single file (`src/extension.ts:2532`):

```ts
if (boundFile) {
    // Nested under File Explorer — bind to the parent file only.
    files = [boundFile];
}
```

A composite dashboard cannot work under that constraint: its widgets bind to *different* files via
`source`. The shipped `Split run (composite)` sample lists `split/process.csv` and `split/telemetry.csv`,
so today it nests under both — exactly the reported problem.

**Fix.** Add `isSingleFileDashboard(def)` next to `shouldShowDashboardInFileExplorer` in
`src/dashboard.ts` (export it; that file already has unit coverage) and require it at
`src/vsplotter.ts:3701`:

```ts
if (!shouldShowDashboardInFileExplorer(effective) || !isSingleFileDashboard(effective)) { continue; }
```

Recommended predicate — treat a dashboard as **not** single-file when any of:

- `mode === 'composite'` (widget-to-file binding is the whole point of the mode)
- any widget declares `source` — check the post-`include` `widgets` array, since
  `parseDashboardsWithErrors` (`src/dashboard.ts:1625`) expands includes; `source` is valid on markdown,
  stat, events, plot, grid, check and compare widgets (`src/dashboard.ts:47`, `59`, `80`, `115`, `271`,
  `314`, `382`)
- any check widget's `when.window.source` or `when.measure.source` is set
  (`WindowMeasureSpec`, `src/dashboard.ts:199`–`217`)
- `baseline` is set (`src/dashboard.ts:432`) — it needs a peer file that a bound single file cannot supply

This is precisely the reporter's rule ("only include dashboards that are truly a single file, e.g. don't
use the `source` keyword") and it is deliberately narrower than "any multi-file mode":
`docs/dashboard-configuration.md:195` documents nesting for matched files, and
`src/test/guiRegression.screenshots.test.ts:894`–`926` asserts run dashboards nest under `run_001.csv`.
`aggregate` / `both` / `sections` without `source` or `baseline` degrade gracefully to a one-file
dashboard, so keep nesting them.

Details to get right:

- Run the predicate on the **merged** def from `effectiveDashboardDefForTree` (`src/vsplotter.ts:3641`) so
  an embedded HTML manifest counts.
- HTML dashboards have no `widgets`; their `source` attributes live in the template body. **Do both**
  (belt-and-suspenders; composite must never nest):
  1. Treat `mode === 'composite'` (merged manifest, including HTML embeds) as not single-file.
  2. Resolve the body (`readDashboardHtmlTemplate`) and scan for `source="` / `src(` so a non-composite
     HTML dashboard that still binds extra files is also excluded. Prefer a conservative scan (any
     match counts) over trying to parse expressions — a false positive only hides a nest, a false
     negative reintroduces the bug.
- Keep `fileExplorer: true` as an explicit author override that forces nesting even when the predicate
  says no (**confirmed**), so anyone relying on today's behaviour has a one-word fix. Mention it in the
  CHANGELOG bullet and in `docs/dashboard-configuration.md`.
- The dashboard still appears (with its full file set) under the **Dashboards** root via
  `buildDashboardsRoot` (`src/vsplotter.ts:3630`) — only the per-file nesting is removed.

**Tests.** Unit-test the predicate in `src/test/dashboard.test.ts` next to the existing
`shouldShowDashboardInFileExplorer` tests (~line 963), covering composite, widget `source`,
`when.*.source`, `baseline`, plain `per-file`, HTML `mode: composite`, HTML body `source="` / `src(`,
and the `fileExplorer: true` override. Re-check the GUI screenshot expectations for the explorer tree.

---

## 7 — Update plot settings in place on `vsplotter.json` reload

Confirmed data flow:

1. The watcher on `.vscode/vsplotter.json` (`src/vsplotter.ts:3976`) calls `reloadAutoPlotConfigs`
   (`src/vsplotter.ts:3839`).
2. `loadAutoPlotConfigs` (`src/vsplotter.ts:3536`) resets `_autoPlotConfigs`, `_dashboards`,
   `_dashboardErrors` and `_templates` — but **not** the tree nodes those configs produced
   (`settingsRoot.children`, `savedPlotsRoot`, file-node children).
3. `syncFileMetadata` (`src/vsplotter.ts:3942`) → `applyAutoPlotConfigs` (`src/vsplotter.ts:3862`) →
   `addItem(filePath, PlotSettings.fromJSON(obj), { updateAutoConfig: false })`.
4. `addItem` (`src/vsplotter.ts:4115`) dedupes solely on exact serialized equality:
   `this.settingsRoot.children.find(item => item.settings?.json === settings.json)`.

So editing a plot's title, columns or `opts` in `vsplotter.json` changes `PlotSettings.json`, no existing
node matches, a new node is added — and the node built from the previous file contents is never pruned.
Deleting an entry from the file leaves its node behind for the same reason.

**Fix (recommended).** Give config-derived nodes provenance and rebuild them on reload:

1. Tag nodes created by `applyAutoPlotConfigs` with their origin (source config index + pattern + slot
   index, or a simple `fromAutoConfig` flag plus the pattern).
2. In `reloadAutoPlotConfigs`, before `syncFileMetadata`, remove all nodes carrying that provenance from
   `settingsRoot`, `savedPlotsRoot` and the file-explorer file children — then re-apply. That gives
   "update in place" semantics keyed by pattern + slot instead of serialized JSON, and fixes deletions at
   the same time. Keep the whole thing inside the existing `withTreeRefreshSuspended` block so it remains
   one `onDidChangeTreeData` fire (asserted by `src/test/extension.test.ts:3370`–`3406`).
3. Do not disturb interactively saved plots that are not config-derived.
4. Expansion state: `buildPlotTreeItemId` (`src/vsplotter.ts:2036`) keys ids on
   scope + filename + `settings.json`, so an edited plot gets a new id and collapses. To truly update in
   place, either key auto-config node ids on pattern + slot, or reuse the existing in-place updaters —
   `SettingsRootItem.updatePlotItem` (`src/vsplotter.ts:2276`), `SavedPlotsRootItem.updatePlotItem`
   (`2685`) and `FileExplorerRootItem.updatePlotItem` (`3125`) — matching old slot to new settings.
5. The `pattern: ""` global-settings branch (`src/vsplotter.ts:3874`) has the same append behaviour;
   include it.

There is a working precedent for the mirror direction: `upsertGridInAutoPlotConfigs`
(`src/vsplotter.ts:4430`) already replaces a grid entry by its previous JSON, and the webview save path
(`src/extension.ts:450`–`477`) already updates a plot item in place by its old JSON. A narrower fix is an
`upsertPlotInAutoPlotConfigs` modelled on those, but it will not clean up entries deleted from the file.

**Tests.** `src/test/extension.test.ts`: reload with an edited entry asserts exactly one node with the new
title; reload with a removed entry asserts the node is gone; reload with an unchanged entry asserts no
duplicate and a single refresh fire. Related existing tests to keep green:
`src/test/fileExplorerRootItem.test.ts:588`–`652` (refresh without duplicate folders) and the
`applyAutoPlotConfigs` cases at `src/test/extension.test.ts:1778` and `5669`.

---

## Appendix A — reproduction harness

`media/*.js` runs only in a browser, so the fastest loop is: emit an offline page with the CLI, then
inspect what the real renderer produced. `scripts/cli-dash-screenshots.js` does this with Playwright, which
is **not** in `devDependencies`; `scripts/offline-dash-probe.js` (added with this plan) does it with plain
headless Chrome over the DevTools protocol using Node built-ins only.

```bash
npm run compile

# Any dashboard from the shipped catalog…
node out/cli.js dash 'Runs (sections)' --out /tmp/probe-sections
# …or a hand-written catalog: node out/cli.js dash '<Name>' --settings /tmp/probe.json --out /tmp/probe

node scripts/offline-dash-probe.js /tmp/probe-sections/index.html --eval /tmp/extract.js --wait 8000
node scripts/offline-dash-probe.js /tmp/probe-sections/index.html --png /tmp/shot.png
```

`--eval` takes a file containing one JS expression evaluated in the page. The extractor used for §1 and §5:

```js
(() => {
    const out = [];
    const sections = document.querySelectorAll('#dashboard-root .dash-section');
    out.push('sections=' + sections.length);
    sections.forEach((s, i) => {
        const head = s.querySelector('.section-heading');
        const line = ['#' + i, 'heading=' + (head ? head.textContent.trim() : '?')];
        s.querySelectorAll('.stat-card').forEach(c =>
            line.push('stat[' + c.textContent.replace(/\s+/g, ' ').trim() + ']'));
        s.querySelectorAll('.check-card').forEach(c =>
            line.push('check[' + c.textContent.replace(/\s+/g, ' ').trim() + ']'));
        out.push(line.join(' | '));
    });
    out.push('status=' + (document.getElementById('dash-load-banner') || {}).textContent);
    out.push('fileinfo=' + (document.getElementById('dashboard-fileinfo') || {}).textContent);
    return out.join('\n');
})()
```

The §1a catalog (`--settings`), which pins two stats to an ambiguous and an explicit `source` while a third
uses the section's own file:

```json
{
  "__dashboards__": {
    "Probe sections source": {
      "files": [
        "media/data/dashboards/runs/run_001.csv",
        "media/data/dashboards/runs/run_002.csv",
        "media/data/dashboards/runs/run_003/data.csv",
        "media/data/dashboards/runs/run_004/data.csv"
      ],
      "mode": "sections",
      "columns": 3,
      "x": "Time",
      "widgets": [
        { "type": "stat", "label": "Peak (section file)", "value": "max(col('Temp'))", "format": "2" },
        { "type": "stat", "label": "Peak (source=data.csv)", "source": "data.csv", "value": "max(col('Temp'))", "format": "2" },
        { "type": "stat", "label": "Peak (source=run_003/data.csv)", "source": "run_003/data.csv", "value": "max(col('Temp'))", "format": "2" }
      ]
    }
  }
}
```

For §2, emit a grid instead and read the cells:

```bash
node out/cli.js grid media/data/dashboards/runs/run_001.csv --settings /tmp/grid-computed.json --out /tmp/probe-grid
node scripts/offline-dash-probe.js /tmp/probe-grid/index.html --eval /tmp/extract-grid.js
```

```js
(() => {
    const out = [];
    out.push('headers=' + JSON.stringify(Array.prototype.map.call(
        document.querySelectorAll('.ag-header-cell-text'), h => h.textContent.trim())));
    const rows = document.querySelectorAll('.ag-center-cols-container .ag-row');
    Array.prototype.slice.call(rows, 0, 4).forEach(r => out.push('  ' + Array.prototype.map.call(
        r.querySelectorAll('.ag-cell'),
        c => c.getAttribute('col-id') + '=' + c.textContent.replace(/\s+/g, ' ').trim()).join(' | ')));
    return out.join('\n');
})()
```

Ground truth for the sample runs, for asserting which file a widget actually read:

| File | `max(Temp)` |
|---|---|
| `runs/run_001.csv` | 124.03 |
| `runs/run_002.csv` | 124.80 |
| `runs/run_003/data.csv` | 125.08 |
| `runs/run_004/data.csv` | 125.23 |

For IDE-side behaviour (§3, §6, §7) use the VS Code suite (`xvfb-run -a npm run test`) and the existing
screenshot suite, which already drives tree focus, refresh, `collapseAll` and nested dashboard nodes
(`src/test/guiRegression.screenshots.test.ts:345`, `833`, `894`–`926`). Per AGENTS.md, link every generated
PNG in the final response and ask for visual confirmation.
