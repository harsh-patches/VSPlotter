# Dashboard configuration

Registration, file matching, modes, parameters, export, and samples for VSPlotter dashboards.

Hub: [Dashboards](html-dashboards.md) · Cookbook: [dashboard-cookbook.md](dashboard-cookbook.md)

## Opening and scaffolding

### Open Dashboard (data files)

Right-click a CSV / JSON / TSV (VS Code Explorer, editor title menu, or a Plots **File Explorer** file node) → **VSPlotter: Open Dashboard**. Folder right-click still scopes `match` / `glob` / `files` to that folder.

| Pick | Behavior |
|---|---|
| Matching `__dashboards__` entry | Opens that def bound to the clicked file |
| **Quick stats** | Ephemeral KPI band + grid (peak / min / mean of numeric columns) |
| **Numeric overview** | KPIs, `verdict`, plot of the first numeric Ys, grid |
| **Categories** | Shown when a string/enum-like column is present — transitions + optional plot/grid |

Starters are built from headers + a short type sniff. They stay **ephemeral** until **Save as** (prompts for a `__dashboards__` key). **Title** is kept when it differs from the dashboard name; otherwise the name you type becomes the title. **Match** is the inspector field when it is filled; a blank Match on a single-file starter becomes a basename-anchored pattern such as `(?:^|[\\/])run_001\\.csv$` (not an absolute `files` path). A name that already exists is rejected instead of silently renamed. Save as keeps `glob`, a multi-file `files` list, `baseline`, and `toc`. A non-`per-file` mode that already has a `match` keeps that pattern. Explicit `files` or `glob` still take precedence over `match`. Omitted `columns` is saved as 2. Generics do **not** nest under File Explorer files until saved. HTML / hook / `include` dashboards cannot use **Edit layout**.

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
| `fileExplorer` | When `false`, keep catalog-only in the Plots tree. When omitted, nest only if the dashboard is single-file. When `true`, nest even if the dashboard is multi-file |
| `toc` | When `false`, hide the sections table of contents (shown by default for multi-file `sections`) |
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
| **Run Report** | Bundled `runs/run_001.csv`, `run_002.csv`, `run_003/data.csv`, `run_004/data.csv` via `{{EXTENSION}}` (`Time`, `Temp`, `Pressure`, `State`) |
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
| **Interactive HTML** (default when estimated size is under ~8 MB) | Charts remount with uPlot (zoom/pan/legend); grids become lightweight sortable/filterable tables with `cellClassRules` colors; data is embedded from the rendered snapshot. Includes a **Print / Save as PDF** button. |
| **Static (print/PDF)** (default when interactive would be large) | Charts flattened to PNG images; AG Grid widgets replaced with static tables reflecting the **current filter/sort/column state**, including `cellClassRules` colors from `userOptions.styles`. Best for print fidelity and CI. |

If interactive would exceed the size threshold, Export defaults to static and shows the estimated size; choosing interactive then asks for confirmation.

CSS is inlined, and report metadata + pass/fail verdict appear in the header. For `per-file` / `both` dashboards with more than one matched file, a quick pick asks whether to export the **current file** or **all files** (one page-break section each; `both` mode also includes the aggregate block once). Live panels and exports include a **light print theme** (`media/dashboard-print.css`) so **Ctrl+P** / **Print → Save as PDF** stays legible even when the on-screen UI is dark: page chrome goes light, while uPlot tiles keep dark backgrounds so white canvas axis ticks/labels remain visible. CLI `vsplotter … --pdf --pdf-theme dark` instead applies `media/dashboard-print-dark.css` to keep dark chrome in the PDF.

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

Optional `report: { runId, subtitle, fields, logo }` appears in the live header and export.

```json
"report": {
  "subtitle": "Acceptance run",
  "fields": { "Operator": "QA", "Fixture": "A3" },
  "logo": ".vscode/branding/logo.png"
}
```

Optional `baseline` (basename or path fragment) designates a golden file among the matched set. Expressions then gain:

- `baseline` — handle with the same shape as `src()` (`baseline.col('Temp')`, …)
- `delta(a, b)` / `pct(a, b)` — scalar helpers

```html
<vsp-stat label="Δ peak vs baseline"
  expr="delta(max(col('Temp')), max(baseline.col('Temp')))" format="1"></vsp-stat>
<vsp-stat label="% peak vs baseline"
  expr="pct(max(col('Temp')), max(baseline.col('Temp')))" format="1"></vsp-stat>
```

