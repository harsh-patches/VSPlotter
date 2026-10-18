# Dashboards

**VSPlotter dashboards** summarize one or many CSV files into a single panel — stats, pass/warn/fail checks, annotated plots, event tables, and grids. Author them three ways: **HTML templates**, **JSON widgets**, or **JS hooks**.

![A passing run report: PASS verdict, KPI cards, all-green acceptance checks, and the trace](images/readme/dashboard-report.png)

> **See one in 10 seconds:** run **VSPlotter: Show Sample Dashboard**. The bundled **Run Report** (above) turns a CSV into a verdict, KPI cards, and acceptance checks; **Feature Showcase** is a full `<vsp-*>` gallery; **Market Comparison** is an aggregate with risk gates; **Live Refresh Dashboard** updates as you edit a CSV. Samples live in [`media/data/dashboards/`](../media/data/dashboards/).

This page is the orientation hub. Detailed chapters:

| Chapter | Contents |
|---|---|
| [Cookbook](dashboard-cookbook.md) | Decision tree + ready-to-copy recipes (A–K) |
| [Configuration](dashboard-configuration.md) | `__dashboards__`, modes, includes, params, baseline, export |
| [HTML templates](dashboard-html-templates.md) | `<vsp-*>` tags and CSS layout |
| [JSON widgets](dashboard-json-widgets.md) | Widget reference, `gate` / `verdict` / `rollup` / `kpis`, **Edit layout** |
| [JS hooks](dashboard-js-hooks.md) | Hook contract, curated stdlib, `api` / `ui` |
| [Expression language](dashboard-expressions.md) | Scalars, detectors, `src()`, baseline helpers |
| [Analysis API](dashboard-analysis-api.md) | Per-function signatures |

---

## Choosing an authoring layer

| Layer | Config field | Best for |
|---|---|---|
| **HTML template** | `html: "…"` | Document-style reports with custom layout/branding; multi-CSV via `source` on tags |
| **JSON widgets** | `widgets: […]` / `include: […]` | Quick grid layouts without CSS; strongest **aggregate** / **sections** / **composite** modes |
| **JS hook** | `hook: "…"` | Programmatic multi-file loops and custom logic |

When more than one is set, precedence is **`hook` > `html` > `widgets`**. Use **HTML** when the dashboard should read like a deliverable (numbered sections, lead paragraphs, CSS cards); expressions, analysis helpers, and live refresh work the same across all three.

The in-panel **Edit layout** editor is JSON-only (widgets, no `html` / `hook` / `include`) — see [JSON widgets → Edit layout](dashboard-json-widgets.md#edit-layout-json).

```mermaid
flowchart LR
  config[".vscode/vsplotter.json<br/>__dashboards__"] --> open["Open Dashboard"]
  open --> host["Host loads CSVs + template/hook"]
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

Save a fragment near your workspace (relative paths resolve from the **workspace root**). No `<html>` / `<body>` wrapper — it's injected into the dashboard webview.

```html
<!-- .vscode/dashboards/hello.html -->
<style>
  .hello-header { border-bottom: 2px solid #4FC1FF; padding-bottom: 8px; margin-bottom: 16px; }
  .hello-header h1 { margin: 0; font-size: 20px; }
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

- Click it under **Dashboards** in the VSPlotter Plots tree (or nested under a matching file in **File Explorer**), or
- **VSPlotter: Open Dashboard** (`Ctrl+Alt+B` / `⌃⌥B`), or
- Right-click a folder or `.html` file → **Open Dashboard** / **Open as Dashboard**.

Use the toolbar **File** switcher (`per-file`), stacked sections (`sections`), or `source`-bound widgets (`composite`). **Open in Grid** shows the full table; live refresh honors `vsplotter.liveRefresh.enabled`.

> Next: [a fuller per-file report](dashboard-cookbook.md#recipe-a--per-file-html-run-report) · [opening, manifests, templates & export](dashboard-configuration.md#opening-and-scaffolding).

---

## Good to know

- **Escaping:** write `&amp;` for `&` in titles/text. Inside attribute expressions, normal JS is fine (`&&`, `===`).
- **Security:** expressions and hooks run in the webview sandbox and are **disabled in untrusted workspaces** — there is no `fs` / `require` / `vscode` from templates or hooks (only the host reads CSV bytes). A CSP is set on the dashboard page.
- **Live refresh:** with `vsplotter.liveRefresh.enabled`, open dashboards reload when a source file changes (capped by `liveRefresh.maxFileSizeMb`).
- **Large files:** dashboards cap widget payloads at `vsplotter.dashboard.maxTableRows` / `maxPlotPoints`; oversized sources prompt via `maxFullEvalFileMb`. See [Large files](large-files.md).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Dashboard missing from the tree | Invalid `__dashboards__` entry — check the Problems panel on `.vscode/vsplotter.json` |
| Not nested under a file | No `files`/`match`/`glob` hit, path outside the explorer scan, `"fileExplorer": false`, or a multi-file dashboard without `"fileExplorer": true` |
| Blank / "template not found" | `html` / `hook` path wrong relative to the workspace root |
| Stat shows `err: …` | Typo in a `col('…')` name, or bad expression syntax |
| Check always FAILs | `expr` / `value` must be boolean — use `<=`, `===`, `&&`, not a bare number |
| Plot empty | HTML `y` must be comma-separated **exact** headers; JSON `y` must be a string array |
| Grid says "Showing first N of M rows" | `maxTableRows` caps the **webview payload**; IDE stats/checks still run on the full file after **Load full** (`maxFullEvalFileMb` / `oversizeOpen` control the prompt) |
| Plot looks thinned / missing a spike | `maxPlotPoints` / `decimationMode` — `minmax` keeps extremes, `stride` can hide transients |
| Crossings at the wrong X | Set the dashboard `"x"` (or widget `x`); in **composite**, set `source` so the right file is read |
| Tokens left as `{{file.basename}}` | Only the documented keys are substituted; typos stay literal |
| "Workspace is untrusted" | Expressions/hooks are restricted until you trust the workspace |
| **Edit layout** missing | The dashboard uses `html`, `hook`, or `include` — it's JSON-widgets only |

Full troubleshooting (export, params, Edit-layout save states) lives in the [configuration](dashboard-configuration.md) and [JSON widgets](dashboard-json-widgets.md) chapters.

---

## Related

- [CLI — offline dashboards & `--check`](cli.md) — `vsplotter dash` for HTML templates and JSON `__dashboards__`
- [Large files](large-files.md) — size-gates, table/plot caps, lazy JSON dashboards
- [User guide — Dashboards](usage.md#dashboards) — overview and commands
- JSON schema: [`schemas/vsplotter.json`](../schemas/vsplotter.json)
- Bundled samples: [`media/data/dashboards/`](../media/data/dashboards/) · hook: [`summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js) · example config: [`vsplotter.dashboards.example.json`](../media/data/dashboards/vsplotter.dashboards.example.json)

<sub>Marketplace / installed-extension READMEs link here: [docs/html-dashboards.md](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/html-dashboards.md)</sub>
