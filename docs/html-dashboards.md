# Dashboards

A complete guide to authoring **VSPlotter dashboards** — customizable panels that summarize one or many CSV files with stats, pass/fail checks, annotated plots, event tables, and grids.

This hub covers orientation and a minimal first dashboard. Detailed chapters:

| Chapter | Contents |
|---|---|
| [Cookbook](dashboard-cookbook.md) | Decision tree, sample schemas, Recipes A–K (Market Comparison, JSON `include`, HTML `<vsp-include>`) |
| [Configuration](dashboard-configuration.md) | `__dashboards__`, modes, includes, manifests, params, baseline, export, samples |
| [HTML templates](dashboard-html-templates.md) | `<vsp-*>` tags, `<vsp-include>`, CSS layout patterns |
| [JSON widgets](dashboard-json-widgets.md) | Widget reference, aggregate/composite, `compare`, `include`, `gate` / `verdict` / `rollup` / `kpis`, Edit layout |
| [JS hooks](dashboard-js-hooks.md) | Hook contract, curated stdlib (`Math`, …), `api` / `ui` |
| [Expression language](dashboard-expressions.md) | Scalars, detectors, `src()`, baseline / `delta` / `pct` |
| [Analysis API](dashboard-analysis-api.md) | **Full** per-function signatures (expressions + hooks) |

> **Try it first:** run **VSPlotter: Show Sample Dashboard** (grouped JSON → JS hooks → HTML). Pick **Feature Showcase** (full `<vsp-*>` gallery), **Runs (HTML report)** (per-file report), **Runs (HTML include shell)** (HTML sections + JSON packs via `<vsp-include>`), **Runs (include pack)** (composed JSON via `include`), **Split run (HTML)** (one pane from `telemetry.csv` + `process.csv` via `source`), **Market Comparison (aggregate)** (fictional tickers with risk gates), or **Live Refresh Dashboard** (a writable workspace CSV you can edit while the panel is open). Bundled files live under [`media/data/dashboards/`](../media/data/dashboards/). The same picker also lists JSON/sections/hook examples plus remaining bundled HTML templates (Gate Card, Parameterized Rolling Checks, Run Report, Finance Dashboard) except the Blank starter.

### Contents