In `aggregate`, the aggregate half of `both`, and once above the file sections in `sections`, JSON `type: "compare"` widgets build a per-file table of declared expressions. When a baseline is set, each cell shows value **and** delta text; optional `limits` color the **delta** (when present) or the raw value. There is no `<vsp-compare>` HTML tag — see [JSON widgets — compare](dashboard-json-widgets.md#compare--baseline-delta-table).

### Performance settings

- `vsplotter.dashboard.maxTableRows` (default 100000) — truncates dashboard **table/grid widget payloads** from the host. Grid RPCs send row objects only (no leftover full-file `cols`). It does **not** bound IDE host evaluation of stats, checks, events, or plot builds.
- `vsplotter.dashboard.maxFullEvalFileMb` (default 25, same as `largeFiles.lazyGridThresholdMb`) — when opening an IDE dashboard, if any matched source is at or above this size, prompt **Cancel** / **Preview first N rows** / **Load full file** (plus **Always preview** / **Always load full**) before parsing. Preview uses `largeFiles.clientSidePreviewRows` for parse, eval, plots, and events. Set to `0` to disable the gate (always load full, no prompt). A JSON dashboard of plots, grids, markdown, stats, checks, and event tables skips that prompt and reads the CSV through the offset index when every oversized source is also at or above `largeFiles.lazyGridThresholdMb` (`oversizeOpen: full` still forces a full parse). All streamable checks and stats on a file share one background pass. With `dashboard.maxTableRows: 0`, grids scroll every row from the index and tables use the full parse. Limits, equals / latest, monotonic, uniform step, crossing counts, and timing gates are exact on that index. A check that cannot stream (percentile, `when`, or any other expression) keeps the preview result, with a badge and **Evaluate on full file** in VS Code. A static `vsplotter dash` page bakes the streamed checks and tells you the rest are evaluated in VS Code. HTML and hook dashboards still use this prompt.
- `vsplotter.dashboard.oversizeOpen` (default `prompt`) — `prompt` asks every time; `last` reuses the last Preview / Load full click (no dialog); `preview` / `full` skip the dialog with that action. **Always preview** / **Always load full** write this setting. Set back to `prompt` to ask again (that also clears the remembered last choice). `maxFullEvalFileMb: 0` still disables the gate entirely.
- `vsplotter.dashboard.maxPlotPoints` (default 50000) — decimates dashboard plot series when longer (`vsplotter.decimationMode`, default minmax). Set `stride` to restore the old every-n'th sample.
- `vsplotter.plot.maxRenderPoints` (default 100000) — standalone chart point budget; the host re-decimates on zoom.
- `vsplotter.decimationMode` — `minmax` (default), `stride`, or `off`.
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
| `html` \| `widgets` \| `hook` \| `include` | **one of** | Authoring layer. Prefer a single layer per dashboard. `include` composes JSON widgets from other defs / fragment files (cannot combine with `html` / `hook`). |
| `include` | optional | Non-empty string array: `__dashboards__` map keys and/or JSON fragment paths. Expanded before local `widgets`. See [Includes](#includes). |
| `x` | recommended | Default X series for event detectors (`crossings`, `transitions`, …). Falls back to row index. |
| `match` | optional | Regex against workspace paths (`/` separators). Omit to defer to an HTML embedded manifest. |
| `glob` | optional | VS Code file-search glob (alternative to `match`). |
| `files` | optional | Explicit absolute paths (optional `{{EXTENSION}}` placeholder). When set, bypasses `match`/`glob`. |
| `fileExplorer` | optional | When `false`, do not nest under File Explorer. When omitted, nest under matching explorer files only if the dashboard is single-file (not `composite`, no widget/`when` `source`, no `baseline`, HTML without extra-file `source="` / `src(`). When `true`, force nesting even for multi-file dashboards. Opening a nested leaf binds to that one file; the **Dashboards** catalog entry still resolves the full file set. |
| `toc` | optional | When `true` (default for `sections` with more than one file), show a table of contents linking to each file section. Set `false` to hide it. |
| `mode` | optional | `per-file` (default), `aggregate`, `both`, `sections`, or `composite`. |
| `layout` | optional | `grid` (default), `rows`, or `columns` — mainly affects JSON widget layout. |
| `columns` | optional | Column count for `layout: "grid"` (JSON); integer ≥ 1. |
| `title` | optional | Display title; the map key is the dashboard name. |
| `params` | optional | Toolbar controls (`number` / `range` / `select` / `column`); see [Parameters](#parameters). |
| `report` | optional | Header/export metadata: `{ runId, subtitle, fields, logo }`. |
| `baseline` | optional | Basename or path fragment of a golden file; enables `baseline` / `delta` / `pct` and `compare` deltas. |

If neither `files` nor `match`/`glob` finds files, VSPlotter opens a multi-select QuickPick of workspace data files (same checkbox UI as plot/grid pickers). Empty workspaces (or **Browse folder…**) use a folder picker, then the same multi-select over files found under that folder. Right-clicking a folder in the VS Code Explorer — or a folder / workspace-folder node in the Plots **File Explorer** tree — restricts resolved `files` / `match` / `glob` to paths under that folder.

Matching dashboards also appear under **File Explorer** file nodes in the Plots tree (same `files` / `match` / `glob` rules, intersected with scanned explorer paths). Nesting is limited to **single-file** dashboards so a nested leaf can bind to the parent file. Composite dashboards, widgets (or `when`) with `source`, a `baseline`, and HTML that binds extra files (`source="` / `src(`) stay under **Dashboards** only unless you set `"fileExplorer": true`. Set `"fileExplorer": false` in JSON or the HTML embedded manifest to opt out. Unbound dashboards (no `files`/`match`/`glob`) stay under **Dashboards** only.

**Path tip:** put templates and hooks under `.vscode/dashboards/` and reference them as `.vscode/dashboards/report.html` so they travel with the project.

### Includes

Compose JSON widget lists without copy-pasting. Declare `include` on a dashboard (optionally with local `widgets`):

```json
{
  "__dashboards__": {
    "Runs (charts pack)": {
      "fileExplorer": false,
      "x": "Time",
      "widgets": [
        { "type": "plot", "span": 4, "x": "Time", "y": ["Temp", "Pressure"] }
      ]
    },
    "Runs (include pack)": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "both",
      "x": "Time",
      "include": [
        "fragments/runs-kpis.json",
        "Runs (charts pack)"
      ],
      "widgets": [
        { "type": "markdown", "span": 4, "text": "# Combined view" }
      ]
    }
  }
}
```

| Rule | Behavior |
|---|---|
| Resolution | Each entry is a `__dashboards__` **map key** first; otherwise a **JSON fragment path** via the usual asset roots (workspace, `.vscode/dashboards/`, bundled `media/data/dashboards/`). |
| Order | Depth-first: included widgets (already expanded) in `include` order, then the parent's own `widgets`. |
| Parent owns | `match` / `glob` / `files` / `mode` / `layout` / `columns` / `x` / `params` / `baseline` / `report` / `title`. Included defs contribute **widgets only**. |
| Fragments | Plain JSON `{ "widgets"?: [...], "include"?: [...] }` — not registered under `__dashboards__`, so they stay out of the Plots tree. Bundled examples: [`media/data/dashboards/fragments/`](../media/data/dashboards/fragments/). |
| Limits | Cannot combine `include` with `html` or `hook`. Cycles and missing refs are reported as `__dashboards__` parse errors. |
| Section rollup | A bare `{ "type": "rollup" }` inside an included pack counts that pack's checks (nested includes included). On an HTML shell, `rollup="Title"` on [`<vsp-include>`](dashboard-html-templates.md#vsp-include--mount-json-widget-packs) does the same without editing the fragment. |

See **Show Sample Dashboard → Runs (include pack)** and [Cookbook Recipe J](dashboard-cookbook.md#recipe-j--include-composition).

For an **HTML shell** that mounts those same JSON packs with pretty section chrome, use [`<vsp-include>`](dashboard-html-templates.md#vsp-include--mount-json-widget-packs) (not top-level `"html"` + `"include"`).

### Folder modes (`mode`)

In **Edit layout**, the inspector’s **Dashboard** section sets `title`, `match`, and `mode`. Mode re-renders the open panel. Match is saved with the layout and, when it is the file selector, reloads workspace files. Explicit `files` or `glob` still win over `match`.

| Mode | Behavior |
|---|---|
| **`per-file`** (default) | One section at a time with a **File** switcher in the toolbar. Switcher labels use the shortest unique path suffix; hover the select for the full path. HTML templates shine here. |
| **`aggregate`** | `plot` widgets overlay all files; `stat` / `events` / `check` collapse into a one-row-per-file **summary table**. File labels use the shortest unique path suffix (full path in the tooltip) so peer runs like `run1/data.csv` and `run2/data.csv` stay distinguishable. Strongest with JSON widgets. Peer runs with a **shared schema**. |
| **`both`** | Aggregate section on top, plus the per-file switcher below. **`grid` widgets appear only in the per-file half** (selected file); the aggregate half shows plots / compare / summary only. Pure `aggregate` mode still previews grids against the first matched file. |
| **`sections`** | Every matched file renders as its own stacked section (same widgets/HTML) on a **single pane** — no switcher. Each section heading shows the full file path. With more than one file, a **Contents** table of contents is shown by default (`toc: false` to hide). A `compare` widget renders once above those sections. Peer runs you want to scan together. |
| **`composite`** | One pane; each widget/tag binds to a CSV via optional **`source`**. A **single logical run** split across files with different columns — **no join required**. |

Joining / merging rows across CSVs is **not required** and is not provided by these modes. Summarize each file with its own widgets (or stack sections); optionally bind widgets to different files with `source`.

### Toolbar & live refresh

- A **`File:` / `Files:`** bar shows the current source file (follows the switcher) or, in `aggregate` / `sections` / `composite`, lists all source basenames (full paths in the tooltip).
- **Open in Grid** opens that file in a full AG Grid table; for multi-file modes it opens a multi-select quick pick.
- **Export** saves interactive or static self-contained HTML (see [Export / print to PDF](#export--print-to-pdf)); also available as **VSPlotter: Export Dashboard** / **`vsplotter.exportDashboardTo`**.
- **Refresh** reloads data from disk and re-reads the dashboard definition (widgets in `.vscode/vsplotter.json`, or the HTML/hook template). An unsaved **Edit layout** draft is left as-is. **Live** toggles per-panel auto-reload (overrides `vsplotter.liveRefresh.enabled`).
- While a dashboard loads, the toolbar and a thin status banner show progress (file `N/M`, chart/grid placeholders). VS Code’s status bar reports host parse progress for files **≥ 5 MB** (`Dashboard: parsing …`); smaller files use a brief `Dashboard: loading …` message. **Refresh** / live reload invalidate the host parse cache so edits are not served from stale tables.
- With `vsplotter.liveRefresh.enabled`, open dashboards reload when any source file changes (honors `maxFileSizeMb`).
- To test the complete watcher path, run **VSPlotter: Show Sample Dashboard → Live Refresh Dashboard**. The command copies `vsplotter-live-refresh-demo.csv` into the selected workspace and opens the CSV plus dashboard. Change or append a row and save; the stats, plots, and grid should update within `liveRefresh.throttleMs` (100 ms by default). Turn **Live: Off** and repeat to verify the panel override, then use **Refresh** to load the pending edit. The CSV uses the same schema as `scripts/live-refresh-demo.py` (development checkout), so `python3 scripts/live-refresh-demo.py stream --smooth --output vsplotter-live-refresh-demo.csv` streams rows into the open dashboard continuously.

### Sample dashboards

**VSPlotter: Show Sample Dashboard** loads bundled defs from [`media/data/dashboards/vsplotter.dashboards.example.json`](../media/data/dashboards/vsplotter.dashboards.example.json) (no workspace config required):

| Sample | Layer |
|---|---|
| Signal Summary | JSON (single file; includes Sin+Cos\|EnumTest grid) |
| Runs (per file / aggregate / both / sections) | JSON (shared KPI fragments via `include`) |
| Runs (include pack) | JSON composed from fragments + named **Runs (charts pack)** |
| Runs (HTML report) | HTML → [`report.html`](../media/data/dashboards/report.html) |
| Runs (HTML include shell) | HTML → [`runs-include-shell.html`](../media/data/dashboards/runs-include-shell.html) (`<vsp-include>` → JSON packs) |
| Runs (JS hook) | JS → [`summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js) |
| Split run (composite) | JSON with per-widget `source` over `split/*.csv` |
| Split run (HTML) | HTML → [`split-report.html`](../media/data/dashboards/split-report.html) |
| Market Comparison (aggregate) | JSON over fictional [`finance/market/*.csv`](../media/data/finance/market/) (normalized price + daily-return overlays, risk gates, `baseline` / `compare`) |
| Live Refresh Dashboard | HTML + writable workspace CSV |
| Feature Showcase | HTML → [`templates/feature-showcase.html`](../media/data/dashboards/templates/feature-showcase.html) (embedded `{{EXTENSION}}` `files`) |

The picker groups by authoring layer — **JSON samples**, **JS hooks**, then **HTML samples** (example-json HTML first, then remaining bundled templates from [`templates/index.json`](../media/data/dashboards/templates/index.json) except Blank). **Live Refresh Dashboard** and **Feature Showcase** stay last under HTML. Catalog entries already referenced by `html` path or shadowed by name (e.g. Feature Showcase, Split Run) are not duplicated.

Opening a sample does **not** write the extension catalog or your workspace file. JSON samples without `include` can **Edit layout**; persist with **Save as** (new `__dashboards__` entry). **Save** only updates a name that already exists in workspace `.vscode/vsplotter.json`. HTML / hook / include samples stay view-only — scaffold a workspace copy with **New Dashboard from Template** or copy the JSON into `__dashboards__`.

---

### Data sources and custom formats

Dashboard loading uses the same host `parseFile` path as charts and grids. Registered converters under [`__formats__`](custom-formats.md) (Parquet, HDF5, …) work for HTML/JSON widgets and JS-hook `api.load` with **no dashboard API changes**.

Interactive format parameters (e.g. HDF5 `--dataset`) are **not** prompted from a dashboard — open the file once interactively to pin a choice, then reopen the dashboard. Details: [Custom file formats — Interactive parameters](custom-formats.md#interactive-parameters) and [Trust and consent](custom-formats.md#trust-and-consent).


