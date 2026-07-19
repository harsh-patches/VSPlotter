# Dashboards

A complete guide to authoring **VSPlotter dashboards** — customizable panels that summarize one or many CSV files with stats, pass/fail checks, annotated plots, event tables, and grids.

This hub covers orientation and a minimal first dashboard. Detailed chapters:

| Chapter | Contents |
|---|---|
| [Cookbook](dashboard-cookbook.md) | Decision tree, sample schemas, Recipes A–I (including Market Comparison) |
| [Configuration](dashboard-configuration.md) | `__dashboards__`, modes, manifests, params, baseline, export, samples |
| [HTML templates](dashboard-html-templates.md) | `<vsp-*>` tags, CSS layout patterns |
| [JSON widgets](dashboard-json-widgets.md) | Widget reference, aggregate/composite, `compare` |
| [JS hooks](dashboard-js-hooks.md) | Hook contract, `api` / `ui` |
| [Expression language](dashboard-expressions.md) | Scalars, detectors, `src()`, baseline / `delta` / `pct` |

> **Try it first:** run **VSPlotter: Show Sample Dashboard** and pick **Feature Showcase** (full `<vsp-*>` gallery), **Runs (HTML report)** (per-file report), **Split run (HTML)** (one pane from `telemetry.csv` + `process.csv` via `source`), **Market Comparison (aggregate)** (fictional tickers with risk gates), or **Live Refresh Dashboard** (a writable workspace CSV you can edit while the panel is open). Bundled files live under [`media/data/dashboards/`](../media/data/dashboards/). The same picker also has JSON, sections, and JS hook examples, plus every bundled HTML template (Gate Card, Parameterized Rolling Checks, Run Report, Split Run, Finance Dashboard) except the Blank starter.

### Contents

1. [Cookbook (produce these dashboards)](dashboard-cookbook.md) — start here if you are generating dashboards
2. [Choosing an authoring layer](#choosing-an-authoring-layer)
3. [Quick start (HTML)](#quick-start-html)
4. [Shared configuration](dashboard-configuration.md#shared-configuration) — `__dashboards__`, modes, file matching
5. [HTML templates](dashboard-html-templates.md) — tags, CSS patterns
6. [JSON widgets](dashboard-json-widgets.md)
7. [JS hooks](dashboard-js-hooks.md)
8. [Expression language](dashboard-expressions.md)
9. [Standalone (no VS Code)](#standalone-no-vs-code) — browser FileReader + `pack-dashboard`
10. [Tips & troubleshooting](#tips--troubleshooting)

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

Next: [Open as Dashboard / embedded manifests / templates / export](dashboard-configuration.md#opening-and-scaffolding) · [Cookbook Recipe A](dashboard-cookbook.md#recipe-a--per-file-html-run-report) for a fuller report.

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

---

## Standalone (no VS Code)

HTML-template dashboards can run **outside the IDE**, analogous to opening plots via `plot-standalone`:

1. **Interactive local** — open [`media/dashboard-standalone.html`](../media/dashboard-standalone.html) in a browser, pick (or drop) an HTML template fragment and one or more CSVs. The page uses `FileReader` and the same `<vsp-*>` hydrate path as the IDE webview.
2. **Packed deploy** — pass any template id or `.html` path; the packer resolves CSVs from the manifest `files[]` and `source="…"` attributes on disk (`{{EXTENSION}}` → repo root), embeds them, and writes a folder you can publish:

```bash
./scripts/pack-dashboard.sh gate-card
./scripts/pack-dashboard.sh media/data/dashboards/templates/split-run.html --out public/split
./scripts/pack-dashboard.sh path/to/my-dashboard.html \
  --report-run-id "$CI_COMMIT_SHORT_SHA" \
  --out public/report \
  --check --allow-warn
```

`pack-dashboard.sh` is pure Bash (Linux / Git Bash; ships in the VSIX). Open `<out>/index.html` (embedded data works with `file://`). Default output is `out/<template-stem>/`. Use `--files` to add/override CSVs; `--no-embed-data` ships shell + template only so consumers pick CSVs in the browser.

**Headless CI gate:** `--check` evaluates declarative `<vsp-check limits-*>` gates against the embedded CSVs (same min/max/warn semantics as the IDE) and exits **1** if the rolled-up verdict is not PASS. Pass `--allow-warn` so WARN is accepted (only FAIL fails the job). Checks that use only `expr` / `timing` / `when` are reported as SKIP and do not affect the exit code.

| | IDE dashboard | Standalone |
|---|---|---|
| Author / edit templates | VS Code | Same HTML fragments |
| Load CSV | Workspace / RPC | Browser `FileReader` or packer embed |
| Hooks / Live / Open in Grid / IDE Export | yes | no |
| Custom format converters | host | supply CSV (preconvert in CI) |

IDE snapshot export (`exportDashboardTo`) remains a separate path — see [configuration → Export](dashboard-configuration.md#export--print-to-pdf).

---

## Related

- Documentation index: [`docs/README.md`](README.md)
- [README — Dashboards](../README.md#dashboards) — overview and commands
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