1. [Cookbook (produce these dashboards)](dashboard-cookbook.md) — start here if you are generating dashboards
2. [Choosing an authoring layer](#choosing-an-authoring-layer)
3. [Quick start (HTML)](#quick-start-html)
4. [Shared configuration](dashboard-configuration.md#shared-configuration) — `__dashboards__`, modes, file matching
5. [HTML templates](dashboard-html-templates.md) — tags, CSS patterns
6. [JSON widgets](dashboard-json-widgets.md)
7. [JS hooks](dashboard-js-hooks.md)
8. [Expression language](dashboard-expressions.md)
9. [Analysis API](dashboard-analysis-api.md)
10. [Tips & troubleshooting](#tips--troubleshooting)

---

## Choosing an authoring layer


| Layer | Config field | Best for |
|---|---|---|
| **HTML template** | `html: "…"` | Document-style reports, custom layout/branding, CSS-driven cards; multi-CSV with `source` on tags |
| **JSON widgets** | `widgets: […]` and/or `include: […]` | Quick grid layouts without custom CSS; strongest **aggregate** / **sections** / **composite** modes; compose packs with `include` |
| **JS hook** | `hook: "…"` | Programmatic multi-file loops and custom logic |

**Precedence** when more than one is set: **`hook` > `html` > `widgets`**.

**Edit layout** is JSON-only (widgets, no `html` / `hook` / `include`): toolbox | canvas | inspector (dashboard **title** / **match** / **mode**, then column-first widget fields). Check recipes cover limits, equals and latest (`==`, `!=`, `>`, `<`, `<=`, `>=`), enter / hold / sequence / gap, crossing count, monotonic, uniform step, percentile, and during-window. Step-by-step: [JSON widgets — Edit layout](dashboard-json-widgets.md#edit-layout-json). HTML and hook dashboards keep params / Live / Export; included packs are read-only in this version. Right-click a CSV for **Open Dashboard** (matching defs, then **Quick stats** / **Numeric overview** / **Categories**).

Use **HTML** when you want the dashboard to **read like a deliverable** — numbered sections, lead paragraphs, CSS-driven card rows. Expressions, analysis helpers, and live refresh work the same as in JSON dashboards.

```mermaid
flowchart LR
  config[".vscode/vsplotter.json<br/>__dashboards__"] --> tree["Plots tree · Dashboards + File Explorer"]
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
- Click a dashboard nested under a matching file in **File Explorer** (opens bound to that file only), or
- **VSPlotter: Open Dashboard** (`Ctrl+Alt+B` / `⌃⌥B`), or
- Plots view title-bar dashboard button, or
- Right-click a folder in the VS Code Explorer → **Open Dashboard** (scopes `match`/`glob`/`files` to that folder), or
- Right-click (or use the inline dashboard action on) a folder in the Plots **File Explorer** tree → **Open Dashboard** (same folder scope), or
- Right-click the `.html` template → **Open as Dashboard** (see below)

Single-file dashboards whose `files` / `match` / `glob` hit File Explorer paths appear under those files. Composite / `source` / `baseline` / extra-file HTML dashboards stay catalog-only unless `"fileExplorer": true`. Set `"fileExplorer": false` to keep a single-file dashboard catalog-only.

Use the toolbar **File** switcher in `per-file` mode, the stacked sections in `sections` mode, or `source`-bound widgets in `composite` mode. **Open in Grid** opens the full table; live refresh honors `vsplotter.liveRefresh.enabled` when source CSVs change.

Next: [Open as Dashboard / embedded manifests / templates / export](dashboard-configuration.md#opening-and-scaffolding) · [Cookbook Recipe A](dashboard-cookbook.md#recipe-a--per-file-html-run-report) for a fuller report.

---

## Tips & troubleshooting


| Symptom | Likely cause |
|---|---|
| Dashboard missing from tree | Invalid `__dashboards__` entry — check the Problems panel on `.vscode/vsplotter.json` for the reason |
| Missing under a file in File Explorer | No `files`/`match`/`glob` hit, path not in the explorer scan, `"fileExplorer": false`, or the dashboard is multi-file (composite / `source` / `baseline`) without `"fileExplorer": true` |
| Blank / “template not found” | `html` / `hook` path wrong relative to workspace root — check spelling and folders |
| Stats show `err: …` | Typo in column name inside `col('…')`, or bad expression syntax |
| Grid says “Showing first N of M rows” | `vsplotter.dashboard.maxTableRows` (100,000). That cap is **webview payload only**. After **Load full**, IDE stats/checks/events still run on the full file; oversized sources prompt Preview / Load full / Always / Cancel via `vsplotter.dashboard.maxFullEvalFileMb`. Silence or lock the dialog with `vsplotter.dashboard.oversizeOpen` (`prompt` / `last` / `preview` / `full`). Offline CLI HTML evals the truncated table |
| Plot looks thinned / missing a spike | `vsplotter.dashboard.maxPlotPoints` / `decimationMode`. Default `minmax` keeps extremes; `stride` can hide transients |
| Y ticks are `0` / identical decimals | Small floats used to hit uPlot’s 3-digit `Intl` formatter. Reload the dashboard — ticks now keep increment-aware precision (scientific below `1e-3`). Set `opts.axes[].precision` (1–12 sig figs) or `<vsp-plot precision="N">` to pin display digits. Do not put a `values` function in JSON `opts` (it cannot serialize); custom labels still win if you set `axes[].values` to a static array |
| “Workspace is untrusted” | Expressions/hooks are restricted until the workspace is trusted |
| Crossings at wrong X | Set dashboard `"x": "Time"` (or your time column), or plot/events `x` when it differs. In **composite**, set `source` on the widget so a shared column name is read from the intended file — detectors never borrow X from a sibling CSV. |
| Plot empty | HTML `y` must be comma-separated **exact** headers; JSON `y` must be a string array |
| Checks always FAIL | `expr`/`value` must be boolean — use `<=`, `===`, `&&`, not a bare number |
| Tokens left as `{{file.basename}}` | Only the listed keys are substituted; typos leave the placeholder |
| Hook `crossings` wrong arity | Prefer `api.exprEvents.crossings(y, level)` after `api.load`, or pass `(xSeries, ySeries, level)` to `api.events` |
| Want multi-file overlay / summary table | Prefer JSON `mode: "aggregate"`; HTML is strongest for per-file reports |
| Want every file’s full report on one pane | Prefer `mode: "sections"` (same widgets stacked per file) |
| Want one run split across CSVs (different columns) | Prefer `mode: "composite"` + widget/tag `source` — no join required |
| Want custom multi-file cards | Prefer a JS `hook` with a `for` loop over `files` |
| Edit layout missing | Dashboard has `html`, `hook`, or `include` — JSON widgets only. **Show Sample Dashboard** JSON without include (Signal Summary, Gate cards) can edit; Runs include packs cannot. |
| Save layout: not registered | Sample / unsaved canvas — use **Save as** (prompts for a workspace `__dashboards__` name; a name that already exists is rejected). Registered tree dashboards use **Save**. |
| Match will not save | The **Match** field is not a valid regular expression. The hint under the field shows the parser error. |
| Saved match did not change files | The dashboard has explicit `files` or a `glob` (those win), the pattern found no workspace files, or Match was cleared. The open file list stays as it was; a warning explains which case. |
| Save layout: file changed | `.vscode/vsplotter.json` changed since the panel opened. Reload the dashboard, then save again. |
| Export does nothing while Edit is on | Exit **Edit layout** first. Export stays available in view mode. |
| Width radios stop at 3 | Dashboard `columns` is 3 (e.g. Signal Summary). Chips are `1`…`columns` (max 4). |

**Escaping in HTML:** write `&amp;` for `&` in titles/text (`Temperature &amp; Pressure`). Inside attribute expressions, normal JS is fine (`&&`, `===`).

**Live refresh:** with `vsplotter.liveRefresh.enabled`, open dashboards reload when any source file changes (size-capped by `liveRefresh.maxFileSizeMb`).

**Security:** expressions and hooks run in the webview sandbox and are disabled in untrusted workspaces. There is no `fs` / `require` / `vscode` from templates or hooks — only the host loads CSV bytes (and template/hook source). CSP is declared on the dashboard page.

**Auto-plot vs dashboards:** pattern → plot/grid presets and `__overlays__` live in the same `.vscode/vsplotter.json` but are a separate feature from `__dashboards__`. Saving auto-plot config is array-oriented and not the primary way to manage dashboard maps.

---

## Related

- Documentation index: [`docs/README.md`](README.md)
- [CLI — offline dashboards & `--check`](cli.md) — `vsplotter dash` for HTML templates **and** JSON `__dashboards__` / named defs (declarative limits/timing)
- [Large files](large-files.md) — dashboard size-gate (`maxFullEvalFileMb` / `oversizeOpen`), table/plot caps, and lazy JSON dashboards (offset index, streamed checks, `dash-grids/` and `plot-series/` sidecars)
- [Usage — Dashboards](usage.md#dashboards) — overview and commands
- [Custom file formats](custom-formats.md) — Parquet / HDF5 / converters used by dashboard `parseFile` / `api.load`
- JSON schema: [`schemas/vsplotter.json`](../schemas/vsplotter.json) (`__dashboards__`, widgets, `__overlays__`)
- Bundled templates catalog: [`media/data/dashboards/templates/`](../media/data/dashboards/templates/) ([`index.json`](../media/data/dashboards/templates/index.json), [`README`](../media/data/dashboards/templates/README.md))
- Full HTML samples: [`report.html`](../media/data/dashboards/report.html), [`split-report.html`](../media/data/dashboards/split-report.html), [`feature-showcase.html`](../media/data/dashboards/templates/feature-showcase.html)
- Market peers sample data: [`media/data/finance/market/`](../media/data/finance/market/)
- Bundled JS hook: [`media/data/dashboards/summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js)
- Example config: [`media/data/dashboards/vsplotter.dashboards.example.json`](../media/data/dashboards/vsplotter.dashboards.example.json)
- Analysis library source: [`src/analysis.ts`](../src/analysis.ts)

Published URL (Marketplace / installed-extension README links here): [docs/html-dashboards.md](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/html-dashboards.md).

---

## Compatibility redirects

Older bookmarks to sections of this file now live in focused chapters:

| Former section | Now |
|---|---|
| Cookbook | [dashboard-cookbook.md](dashboard-cookbook.md) |
| Shared configuration / modes / samples | [dashboard-configuration.md](dashboard-configuration.md) |
| Open as Dashboard / manifests / templates / export / params / baseline | [dashboard-configuration.md](dashboard-configuration.md#opening-and-scaffolding) |
| HTML templates / tag reference / layout | [dashboard-html-templates.md](dashboard-html-templates.md) |
| JSON widgets | [dashboard-json-widgets.md](dashboard-json-widgets.md) |
| JS hooks | [dashboard-js-hooks.md](dashboard-js-hooks.md) |
| Expression language | [dashboard-expressions.md](dashboard-expressions.md) |
| Analysis API | [dashboard-analysis-api.md](dashboard-analysis-api.md) |

### Cookbook: produce these dashboards

Moved to [dashboard-cookbook.md](dashboard-cookbook.md).

### Shared configuration

Moved to [dashboard-configuration.md#shared-configuration](dashboard-configuration.md#shared-configuration).

### HTML templates

Moved to [dashboard-html-templates.md](dashboard-html-templates.md).

### JSON widgets

Moved to [dashboard-json-widgets.md](dashboard-json-widgets.md).

### JS hooks

Moved to [dashboard-js-hooks.md](dashboard-js-hooks.md).

### Expression language

Moved to [dashboard-expressions.md](dashboard-expressions.md).

