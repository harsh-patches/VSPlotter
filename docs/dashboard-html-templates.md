# Dashboard HTML templates

Author HTML fragments with `<vsp-*>` tags for full layout control. Tags hydrate into the same widgets as JSON.

Hub: [Dashboards](html-dashboards.md) · Cookbook: [dashboard-cookbook.md](dashboard-cookbook.md) · Expressions: [dashboard-expressions.md](dashboard-expressions.md)


Point a dashboard at an HTML **fragment** for full layout control. Author normal markup/CSS and drop in `<vsp-*>` tags that hydrate into the same widgets as JSON.

```json
{ "html": ".vscode/dashboards/report.html", "mode": "per-file", "x": "Time" }
```

### Fragments, not full documents

The file is an HTML **fragment**: `<style>`, headings, `<section>`s, and `<vsp-*>` tags. Do not include `<html>`, `<head>`, or `<body>` — those belong to the host webview (`media/dashboard.html`).

### Value tokens (`{{…}}`)

Before hydration, value-only tokens are interpolated into the markup:

| Token | Example |
|---|---|
| `{{file.path}}` | Absolute path of the current file |
| `{{file.basename}}` | `run_001.csv` |
| `{{file.dir}}` | Parent directory |
| `{{data.rowCount}}` | Number of rows |
| `{{data.headers}}` | Comma-separated header list |
| `{{params.name}}` | Toolbar parameter value (e.g. `{{params.tempLimit}}`) — also usable inside `limits-*` numeric bounds |

```html
<span class="sub">{{file.basename}} · {{data.rowCount}} rows</span>
```

Tokens are for **static text**. Computed values belong in `expr` attributes on widgets.

### `<vsp-include>` — mount JSON widget packs

Use a top-level HTML shell for section chrome (headings, borders, TOC) and pull in reusable JSON packs:

```html
<section class="report-block">
  <h2>Thermal KPIs</h2>
  <vsp-include src="fragments/runs-kpis.json" layout="grid" columns="4"></vsp-include>
</section>
<section class="report-block">
  <h2>Charts</h2>
  <vsp-include dashboard="Runs (charts pack)" layout="grid" columns="4"></vsp-include>
</section>
```

| Attribute | Required | Description |
|---|---|---|
| `src` | one of | JSON fragment path (`{ "widgets": […] }`, optional nested JSON `include`), resolved under the usual dashboard asset roots |
| `dashboard` | one of | `__dashboards__` map key whose **widgets** (after JSON `include` expansion) are mounted |
| `layout` | no | Island layout: `grid` (default), `rows`, or `columns` |
| `columns` | no | Column count when `layout="grid"` |
| `rollup` | no | Prepend a PASS/WARN/FAIL card for this pack only. `rollup` or `rollup="true"` titles it **Rollup**; `rollup="Thermal"` uses that title. Counts checks mounted by this tag, including nested JSON includes. Do not also put a bare `{ "type": "rollup" }` in the same pack. |

The host resolves packs before the webview runs (IDE + CLI). Direction is **HTML → JSON packs only**.

#### Restrictions (v1)

| Allowed | Forbidden / unsupported |
|---|---|
| `src="….json"` fragment packs | Including `.html` / `.js` via `src` |
| `dashboard="Registered JSON name"` | Including html/hook-only dashboards (no widgets) |
| Nested **JSON** `include` inside the resolved pack | `<vsp-include>` inside another HTML file / SSI-style HTML partials |
| Modes where the HTML body renders: `per-file`, `sections`, `composite`, per-file half of `both` | Driving the **aggregate** surface via includes (`mode: aggregate` ignores HTML; aggregate half of `both` does not fold packs into the summary table) |
| Widget types `markdown` / `stat` / `check` / `events` / `plot` / `grid` / `gate` / `verdict` / `kpis` / `rollup` | `compare` inside an HTML-mounted pack (shows an island error stub) |
| Multiple `<vsp-include>` tags + plain HTML section delimiters | Top-level `"html"` + `"include"` on the same `__dashboards__` entry (still a validation error — use the tag instead) |
| | JS hooks (hook replaces the HTML path; tags never run) |

**CLI note:** `vsplotter dash` on an HTML path/id loads peer `__dashboards__` catalogs (bundled example, `.vscode/vsplotter.json`, or `--settings`) so both `src=` fragments and `dashboard="Name"` packs resolve offline. Example: `vsplotter dash runs-include-shell --files …/run_001.csv --out …`.

