# Dashboards

A complete guide to authoring **VSPlotter dashboards** — customizable panels that summarize one or many CSV files with stats, pass/fail checks, annotated plots, event tables, and grids.

This guide prioritizes **HTML templates** (the richest layout control). It also covers **JSON widgets** and **JS hooks**, which share the same config key, file matching, modes, expression sandbox, and live refresh.

> **Try it first:** run **VSPlotter: Show Sample Dashboard** and pick **Feature Showcase** (full `<vsp-*>` gallery), **Runs (HTML report)** (per-file report), **Split run (HTML)** (one pane from `telemetry.csv` + `process.csv` via `source`), **Market Comparison (aggregate)** (fictional tickers with risk gates), or **Live Refresh Dashboard** (a writable workspace CSV you can edit while the panel is open). Bundled files live under [`media/data/dashboards/`](../media/data/dashboards/). The same picker also has JSON, sections, and JS hook examples, plus every bundled HTML template (Gate Card, Parameterized Rolling Checks, Run Report, Split Run, Finance Dashboard) except the Blank starter.

### Contents

1. [Cookbook (produce these dashboards)](#cookbook-produce-these-dashboards) — start here if you are generating dashboards
2. [Choosing an authoring layer](#choosing-an-authoring-layer)
3. [Quick start (HTML)](#quick-start-html)
4. [Shared configuration](#shared-configuration) — `__dashboards__`, modes, file matching
5. [HTML templates](#html-templates) — tags, CSS patterns, complete examples
6. [JSON widgets](#json-widgets)
7. [JS hooks](#js-hooks)
8. [Expression language](#expression-language)
9. [Tips & troubleshooting](#tips--troubleshooting)

---

## Cookbook: produce these dashboards

Use this section as a production checklist. Every recipe below is self-contained: create the file(s), register under `__dashboards__`, open from the Plots tree.

### Decision tree

| Goal | Layer | `mode` | Start from |
|---|---|---|---|
| Deliverable per-file report (hero, TOC, KPIs, checks, plots) | HTML | `per-file` | Recipe A · template **Run Report** |
| Check ↔ plot “recipe cards” (limits / warn / fail) | HTML | `per-file` | Recipe B · template **Gate Card** |
| One logical run split across CSVs (different columns) | HTML or JSON | `composite` + `source` | Recipe C · template **Split Run** |
| Peer runs: overlay + one-row-per-file summary | JSON | `aggregate` | Recipe D |
| Peer runs: full widget set stacked per file | JSON or HTML | `sections` | Recipe E |
| Stock / datetime series (`Date`, `Adj Close`) | HTML | `per-file` | Recipe F · template **Finance Dashboard** |
| Peer tickers: risk overlay + summary gates | JSON | `aggregate` | Sample **Market Comparison (aggregate)** |
| Custom multi-file loop / ranked cards | JS hook | `per-file` | Recipe G |
| Gallery of every `<vsp-*>` feature | HTML | `composite` | Scaffold **Feature Showcase** |

**Agent checklist (every dashboard):**

1. Know the CSV **headers** and which column is **X** (`Time`, `Date`, `X`, …).
2. Pick a **layer** (`html` / `widgets` / `hook`) and a **mode**.
3. Write the fragment or widgets (column names must match headers **exactly**).
4. Register under `__dashboards__` in `.vscode/vsplotter.json` (or embed a manifest + **Open as Dashboard**).
5. Set `"x"` to the time/index column so detectors (`crossings`, `transitions`, …) bind correctly.
6. Open via the Plots tree / **Open Dashboard**. Fix `err: …` by correcting `col('…')` names.

### Bundled sample data (schemas)

Use these when targeting extension samples, or mirror the same column names in your CSVs.

| Dataset | Path | Columns | Typical `x` |
|---|---|---|---|
| Runs | `media/data/dashboards/runs/run_00N.csv` | `Time`, `Temp`, `Pressure`, `State` (`IDLE`→`WARMUP`→`RUN`→`COOLDOWN`) | `Time` |
| Split telemetry | `media/data/dashboards/split/telemetry.csv` | `Time`, `Temp`, `Pressure` | `Time` |
| Split process | `media/data/dashboards/split/process.csv` | `Time`, `State` | `Time` |
| Signal lab | `media/data/sampledata.csv` | `X`, `Sin(x)`, `Cos(x)`, `EnumTest`, … | `X` |
| Finance | `media/data/finance/GOOG.csv` | `Date`, `Adj Close`, `Volume` | `Date` |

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

For a full hero + sticky TOC + numbered sections, copy [`media/data/dashboards/report.html`](../media/data/dashboards/report.html) or scaffold **Run Report** via **New Dashboard from Template**. Layout CSS patterns are in [Layout patterns](#layout-patterns).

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

Cross-file boolean compounds also work via `src('telemetry.csv')` in `expr` when `mode` is `composite` — see [Cross-file `src(basename)`](#cross-file-srcbasename). Full sample: [`split-report.html`](../media/data/dashboards/split-report.html).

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
        { "type": "events", "title": "100° crossings", "value": "crossings(col('Temp'), 100)" }
      ]
    }
  }
}
```

In `aggregate`, plots overlay all matched files; `stat` / `check` / `events` become columns of a **one-row-per-file** summary table. For a finance-flavored aggregate with volatility / worst-day / max-move gates, open **Show Sample Dashboard → Market Comparison (aggregate)** (fictional tickers under [`media/data/finance/market/`](../media/data/finance/market/)).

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
  "match": ".*finance/.*\\.csv$|GOOG\\.csv$",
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

Datetime X works when `vsplotter.datetimeColumns.enabled` is on (default). Scaffold **Finance Dashboard** for the fuller per-file report. For a multi-ticker aggregate with volatility / worst-day / max-move gates (and a `compare` table vs a baseline), open **Show Sample Dashboard → Market Comparison (aggregate)**.

### Recipe G — JS hook (multi-file cards)

```js
// .vscode/dashboards/summary.vsplotter.js
export default async function ({ files, api, ui }) {
  ui.markdown('# Folder summary\n' + files.length + ' runs.');
  for (const f of files) {
    const t = await api.load(f);
    const peak = api.stats.max(t.col('Temp'));
    const n = api.events.crossings(t.col('Time'), t.col('Temp'), 100).length;
    const base = f.split(/[\\/]/).pop();
    ui.stat(base, peak.toFixed(1) + '° · ' + n + ' crossings');
    ui.check(base + ' — ≤ 5 crossings', n <= 5, n + ' crossings');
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

**Arity tip:** expression helpers use `crossings(col('Temp'), 100)` (X pre-bound). Hook `api.events.crossings` needs `(xSeries, ySeries, level)`. Prefer `api.exprEvents.crossings(col, level)` for expression-identical arity after `api.load`.

### Feature Showcase map

Open **VSPlotter: Show Sample Dashboard → Feature Showcase**, scaffold **Feature Showcase** from **New Dashboard from Template**, or open [`feature-showcase.html`](../media/data/dashboards/templates/feature-showcase.html) when you need a working example of a specific capability. Collapsible `<details class="showcase-fold">` sections start open; TOC **Expand all** / **Collapse all** use `data-folds="expand|collapse"` (wired by the dashboard host — put `data-folds-root` on a common ancestor).

| Section | Demonstrates |
|---|---|
| Declarative limits | `limits-*` / warn band / intentional **Pressure** fail (tight max=2.4) / limits+sigma recipe cards — Temp stays on the accepted 125° story |
| Parameters | Toolbar `tempLimit` / `pctile` / `smoothWin` as interactive sensitivity on the accepted Temp gate (`{{params.*}}` + `params.*`); check `link` drill-down |
| Timing | `timing-enter` / hold / sequence / `timeUntil` gap; `matchesSequence` + State plot |
| Series / implies | `uniformStep`, `isMonotonic`, `implies` / `violationCount` |
| Chart layouts | Multi-Y, `subplots="grid"`, `overlay-sources` across `run_001…004` |
| Sigma / refline | Control band vs `sigma-mode="series"`; `refline` |
| Composite | `source=` tags, `src()`, `when-*` cross-file window+measure |
| Signal lab | `sampledata.csv` — sample-style `subplots="grid"` + `subplot-groups="Sin(x),Cos(x)\|EnumTest"` (enum tick labels) |

---

## Choosing an authoring layer

| Layer | Config field | Best for |
|---|---|---|
| **HTML template** | `html: "…"` | Document-style reports, custom layout/branding, CSS-driven cards; multi-CSV with `source` on tags |
| **JSON widgets** | `widgets: […]` | Quick grid layouts without custom CSS; strongest **aggregate** / **sections** / **composite** modes |
| **JS hook** | `hook: "…"` | Programmatic multi-file loops and custom logic |

**Precedence** when more than one is set: **`hook` > `html` > `widgets`**.

Use **HTML** when you want the dashboard to **read like a deliverable** — numbered sections, lead paragraphs, CSS-driven card rows. Expressions, analysis helpers, and live refresh work the same as in JSON dashboards.

```mermaid
flowchart LR
  config[".vscode/vsplotter.json<br/>__dashboards__"] --> tree["Plots tree · Dashboards"]
  config --> open["Open Dashboard"]
  tree --> host["Host loads CSVs + template/hook"]
  open --> host
  host --> webview["Dashboard webview"]
  webview --> html["HTML &lt;vsp-*&gt;"]
  webview --> json["JSON widgets"]
  webview --> hook["JS hook ui.*"]
  html --> render["Same renderers + analysis sandbox"]
  json --> render
  hook --> render
```

---

## Quick start (HTML)

### 1. Create a template fragment

Save a file next to your workspace (paths are resolved from the **workspace root** unless absolute). No `<html>` / `<body>` wrapper — the fragment is injected into the dashboard webview.

```html
<!-- .vscode/dashboards/hello.html -->
<style>
  .hello-header { border-bottom: 2px solid #4FC1FF; padding-bottom: 8px; margin-bottom: 16px; }
  .hello-header h1 { margin: 0; font-size: 20px; }
  .hello-header .sub { color: #999; font-size: 12px; }
  .stat-row { display: flex; gap: 12px; flex-wrap: wrap; }
  .stat-row vsp-stat { flex: 1 1 160px; }
</style>

<div class="hello-header">
  <h1>Hello dashboard</h1>
  <span class="sub">{{file.basename}} · {{data.rowCount}} rows</span>
</div>

<div class="stat-row">
  <vsp-stat label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
  <vsp-stat label="100° crossings" expr="crossings(col('Temp'), 100).length"></vsp-stat>
</div>

<vsp-plot x="Time" y="Temp,Pressure" annotations="crossings(col('Temp'), 100)"
  title="Temperature &amp; Pressure"></vsp-plot>
```

### 2. Register it in `.vscode/vsplotter.json`

```json
{
  "__dashboards__": {
    "Hello HTML": {
      "title": "Hello HTML report",
      "match": ".*runs/run_.*\\.csv$",
      "mode": "per-file",
      "x": "Time",
      "html": ".vscode/dashboards/hello.html"
    }
  }
}
```

### 3. Open it

- Click a dashboard under the **Dashboards** section in the **VSPlotter Plots** tree, or
- **VSPlotter: Open Dashboard** (`Ctrl+Alt+B` / `⌃⌥B`), or
- Plots view title-bar dashboard button, or
- Right-click a folder → **Open Dashboard** (scopes `match`/`glob` to that folder), or
- Right-click the `.html` template → **Open as Dashboard** (see below)

Use the toolbar **File** switcher in `per-file` mode, the stacked sections in `sections` mode, or `source`-bound widgets in `composite` mode. **Open in Grid** opens the full table; live refresh honors `vsplotter.liveRefresh.enabled` when source CSVs change.

### Open as Dashboard (HTML files)

Right-click a `.html` template in the Explorer or editor title menu → **VSPlotter: Open as Dashboard**.

| Situation | Behavior |
|---|---|
| Path matches a `__dashboards__` entry | Uses that definition; **field-level merge** with any embedded manifest (explicit JSON wins; omitted JSON fields fall through to HTML) |
| Multiple registered entries for the same HTML | Quick pick among them, then merge |
| No registration; HTML has a manifest | Synthetic def from the manifest |
| No registration; no manifest | Ad-hoc `per-file` + CSV picker |
| File looks like an **Export Dashboard** snapshot (`<!DOCTYPE>`, `export-doc`) | Rejected — open in a browser instead |

### Embedded manifest

Put optional metadata in the template itself (stripped before the fragment is injected into the webview):

```html
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{
  "title": "Runs — HTML template",
  "match": ".*runs/run_.*\\.csv$",
  "mode": "per-file",
  "x": "Time"
}
</script>
```

| Field | Notes |
|---|---|
| `title`, `mode`, `x`, `layout`, `columns` | Same meaning as JSON `__dashboards__` |
| `match` / `glob` | Workspace file binding |
| `files` | Explicit absolute paths; when present after merge, bypasses `match`/`glob`. Use `{{EXTENSION}}` for paths under the extension install dir (bundled demos) |
| `report`, `baseline`, `params` | Same meaning as JSON `__dashboards__` — report metadata header, baseline run designation, and declarative toolbar parameters, all self-contained in the template (see the Feature Showcase template) |

**JSON deferral:** register the HTML under `__dashboards__` with only `html` (and optional `title`) — omit `match` / `mode` / `x` so the embedded manifest owns file binding and defaults. Override any field in JSON when the same template needs different bindings:

```json
{
  "__dashboards__": {
    "Runs (HTML report)": {
      "title": "Runs — HTML template",
      "html": ".vscode/dashboards/report.html"
    },
    "Runs (subset)": {
      "html": ".vscode/dashboards/report.html",
      "match": ".*runs/run_001\\.csv$"
    }
  }
}
```

File resolution order: `files` (after `{{EXTENSION}}`) → `match` / `glob` → multi-select workspace QuickPick (or folder scan → multi-select when the workspace has no data files / via Browse folder…).

### Bundled templates & New Dashboard from Template

**VSPlotter: New Dashboard from Template** (command palette, Plots title bar, or **+** on the **Dashboards** tree section) quick-picks:

- **Bundled** starters from [`media/data/dashboards/templates/`](../media/data/dashboards/templates/)
- **Workspace** entries from **`__templates__`** in `.vscode/vsplotter.json`

It copies the HTML into `.vscode/dashboards/`. Every non-blank starter keeps (or restores) bundled `{{EXTENSION}}` sample `files` so the dashboard opens against extension sample CSVs immediately — including `source=` bindings like `telemetry.csv`, `process.csv`, and `sampledata.csv`. Other absolute `files` paths are dropped. **Blank** stays on workspace `match` only. It then registers the new file under **`__dashboards__`** in `.vscode/vsplotter.json` (so it appears in the Plots tree) and opens the file for editing.

Use the **copy** icon on a dashboard leaf to **Duplicate Dashboard** — clones the `__dashboards__` entry under a new unique name (keeps the same `html` / `hook` path; does not copy the file). Right-click for **Edit Dashboard Settings**: HTML dashboards open the template file; JSON / JS-hook dashboards open `.vscode/vsplotter.json` with the `__dashboards__` entry selected. For JSON or JS-hook dashboards (no `html` field), the context menu also offers **Copy JSON Settings to Clipboard** (a single-entry `__dashboards__` snippet ready to paste into `.vscode/vsplotter.json`). Use the **trash** icon to remove a leaf: choose **Delete File** (unregister + delete the HTML) or **Remove from Tree** (unregister only). Export remains available from an open dashboard's toolbar / **VSPlotter: Export Dashboard**, not from the tree.

| Template | Default data |
|---|---|
| **Blank** | Workspace `match` for any CSV/TSV — minimal shell + commented `<vsp-*>` examples (no bundled samples) |
| **Gate Card** | Bundled `runs/run_001.csv` via `{{EXTENSION}}` — copy-paste check↔plot recipe cards (limits / warn / fail demos) |
| **Parameterized Rolling Checks** | Bundled `runs/run_001.csv` via `{{EXTENSION}}` — compact toolbar-parameter example with raw and rolling-window checks, plus a plot `annotations` expression shading the intervals where the rolling mean exceeds the limit (bands move with both sliders) |
| **Run Report** | Bundled `runs/run_001…004.csv` via `{{EXTENSION}}` (`Time`, `Temp`, `Pressure`, `State`) |
| **Split Run** | Bundled `telemetry.csv` + `process.csv` via `{{EXTENSION}}` (composite `source`) |
| **Finance Dashboard** | Bundled [`media/data/finance/GOOG.csv`](../media/data/finance/GOOG.csv) via `{{EXTENSION}}` |
| **Feature Showcase** | Bundled runs / split / `sampledata.csv` via `{{EXTENSION}}` — statistics helpers (`percentile` / `rolling` / `corr` / `linfit`), toolbar params (Temp sensitivity), intentional Pressure fail demo, baseline `delta`/`pct`, report header + verdict, limits/warn, timing, multi-Y / subplots / EnumTest grid, series gates, implies, `src()` / `when` |

Register your own polished starters:

```json
{
  "__templates__": {
    "Team weekly report": {
      "description": "Our customized run report",
      "html": ".vscode/dashboards/team-weekly.html"
    }
  }
}
```

`__templates__` is for **scaffolding** only; `__dashboards__` opens live dashboards.

### Export / print to PDF

Use the toolbar **Export** button or **VSPlotter: Export Dashboard** to save a self-contained `.html` file. Export offers two formats (size-aware default):

| Format | Behavior |
|---|---|
| **Interactive HTML** (default when estimated size is under ~8 MB) | Charts remount with uPlot (zoom/pan/legend); grids become lightweight sortable/filterable tables; data is embedded from the rendered snapshot. Includes a **Print / Save as PDF** button. |
| **Static (print/PDF)** (default when interactive would be large) | Charts flattened to PNG images; AG Grid widgets replaced with static tables reflecting the **current filter/sort/column state**. Best for print fidelity and CI. |

If interactive would exceed the size threshold, Export defaults to static and shows the estimated size; choosing interactive then asks for confirmation.

CSS is inlined, and report metadata + pass/fail verdict appear in the header. For `per-file` / `both` dashboards with more than one matched file, a quick pick asks whether to export the **current file** or **all files** (one page-break section each; `both` mode also includes the aggregate block once). Live dashboards also ship print CSS, so **Ctrl+P** on an open panel is usable.

Exports embed a live manifest (`application/vnd.vsplotter.dashboard+json`, **version 2**) with `mode: "interactive" | "static"`. HTML dashboards embed the template path plus a sanitized `htmlBody`; JS-hook dashboards embed the hook path plus `hookBody` (source). **Open as Dashboard → Re-open live** uses the embedded bodies when the original paths are unavailable. Hooks still do not run in Restricted Mode. Source CSVs still need to be resolvable (or pickable) for a useful live re-open.

For tasks/CI (requires VS Code), run `vsplotter.exportDashboardTo` with args `{ "name": "Gate Card", "output": "${workspaceFolder}/out/gate.html", "scope": "all", "format": "static" }`. Omit `format` to use the size-aware default; pass `"interactive"` or `"static"` to force a mode.

Limitations: JS-hook dashboards export whatever DOM is currently rendered (non-uPlot canvases fall back to a PNG snapshot inside interactive exports). Foreign/hand-edited HTML without a valid manifest stays rejected as a live dashboard.

### Parameters

Declare toolbar controls under `params` on the dashboard def (or in an HTML template's embedded manifest). Values are available as `params.name` in expressions, as `{{params.name}}` inside check/plot `limits` numeric bounds, and as `{{params.name}}` text interpolation anywhere in an HTML template body. Edit live, then **Save params** to persist defaults back into `.vscode/vsplotter.json`.

```json
"params": [
  { "name": "tempLimit", "type": "number", "default": 125, "min": 0, "max": 200, "label": "Temp max" },
  { "name": "series", "type": "column", "label": "Y column" }
]
```

Types: `number`, `range`, `select` (with `options`), `column` (headers from the first matched file, or `source`).

### Report metadata & baseline

Optional `report: { runId, subtitle, fields, logo }` appears in the live header and export. Optional `baseline` (basename or path fragment) designates a golden run: expressions gain a `baseline` handle (same shape as `src()`) plus `delta(a,b)` / `pct(a,b)`. In aggregate mode, `type: "compare"` widgets build a per-file table of declared exprs with delta-vs-baseline coloring.

### Performance settings

- `vsplotter.dashboard.maxTableRows` (default 100000) — truncates dashboard table/grid payloads from the host.
- `vsplotter.dashboard.maxPlotPoints` (default 50000) — downsamples dashboard plot series (stride) when longer.
- Dashboard live refresh honors `vsplotter.liveRefresh.maxFileSizeMb` like charts/grids.

---

## Shared configuration

Every **live** dashboard — HTML, JSON, or JS — lives under the reserved **`__dashboards__`** key in `.vscode/vsplotter.json`. HTML templates are not auto-discovered for the Plots tree unless registered there; **New Dashboard from Template** registers for you. You can also open HTML directly with **Open as Dashboard**, embed a manifest, or list starters under **`__templates__`**. The workspace JSON schema ([`schemas/vsplotter.json`](../schemas/vsplotter.json)) validates `__dashboards__`, `__templates__`, and `__overlays__` separately from file-pattern plot/grid presets.

```json
{
  "__dashboards__": {
    "My Report": {
      "title": "Optional panel title",
      "match": ".*data/run_.*\\.csv$",
      "glob": "**/runs/*.csv",
      "mode": "per-file",
      "layout": "grid",
      "columns": 4,
      "x": "Time",
      "html": ".vscode/dashboards/report.html"
    }
  }
}
```

| Field | Required | Notes |
|---|---|---|
| `html` \| `widgets` \| `hook` | **one of** | Authoring layer. Prefer a single layer per dashboard. |
| `x` | recommended | Default X series for event detectors (`crossings`, `transitions`, …). Falls back to row index. |
| `match` | optional | Regex against workspace paths (`/` separators). Omit to defer to an HTML embedded manifest. |
| `glob` | optional | VS Code file-search glob (alternative to `match`). |
| `files` | optional | Explicit absolute paths (optional `{{EXTENSION}}` placeholder). When set, bypasses `match`/`glob`. |
| `mode` | optional | `per-file` (default), `aggregate`, `both`, `sections`, or `composite`. |
| `layout` | optional | `grid` (default), `rows`, or `columns` — mainly affects JSON widget layout. |
| `columns` | optional | Column count for `layout: "grid"` (JSON); integer ≥ 1. |
| `title` | optional | Display title; the map key is the dashboard name. |

If neither `files` nor `match`/`glob` finds files, VSPlotter opens a multi-select QuickPick of workspace data files (same checkbox UI as plot/grid pickers). Empty workspaces (or **Browse folder…**) use a folder picker, then the same multi-select over files found under that folder. Right-clicking a folder restricts a `match`/`glob` dashboard to files under that folder.

**Path tip:** put templates and hooks under `.vscode/dashboards/` and reference them as `.vscode/dashboards/report.html` so they travel with the project.

### Folder modes (`mode`)

| Mode | Behavior |
|---|---|
| **`per-file`** (default) | One section at a time with a **File** switcher in the toolbar. HTML templates shine here. |
| **`aggregate`** | `plot` widgets overlay all files; `stat` / `events` / `check` collapse into a one-row-per-file **summary table**. Strongest with JSON widgets. Peer runs with a **shared schema**. |
| **`both`** | Aggregate section on top, plus the per-file switcher below. |
| **`sections`** | Every matched file renders as its own stacked section (same widgets/HTML) on a **single pane** — no switcher. Peer runs you want to scan together. |
| **`composite`** | One pane; each widget/tag binds to a CSV via optional **`source`**. A **single logical run** split across files with different columns — **no join required**. |

Joining / merging rows across CSVs is **not required** and is not provided by these modes. Summarize each file with its own widgets (or stack sections); optionally bind widgets to different files with `source`.

### Toolbar & live refresh

- A **`File:` / `Files:`** bar shows the current source file (follows the switcher) or, in `aggregate` / `sections` / `composite`, lists all source basenames (full paths in the tooltip).
- **Open in Grid** opens that file in a full AG Grid table; for multi-file modes it opens a multi-select quick pick.
- **Export** saves interactive or static self-contained HTML (see [Export / print to PDF](#export--print-to-pdf)); also available as **VSPlotter: Export Dashboard** / **`vsplotter.exportDashboardTo`**.
- **Refresh** reloads from disk; **Live** toggles per-panel auto-reload (overrides `vsplotter.liveRefresh.enabled`).
- With `vsplotter.liveRefresh.enabled`, open dashboards reload when any source file changes (honors `maxFileSizeMb`).
- To test the complete watcher path, run **VSPlotter: Show Sample Dashboard → Live Refresh Dashboard**. The command copies `vsplotter-live-refresh-demo.csv` into the selected workspace and opens the CSV plus dashboard. Change or append a row and save; the stats, plots, and grid should update within `liveRefresh.throttleMs` (100 ms by default). Turn **Live: Off** and repeat to verify the panel override, then use **Refresh** to load the pending edit. The CSV uses the same schema as `scripts/live-refresh-demo.py` (development checkout), so `python3 scripts/live-refresh-demo.py stream --smooth --output vsplotter-live-refresh-demo.csv` streams rows into the open dashboard continuously.

### Sample dashboards

**VSPlotter: Show Sample Dashboard** loads bundled defs from [`media/data/dashboards/vsplotter.dashboards.example.json`](../media/data/dashboards/vsplotter.dashboards.example.json) (no workspace config required):

| Sample | Layer |
|---|---|
| Signal Summary | JSON (single file; includes Sin+Cos\|EnumTest grid) |
| Runs (per file / aggregate / both / sections) | JSON |
| Runs (HTML report) | HTML → [`report.html`](../media/data/dashboards/report.html) |
| Runs (JS hook) | JS → [`summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js) |
| Split run (composite) | JSON with per-widget `source` over `split/*.csv` |
| Split run (HTML) | HTML → [`split-report.html`](../media/data/dashboards/split-report.html) |
| Market Comparison (aggregate) | JSON over fictional [`finance/market/*.csv`](../media/data/finance/market/) (normalized price + daily-return overlays, risk gates, `baseline` / `compare`) |
| Live Refresh Dashboard | HTML + writable workspace CSV |
| Feature Showcase | HTML → [`templates/feature-showcase.html`](../media/data/dashboards/templates/feature-showcase.html) (embedded `{{EXTENSION}}` `files`) |

The picker also lists every bundled HTML template from [`templates/index.json`](../media/data/dashboards/templates/index.json) except the Blank starter — Gate Card, Parameterized Rolling Checks, Run Report, Split Run (composite), Finance Dashboard, and Feature Showcase — each opened against its embedded `{{EXTENSION}}` sample `files`.

---

## HTML templates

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

```html
<span class="sub">{{file.basename}} · {{data.rowCount}} rows</span>
```

Tokens are for **static text**. Computed values belong in `expr` attributes on widgets.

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

All expression attributes accept either `expr` or `value` (same meaning). Expressions are sandboxed JavaScript evaluated in the webview — the same trust model as computed columns (only the extension host reads disk). See [Expression language](#expression-language) for helpers.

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
| `detail` | no | Expression shown as supporting text; when omitted with limits/timing/when, measured metrics are shown |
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
```

#### `<vsp-plot>` — interactive chart

| Attribute | Required | Description |
|---|---|---|
| `x` | recommended | X column name |
| `y` | yes | Comma-separated Y columns (`"Temp,Pressure"`) |
| `title` | no | Chart title |
| `subplots` | no | `vertical` / `horizontal` / `grid` / `none` — split Y into linked panels (cursor + X-zoom sync) |
| `subplot-groups` | no | Panel grouping: `Temp\|Pressure` or `Temp,Pressure\|State` (`\|` between panels, commas within) |
| `overlay-sources` | no | Comma-separated matched file basenames/paths to overlay (same metric across peer CSVs) |
| `overlay-align-mode` | no | Overlay X alignment: `interpolate` (default) or `index` — same as JSON `overlayAlignMode` |
| `annotations` | no | Expression returning event points (vertical markers / shaded bands) |
| `sigma` | no | Shade a ± *k*·σ band (`"2"` → ±2σ) |
| `sigma-column` | no | Column for the band (defaults to first Y) |
| `sigma-mode` | no | `control` (default): horizontal μ±kσ; `series`: tube following y±kσ |
| `refline` | no | Horizontal reference line(s): comma-separated stats (`min,max,mean,median`) or a numeric constant (`125`) |
| `refline-column` | no | Column for the reducer (defaults to first Y); ignored for numeric constants |
| `refline-label` | no | Caption drawn near the line (applied when `refline` has a single token) |
| `refline-color` | no | CSS stroke color override |
| `limits-column` | with limits | Column for the spec corridor (defaults to first Y) |
| `limits-min` / `limits-max` | with limits | Hard bounds (inclusive); at least one required |
| `limits-warn-min` / `limits-warn-max` | no | Soft band → amber corridor when warn-only (no fail-interval bands) |
| `limits-label` | no | Caption drawn near the limit line(s) |
| `source` | no | Bind to a matched CSV |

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

<!-- Multi-file overlay (files must be in the dashboard manifest) -->
<vsp-plot
  x="Time"
  y="Temp"
  overlay-sources="run_001.csv,run_002.csv,run_003.csv"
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
| `source` | no | Bind to a matched CSV |

```html
<vsp-events title="State transitions" expr="transitions(col('State'))"></vsp-events>
<vsp-events source="process.csv" title="State transitions" expr="transitions(col('State'))"></vsp-events>
```

Transition events show `# / x / from / to`. Other kinds show `# / x / kind / y`.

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

Omit `visible` to show all columns. Pagination and page size follow **`vsplotter.gridOptions.*`** workspace settings unless you set them on the widget (`grid-options` / `pagination` / `page-size`). File-pattern auto-config presets do **not** apply to embedded dashboard grids (they still apply when you use **Open in Grid**). For a full-window AG Grid, use the toolbar **Open in Grid** button instead.

#### `<vsp-markdown>` — markdown block

| Attribute | Required | Description |
|---|---|---|
| `text` | no | Markdown source (or put text as the element’s content) |
| `source` | no | Bind `{{file.*}}` / `{{data.*}}` tokens to a matched CSV |

Supports headings (`#` / `##` / `###`), paragraphs, and `` `code` ``. Tokens like `{{file.basename}}` are interpolated.

```html
<vsp-markdown text="# Run report — `{{file.basename}}`
**Rows:** {{data.rowCount}}"></vsp-markdown>
```

For richer typography, prefer ordinary HTML (`<h2>`, `<p class="lead">`) around widgets — that is what [`report.html`](../media/data/dashboards/report.html) does.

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

Pair one or more `<vsp-check>` gates with a matching annotated `<vsp-plot>` in a two-column card. Pure authoring CSS — no new widget type. Scaffold **Gate Card** from **New Dashboard from Template**, or copy the `.recipe` rules from [`gate-card.html`](../media/data/dashboards/templates/gate-card.html).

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

### Complete HTML examples

Self-contained production recipes (A–G) live in the [Cookbook](#cookbook-produce-these-dashboards). This section keeps shorter reference snippets and points at the bundled full samples.

#### Minimal one-pager

Copy into `.vscode/dashboards/minimal.html` and point a dashboard’s `html` at it.

```html
<style>
  h1 { font-size: 18px; margin: 0 0 12px 0; }
  .row { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
  .row vsp-stat { flex: 1 1 140px; }
</style>

<h1>{{file.basename}}</h1>
<div class="row">
  <vsp-stat label="Rows" expr="data.rowCount"></vsp-stat>
  <vsp-stat label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
  <vsp-stat label="Mean Pressure" expr="mean(col('Pressure'))" format="2"></vsp-stat>
</div>
<vsp-plot x="Time" y="Temp" title="Temperature"></vsp-plot>
```

```json
{
  "__dashboards__": {
    "Minimal": {
      "mode": "per-file",
      "x": "Time",
      "html": ".vscode/dashboards/minimal.html"
    }
  }
}
```

#### Acceptance / run report (full)

**Prefer:** copy [`media/data/dashboards/report.html`](../media/data/dashboards/report.html) verbatim, or scaffold **Run Report** / use [Recipe A](#recipe-a--per-file-html-run-report). Columns: `Time`, `Temp`, `Pressure`, `State`.

The deliverable report combines these pure-CSS patterns (documented above) with widgets:

| Block | What to put |
|---|---|
| Hero | `{{file.basename}}` + overall `<vsp-check>` verdict |
| KPI band | Peak Temp / Max Pressure / crossings / transitions stats |
| Sticky TOC | `<nav>` links to `#sec-*` section ids |
| § Summary | Stat row (`max` / `min` / `crossings` / `countWhere` / `regions`) |
| § Checks | Overall compound gate + per-metric `limits-*` / boolean checks |
| § Profile | `<vsp-plot y="Temp,Pressure">` with `annotations` + `limits-*` corridor |
| § Control | `<vsp-plot sigma="2" sigma-column="Temp">` |
| § Events | `<vsp-events expr="transitions(col('State'))">` |
| § Raw | `<vsp-grid visible="Time,Temp,Pressure,State">` |

Skeleton (CSS for hero / TOC / numbered sections is in [Layout patterns](#layout-patterns)):

```html
<div class="report" id="report-top">
  <header class="report-hero">
    <div>
      <h1>{{file.basename}}</h1>
      <div class="hero-sub">{{data.rowCount}} rows · {{file.dir}}</div>
    </div>
    <vsp-check label="Overall acceptance"
      expr="max(col('Temp')) <= 125 && crossings(col('Temp'), 100).length <= 5
         && max(col('Pressure')) < 3.0
         && col('State')[data.rowCount - 1] === 'COOLDOWN'"
      detail="'All acceptance gates'"></vsp-check>
  </header>

  <div class="kpi-band">
    <vsp-stat label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
    <vsp-stat label="100° crossings" expr="crossings(col('Temp'), 100).length"></vsp-stat>
  </div>

  <nav class="report-toc" aria-label="Contents">…</nav>

  <section class="report-section" id="sec-checks">
    <h2>Acceptance checks</h2>
    <vsp-check label="Peak temp ≤ 125°" limits-column="Temp" limits-max="125" format="1"></vsp-check>
    <vsp-check label="Ends in COOLDOWN"
      expr="col('State')[data.rowCount - 1] === 'COOLDOWN'"
      detail="'final state: ' + col('State')[data.rowCount - 1]"></vsp-check>
  </section>

  <section class="report-section" id="sec-profile">
    <h2>Temperature &amp; pressure</h2>
    <vsp-plot x="Time" y="Temp,Pressure"
      annotations="crossings(col('Temp'), 100)"
      limits-column="Temp" limits-max="125" limits-label="max"
      title="Temperature &amp; Pressure"></vsp-plot>
  </section>
</div>
```

```json
{
  "__dashboards__": {
    "Runs (HTML report)": {
      "title": "Runs — HTML template",
      "match": ".*runs/run_.*\.csv$",
      "mode": "per-file",
      "x": "Time",
      "html": ".vscode/dashboards/report.html"
    }
  }
}
```

Wired as a sample from [`vsplotter.dashboards.example.json`](../media/data/dashboards/vsplotter.dashboards.example.json).

#### Signal / lab notebook style (different columns)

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

## JSON widgets

Use `widgets: […]` when you want a fast grid layout without writing HTML. The same [expression language](#expression-language) powers `stat`, `check`, `events`, and plot `annotations`.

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
| `check` | `label`, `value?`, `limits?`, `timing?`, `when?`, `severity?`, `detail?`, `format?`, `span?`, `source?` | Freeform `value` and/or declarative `limits` / `timing` / `when` → **PASS** / **WARN** / **FAIL** (precedence: when > timing > limits > value). |
| `events` | `title`, `value`, `span?`, `source?` | Expression returning event points, rendered as a table. (`title` is required in JSON.) |
| `plot` | `x?`, `y?`, `annotations?`, `sigmaBounds?`, `referenceLines?`, `limits?`, `subplots?`, `subplotGroups?`, `overlayAlignMode?`, `span?`, `source?`, plus plot fields (`opts`, `xColumnType`, …) | Chart; `annotations` overlay events; `subplots` is `vertical` \| `horizontal` \| `grid` \| `none`; `subplotGroups` is `string[][]`; `overlayAlignMode` is `interpolate` \| `index`; `sigmaBounds` is `{ column?, k?, scale?, mode? }` (`mode`: `control` \| `series`); `referenceLines` is `{ column?, stat?, value?, scale?, label?, color? }` or an array; `limits` is `{ column?, min?, max?, warnMin?, warnMax?, label?, scale? }` or an array (spec corridor + fail regions). Multi-file overlay in JSON is `mode: "aggregate"` on the dashboard (HTML may also set `overlay-sources` on one plot). |
| `grid` | `title?`, `gridOptions?`, `userOptions?`, `span?`, `source?` | Embedded AG Grid. `gridOptions` / `userOptions` merge on top of workspace `vsplotter.gridOptions.*` / `vsplotter.gridUserOptions.*` (auto-config file presets are skipped for embedded grids). |

All widgets accept optional **`span`** (integer 1–4) for grid layout and optional **`source`** (basename / path suffix / absolute path of a matched CSV). Use `layout` / `columns` on the dashboard def to control the overall grid.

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
```

`when` requires `mode: "composite"` (both CSVs in the matched set). HTML attribute forms are in [`<vsp-check>`](#vsp-check--pass--warn--fail-gate).

### HTML ↔ JSON mapping

| HTML tag | JSON widget | Notes |
|---|---|---|
| `<vsp-stat>` | `{ "type": "stat", … }` | `expr` ↔ `value`; optional `source` |
| `<vsp-check>` | `{ "type": "check", … }` | `expr` ↔ `value`; optional `source` |
| `<vsp-check limits-column="Temp" limits-max="125">` | `"limits": { "column": "Temp", "max": 125 }` | declarative gate; optional `warnMax` / `limits-warn-max` |
| `<vsp-check timing-column="State" timing-enter="RUN" timing-within="50">` | `"timing": { "column": "State", "enter": "RUN", "within": 50 }` | TimingSpec |
| `<vsp-check when-window-source="…" …>` | `"when": { "window": {…}, "measure": {…} }` | WindowMeasureSpec |
| `<vsp-events>` | `{ "type": "events", … }` | same |
| `<vsp-plot y="A,B">` | `{ "type": "plot", "y": ["A","B"] }` | HTML uses comma-separated `y`; JSON uses an array |
| `<vsp-plot subplots="grid">` | `"subplots": "grid"` | Also `subplot-groups="A\|B"` → `subplotGroups` |
| `<vsp-plot overlay-sources="a.csv,b.csv">` | Plot in `mode: "aggregate"`, or HTML-only `overlay-sources` on a single plot | Files must already be in the dashboard’s matched set / `files` list (`overlayFiles` is for Saved Plots / `__overlays__`, not dashboard widgets) |
| `<vsp-plot sigma="2" sigma-column="Temp">` | `"sigmaBounds": { "column": "Temp", "k": 2 }` | omit `mode` / `sigma-mode` → horizontal control band |
| `<vsp-plot sigma="2" sigma-mode="series">` | `"sigmaBounds": { "k": 2, "mode": "series" }` | curve-following y±kσ tube |
| `<vsp-plot refline="min,max" refline-column="Temp">` | `"referenceLines": [{ "stat": "min", "column": "Temp" }, { "stat": "max", "column": "Temp" }]` | horizontal dashed lines at column min/max |
| `<vsp-plot refline="125" refline-label="spec">` | `"referenceLines": { "value": 125, "label": "spec" }` | explicit constant Y (prefer `limits` for pass/fail corridors) |
| `<vsp-plot limits-column="Temp" limits-max="125" limits-label="max">` | `"limits": { "column": "Temp", "max": 125, "label": "max" }` | green/red Y corridor + fail intervals |
| `<vsp-grid visible="A,B">` | `"userOptions": { "visibleColumns": ["A","B"] }` | optional `source` |
| `<vsp-grid pagination="true" page-size="25">` | `"gridOptions": { "pagination": true, "paginationPageSize": 25 }` | convenience attrs |
| `<vsp-grid grid-options='{"pagination":true}'>` | `"gridOptions": { … }` | full AG Grid options JSON; also `user-options='{…}'` |
| `<vsp-markdown>` | `{ "type": "markdown", "text": "…" }` | Prefer real HTML around widgets for richer reports; optional `source` |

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
    { "type": "events", "title": "100° crossings", "value": "crossings(col('Temp'), 100)" }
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

For deliverable-style reports, switch to [HTML templates](#html-templates).

---

## JS hooks

For programmatic dashboards, point `hook` at a module that **default-exports** an async builder:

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

Naming `*.vsplotter.js` is a convention only — any `.js` path works. There is no `fs` / `require` / `vscode` in the module; the only disk access is `api.load` (host-mediated, workspace-scoped).

### Module shape

```js
export default async function ({ files, api, ui }) {
  // build the view with ui.* and api.*
}
```

The host strips `export default` and evaluates the module in the webview sandbox.

### `api` — data & analysis

| Member | Role |
|---|---|
| `api.load(path)` | Privileged read → `{ path, headers, rows, col(name) }` |
| `api.files` | Same file list as `files` |

`api.load` (and JSON/HTML plot/grid widgets) use the same host `parseFile` path as charts and grids. If you register a custom format under [`__formats__`](custom-formats.md) (e.g. Parquet or HDF5), `api.load('run.parquet')` works with **no dashboard API changes** — the converter runs on the host, then tabular data is returned as usual. Multi-dataset formats that need interactive params (HDF5 `--dataset`) must be pinned by opening the file once interactively; dashboards will not prompt.

| `api.stats` | Scalars + series helpers (`min`…`count`, `percentile`, `rolling`, `histogram`, `corr`, `linfit`, …) — take a **raw series** (`t.col('Temp')`) |
| `api.events` | Detectors with **full `(x, y, …)` signatures** (unlike expression helpers) |
| `api.exprEvents` | Same detectors with **expression arity** (X pre-bound from the dashboard `x` column of the last `api.load`) |
| `api.analysis` | Full analysis mirror (`countWhere`, `regions`, and everything else) |

**Arity tip:** expression helpers bind X from the dashboard’s `x` field (`crossings(col('Temp'), 100)`). Hook `api.events` expects explicit X and Y series; `api.exprEvents` matches expression arity:

```js
const t = await api.load(files[0]);
const n = api.events.crossings(t.col('Time'), t.col('Temp'), 100).length;
const n2 = api.exprEvents.crossings(t.col('Temp'), 100).length; // same when dashboard x is Time
```

`api.events` exposes the full detector set with `(x, y, …)` arity: `crossings`, `firstCross`, `lastCross`, `transitions`, `pulses`, `peaks`, `plateaus`, `outliers`, `dwell`, `countWhere`, `regions`, temporal helpers (`firstWhere`, `timeWhen`, `maxDwell`, `timeUntil`, `statePath`, `matchesSequence`), series-shape (`uniformStep`, `stepViolations`, `isMonotonic`, `monotonicViolations`), and implication (`implies`, `violationCount`, `violations`). The same functions also live on `api.analysis`.

```js
api.events.countWhere(t.col('Temp'), v => v > 110);
api.events.regions(t.col('Time'), t.col('Temp'), v => v > 100);
api.events.timeWhen(t.col('Time'), t.col('State'), v => v === 'RUN');
```

### `ui` — builders (computed values, not expressions)

Unlike HTML/JSON, hook UI helpers take **already-computed** values:

| Builder | Signature | Notes |
|---|---|---|
| `ui.markdown(text)` | string | Simple markdown |
| `ui.stat(label, value, format?)` | value already computed | |
| `ui.check(label, passOrSpec, detail?)` | boolean / `'pass'\|'warn'\|'fail'`, **or** LimitSpec / TimingSpec / when-spec objects (async when loading tables — prefer `await`); not an expr | |
| `ui.events(title, eventPoints[])` | array of points | |
| `ui.plot({ x, y, annotations?, limits?, title?, file? })` | `y` is a string array; `annotations` may still be an **expression string**; `limits` is a `LimitSpec` (or array); `file` defaults to last `api.load` | |
| `ui.grid({ columns?, options?, title?, file? })` | AG Grid widget; `file` defaults to last `api.load` | |

```js
await ui.check('Peak temp ≤ 125°', { column: 'Temp', max: 125, warnMax: 120 });
await ui.check('Enter RUN within 50', { column: 'State', enter: 'RUN', within: 50 });
await ui.check('Temp during RUN', {
  window: { source: 'process.csv', column: 'State', equals: 'RUN' },
  measure: { source: 'telemetry.csv', column: 'Temp', agg: 'max', max: 125 }
});
await ui.plot({
  x: 'Time',
  y: ['Temp'],
  limits: { column: 'Temp', max: 125, warnMax: 120, label: 'max' }
});
```

### Complete hook example

This mirrors the bundled [`summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js):

```js
/*
 * VSPlotter dashboard JS hook.
 * api.load is the only call that reaches disk (via the host).
 */
export default async function ({ files, api, ui }) {
  ui.markdown('# Folder summary (JS hook)\nComputed across ' + files.length + ' runs.');

  for (const f of files) {
    const t = await api.load(f);
    const temp = t.col('Temp');
    const time = t.col('Time');
    const peak = api.stats.max(temp);
    const nCross = api.events.crossings(time, temp, 100).length;
    const base = f.split(/[\\/]/).pop();
    ui.stat(base, peak.toFixed(1) + '°  ·  ' + nCross + ' crossings');
    ui.check(base + ' — ≤ 5 crossings of 100°', nCross <= 5, nCross + ' crossings');
  }

  const first = await api.load(files[0]);
  ui.plot({
    x: 'Time',
    y: ['Temp', 'Pressure'],
    annotations: "crossings(col('Temp'), 100)",
    title: 'First run — Temp / Pressure'
  });
  ui.events(
    'First run — state transitions',
    api.events.transitions(first.col('Time'), first.col('State'))
  );
}
```

### When to prefer a hook

- Multi-file loops with custom aggregation (per-file cards, ranked lists, custom tables).
- Logic that is awkward as a single expression string.
- You want imperative control while still using `ui.plot` / `ui.check` for the final UI.

For a polished per-file report layout, prefer [HTML](#html-templates). For a quick aggregate summary table, prefer [JSON](#json-widgets).

---

## Expression language

Expressions are JavaScript evaluated with a fixed sandbox context. Used by **HTML** `expr`/`value` attributes and **JSON** `value` / `annotations` fields. The dashboard’s `x` field binds event detectors to that column (else row index).

### Context

| Name | Meaning |
|---|---|
| `col('Name')` | Column values (numbers, or raw strings for categoricals) |
| `x('Name')` | Alias of `col` |
| `file` | `{ path, basename, dir }` |
| `data` | `{ rowCount, headers }` |
| `params` | Toolbar parameter map (`params.name`); also `{{params.name}}` in limits/text |
| `baseline` | Handle for the designated baseline file (same shape as `src()`), when set |
| `src('file.csv')` | Handle for another matched file (`col` / stats / events) — typically composite mode |
| `Math` | Standard `Math` object |

Scalars and detectors are available both as top-level names and under `stats.*` / `events.*`.

### Scalars

`min`, `max`, `mean`, `median`, `std`, `stdSample`, `variance`, `sum`, `count`, `percentile`, `quantiles`, `histogram`, `corr`, `rolling`, `cumsum`, `linfit`, `decimate` / `resample`, `numeric`, `delta`, `pct` — each takes a series from `col(…)` (except `corr(a,b)`, `linfit(y)` / `linfit(x,y)`, and `delta`/`pct` which take scalars).

```html
<vsp-stat label="Mean Pressure" expr="mean(col('Pressure'))" format="2"></vsp-stat>
<vsp-stat label="Temp std" expr="std(col('Temp'))" format="2"></vsp-stat>
<vsp-stat label="P95 Temp" expr="percentile(col('Temp'), 95)" format="1"></vsp-stat>
<vsp-stat label="Rolling mean (last)" expr="rolling(col('Temp'), 5, 'mean').filter(v => v != null).slice(-1)[0]" format="1"></vsp-stat>
```

### Event detectors

| Helper | Returns | Typical use |
|---|---|---|
| `crossings(series, level, dir?)` | points | Threshold crossings; `dir` = `'rising'` \| `'falling'` \| `'both'` |
| `firstCross(...)` / `lastCross(...)` | one point or `null` | First/last crossing time via `?.x` |
| `transitions(series)` | points with `from`/`to` | Enum / state changes |
| `pulses(series, level)` | intervals (`width`, `area`) | Above-threshold episodes |
| `peaks(series, opts?)` | points | Local maxima |
| `plateaus(series, tol)` | intervals | Flat regions |
| `outliers(series, kSigma?)` | points | σ outliers (default 3) |
| `dwell(series, value)` | number | **Total x-duration** where `y === value` (sum of forward Δx intervals) |
| `countWhere(series, predicate)` | number | Arbitrary sample counts |
| `regions(series, predicate)` | intervals | Contiguous episodes; `.length` = episode count |
| `firstWhere(series, pred)` / `timeWhen(series, pred)` | point / x | First sample matching a predicate |
| `maxDwell(series, value)` / `maxRegionWidth(series, pred)` | number | Longest contiguous episode width (no `minDwell` — use `Math.min(...regions(…).map(r => r.width))` for shortest) |
| `timeUntil(series, from, to)` | number or `null` | Elapsed from leaving `from` to entering `to` |
| `statePath(series)` / `matchesSequence(series, seq)` | path / boolean | Contiguous state-path subsequence match |
| `uniformStep(series, step, opts?)` / `stepViolations(...)` | boolean / points | Constant forward step (`opts.modulus` for uint wrap) |
| `isMonotonic(series, opts?)` / `monotonicViolations(...)` | boolean / points | Monotonicity (`direction`, optional `modulus`) |
| `implies(n, ante, cons)` / `violationCount` / `violations` | boolean / number / points | Per-sample “if A then B” |

```html
<!-- Snippets -->
<vsp-stat label="First 100° (t)" expr="firstCross(col('Temp'), 100)?.x" format="1"></vsp-stat>
<vsp-stat label="Rising only" expr="crossings(col('Temp'), 100, 'rising').length"></vsp-stat>
<vsp-stat label="In RUN" expr="countWhere(col('State'), v => v === 'RUN')"></vsp-stat>
<vsp-stat label="Hot episodes" expr="regions(col('Temp'), v => v > 100).length"></vsp-stat>
<vsp-stat label="Enter RUN (t)" expr="timeWhen(col('State'), v => v === 'RUN')" format="1"></vsp-stat>
```

### Cross-file `src(basename)`

In **`mode: "composite"`**, all matched files are prefetched so expressions can call `src('telemetry.csv')` synchronously. The handle exposes `col`, `file`, `data`, plus the same stats/events helpers bound to that table’s x. Resolve rules match widget `source` (exact path → suffix → basename). Unresolved/unloaded `src()` throws (check shows ERROR) with a hint to use composite mode.

```html
<vsp-check
  label="Telemetry peak OK and process ends COOLDOWN"
  expr="max(src('telemetry.csv').col('Temp')) <= 125
     && src('process.csv').col('State')[src('process.csv').data.rowCount - 1] === 'COOLDOWN'"></vsp-check>
```

**`when` vs `implies`:** declarative `when` answers aggregate/cross-file questions (“max Temp during RUN”). `implies` answers per-sample gated requirements in one file (equal row counts if combining `src()` series by index).

### Indexing rows and combining checks

```html
<!-- Last row of a categorical column -->
<vsp-check
  label="Ends in COOLDOWN"
  expr="col('State')[data.rowCount - 1] === 'COOLDOWN'"
  detail="'final state: ' + col('State')[data.rowCount - 1]"></vsp-check>

<!-- Compound boolean -->
<vsp-check
  label="Temp &amp; pressure OK"
  expr="max(col('Temp')) <= 125 && max(col('Pressure')) < 3.0"
  detail="max(col('Temp'))" format="1"></vsp-check>

<!-- Per-sample implication -->
<vsp-check
  label="RUN ⇒ Temp ≤ 120"
  expr="implies(data.rowCount,
    i => col('State')[i] === 'RUN',
    i => col('Temp')[i] <= 120)"
  detail="violationCount(data.rowCount,
    i => col('State')[i] === 'RUN',
    i => col('Temp')[i] <= 120) + ' violations'"></vsp-check>
```

`detail` is itself an expression: return a number (optionally `format`ed) or build a string with `+`.

### Verifying requirements (recipe map)

| Requirement shape | Mechanism |
|---|---|
| Amplitude band / peak | Declarative `limits` (+ `limits-warn-*`) |
| Boot / dwell / sequence / leave→enter | Declarative `timing-*` or temporal helpers |
| Counter +N / monotonic (optional uint wrap) | `uniformStep` / `isMonotonic` (+ violation annotations) |
| If state/condition A then property B (per sample) | `implies` / `violationCount` |
| Aggregate metric while in a state (esp. cross-file) | Declarative `when-*` |
| Multi-file boolean compound | `src('…')` in expr |
| Soft vs hard fail | `warn*` thresholds / `severity="warn"` / expr `'warn'` |
| Escape hatch | JS hook + `api.analysis` / `ui.check` |

---

## Tips & troubleshooting

| Symptom | Likely cause |
|---|---|
| Dashboard missing from tree | Invalid `__dashboards__` entry — check the Problems panel on `.vscode/vsplotter.json` for the reason |
| Blank / “template not found” | `html` / `hook` path wrong relative to workspace root — check spelling and folders |
| Stats show `err: …` | Typo in column name inside `col('…')`, or bad expression syntax |
| “Workspace is untrusted” | Expressions/hooks are restricted until the workspace is trusted |
| Crossings at wrong X | Set dashboard `"x": "Time"` (or your time column) so detectors bind to it |
| Plot empty | HTML `y` must be comma-separated **exact** headers; JSON `y` must be a string array |
| Checks always FAIL | `expr`/`value` must be boolean — use `<=`, `===`, `&&`, not a bare number |
| Tokens left as `{{file.basename}}` | Only the listed keys are substituted; typos leave the placeholder |
| Hook `crossings` wrong arity | Prefer `api.exprEvents.crossings(y, level)` after `api.load`, or pass `(xSeries, ySeries, level)` to `api.events` |
| Want multi-file overlay / summary table | Prefer JSON `mode: "aggregate"`; HTML is strongest for per-file reports |
| Want every file’s full report on one pane | Prefer `mode: "sections"` (same widgets stacked per file) |
| Want one run split across CSVs (different columns) | Prefer `mode: "composite"` + widget/tag `source` — no join required |
| Want custom multi-file cards | Prefer a JS `hook` with a `for` loop over `files` |

**Escaping in HTML:** write `&amp;` for `&` in titles/text (`Temperature &amp; Pressure`). Inside attribute expressions, normal JS is fine (`&&`, `===`).

**Live refresh:** with `vsplotter.liveRefresh.enabled`, open dashboards reload when any source file changes (size-capped by `liveRefresh.maxFileSizeMb`).

**Security:** expressions and hooks run in the webview sandbox and are disabled in untrusted workspaces. There is no `fs` / `require` / `vscode` from templates or hooks — only the host loads CSV bytes (and template/hook source). CSP is declared on the dashboard page.

**Auto-plot vs dashboards:** pattern → plot/grid presets and `__overlays__` live in the same `.vscode/vsplotter.json` but are a separate feature from `__dashboards__`. Saving auto-plot config is array-oriented and not the primary way to manage dashboard maps.

---

## Related

- [README — Dashboards](../README.md#dashboards) — overview and commands
- JSON schema: [`schemas/vsplotter.json`](../schemas/vsplotter.json) (`__dashboards__`, widgets, `__overlays__`)
- Bundled templates catalog: [`media/data/dashboards/templates/`](../media/data/dashboards/templates/) ([`index.json`](../media/data/dashboards/templates/index.json), [`README`](../media/data/dashboards/templates/README.md))
- Full HTML samples: [`report.html`](../media/data/dashboards/report.html), [`split-report.html`](../media/data/dashboards/split-report.html), [`feature-showcase.html`](../media/data/dashboards/templates/feature-showcase.html)
- Bundled JS hook: [`media/data/dashboards/summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js)
- Example config: [`media/data/dashboards/vsplotter.dashboards.example.json`](../media/data/dashboards/vsplotter.dashboards.example.json)
- Workspace sample (plots + dashboards): [`data/.vscode/vsplotter.json`](../data/.vscode/vsplotter.json)
- Analysis library source: [`src/analysis.ts`](../src/analysis.ts)

Published URL (Marketplace / installed-extension README links here): [docs/html-dashboards.md](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/html-dashboards.md).
