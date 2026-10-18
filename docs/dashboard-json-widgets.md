# Dashboard JSON widgets

Use `widgets: […]` for fast grid layouts without writing HTML. The same [expression language](dashboard-expressions.md) powers `stat`, `check`, `events`, and plot `annotations`.

Hub: [Dashboards](html-dashboards.md) · Cookbook: [dashboard-cookbook.md](dashboard-cookbook.md)

**On this page:** [Widget types](#widget-types) · [Axis window](#axis-window) · [Edit layout](#edit-layout-json) · [Includes](#includes) · [`compare`](#compare--baseline-delta-table) · [HTML ↔ JSON mapping](#html--json-mapping) · [Aggregate](#aggregate-friendly-json) · [Composite](#composite-one-run-multiple-csvs-no-join) · [JSON vs HTML](#when-to-prefer-json-over-html)

```json
{
  "__dashboards__": {
    "Run Summary": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "per-file",
      "layout": "grid",
      "columns": 4,
      "x": "Time",
      "widgets": [
        { "type": "markdown", "span": 4, "text": "# {{file.basename}} ({{data.rowCount}} rows)" },
        { "type": "stat", "label": "Peak Temp", "value": "max(col('Temp'))", "format": "1" },
        { "type": "stat", "label": "First 100° (t)", "value": "firstCross(col('Temp'), 100)?.x", "format": "1" },
        { "type": "check", "label": "Peak ≤ 125°", "limits": { "column": "Temp", "max": 125 }, "format": "1" },
        { "type": "plot", "span": 4, "x": "Time", "y": ["Temp", "Pressure"],
          "annotations": "crossings(col('Temp'), 100)",
          "limits": { "column": "Temp", "max": 125, "label": "max" } },
        { "type": "events", "span": 4, "title": "State transitions", "value": "transitions(col('State'))" }
      ]
    }
  }
}
```

### Widget types

| Type | Fields | Description |
|---|---|---|
| `markdown` | `text`, `span?`, `source?` | Headings/paragraphs; supports `{{file.*}}` / `{{data.*}}` tokens. |
| `stat` | `label`, `value`, `format?`, `span?`, `source?` | Scalar expression; `format` is a decimal count. |
| `check` | `label`, `value?`, `limits?`, `timing?`, `when?`, `severity?`, `detail?`, `detailPass?`, `detailFail?`, `detailWarn?`, `format?`, `span?`, `source?` | Freeform `value` and/or declarative `limits` / `timing` / `when` → **PASS** / **WARN** / **FAIL** (precedence: when > timing > limits > value). Opt-in `detailPass` / `detailFail` / `detailWarn` pick a detail expression by outcome; string `detail` still applies to every outcome (fallback). |
| `events` | `title`, `value`, `x?`, `columns?`, `span?`, `source?` | Expression returning event points, rendered as a table. (`title` is required in JSON.) Optional `x` overrides the dashboard X column for detectors in `value`. Optional `columns` (`#`/`x`/`kind`/`y`/`from`/`to`) controls the table; default omits `kind` when every row shares the same kind. |
| `plot` | `x?`, `y?`, `annotations?`, `sigmaBounds?`, `referenceLines?`, `limits?`, `subplots?`, `subplotGroups?`, `overlayAlignMode?`, `enumMap?`, `span?`, `source?`, plus plot fields (`opts`, `xColumnType`, …) | Chart; `annotations` overlay events using the same X as the chart (`widget.x`, else dashboard `x` on this `source` table); `subplots` is `vertical` \| `horizontal` \| `grid` \| `none`; `subplotGroups` is `string[][]`; `overlayAlignMode` is `interpolate` \| `index`; `enumMap` is `{ [column]: { values: { "0": "LABEL", … }, default?: string } }` for integer→string axis labels; `sigmaBounds` is `{ column?, k?, scale?, mode?, window? }` (`mode`: `control` \| `series`; `window`: trailing samples ≥ 2 for rolling μ/σ); `referenceLines` is `{ column?, stat?, value?, scale?, label?, color? }` or an array; `limits` is `{ column?, min?, max?, warnMin?, warnMax?, label?, scale? }` or an array (spec corridor + fail regions). Multi-file overlay in JSON is `mode: "aggregate"` on the dashboard (HTML may also set `overlay-sources` on one plot). Optional `opts.axes[].precision` (integer 1–12) sets significant figures for that Y axis’s ticks and legend (omit for auto). The same four decoration fields (`limits`, `sigmaBounds`, `referenceLines`, `annotations`) also work on saved standalone plots (`PlotSettings.decor`). |
| `compare` | `columns`, `title?`, `limits?`, `span?` | **Aggregate, both, and sections.** Per-file table of exprs with optional baseline deltas (JSON-only; see below). |
| `grid` | `title?`, `gridOptions?`, `userOptions?`, `span?`, `source?` | Embedded AG Grid. `gridOptions` / `userOptions` merge on top of workspace `vsplotter.gridOptions.*` / `vsplotter.gridUserOptions.*` (auto-config file presets are skipped for embedded grids). String `columnDefs[].cellClassRules` / `defaultColDef.cellClassRules` compile like standalone grids (`value` + `params`); `userOptions.styles` inject as CSS; **`userOptions.columnFilters`** (AG Grid filter model) apply on mount via `setFilterModel`. HTML **Export** (static + interactive) re-applies string `cellClassRules` onto table cells, embeds styles, and respects the active filter/sort. |
| `gate` | `title?`, `label?`, `note?`, `y?`, `x?`, `limits?`, `timing?`, `when?`, `value?`, `checks?`, plot overlays, `span?`, `minSpan?`, `source?` | Check ↔ plot recipe card with **shared** `limits` (optional extra `checks[]`; worst status wins). Renders like the HTML Gate Card: 10px category kicker (`Max-only` / `Warn band` / … from the spec) + PASS/WARN/FAIL chip + 12px check label (`label`, else `title`) on the left, plot on the right. Default `minSpan` 3. Aggregate flattens to overlay plot + check columns. |
| `verdict` | `title?`, `span?`, `minSpan?` | In-body PASS/WARN/FAIL counts from checks on the same dashboard (including nested `gate` / `kpis` checks). Default `minSpan` 3. |
| `rollup` | `title?`, `widgets?`, `span?`, `minSpan?` | PASS/WARN/FAIL card for a subset. `widgets` is a list of `check`, `gate`, or `kpis` ids (a gate counts every check on that card; a kpis band counts its check items). Omit `widgets` only inside an include: the card then counts checks from that include, including nested includes. `<vsp-include rollup="Title">` is the same section card without editing the fragment. The page `verdict` stays whole-dashboard. Default `minSpan` 3. No `source`. |
| `kpis` | `items` (1–8 `stat`/`check`), `title?`, `span?`, `minSpan?` | One metric band. In Edit layout, drag an item gripper to reorder inside the band, and **Remove** an item in the inspector (the last item stays). Generic **Quick stats** uses this instead of N sibling stats. Default `minSpan` 3. |

All widgets accept optional **`id`** (`[a-zA-Z0-9._-]+`) for check `link`s and Edit layout, and optional **`span`** / **`minSpan`** (any finite number; render and save clamp them to an integer from 1 through `columns`, and at most 4). Width chips below `minSpan` are disabled; omitted `gate` / `verdict` / `kpis` / `rollup` default to a floor of **3**. `markdown` / `stat` / `check` / `events` / `plot` / `grid` / `gate` / `verdict` / `kpis` also accept optional **`source`** (basename, path suffix, absolute path, or **filename-stem suffix** of a matched CSV — e.g. `"data_002"` binds `run_20260729_data_002.csv`). Matching is shared by the IDE webview, HTML export, and CLI `dash --check` / `src()`. In **`sections`** (and other per-file rendering), `source: "data.csv"` prefers the **section's own file** when that file matches, so peer runs that share a basename (e.g. `run_003/data.csv` vs `run_004/data.csv`) bind locally. If several files match at the same tier and no section context disambiguates, the widget shows an ambiguity error instead of silently picking the first. In **`aggregate`**, markdown and grid widgets honor `source` the same way (they no longer always use the first file). `compare` does not use `source` — it always walks every matched file. Use `layout` / `columns` on the dashboard def to control the overall grid.

In **`mode: "both"`**, `grid` widgets render only under the per-file switcher (not duplicated in the aggregate section). `compare` stays in that aggregate half. In **`sections`** it renders once above the file sections, not inside each file.

### Axis window

`opts.scales` sets the **home** view of a plot. It is not the spec corridor (`limits` min/max). Drag-zoom still works. Double-click returns to the home window (a decimated chart re-samples that interval). Y-axis drag stays off.

- Static: `"x": { "auto": false, "range": [0, 10] }`. A single chart’s Y scale key is `numeric`. Subplots and aggregate overlays use `y`.
- From data: min/max of a column, optionally only on rows where another column matches. Other points stay in the series. Scale `x` defaults `column` to the plot X column. `op` is `eq`, `ne`, `gt`, `gte`, `lt`, or `lte`. `eq` / `ne` compare labels (enum/text) or numbers.

```json
"opts": {
  "scales": {
    "x": {
      "rangeFrom": {
        "column": "Time",
        "when": { "column": "State", "op": "eq", "value": "RUN" }
      }
    }
  }
}
```

If no row matches, the scale stays auto-ranged and the plot shows a warning. **Edit layout** writes the same fields under **X window** / **Y window** on plot and gate cards.

### Edit layout (JSON)

Toolbar **Edit layout** (IDE only) is on when the dashboard is JSON widgets with no `html`, `hook`, or `include`. HTML templates, JS hooks, and `include` packs stay view-only (**Edit Dashboard Settings** still opens the source file). Plot pan/zoom is off while Edit is on.

![Edit layout: Widget toolbox, canvas, and Widget inspector](images/dashboard-editor/edit-layout.png)

#### Workflow

1. Open a JSON dashboard (Plots tree, **Open Dashboard**, or **Show Sample Dashboard** → Signal Summary / Gate cards (JSON)).
2. Click **Edit layout**. The canvas sits between a left **Widget toolbox** and a right inspector. **Dashboard** (above the widget fields) edits **Title**, **Columns** (1–4), **Mode**, and **Match**.
3. **Add a widget:** clear the selection (**Clear selection**, Esc, or empty canvas space), pick a file column, then **Kind** and **Recipe**. Stats include peak, min, mean, median, population and sample std, variance, sum, count, percentile, first, latest, range, slope, R², correlation, crossing counts, dwell, and state-path counts. Checks include ≤ max, ≥ min, and band (optional warn min / warn max); **Equals** (every sample; operator `==`, `!=`, `>`, `<`, `<=`, or `>=`, such as `PASS`) and **Latest equals** (the same operators on the last sample); enter-within (optional warn-within); hold (optional max duration and warn min); sequence; from→to gap (optional warn gap); crossing count ≤ N; monotonic; uniform step (increasing or decreasing by a fixed delta, optional tolerance and wrap); percentile ≤ max; and during-window (`when`: window file, column, equals, aggregate, and a min or max — composite when the window is another file). Events include crossings (rising / falling / both), transitions, pulses, peaks, plateaus, outliers, samples above / below / equal, regions, step violations, and monotonic breaks. **Plot** charts the column against X. **Gate card** pairs a check with that plot (peak, floor, band, or enter-within; band and enter-within take the same optional warn fields). **Add widget** stays disabled until required fields are filled. While a card is selected, the inspector edits that card. **Clear selection** or Esc inserts the next widget after that card. A click in a gap chooses a different slot (a blue bar marks it). With nothing chosen yet, new widgets append. Page widgets — Markdown, Grid, Verdict, Rollup, KPIs, **Gate card**, and **Compare** — live under **Page widgets**. **Gate card** opens the gate recipe. **Rollup** starts with every check, gate, and KPI band that has a check; uncheck the ones to leave out. **Compare** is a file-by-file table (aggregate, both, or once above sections).
4. **Edit a card:** click it (or the outline). Set **Width** (radios `1`…`columns`, max 4; chips below `minSpan` are disabled — omitted gate / verdict / kpis / rollup floor at 3). Omitted `columns` is 2. Title / label (not on Markdown), X (including **Default** / row index; also on events), an **axis window** (Auto / min / max, or **From data**) on plots and gates, and limits (Min / Max / Warn min / Warn max) on gates and plots, and on a check whose gate is limits or that already has `limits`. Equals, latest-equals, and the other expression, timing, and during-window checks omit those fields. A selected **Equals** or **Latest equals** check shows **Operator** and **Value**, which rewrite the expression. A label that still matches the recipe (`State all == PASS`, `Temp latest > 1`, or the older `all =` / `latest =` form) updates with them. Limits are the spec corridor. The axis window is the home view (drag-zoom still works; double-click returns there). An empty limit field removes that bound. Gate also has **Check label** and **Note**. A rollup lists check, gate, and KPI bands that contain a check; check the ones that count. A **compare** table lists its columns (label, decimal format, expression, **Remove**). Pick a file column and a stat recipe, then **Add column** — the same recipes a KPI band uses for items. **Min** / **Max** / **Warn min** / **Warn max** are the shared cell limits (delta when a baseline is set, otherwise the value). A **KPI** band lists each stat or check with **Remove** (the last item stays). Drag an item's gripper to reorder inside the band; the band's gripper still moves the whole card. Plot and gate **Overlays** edit marker expressions (or insert an event recipe), a σ band (k, control / series, optional window), and reference lines (stat or constant, label, and CSS color). The color field accepts any CSS color; the swatch writes a hex value into it. Clearing the color keeps the default amber stroke. Clicking a column retargets recipe expressions (`max(col('…'))`, `transitions(col('…'))`, `crossings(col('…'), n)`), a check's `limits` / `timing` column, a `when` measure column, and a label that starts with that column. It does not invent an empty `limits` object. **Advanced JSON** stays collapsed. Finite `span` / `minSpan` values outside 1–4 still load; render and save clamp them.
5. Reorder cards with outline ↑↓, Alt+↑/↓, or the card gripper. Inside a KPI band, drag an item gripper to reorder that stat or check. Duplicate / Delete are on the outline and the inspector footer; KPI items use **Remove** in the inspector.
6. Persist:
   - **Save** — dashboard already in workspace `.vscode/vsplotter.json` `__dashboards__`. Stays in Edit; the snapshot updates so **Discard** will not rewind past this save.
   - **Save as** — ephemeral starters (**Quick stats** / **Numeric overview** / **Categories**) and **Show Sample Dashboard** JSON canvases that are not in the workspace file. Prompts for a `__dashboards__` name (rejected if that name exists). **Title** is kept when it differs from the current dashboard name; otherwise the name you type becomes the title. **Match** is the Dashboard field when it is filled; a blank Match on a single-file starter is a basename-anchored pattern (not an absolute `files` path). Multi-file defs keep `glob` / `files` / `baseline` / `toc`. Explicit `files` or `glob` still take precedence over `match`. Does **not** rewrite the bundled sample inside the extension. Edits made while the name box is open stay unsaved.
   - **Discard** — restore the last snapshot and leave Edit.
7. Click **Edit layout** again to leave. If the draft is dirty, choose **Save**, **Discard**, or **Cancel**. Closing a dirty tab drops the draft and toasts “Dashboard layout changes were discarded.” Export is blocked while Edit is on. CLI / exported HTML stay view-only.

| Toolbar | Action |
|---|---|
| **Edit layout** | Enter / leave. Dirty leave asks Save, Discard, or Cancel. |
| **Save** / **Save as** | Persist to workspace `__dashboards__` (label follows whether the name is already registered). |
| **Discard** | Restore the last snapshot and leave Edit. Always enabled while editing. |

Keyboard while Edit is on: **Alt+↑** / **Alt+↓** reorder the selected card; **Esc** deselects (unless focus is in an inspector field).

**Title** updates the toolbar as you type. **Mode** (`per-file`, `aggregate`, `both`, `sections`, `composite`) re-renders the canvas. **Match** is a regular expression against workspace paths (`/` separators). An invalid pattern cannot be saved. After Save, if match is the file selector, the panel reloads workspace files that match; clearing match leaves the open file list in place. Explicit `files` or a `glob` are left as they are and still win over `match`.

![Inspector column recipes for adding a Stat, Check, Plot, Gate, or Events widget](images/dashboard-editor/add-widget.png)

Width chips follow the dashboard `columns` count (Signal Summary is `columns: 3`, so you see `1|2|3`, not `4`). **Columns** in the Dashboard section sets that count. Choosing the count the dashboard already uses does not write `columns` when the file omitted it. Included packs cannot be inlined from this editor.

### Includes

To reuse widget lists across **JSON** dashboards, set `include` on the def (registered `__dashboards__` names and/or JSON fragment paths). Includes expand into the same effective `widgets` list before open/export — see [Configuration — Includes](dashboard-configuration.md#includes) and [Cookbook Recipe J](dashboard-cookbook.md#recipe-j--include-composition).

To mount those packs inside an **HTML** shell (section headings, CSS), use [`<vsp-include>`](dashboard-html-templates.md#vsp-include--mount-json-widget-packs) — not top-level `"html"` + `"include"`.

JSON declarative gate examples:

```json
{ "type": "check", "label": "Peak temp ≤ 125° (warn 120°)",
  "limits": { "column": "Temp", "max": 125, "warnMax": 120 }, "format": "1" }

{ "type": "plot", "x": "Time", "y": ["Temp"],
  "title": "Temp with spec corridor",
  "limits": { "column": "Temp", "max": 125, "warnMax": 120, "label": "max" } }

{ "type": "check", "label": "Enter RUN within 50",
  "timing": { "column": "State", "enter": "RUN", "within": 50 } }

{ "type": "check", "label": "HOLD RUN ≥ 10",
  "timing": { "column": "State", "hold": "RUN", "holdMin": 10 } }

{ "type": "check", "label": "Path includes WARMUP→RUN",
  "timing": { "column": "State", "sequence": ["WARMUP", "RUN"] } }

{ "type": "check", "label": "Temp during RUN ≤ 125",
  "when": {
    "window": { "source": "process.csv", "column": "State", "equals": "RUN" },
    "measure": { "source": "telemetry.csv", "column": "Temp", "agg": "max", "max": 125 }
  },
  "format": "1" }

{ "type": "check", "label": "Peak ≤ 125°",
  "limits": { "column": "Temp", "max": 125 }, "format": "1",
  "detailPass": "'peak ' + max(col('Temp')).toFixed(1) + '° — within limit'",
  "detailFail": "'peak ' + max(col('Temp')).toFixed(1) + '° — over 125°'" }
```

`when` requires `mode: "composite"` (both CSVs in the matched set). HTML attribute forms are in [`<vsp-check>`](dashboard-html-templates.md#vsp-check--pass--warn--fail-gate).

On a large CSV, a JSON dashboard still opens from the offset index. Limits, equals / latest, monotonic, uniform step, crossing counts, timing gates, and `min` / `max` / `mean` / `std` / `count` of a column scan every row, in one pass per file, with the same rules as a full parse (blank cells are skipped). A percentile check, a `when` window, or any other expression uses the preview (first `dashboard.maxTableRows`) and shows how many rows that was. In VS Code, **Evaluate on full file** runs that check against the whole file after a confirm; if several checks are on the preview, **Evaluate all on the full file** does the same. A static page from `vsplotter dash` already contains the streamed results. `{{params.name}}` limits stay live in VS Code and are not baked into that page.

### `compare` — baseline delta table

**JSON-only** (no `<vsp-compare>`). Renders in `mode: "aggregate"`, the aggregate half of `both`, and once above the stacked files in `sections`. In `per-file` / `composite` the widget is ignored (Edit layout shows a note). It is not repeated inside each file section. In **Edit layout**, select the table and use the stat recipes (**Add column**) the same way a KPI band adds items. Label and format edit in place; **Remove** drops a column (the last one stays). **Min** / **Max** / **Warn min** / **Warn max** write the shared `limits`.

| Field | Required | Description |
|---|---|---|
| `columns` | yes | Array of `{ label, expr, format? }` — `expr` is a scalar expression evaluated **per matched file** |
| `title` | no | Table heading |
| `limits` | no | `LimitSpec` or `LimitSpec[]` — colors cells; when a baseline is set, the gate applies to the **delta**, otherwise the value |
| `span` | no | Grid span 1–4 |
| `format` on each column | no | Decimal places for the value (and delta) |

Requires dashboard `baseline` (basename or path fragment) for delta text. Without a baseline, the table still lists per-file values.

```json
{
  "type": "compare",
  "span": 4,
  "title": "Risk metrics vs STEADY",
  "columns": [
    { "label": "σ (daily %)", "expr": "std(col('Daily Return (%)').slice(1))", "format": "2" },
    { "label": "Worst day %", "expr": "min(col('Daily Return (%)').slice(1))", "format": "2" }
  ],
  "limits": { "min": -0.5, "max": 0.5 }
}
```

Worked recipe: [Cookbook Recipe H](dashboard-cookbook.md#recipe-h--market-comparison-aggregate). Expression helpers: [Baseline, delta, and pct](dashboard-expressions.md#baseline-delta-and-pct).

### HTML ↔ JSON mapping

| HTML tag | JSON widget | Notes |
|---|---|---|
| `<vsp-stat>` | `{ "type": "stat", … }` | `expr` ↔ `value`; optional `source` |
| `<vsp-check>` | `{ "type": "check", … }` | `expr` ↔ `value`; optional `source` |
| `<vsp-check limits-column="Temp" limits-max="125">` | `"limits": { "column": "Temp", "max": 125 }` | declarative gate; optional `warnMax` / `limits-warn-max` |
| `<vsp-check timing-column="State" timing-enter="RUN" timing-within="50">` | `"timing": { "column": "State", "enter": "RUN", "within": 50 }` | TimingSpec |
| `<vsp-check when-window-source="…" …>` | `"when": { "window": {…}, "measure": {…} }` | WindowMeasureSpec |
| `<vsp-events>` | `{ "type": "events", … }` | optional `x` / `x="…"`; optional `columns` / `columns="#,x,y"` (default omits `kind` when uniform) |
| `<vsp-plot y="A,B">` | `{ "type": "plot", "y": ["A","B"] }` | HTML uses comma-separated `y`; JSON uses an array; plot `x` also binds annotation detectors on that `source` table |
| `<vsp-plot subplots="grid">` | `"subplots": "grid"` | Also `subplot-groups="A\|B"` → `subplotGroups` |
| `<vsp-plot x-column-type="datetime">` | `"xColumnType": "datetime"` | Also `datetime-timezone="local"\|"utc"` → `datetimeTimezone` |
| `<vsp-plot overlay-sources="a.csv,b.csv">` | Plot in `mode: "aggregate"`, or HTML-only `overlay-sources` on a single plot | Files must already be in the dashboard’s matched set / `files` list (`overlayFiles` is for Saved Plots / `__overlays__`, not dashboard widgets) |
| `<vsp-plot sigma="2" sigma-column="Temp">` | `"sigmaBounds": { "column": "Temp", "k": 2 }` | omit `mode` / `sigma-mode` → horizontal control band |
| `<vsp-plot sigma="2" sigma-mode="series">` | `"sigmaBounds": { "k": 2, "mode": "series" }` | curve-following y±kσ tube |
| `<vsp-plot sigma="2" sigma-window="20" sigma-mode="series">` | `"sigmaBounds": { "k": 2, "mode": "series", "window": 20 }` | rolling (trailing) σ; omit `window` for global μ/σ |
| `<vsp-plot refline="min,max" refline-column="Temp">` | `"referenceLines": [{ "stat": "min", "column": "Temp" }, { "stat": "max", "column": "Temp" }]` | horizontal dashed lines at column min/max |
| `<vsp-plot refline="125" refline-label="spec">` | `"referenceLines": { "value": 125, "label": "spec" }` | explicit constant Y (prefer `limits` for pass/fail corridors) |
| `<vsp-plot limits-column="Temp" limits-max="125" limits-label="max">` | `"limits": { "column": "Temp", "max": 125, "label": "max" }` | green/red Y corridor + fail intervals |
| `<vsp-grid visible="A,B">` | `"userOptions": { "visibleColumns": ["A","B"] }` | optional `source` |
| `<vsp-grid pagination="true" page-size="25">` | `"gridOptions": { "pagination": true, "paginationPageSize": 25 }` | convenience attrs |
| `<vsp-grid grid-options='{"pagination":true}'>` | `"gridOptions": { … }` | full AG Grid options JSON; also `user-options='{…}'` |
| `<vsp-markdown>` | `{ "type": "markdown", "text": "…" }` | Prefer real HTML around widgets for richer reports; optional `source` |
| *(no HTML tag)* | `{ "type": "compare", "columns": […] }` | JSON-only; aggregate, `both`, and once in `sections` |
| `<vsp-gate>` | `{ "type": "gate", … }` | Shared `limits-*` / `y` / `x` / `title` / `note`; nested `<vsp-check>` / `<vsp-plot>` inside the tag are skipped (the gate owns them) |
| `<vsp-verdict>` | `{ "type": "verdict" }` | In-body check rollup (export header verdict is separate) |
| `<vsp-rollup widgets="gate-temp,kpis-run">` | `{ "type": "rollup", "widgets": ["gate-temp", "kpis-run"] }` | Subset card. Omit `widgets` inside an include, or set `rollup` on `<vsp-include>` |
| *(use JSON `kpis`)* | `{ "type": "kpis", "items": […] }` | JSON-only metric band (1–8 stat/check items). Edit layout reorders items by dragging their grippers and removes one with **Remove** |

### Aggregate-friendly JSON

In `mode: "aggregate"`, plot widgets overlay all matched files; stats/checks/events become summary-table columns:

```json
{
  "title": "Runs — aggregate",
  "match": ".*runs/run_.*\\.csv$",
  "mode": "aggregate",
  "layout": "grid",
  "columns": 2,
  "x": "Time",
  "widgets": [
    { "type": "markdown", "span": 2,
      "text": "# Runs — folder summary\nOverlaid temperature across all runs." },
    { "type": "plot", "span": 2, "title": "Temp overlay",
      "x": "Time", "y": ["Temp"], "overlayAlignMode": "interpolate" },
    { "type": "stat", "label": "Peak Temp", "value": "max(col('Temp'))", "format": "1" },
    { "type": "check", "label": "Peak ≤ 125°", "value": "max(col('Temp')) <= 125" },
    { "type": "events", "title": "100° crossings", "value": "crossings(col('Temp'), 100)" },
    { "type": "events", "title": "Temp above 110°", "value": "where(col('Temp'), v => v > 110)" }
  ]
}
```

See the bundled **Runs (per file)**, **Runs (aggregate)**, **Runs (both)**, **Runs (sections)**, and **Market Comparison (aggregate)** entries in [`vsplotter.dashboards.example.json`](../media/data/dashboards/vsplotter.dashboards.example.json).

### Composite: one run, multiple CSVs (no join)

When a single logical run is split across files (e.g. `telemetry.csv` has `Time,Temp,Pressure` and `process.csv` has `Time,State`), use `mode: "composite"` and bind each widget with `source`:

```json
{
  "title": "Split run",
  "match": ".*split/(telemetry|process)\\.csv$",
  "mode": "composite",
  "x": "Time",
  "widgets": [
    { "type": "stat", "source": "telemetry.csv", "label": "Peak Temp", "value": "max(col('Temp'))", "format": "1" },
    { "type": "stat", "source": "process.csv", "label": "State transitions", "value": "transitions(col('State')).length" },
    {
      "type": "plot",
      "source": "telemetry.csv",
      "span": 4,
      "x": "Time",
      "y": ["Temp", "Pressure"],
      "annotations": "crossings(col('Temp'), 100)"
    },
    {
      "type": "events",
      "source": "process.csv",
      "span": 4,
      "title": "State transitions",
      "value": "transitions(col('State'))"
    }
  ]
}
```

Or use an HTML template with `source` on each tag — see [`split-report.html`](../media/data/dashboards/split-report.html) and the **Split run (HTML)** sample.

```html
<vsp-stat source="telemetry.csv" label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
<vsp-events source="process.csv" title="State transitions" expr="transitions(col('State'))"></vsp-events>
```

Rows are **not** joined. Each widget summarizes its own file independently on the same pane. Prefer `mode: "sections"` when every file should get the **same** widget set stacked (peer runs). Prefer `composite` + `source` when files have **different** columns.

### When to prefer JSON over HTML

- You want **`aggregate` / `both`** summary tables without custom CSS.
- You want a quick **`sections`** or **`composite`** layout without writing HTML.
- Layout is a simple card grid (`span` + `columns`).
- You are iterating quickly in one JSON file with no separate HTML asset.

For deliverable-style reports, switch to [HTML templates](dashboard-html-templates.md).

---