Try **Show Sample Dashboard → Runs (HTML include shell)**. JSON-only composition (no HTML shell) remains [`include` on `__dashboards__`](dashboard-configuration.md#includes).

### Custom CSS

Author any CSS in a `<style>` block. Tags render as custom elements; style them directly:

```css
.stat-row { display: flex; gap: 12px; flex-wrap: wrap; }
.stat-row vsp-stat { flex: 1 1 160px; }

.check-row { display: flex; gap: 12px; flex-wrap: wrap; }
.check-row vsp-check { flex: 1 1 240px; display: flex; }
.check-row vsp-check .dash-widget { flex: 1; }
```

Prefer VS Code theme variables when you want the report to match the editor:

```css
.report-section > h2 {
  border-bottom: 1px solid var(--vscode-panel-border, #454545);
}
```

### Self-closing vs paired tags

Use either form — both work:

```html
<vsp-stat label="Peak" expr="max(col('Temp'))"></vsp-stat>
```

### Widget tag reference

All expression attributes accept either `expr` or `value` (same meaning). Expressions are sandboxed JavaScript evaluated in the webview — the same trust model as computed columns (only the extension host reads disk). See [Expression language](dashboard-expressions.md) for helpers.

Every `<vsp-*>` tag also accepts an optional **`source`** attribute: a matched CSV basename (`telemetry.csv`), path suffix, or absolute path. When set, that tag hydrates against that file instead of the section’s default file. Use this in `mode: "composite"` to build one pane from multiple CSVs **without joining**.

#### `<vsp-stat>` — scalar metric card

| Attribute | Required | Description |
|---|---|---|
| `label` | yes | Card title |
| `expr` / `value` | yes | Expression returning a scalar |
| `format` | no | Decimal places when the result is a number (`"0"`, `"1"`, `"2"`, …) |
| `source` | no | Bind to a matched CSV (basename / path suffix / absolute) |

```html
<vsp-stat label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
<vsp-stat label="Samples above 110°" expr="countWhere(col('Temp'), v => v > 110)"></vsp-stat>
<vsp-stat label="Episodes above 100°" expr="regions(col('Temp'), v => v > 100).length"></vsp-stat>
```

#### `<vsp-check>` — PASS / WARN / FAIL gate

At least one gate among `expr` / `limits-*` / `timing-*` / `when-*` is required. **Precedence:** `when` > `timing` > `limits` > `value`/`expr`.

| Attribute | Required | Description |
|---|---|---|
| `label` | yes | Gate name |
| `expr` / `value` | one of the gates | Expression: truthy → PASS, falsy → FAIL (or WARN when `severity="warn"`), or `'pass'`/`'warn'`/`'fail'` string |
| `limits-column` | with limits | Column to gate (required when using declarative limits) |
| `limits-min` / `limits-max` | with limits | Hard bounds (inclusive); at least one required |
| `limits-warn-min` / `limits-warn-max` | no | Soft band inside the hard bounds → amber WARN when hard OK but soft breached |
| `limits-label` | no | Optional caption (mirrored on plots) |
| `timing-column` | with timing | Categorical/state column |
| `timing-enter` | with enter gate | Value that must appear |
| `timing-within` / `timing-warn-within` | with enter gate | Max / soft max elapsed from series start x0 to first enter |
| `timing-hold` | with hold gate | Value for hold (defaults to enter) |
| `timing-hold-min` / `timing-hold-max` / `timing-warn-hold-min` | with hold gate | Contiguous hold width bounds (via `maxDwell`) |
| `timing-sequence` | with sequence | Comma-separated contiguous state-path subsequence |
| `timing-from` / `timing-to` / `timing-gap-max` / `timing-warn-gap-max` | with gap gate | Leave→enter gap via `timeUntil` |
| `when-window-source` / `when-window-column` / `when-window-equals` | with when | Window file + column + equals value |
| `when-measure-source` / `when-measure-column` / `when-measure-agg` | with when | Measure file + column + `min`/`max`/`mean` |
| `when-measure-min` / `when-measure-max` / `when-measure-warn-min` / `when-measure-warn-max` | with when | Aggregate bounds (at least one hard bound) |
| `severity` | no | `error` (default) or `warn` — soft-fail for boolean `expr` only |
| `detail` | no | Expression shown as supporting text for every outcome; when omitted with limits/timing/when, measured metrics are shown |
| `detail-pass` / `detail-fail` / `detail-warn` | no | Opt-in per-outcome detail expressions (JSON: `detailPass` / `detailFail` / `detailWarn`); fall back to `detail` |
| `format` | no | Decimal places when `detail` (or gate metrics) resolves to a number |
| `source` | no | Bind to a matched CSV (default table for `expr` / `limits` / `timing`) |
| `link` | no | Drill-down target: slug of a plot's `id`/title (HTML plots expose `data-widget-id` from their `id` attr or title) — adds a **Show on plot** button that scrolls to and flashes the chart |

`limits-min` / `limits-max` / `limits-warn-*` bounds (on checks and plots) also accept `{{params.name}}` references, resolved against the current toolbar parameter values on every render. `{{params.name}}` interpolates anywhere in the template body too, and expressions can read `params.name` directly.

**Declarative limits** pass when hard bounds hold; optional warn band grades to WARN. Prefer limits for column min/max so the same bounds can drive a plot corridor. **Timing** covers boot/dwell/sequence/leave→enter. **When** aggregates a measure while a window state holds (especially cross-file). Freeform `expr` covers counters, `implies`, and compounds — including `src('file.csv')` in composite mode.

```html
<!-- Declarative limit (+ optional warn band) -->
<vsp-check
  label="Peak temp ≤ 125° (warn at 120°)"
  limits-column="Temp"
  limits-max="125"
  limits-warn-max="120"
  format="1"></vsp-check>

<!-- Timing: enter RUN within 50 time units -->
<vsp-check
  label="Enter RUN within 50"
  timing-column="State"
  timing-enter="RUN"
  timing-within="50"></vsp-check>

<!-- Cross-file when: max Temp during RUN -->
<vsp-check
  label="Temp during RUN ≤ 125"
  when-window-source="process.csv" when-window-column="State" when-window-equals="RUN"
  when-measure-source="telemetry.csv" when-measure-column="Temp"
  when-measure-agg="max" when-measure-max="125" format="1"></vsp-check>

<!-- Freeform boolean / soft severity -->
<vsp-check
  label="Ends in COOLDOWN"
  expr="col('State')[data.rowCount - 1] === 'COOLDOWN'"
  detail="'final state: ' + col('State')[data.rowCount - 1]"></vsp-check>

<!-- Opt-in pass vs fail detail (detail still works as a shared fallback) -->
<vsp-check
  label="Peak temp ≤ 125°"
  limits-column="Temp"
  limits-max="125"
  format="1"
  detail-pass="'peak ' + max(col('Temp')).toFixed(1) + '° — within limit'"
  detail-fail="'peak ' + max(col('Temp')).toFixed(1) + '° — over 125°'"></vsp-check>
```

#### `<vsp-gate>` — check ↔ plot card

One custom element that hydrates a JSON `gate`: shared `limits-*` (and optional `timing-*` / `when-*` / `expr`) plus a plot of `y`. Nested `<vsp-check>` / `<vsp-plot>` inside the tag are skipped so limits stay on the outer card.

| Attribute | Required | Description |
|---|---|---|
| `title` / `label` | no | Primary check label (`label`, else `title`); the 10px kicker is derived from the spec (`Max-only`, `Warn band`, …) |
| `note` | no | Supporting text under the kicker |
| `y` | with plot | Comma-separated Y columns (defaults to `limits-column`) |
| `x` | no | Plot X column |
| `limits-*` / `timing-*` / `when-*` / `expr` | one of | Same gates as `<vsp-check>` |
| `annotations` | no | Plot annotation expression |
| `format` | no | Decimal places for check detail |
| `source` | no | Bind to a matched CSV |

```html
<vsp-gate title="Peak temp" note="Hard max 125°, warn 120°"
  y="Temp" x="Time"
  limits-column="Temp" limits-max="125" limits-warn-max="120" limits-label="max"
  annotations="crossings(col('Temp'), 100)"></vsp-gate>
```

#### `<vsp-verdict>` — in-body check rollup

Renders PASS/WARN/FAIL counts from checks already on the dashboard (including nested `gate` checks). Optional `title`. Export header verdict is unchanged.

```html
<vsp-verdict title="Overall acceptance"></vsp-verdict>
```

#### `<vsp-rollup>` — subset of checks

Same card as `verdict`, limited to the comma-separated widget ids in `widgets` (`check`, `gate`, or `kpis`). For one included section, prefer `rollup` on `<vsp-include>` instead of listing ids.

```html
<vsp-rollup title="Thermal" widgets="gate-temp-peak,kpis-run"></vsp-rollup>
```

#### `<vsp-plot>` — interactive chart

| Attribute | Required | Description |
|---|---|---|
| `x` | recommended | X column name |
| `y` | yes | Comma-separated Y columns (`"Temp,Pressure"`) |
| `title` | no | Chart title |
| `id` | no | Stable slug for check `link` drill-down (`data-widget-id`); falls back to a slug of `title` when omitted |
| `subplots` | no | `vertical` / `horizontal` / `grid` / `none` — split Y into linked panels (cursor + X-zoom sync) |
| `subplot-groups` | no | Panel grouping: `Temp\|Pressure` or `Temp,Pressure\|State` (`\|` between panels, commas within) |
| `overlay-sources` | no | Comma-separated matched file basenames/paths to overlay (same metric across peer CSVs) |
| `overlay-align-mode` | no | Overlay X alignment: `interpolate` (default) or `index` — same as JSON `overlayAlignMode` |
| `annotations` | no | Expression returning event points (vertical markers / shaded bands); X follows plot `x` (else dashboard `x` on this `source` table) |
| `sigma` | no | Shade a ± *k*·σ band (`"2"` → ±2σ) |
| `sigma-column` | no | Column for the band (defaults to first Y) |
| `sigma-mode` | no | `control` (default): horizontal μ±kσ; `series`: tube following y±kσ |
| `sigma-window` | no | Trailing sample count (≥ 2) for rolling μ/σ (omit = global stats). `control` → Bollinger tube; `series` → y±k×rolling σ |
| `refline` | no | Horizontal reference line(s): comma-separated stats (`min,max,mean,median`) or a numeric constant (`125`) |
| `refline-column` | no | Column for the reducer (defaults to first Y); ignored for numeric constants |
| `refline-label` | no | Caption drawn near the line (applied when `refline` has a single token) |
| `refline-color` | no | CSS stroke color override |
| `limits-column` | with limits | Column for the spec corridor (defaults to first Y) |
| `limits-min` / `limits-max` | with limits | Hard bounds (inclusive); at least one required |
| `limits-warn-min` / `limits-warn-max` | no | Soft band → amber corridor when warn-only (no fail-interval bands) |
| `limits-label` | no | Caption drawn near the limit line(s) |
| `source` | no | Bind to a matched CSV |
| `precision` | no | Significant figures (1–12) for all numeric Y axes on this plot; omit for auto. Per-axis values still need JSON / `ui.plot` `opts.axes[].precision` |

**Declarative `limits-*`** draw a green in-spec / red out-of-spec **Y corridor** (amber when status is warn-only), dashed min/max lines colored by the gate, and red vertical bands over contiguous **hard** out-of-spec episodes only. Limits are additive with `annotations`, `sigma`, and `refline`. In **aggregate/overlay** mode, constant min/max lines and Y zones still draw; per-series fail-interval bands are skipped.

```html
<!-- Spec corridor shared with a check -->
<vsp-check
  label="Peak temp ≤ 125°"
  limits-column="Temp"
  limits-max="125"
  format="1"></vsp-check>

<vsp-plot
  x="Time"
  y="Temp"
  limits-column="Temp"
  limits-max="125"
  limits-label="max"
  title="Temp with spec corridor"></vsp-plot>

<!-- Min and max operating band -->
<vsp-plot
  x="Time"
  y="Pressure"
  limits-column="Pressure"
  limits-min="0.5"
  limits-max="3.0"
  limits-label="operating band"
  title="Pressure limits"></vsp-plot>

<!-- Annotated crossings -->
<vsp-plot
  x="Time"
  y="Temp,Pressure"
  annotations="crossings(col('Temp'), 100)"
  title="Temperature &amp; Pressure"></vsp-plot>

<!-- Linked subplots (cursor + zoom sync) -->
<vsp-plot
  x="Time"
  y="Temp,Pressure"
  subplots="grid"
  title="Temp | Pressure grid"></vsp-plot>

<!-- Sample-plot style: multi-Y grid with an enumerated (string) series on its own panel -->
<vsp-plot
  source="sampledata.csv"
  x="X"
  y="Sin(x),Cos(x),EnumTest"
  subplots="grid"
  subplot-groups="Sin(x),Cos(x)|EnumTest"
  annotations="crossings(col('Sin(x)'), 0)"
  title="Sin+Cos | EnumTest (enum tick labels)"></vsp-plot>
<!-- In composite dashboards whose default x is Time, plot x="X" also binds annotation detectors. -->

<!-- Multi-file overlay (files must be in the dashboard manifest) -->
<vsp-plot
  x="Time"
  y="Temp"
  overlay-sources="run_001.csv,run_002.csv,run_003/data.csv"
  overlay-align-mode="interpolate"
  title="Temp overlay"></vsp-plot>

<!-- Process-control band (horizontal μ ± 2σ) -->
<vsp-plot
  x="Time"
  y="Temp"
  sigma="2"
  sigma-column="Temp"
  title="Temp with ±2σ band"></vsp-plot>

<!-- Curve-following tube (y ± 2σ) -->
<vsp-plot
  x="X"
  y="Sin(x)"
  sigma="2"
  sigma-column="Sin(x)"
  sigma-mode="series"
  title="Sin(x) with ±2σ series band"></vsp-plot>

<!-- Rolling 3-sample tube (local σ; this sine has ~16 samples/cycle so keep window ≪ period) -->
<vsp-plot
  x="X"
  y="Sin(x)"
  sigma="2"
  sigma-column="Sin(x)"
  sigma-mode="series"
  sigma-window="3"
  title="Sin(x) rolling ±2σ tube"></vsp-plot>

<!-- Global min/max reference lines (data extrema, not a fixed spec) -->
<vsp-plot
  x="Time"
  y="Temp,Pressure"
  refline="min,max"
  refline-column="Temp"
  title="Temp with min/max lines"></vsp-plot>
```

Point events draw as vertical lines; interval events (`pulses`, `plateaus`, `regions`) draw as shaded bands. Reference lines are horizontal dashed overlays (skipped in aggregate/overlay mode).

#### `<vsp-events>` — event table

| Attribute | Required | Description |
|---|---|---|
| `title` | no | Table heading (default `Events`) |
| `expr` / `value` | yes | Expression returning an array of event points |
| `x` | no | X column for detectors (falls back to dashboard `x` on this `source` table, then sample index) |
| `columns` | no | Comma-separated columns to show (`#`, `x`, `kind`, `y`, `from`, `to`). JSON: `"columns": ["#","x","y"]` |
| `source` | no | Bind to a matched CSV |

```html
<vsp-events title="State transitions" expr="transitions(col('State'))"></vsp-events>
<vsp-events title="Temp above 110°" expr="where(col('Temp'), v => v > 110)" columns="#,x,y"></vsp-events>
<vsp-events title="State @ timestamp" x="timestamp" expr="transitions(col('State'))"></vsp-events>
<vsp-events source="process.csv" title="State transitions" expr="transitions(col('State'))"></vsp-events>
```

Defaults: transitions → `# / x / from / to`. Other detectors → `# / x / kind / y`, but **`kind` is omitted when every row shares the same kind** (typical for a single `where` / `pulses` / `peaks` table). Pass `columns` to force a set (include `kind` to always show it).

**Event point shape** (what detectors return; useful in hooks and custom annotations):

| Field | Present when | Meaning |
|---|---|---|
| `index`, `x`, `kind` | always | Sample index, X value, detector kind |
| `y` | most point events | Y at the event |
| `from`, `to` | `transitions` | Previous / next categorical value |
| `endIndex`, `xEnd`, `width` | intervals (`pulses`, `plateaus`, `regions`) | Contiguous episode span |
| `area` | `pulses` | Integral while above threshold |

#### `<vsp-grid>` — embedded data table

| Attribute | Required | Description |
|---|---|---|
| `visible` | no | Comma-separated columns to show (`userOptions.visibleColumns`) |
| `source` | no | Bind to a matched CSV |
| `title` | no | Widget title |
| `grid-options` | no | JSON object of AG Grid options (same as JSON `gridOptions`) |
| `user-options` | no | JSON object of VSPlotter grid user options (same as JSON `userOptions`) |
| `pagination` | no | Convenience: `true` / `false` → `gridOptions.pagination` |
| `page-size` | no | Convenience: number → `gridOptions.paginationPageSize` |

```html
<vsp-grid visible="Time,Temp,Pressure,State"></vsp-grid>
<vsp-grid source="telemetry.csv" visible="Time,Temp,Pressure"></vsp-grid>
<vsp-grid pagination="true" page-size="25" visible="Time,Temp"></vsp-grid>
<vsp-grid grid-options='{"pagination":true,"paginationPageSize":10}'
          user-options='{"visibleColumns":["Time","Temp"]}'></vsp-grid>
```

Omit `visible` to show all columns. Pagination and page size follow **`vsplotter.gridOptions.*`** workspace settings unless you set them on the widget (`grid-options` / `pagination` / `page-size`). Pass pre-applied AG Grid filters via `user-options` → `columnFilters` (same filter-model shape as standalone grids / `vsplotter.gridUserOptions.columnFilters`). File-pattern auto-config presets do **not** apply to embedded dashboard grids (they still apply when you use **Open in Grid**). For a full-window AG Grid, use the toolbar **Open in Grid** button instead.

#### `<vsp-markdown>` — markdown block

| Attribute | Required | Description |
|---|---|---|
| `text` | no | Markdown source (or put text as the element’s content) |
| `source` | no | Bind `{{file.*}}` / `{{data.*}}` tokens to a matched CSV |

Supports headings (`#` / `##` / `###`), paragraphs, and `` `code` `` only — **not** bold, italics, lists, or tables. Tokens like `{{file.basename}}` are interpolated.

```html
<vsp-markdown text="# Run report — `{{file.basename}}`
Rows: {{data.rowCount}}"></vsp-markdown>
```

For richer typography, prefer ordinary HTML (`<h2>`, `<p class="lead">`) around widgets — that is what [`report.html`](../media/data/dashboards/report.html) does.

### Fold controls (`data-folds`)

The host wires expand/collapse for collapsible sections used by the Feature Showcase:

| Attribute | Where | Meaning |
|---|---|---|
| `data-folds="expand"` / `"collapse"` | Button / control | Expand or collapse all fold targets under the nearest `data-folds-root` ancestor (or document) |
| `data-folds-root` | Ancestor element | Scopes which folds a control affects |
| `details.showcase-fold` or `details[data-fold]` | Fold targets | Native `<details>` sections the controls toggle |

See the Feature Showcase template and [Cookbook](dashboard-cookbook.md) for a working TOC + Expand all / Collapse all pattern.

### Layout patterns

#### Metric row

```html
<style>
  .stat-row { display: flex; gap: 12px; flex-wrap: wrap; }
  .stat-row vsp-stat { flex: 1 1 160px; }
</style>
<div class="stat-row">
  <vsp-stat label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
  <vsp-stat label="Min Temp" expr="min(col('Temp'))" format="1"></vsp-stat>
  <vsp-stat label="Crossings" expr="crossings(col('Temp'), 100).length"></vsp-stat>
</div>
```

#### Check grid with an overall gate

```html
<style>
  .check-overall { margin-bottom: 12px; }
  .check-overall vsp-check .dash-widget { padding: 14px 16px; }
  .check-row { display: flex; gap: 12px; flex-wrap: wrap; }
  .check-row vsp-check { flex: 1 1 240px; display: flex; }
  .check-row vsp-check .dash-widget { flex: 1; }
</style>

<div class="check-overall">
  <vsp-check label="Overall acceptance"
    expr="max(col('Temp')) <= 125 && crossings(col('Temp'), 100).length <= 5"
    detail="'Evaluated against ' + data.rowCount + ' samples'"></vsp-check>
</div>
<div class="check-row">
  <vsp-check label="Peak ≤ 125°" limits-column="Temp" limits-max="125" format="1"></vsp-check>
  <vsp-check label="≤ 5 crossings" expr="crossings(col('Temp'), 100).length <= 5"
    detail="crossings(col('Temp'), 100).length + ' crossings'"></vsp-check>
</div>
```

#### Auto-numbered report sections

Let CSS number the headings with a counter instead of hard-coding `1.` / `2.` — the numbers then stay in sync no matter how you reorder sections.

```html
<style>
  .report { counter-reset: report-sec; }
  .report-section { margin: 22px 0; scroll-margin-top: 56px; }
  .report-section > h2 {
    font-size: 15px; margin: 0 0 4px 0; padding-bottom: 4px;
    border-bottom: 1px solid var(--vscode-panel-border, #454545);
  }
  .report-section > h2::before {
    counter-increment: report-sec; content: counter(report-sec) ". ";
    color: #4FC1FF; font-weight: 700;
  }
  .report-section .lead { color: #aaa; font-size: 12px; margin: 4px 0 12px 0; }
  .report-block { margin-top: 12px; }
</style>

<div class="report">
  <section class="report-section">
    <h2>Executive summary</h2>
    <p class="lead">Headline metrics from <code>{{file.basename}}</code>.</p>
    <!-- widgets… -->
  </section>
</div>
```

#### Table of contents (sticky jump links)

Only `<vsp-*>` tags are hydrated — all other markup passes through verbatim, so ordinary anchor links to section `id`s work with **no extension features**. Give each `<section>` an `id`, add a `<nav>` of `<a href="#id">` links, and use `scroll-margin-top` on the sections so a sticky TOC doesn't cover the target.

```html
<style>
  .report-toc {
    position: sticky; top: 0; z-index: 5;
    display: flex; gap: 14px; align-items: baseline;
    padding: 8px 12px; margin-bottom: 18px;
    background: var(--vscode-editor-background, #1e1e1e);
    border: 1px solid var(--vscode-panel-border, #454545); border-radius: 8px;
  }
  .report-toc ol {
    counter-reset: toc; list-style: none; margin: 0; padding: 0;
    display: flex; flex-wrap: wrap; gap: 6px 18px;
  }
  .report-toc li { counter-increment: toc; }
  .report-toc a { color: var(--vscode-textLink-foreground, #4FC1FF); text-decoration: none; font-size: 12px; }
  .report-toc a::before { content: counter(toc) ". "; color: #777; }
  .report-section { scroll-margin-top: 56px; }
  @media print { .report-toc { display: none !important; } }
</style>

<nav class="report-toc" aria-label="Contents">
  <span>Contents</span>
  <ol>
    <li><a href="#sec-summary">Executive summary</a></li>
    <li><a href="#sec-checks">Acceptance checks</a></li>
  </ol>
</nav>

<section class="report-section" id="sec-summary"><h2>Executive summary</h2>…</section>
<section class="report-section" id="sec-checks"><h2>Acceptance checks</h2>…</section>
```

Pair it with `<a class="back-top" href="#report-top">↑ Back to top</a>` at the foot of each section (give the outer wrapper `id="report-top"`). The `@media print` rule hides the TOC so the **Export → PDF** copy stays clean.

#### Hero banner + KPI band

A gradient header with the run name plus a headline **verdict** check and a row of oversized stat cards reads like a real report cover. Because `vsp-check` colors itself green/red, dropping the overall-acceptance gate into the hero surfaces pass/fail before the reader scrolls.

```html
<style>
  .report-hero {
    display: flex; align-items: center; justify-content: space-between;
    gap: 20px; flex-wrap: wrap; padding: 16px 18px; margin-bottom: 16px;
    border: 1px solid var(--vscode-panel-border, #454545);
    border-left: 4px solid #4FC1FF; border-radius: 10px;
    background:
      linear-gradient(135deg, rgba(79,193,255,0.18), rgba(79,193,255,0.02) 60%),
      var(--vscode-editorWidget-background, rgba(255,255,255,0.03));
  }
  .kpi-band { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
  .kpi-band vsp-stat { flex: 1 1 150px; }
  .kpi-band vsp-stat .stat-value { font-size: 26px; }
</style>

<header class="report-hero">
  <div>
    <h1>{{file.basename}}</h1>
    <div class="hero-sub">{{data.rowCount}} rows · {{file.dir}}</div>
  </div>
  <vsp-check label="Overall acceptance"
    expr="max(col('Temp')) <= 125 && max(col('Pressure')) < 3.0"
    detail="'All acceptance gates'"></vsp-check>
</header>

<div class="kpi-band">
  <vsp-stat label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
  <vsp-stat label="Max Pressure" expr="max(col('Pressure'))" format="2"></vsp-stat>
</div>
```

All three patterns above are combined in the bundled [`report.html`](../media/data/dashboards/report.html) sample.

#### Gate / recipe card (check ↔ plot)

Pair one or more `<vsp-check>` gates with a matching annotated `<vsp-plot>` in a two-column card. Pure authoring CSS — no new widget type. Scaffold **Gate Card** from **New Dashboard from Template**, or copy the `.recipe` rules from [`gate-card.html`](../media/data/dashboards/templates/gate-card.html). JSON authors can use a single `{ "type": "gate" }` widget instead (see [JSON widgets — `gate`](dashboard-json-widgets.md) and sample **Gate cards (JSON)**), or the HTML `<vsp-gate>` tag below.

After hydration, each check’s `.dash-widget` gets `check-pass` / `check-warn` / `check-fail`. The card accent and optional `.recipe-status` chip follow that live state with CSS `:has()` (worst status wins when a card has several checks).

```html
<style>
  .recipe {
    display: grid;
    grid-template-columns: minmax(200px, 0.9fr) minmax(0, 1.6fr);
    gap: 14px; align-items: stretch;
    margin: 0 0 16px; padding: 14px;
    border: 1px solid var(--vscode-panel-border, #454545);
    border-radius: 12px;
    background: var(--vscode-editorWidget-background, rgba(255,255,255,0.03));
    border-left: 3px solid #5ec8c0;
  }
  .recipe-meta { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .recipe-kicker {
    font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase;
    color: #5ec8c0;
  }
  .recipe-note { font-size: 11px; color: #999; margin: 0; }
  .recipe-plot { min-width: 0; }
  .recipe-status { display: none; font-size: 10px; font-weight: 700; letter-spacing: 0.06em;
    text-transform: uppercase; padding: 2px 8px; border-radius: 6px; width: fit-content; }
  .recipe:has(.check-pass) { border-left-color: #4EC9B0; }
  .recipe:has(.check-pass) .recipe-status { display: inline-flex; color: #4EC9B0;
    background: rgba(78,201,176,0.14); border: 1px solid rgba(78,201,176,0.45); }
  .recipe:has(.check-pass) .recipe-status::before { content: "PASS"; }
  .recipe:has(.check-warn) { border-left-color: #d7ba7d; }
  .recipe:has(.check-warn) .recipe-status { display: inline-flex; color: #d7ba7d;
    background: rgba(215,186,125,0.12); border: 1px solid rgba(215,186,125,0.4); }
  .recipe:has(.check-warn) .recipe-status::before { content: "WARN"; }
  .recipe:has(.check-fail) { border-left-color: #f14c4c; }
  .recipe:has(.check-fail) .recipe-status { display: inline-flex; color: #f14c4c;
    background: rgba(241,76,76,0.12); border: 1px solid rgba(241,76,76,0.4); }
  .recipe:has(.check-fail) .recipe-status::before { content: "FAIL"; }
  @media (max-width: 720px) { .recipe { grid-template-columns: 1fr; } }
</style>

<article class="recipe">
  <div class="recipe-meta">
    <div class="recipe-kicker">Max-only</div>
    <span class="recipe-status" aria-live="polite"></span>
    <p class="recipe-note">Peak gate paired with a plot corridor.</p>
    <vsp-check label="Peak temp ≤ 125°"
      limits-column="Temp" limits-max="125" format="1"></vsp-check>
  </div>
  <div class="recipe-plot">
    <vsp-plot x="Time" y="Temp"
      limits-column="Temp" limits-max="125" limits-label="max"
      title="Temp with max=125 corridor"></vsp-plot>
  </div>
</article>
```

Plot-only cards (no check) can use a static theme class such as `tone-sigma`. The Feature Showcase **Declarative limits** section uses the same live-status pattern at scale.

### Complete examples

Self-contained production recipes live in the [Cookbook](dashboard-cookbook.md). Scaffold **Run Report**, **Gate Card**, **Split Run**, **Finance Dashboard**, or **Feature Showcase** via **New Dashboard from Template**, or open the bundled samples under [`media/data/dashboards/`](../media/data/dashboards/).

### Signal / lab notebook style


For CSV headers like `X`, `Sin(x)`, `Cos(x)`, `EnumTest` (bundled `sampledata.csv`):

```html
<style>
  .hdr { border-bottom: 2px solid #4FC1FF; padding-bottom: 8px; margin-bottom: 16px; }
  .hdr h1 { margin: 0; font-size: 20px; }
  .row { display: flex; gap: 12px; flex-wrap: wrap; margin: 12px 0; }
  .row vsp-stat, .row vsp-check { flex: 1 1 180px; }
</style>

<div class="hdr">
  <h1>Signal summary</h1>
  <span>{{file.basename}} · {{data.rowCount}} rows</span>
</div>

<div class="row">
  <vsp-stat label="Max Sin(x)" expr="max(col('Sin(x)'))" format="3"></vsp-stat>
  <vsp-stat label="First zero (X)" expr="firstCross(col('Sin(x)'), 0)?.x" format="3"></vsp-stat>
  <vsp-stat label="Enum transitions" expr="transitions(col('EnumTest')).length"></vsp-stat>
  <vsp-stat label="Sin(x) ≥ 0.5" expr="countWhere(col('Sin(x)'), v => v >= 0.5)"></vsp-stat>
</div>

<div class="row">
  <vsp-check label="Sin(x) within ±1.01"
    expr="max(col('Sin(x)')) <= 1.01 && min(col('Sin(x)')) >= -1.01"
    detail="max(col('Sin(x)'))" format="3"></vsp-check>
  <vsp-check label="Crosses zero"
    expr="crossings(col('Sin(x)'), 0).length > 0"
    detail="crossings(col('Sin(x)'), 0).length + ' crossings'"></vsp-check>
</div>

<!-- Same idea as VSPlotter: Show Sample Plot — numeric series share a panel; EnumTest has enum labels -->
<vsp-plot x="X" y="Sin(x),Cos(x),EnumTest"
  subplots="grid"
  subplot-groups="Sin(x),Cos(x)|EnumTest"
  annotations="crossings(col('Sin(x)'), 0)"
  title="Sin+Cos | EnumTest"></vsp-plot>
<vsp-plot x="X" y="Sin(x)" sigma="2" sigma-column="Sin(x)" sigma-mode="series"
  title="Sin(x) ±2σ series band"></vsp-plot>
<vsp-plot x="X" y="Sin(x)" sigma="2" sigma-column="Sin(x)" sigma-mode="series" sigma-window="3"
  title="Sin(x) rolling ±2σ"></vsp-plot>
<vsp-events title="EnumTest transitions" expr="transitions(col('EnumTest'))"></vsp-events>
```

```json
{
  "__dashboards__": {
    "Signal HTML": {
      "mode": "per-file",
      "x": "X",
      "html": ".vscode/dashboards/signal.html"
    }
  }
}
```

---

