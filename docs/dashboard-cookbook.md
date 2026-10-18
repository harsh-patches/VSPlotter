# Dashboard cookbook

Self-contained recipes for producing VSPlotter dashboards. Create the file(s), register under `__dashboards__`, open from the Plots tree.

Hub: [Dashboards](html-dashboards.md) · Configuration: [dashboard-configuration.md](dashboard-configuration.md) · Expressions: [dashboard-expressions.md](dashboard-expressions.md)

**Recipes:** [A — Per-file HTML report](#recipe-a--per-file-html-run-report) · [B — Gate card](#recipe-b--gate--recipe-card-check--plot) · [C — Composite HTML](#recipe-c--composite-html-two-csvs-no-join) · [D — JSON aggregate](#recipe-d--json-aggregate-overlay--summary-table) · [E — JSON sections](#recipe-e--json-sections-all-files-on-one-pane) · [F — Finance HTML](#recipe-f--finance-html-date--adj-close) · [G — JS hook](#recipe-g--js-hook-multi-file-cards) · [H — Market Comparison](#recipe-h--market-comparison-aggregate) · [I — JSON `both`](#recipe-i--json-both-aggregate--per-file) · [J — Include composition](#recipe-j--include-composition) · [K — HTML shell + include](#recipe-k--html-shell--vsp-include)

Also: [Decision tree](#decision-tree) · [Bundled sample data](#bundled-sample-data-schemas) · [Feature Showcase map](#feature-showcase-map).

---

### Decision tree

| Goal | Layer | `mode` | Start from |
|---|---|---|---|
| Deliverable per-file report (hero, TOC, KPIs, checks, plots) | HTML | `per-file` | Recipe A · template **Run Report** |
| Check ↔ plot “recipe cards” (limits / warn / fail) | HTML or JSON `gate` | `per-file` | Recipe B · template **Gate Card** · sample **Gate cards (JSON)** |
| One logical run split across CSVs (different columns) | HTML or JSON | `composite` + `source` | Recipe C · template **Split Run** |
| Peer runs: overlay + one-row-per-file summary | JSON | `aggregate` | Recipe D |
| Peer runs: full widget set stacked per file | JSON or HTML | `sections` | Recipe E |
| Stock / datetime series (`Date`, `Adj Close`) | HTML | `per-file` | Recipe F · template **Finance Dashboard** |
| Custom multi-file loop / ranked cards | JS hook | `per-file` | Recipe G |
| Peer tickers: risk overlay + summary gates | JSON | `aggregate` | Recipe H · sample **Market Comparison (aggregate)** |
| Peer runs: overlay + per-file drill-down | JSON | `both` | Recipe I · sample **Runs (both)** |
| Reuse widget packs across views (no copy-paste) | JSON | any | Recipe J · sample **Runs (include pack)** |
| HTML report shell + JSON packs (section chrome) | HTML + `<vsp-include>` | `per-file` / `sections` / `composite` | Recipe K · sample **Runs (HTML include shell)** |
| Gallery of every `<vsp-*>` feature | HTML | `composite` | Scaffold **Feature Showcase** |

**Agent checklist (every dashboard):**

1. Know the CSV **headers** and which column is **X** (`Time`, `Date`, `X`, …).
2. Pick a **layer** (`html` / `widgets` / `hook`) and a **mode**.
3. Write the fragment or widgets (column names must match headers **exactly**).
4. Register under `__dashboards__` in `.vscode/vsplotter.json` (or embed a manifest + **Open as Dashboard**).
5. Set `"x"` to the time/index column so detectors (`crossings`, `transitions`, …) bind correctly.
6. Open via the Plots tree / **Open Dashboard** (or right-click the CSV). Fix `err: …` by correcting `col('…')` names.

### Bundled sample data (schemas)

Use these when targeting extension samples, or mirror the same column names in your CSVs.

| Dataset | Path | Columns | Typical `x` |
|---|---|---|---|
| Runs | `media/data/dashboards/runs/` — `run_001.csv`, `run_002.csv`, `run_003/data.csv`, `run_004/data.csv` (shared `data.csv` basename for path disambiguation) | `Time`, `Temp`, `Pressure`, `State` (`IDLE`→`WARMUP`→`RUN`→`COOLDOWN`) | `Time` |
| Split telemetry | `media/data/dashboards/split/telemetry.csv` | `Time`, `Temp`, `Pressure` | `Time` |
| Split process | `media/data/dashboards/split/process.csv` | `Time`, `State` | `Time` |
| Signal lab | `media/data/sampledata.csv` | `X`, `Sin(x)`, `Cos(x)`, `EnumTest`, … | `X` |
| Finance | `media/data/finance/GOOG.csv` | `Date`, `Adj Close`, `Volume` | `Date` |
| Market peers | `media/data/finance/market/*.csv` | `Date`, `Adj Close`, `Daily Return (%)`, `Normalized Price` | `Date` |

`{{EXTENSION}}` in a manifest `files` array expands to the extension install directory (bundled demos). Workspace dashboards normally use `match` / `glob` instead.

### Recipe A — Per-file HTML run report

**Files:** `.vscode/dashboards/run-report.html` + `__dashboards__` entry.  
**Data:** runs CSVs (`Time`, `Temp`, `Pressure`, `State`).

```html
<!-- .vscode/dashboards/run-report.html -->
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{
  "title": "Run report",
  "match": ".*runs/run_.*\\.csv$",
  "mode": "per-file",
  "x": "Time"
}
</script>
<style>
  .row { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
  .row vsp-stat, .row vsp-check { flex: 1 1 160px; }
</style>

<h1>{{file.basename}}</h1>
<p>{{data.rowCount}} rows · {{file.dir}}</p>

<div class="row">
  <vsp-stat label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
  <vsp-stat label="100° crossings" expr="crossings(col('Temp'), 100).length"></vsp-stat>
  <vsp-stat label="State transitions" expr="transitions(col('State')).length"></vsp-stat>
  <vsp-check label="Peak ≤ 125°" limits-column="Temp" limits-max="125" format="1"></vsp-check>
</div>

<vsp-plot x="Time" y="Temp,Pressure"
  annotations="crossings(col('Temp'), 100)"
  limits-column="Temp" limits-max="125" limits-label="max"
  title="Temperature &amp; Pressure"></vsp-plot>

<vsp-events title="State transitions" expr="transitions(col('State'))"></vsp-events>
<vsp-events title="Temp above 110°" expr="where(col('Temp'), v => v > 110)"></vsp-events>
<vsp-grid visible="Time,Temp,Pressure,State" pagination="true" page-size="25"></vsp-grid>
```

```json
{
  "__dashboards__": {
    "Run report": {
      "html": ".vscode/dashboards/run-report.html"
    }
  }
}
```

For a full hero + sticky TOC + numbered sections, copy [`media/data/dashboards/report.html`](../media/data/dashboards/report.html) or scaffold **Run Report** via **New Dashboard from Template**. Layout CSS patterns are in [Layout patterns](dashboard-html-templates.md#layout-patterns).

### Recipe B — Gate / recipe card (check ↔ plot)

**Data:** one run CSV. Pair declarative limits on a check with the same bounds on a plot corridor.

```html
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{ "title": "Gate cards", "match": ".*runs/run_.*\\.csv$", "mode": "per-file", "x": "Time" }
</script>
<style>
  .recipe {
    display: grid; grid-template-columns: minmax(200px, 0.9fr) minmax(0, 1.6fr);
    gap: 14px; margin: 0 0 16px; padding: 14px;
    border: 1px solid var(--vscode-panel-border, #454545); border-radius: 12px;
    border-left: 3px solid #5ec8c0;
  }
  .recipe:has(.check-fail) { border-left-color: #f14c4c; }
  .recipe:has(.check-warn) { border-left-color: #d7ba7d; }
  .recipe:has(.check-pass) { border-left-color: #4EC9B0; }
</style>

<article class="recipe">
  <div>
    <vsp-check label="Peak temp ≤ 125° (warn 120°)"
      limits-column="Temp" limits-max="125" limits-warn-max="120" format="1"></vsp-check>
  </div>
  <vsp-plot x="Time" y="Temp"
    limits-column="Temp" limits-max="125" limits-warn-max="120" limits-label="max"
    title="Temp corridor"></vsp-plot>
</article>
```

Scaffold **Gate Card** for the full copy-paste shell (status chip via CSS `:has(.check-pass|warn|fail)`).

JSON sibling (shared `limits` on one `gate` card, plus optional `verdict` / `kpis` / `rollup`). The JSON card uses the same recipe layout as the HTML Gate Card (category kicker + 12px check on the left, plot majority right; accent follows check status). `title` is the check label, not the kicker. An empty gate does not show a PASS chip. Sample **Show Sample Dashboard → Gate cards (JSON)** (includes a thermal `rollup`). Optional `minSpan` (default 3) keeps the card from collapsing to one column in Edit layout. A subset card is `{ "type": "rollup", "widgets": ["id", …] }`, or `rollup="Title"` on [`<vsp-include>`](dashboard-html-templates.md#vsp-include--mount-json-widget-packs).

![JSON gate card (Warn band kicker + padded 12px check)](images/dashboard-editor/json-gate-card.png)

```json
{
  "type": "gate",
  "id": "gate-temp-peak",
  "span": 4,
  "title": "Peak temp",
  "label": "Peak temp ≤ 125° (warn at 120°)",
  "y": ["Temp"],
  "limits": { "column": "Temp", "max": 125, "warnMax": 120, "label": "max" },
  "annotations": "crossings(col('Temp'), 100)"
}
```

CLI: `vsplotter dash examples/cli/json-gate.json --check --json`.

### Recipe C — Composite HTML (two CSVs, no join)

**Data:** `telemetry.csv` + `process.csv`. Every tag needs `source="…"`.

```html
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{
  "title": "Split run",
  "match": ".*split/(telemetry|process)\\.csv$",
  "mode": "composite",
  "x": "Time"
}
</script>
<style>
  .row { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
  .row vsp-stat { flex: 1 1 160px; }
</style>

<h1>Split run</h1>
<div class="row">
  <vsp-stat source="telemetry.csv" label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
  <vsp-stat source="process.csv" label="State transitions" expr="transitions(col('State')).length"></vsp-stat>
  <vsp-check source="process.csv" label="Ends in COOLDOWN"
    expr="col('State')[data.rowCount - 1] === 'COOLDOWN'"
    detail="'final: ' + col('State')[data.rowCount - 1]"></vsp-check>
  <vsp-check
    label="Max Temp during RUN ≤ 125"
    when-window-source="process.csv" when-window-column="State" when-window-equals="RUN"
    when-measure-source="telemetry.csv" when-measure-column="Temp"
    when-measure-agg="max" when-measure-max="125" format="1"></vsp-check>
</div>

<vsp-plot source="telemetry.csv" x="Time" y="Temp,Pressure"
  annotations="crossings(col('Temp'), 100)" title="Telemetry"></vsp-plot>
<vsp-events source="process.csv" title="State transitions" expr="transitions(col('State'))"></vsp-events>
```

```json
{ "__dashboards__": { "Split run": { "html": ".vscode/dashboards/split-run.html" } } }
```

Cross-file boolean compounds also work via `src('telemetry.csv')` in `expr` when `mode` is `composite` — see [Cross-file `src(basename)`](dashboard-expressions.md#cross-file-srcbasename). Full sample: [`split-report.html`](../media/data/dashboards/split-report.html).

### Recipe D — JSON aggregate (overlay + summary table)

**Data:** peer runs with a **shared schema**.

```json
{
  "__dashboards__": {
    "Runs aggregate": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "aggregate",
      "layout": "grid",
      "columns": 2,
      "x": "Time",
      "widgets": [
        { "type": "markdown", "span": 2,
          "text": "# Runs — folder summary\nOverlaid Temp + one row per file." },
        { "type": "plot", "span": 2, "title": "Temp overlay",
          "x": "Time", "y": ["Temp"], "overlayAlignMode": "interpolate" },
        { "type": "stat", "label": "Peak Temp", "value": "max(col('Temp'))", "format": "1" },
        { "type": "check", "label": "Peak ≤ 125°",
          "limits": { "column": "Temp", "max": 125 }, "format": "1" },
        { "type": "events", "title": "100° crossings", "value": "crossings(col('Temp'), 100)" },
        { "type": "events", "title": "Temp above 110°", "value": "where(col('Temp'), v => v > 110)" }
      ]
    }
  }
}
```

In `aggregate`, plots overlay all matched files; `stat` / `check` / `events` become columns of a **one-row-per-file** summary table. File labels use the shortest unique path suffix (full path in the tooltip) when peer runs share a basename; when the row has checks, the File cell is tinted by the worst PASS/WARN/FAIL outcome. For peer-ticker risk gates and a `compare` table vs a baseline, see [Recipe H](#recipe-h--market-comparison-aggregate) or **Show Sample Dashboard → Market Comparison (aggregate)**.

### Recipe E — JSON sections (all files on one pane)

Same widgets as per-file, but every matched file is stacked (no File switcher):

```json
{
  "__dashboards__": {
    "Runs sections": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "sections",
      "layout": "grid",
      "columns": 4,
      "x": "Time",
      "widgets": [
        { "type": "markdown", "span": 4, "text": "# `{{file.basename}}` · {{data.rowCount}} rows" },
        { "type": "stat", "label": "Peak Temp", "value": "max(col('Temp'))", "format": "1" },
        { "type": "check", "label": "Peak ≤ 125°", "limits": { "column": "Temp", "max": 125 }, "format": "1" },
        { "type": "plot", "span": 4, "x": "Time", "y": ["Temp", "Pressure"],
          "annotations": "crossings(col('Temp'), 100)" }
      ]
    }
  }
}
```

### Recipe F — Finance HTML (`Date` + `Adj Close`)

```html
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{
  "title": "Finance",
  "match": "GOOG\\.csv$|FB\\.csv$|.*/finance/(GOOG|FB)\\.csv$",
  "mode": "per-file",
  "x": "Date"
}
</script>
<style>
  .kpi { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
  .kpi vsp-stat { flex: 1 1 140px; }
</style>

<h1>{{file.basename}}</h1>
<div class="kpi">
  <vsp-stat label="Latest close" expr="col('Adj Close')[data.rowCount - 1]" format="2"></vsp-stat>
  <vsp-stat label="Period high" expr="max(col('Adj Close'))" format="2"></vsp-stat>
  <vsp-stat label="Period low" expr="min(col('Adj Close'))" format="2"></vsp-stat>
  <vsp-check label="Latest ≥ mean"
    expr="col('Adj Close')[data.rowCount - 1] >= mean(col('Adj Close'))"
    detail="col('Adj Close')[data.rowCount - 1]" format="2"></vsp-check>
</div>
<vsp-plot x="Date" y="Adj Close"
  sigma="2" sigma-column="Adj Close"
  refline="min,max" refline-column="Adj Close"
  title="Adj Close"></vsp-plot>
```

Datetime X works when `vsplotter.datetimeColumns.enabled` is on (default). Scaffold **Finance Dashboard** for the fuller per-file report.

**Schema note:** use a `match` that selects GOOG-shaped files (`Date`, `Adj Close`, `Volume`) — not `finance/market/*`, which adds `Daily Return (%)` / `Normalized Price` and is covered by [Recipe H](#recipe-h--market-comparison-aggregate).

### Recipe G — JS hook (multi-file cards)

Hooks are a curated JS dialect (`Math`, `JSON`, `Promise`, … — no DOM/`fetch`/`vscode`). Full API: [JS hooks](dashboard-js-hooks.md) · [Analysis API](dashboard-analysis-api.md).

```js
// .vscode/dashboards/summary.vsplotter.js
export default async function ({ files, api, ui, params }) {
  ui.markdown('# Folder summary\n' + files.length + ' runs. Spread uses Math.abs.');
  const peaks = [];
  for (const f of files) {
    const t = await api.load(f);
    const peak = api.stats.max(t.col('Temp'));
    const n = api.events.crossings(t.col('Time'), t.col('Temp'), 100).length;
    const base = f.split(/[\\/]/).pop();
    peaks.push(peak);
    ui.stat(base, peak.toFixed(1) + '° · ' + n + ' crossings');
    ui.check(base + ' — ≤ 5 crossings', n <= 5, n + ' crossings');
  }
  if (peaks.length) {
    ui.stat('Peak spread', Math.abs(Math.max.apply(null, peaks) - Math.min.apply(null, peaks)), '1');
  }
}
```

```json
{
  "__dashboards__": {
    "Runs (JS hook)": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "per-file",
      "x": "Time",
      "hook": ".vscode/dashboards/summary.vsplotter.js"
    }
  }
}
```

**Arity tip:** expression helpers use `crossings(col('Temp'), 100)` (X pre-bound). Hook `api.events.crossings` needs `(xSeries, ySeries, level)`. Prefer `api.exprEvents.crossings(col, level)` for expression-identical arity after `api.load`. Toolbar values are on `params` / `api.params`.

### Recipe H — Market Comparison (aggregate)

**Data:** peer tickers under [`media/data/finance/market/`](../media/data/finance/market/) (`Date`, `Adj Close`, `Daily Return (%)`, `Normalized Price`). **Mode:** `aggregate` with a `baseline` and a JSON-only `compare` widget.

Day-0 daily returns are typically empty/NaN — skip them with `.slice(1)` before `std` / `min` / `max`.

```json
{
  "__dashboards__": {
    "Market Comparison": {
      "title": "Market Comparison — aggregate",
      "match": ".*finance/market/.*\\.csv$",
      "mode": "aggregate",
      "layout": "grid",
      "columns": 4,
      "x": "Date",
      "baseline": "STEADY.csv",
      "report": {
        "subtitle": "Fictional peer tickers — not real market data",
        "fields": {
          "Risk gates": "σ ≤ 1.5% · worst day ≥ −3% · max |day| ≤ 3.5%"
        }
      },
      "widgets": [
        {
          "type": "plot",
          "span": 4,
          "title": "Normalized Price (start = 100)",
          "x": "Date",
          "y": ["Normalized Price"],
          "overlayAlignMode": "interpolate"
        },
        {
          "type": "stat",
          "label": "σ (daily %)",
          "value": "std(col('Daily Return (%)').slice(1))",
          "format": "2"
        },
        {
          "type": "check",
          "label": "Volatility σ ≤ 1.5%",
          "value": "std(col('Daily Return (%)').slice(1)) <= 1.5",
          "detail": "std(col('Daily Return (%)').slice(1))",
          "format": "2"
        },
        {
          "type": "compare",
          "span": 4,
          "title": "Risk metrics vs STEADY (baseline)",
          "columns": [
            {
              "label": "Total return %",
              "expr": "(col('Normalized Price')[data.rowCount - 1] - 100)",
              "format": "2"
            },
            {
              "label": "σ (daily %)",
              "expr": "std(col('Daily Return (%)').slice(1))",
              "format": "2"
            },
            {
              "label": "Worst day %",
              "expr": "min(col('Daily Return (%)').slice(1))",
              "format": "2"
            },
            {
              "label": "Max |day| %",
              "expr": "Math.max.apply(null, col('Daily Return (%)').slice(1).map(v => Math.abs(v)))",
              "format": "2"
            }
          ]
        }
      ]
    }
  }
}
```

Notes:

- `compare` is **JSON-only** (no `<vsp-compare>` tag) and renders in `aggregate`, the aggregate half of `both`, or once above the file sections in `sections`.
- When `baseline` is set, each cell shows the value plus a delta vs the baseline file; optional `limits` on the widget color the **delta** (when present) or the value.
- Full sample (overlays, more gates, events): **Show Sample Dashboard → Market Comparison (aggregate)** in [`vsplotter.dashboards.example.json`](../media/data/dashboards/vsplotter.dashboards.example.json). Field reference: [JSON widgets — `compare`](dashboard-json-widgets.md#compare--baseline-delta-table).

### Recipe I — JSON `both` (aggregate + per-file)

`both` puts the aggregate summary on top and keeps the per-file File switcher below — useful when you want a folder overview and a drill-down without opening two dashboards.

```json
{
  "__dashboards__": {
    "Runs both": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "both",
      "layout": "grid",
      "columns": 4,
      "x": "Time",
      "widgets": [
        { "type": "plot", "span": 4, "title": "Temp overlay",
          "x": "Time", "y": ["Temp"], "overlayAlignMode": "interpolate" },
        { "type": "stat", "label": "Peak Temp", "value": "max(col('Temp'))", "format": "1" },
        { "type": "check", "label": "Peak ≤ 125°",
          "limits": { "column": "Temp", "max": 125 }, "format": "1" }
      ]
    }
  }
}
```

See the bundled **Runs (both)** sample. `compare` widgets appear only in the aggregate section.

### Recipe J — Include composition

Share widget packs across individual and combined views with `include` (registered dashboard names and/or JSON fragment files). The parent owns `match` / `mode` / layout; includes contribute widgets only.

```json
{
  "__dashboards__": {
    "Runs (charts pack)": {
      "fileExplorer": false,
      "layout": "rows",
      "x": "Time",
      "widgets": [
        {
          "type": "plot",
          "span": 4,
          "title": "Temp / Pressure vs Time",
          "x": "Time",
          "y": ["Temp", "Pressure"]
        }
      ]
    },
    "Runs (include pack)": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "both",
      "layout": "grid",
      "columns": 4,
      "x": "Time",
      "include": [
        "fragments/runs-kpis.json",
        "fragments/runs-temp-overlay.json",
        "Runs (charts pack)"
      ]
    }
  }
}
```

Fragment files live beside other dashboard assets (e.g. [`media/data/dashboards/fragments/`](../media/data/dashboards/fragments/)) and are plain `{ "widgets": […] }` (optional nested `include`). Full reference: [Configuration — Includes](dashboard-configuration.md#includes). Try **Show Sample Dashboard → Runs (include pack)**.

### Recipe K — HTML shell + `<vsp-include>`

Wrap JSON packs in deliverable HTML sections. The template owns headings/CSS; packs supply widgets:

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

Register with `"html": "runs-include-shell.html"` (see bundled sample). **Restrictions** (no HTML→HTML, no aggregate via includes, no top-level `html`+`include`): [HTML templates — vsp-include](dashboard-html-templates.md#vsp-include--mount-json-widget-packs).

### Feature Showcase map

Open **VSPlotter: Show Sample Dashboard → Feature Showcase**, scaffold **Feature Showcase** from **New Dashboard from Template**, or open [`feature-showcase.html`](../media/data/dashboards/templates/feature-showcase.html) when you need a working example of a specific capability. Collapsible `<details class="showcase-fold">` sections start open; TOC **Expand all** / **Collapse all** use `data-folds="expand|collapse"` (wired by the dashboard host — put `data-folds-root` on a common ancestor).

| Section | Demonstrates |
|---|---|
| Declarative limits | `limits-*` / warn band / intentional **Pressure** fail (tight max=2.4) / limits+sigma recipe cards — Temp stays on the accepted 125° story |
| Parameters | Toolbar `tempLimit` / `pctile` / `smoothWin` as interactive sensitivity on the accepted Temp gate (`{{params.*}}` + `params.*`); check `link` drill-down |
| Timing | `timing-enter` / hold / sequence / `timeUntil` gap; `matchesSequence` + State plot |
| Series / implies | `uniformStep`, `isMonotonic`, `implies` / `violationCount` / `withColor` |
| Chart layouts | Multi-Y, `subplots="grid"`, `overlay-sources` across `run_001…004` |
| Sigma / refline | Control band vs `sigma-mode="series"` vs `sigma-window` rolling tube; `refline` |
| Composite | `source=` tags, `src()`, `when-*` cross-file window+measure |
| Signal lab | `sampledata.csv` — sample-style `subplots="grid"` + `subplot-groups="Sin(x),Cos(x)\|EnumTest"` (enum tick labels) |

---

