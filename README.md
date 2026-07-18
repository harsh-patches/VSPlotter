# VSPlotter

VSPlotter is a lightweight, high-performance plotting extension for Visual Studio Code. It lets you create plots, grids, and dashboards from CSV/TSV/JSON — and from other formats (Parquet, HDF5, …) via workspace converters — directly in the editor.

## Features

- ✅ **VSPlotter sidebar**: Dedicated **VSPlotter** activity-bar container for the Plots tree (File Explorer, Saved Plots, Settings, Dashboards) — no longer nested under Explorer
- ✅ **Live plot refresh**: Chart/grid toolbar **Refresh** / **Live**; **`vsplotter.liveRefresh.enabled`** for automatic updates when data files change on disk
- ✅ **Datetime X columns**: ISO dates (`2004-09-01`) and timestamps plot on real time axes (uPlot `time` scale); **`vsplotter.datetimeColumns.enabled`** toggles auto-detection; per-plot **`xColumnType`** / **`datetimeTimezone`** in chart Settings and JSON
- ✅ **File types**: CSV, TSV, JSON out of the box (custom delimiters); Parquet, HDF5, and other formats via **Custom file formats** (`__formats__` / `vsplotter.formatHandlers`)
- ✅ Create plots and AG Grid tables from supported files within VS Code
- ✅ Lightweight and high-performance plotting using [uPlot](https://github.com/leeoniya/uPlot)
- ✅ Interactive selection of x-axis and y-axis columns (including multiple Y columns)
- ✅ Automatic row numbering for default x-axis
- ✅ Automatic handling of non-numeric data with enum labels; optional **`vsplotter.enumLegendShowIndex`** for `LABEL (index)` in the live legend
- ✅ Saved plot settings to easily recreate plots for multiple files
- ✅ Auto-plot configuration with JSON import/export; **Save grid view to auto-plot config** from an open grid
- ✅ File Explorer integration with automatic file discovery
- ✅ **Chart Export**: Copy charts to clipboard or save as PNG
- ✅ **Plot settings dialog**: Edit X/Y columns (including **Select all** / **Unselect all** for Y and per subplot group), layout, uPlot series/axes/scales, legend/cursor, and raw `opts` JSON from the chart toolbar (**Settings**, gear icon); **Save** updates the plot tree like **Edit Plot Settings** and refreshes the open chart. Charts created with **Plot** from a **grid** stay linked to that grid: the Data tab uses displayed grid columns (not CSV-only names), chart-side **Computed columns** are hidden (use grid columns instead), and **Save** replots from the live grid so row filters and `valueGetter` columns stay in sync.
- ✅ **Plot computed columns** (synthetic ids): Default prefix is `__vp:` (VS Code setting **`vsplotter.plotComputedColumnPrefix`**, non-empty; per-plot JSON may set **`plotComputedColumnPrefix`**). The chart legend, default axis labels, auto title, and tab title show the id **without** that prefix (full ids stay in JSON, settings UI, and quick picks). In the chart **Settings** dialog, **Add** / **Edit** opens a dedicated modal (shared with the grid’s **Insert Custom Column…** flow) for expression vs source, optional **dependsOn**, and post-transform presets. Expressions are compile-checked (extension host); **`dependsOn`** is filled from detected references in **`params.data["col"]`**, **`getValue("…")`**, and **`params.getValue("…")`** (bracket form — dot access like **`params.data.A`** is not auto-detected). The modal offers **Ctrl+Space** (Windows/Linux), **Cmd+Space** (macOS), and **`@`** filtering for column/snippet insertions. **Edit Plot Settings → Computed columns & transforms** uses the same Expression vs Source split with validation and an editable comma-separated **dependsOn** step prefilled from those references. Each entry is either a row **`expr`** (same idea as grid formulas: `params.data`, `params.getValue`, `params.prev` = previous **file** row raw fields) or a **`source`** column/id copy, plus optional built-in **`transform`**: `delta` / alias **`diff`** (same behavior), unary **`log`**, **`log10`**, **`log1p`**, **`sqrt`**, **`abs`**, **`exp`**, **`sin`**, **`cos`**, **`tan`** (radians), **`min`** / **`max`** / **`mean`** (average) / **`std`** (population standard deviation over finite values, same as NumPy `std` default) — each fills every row with that scalar (all `null` if no finite values). Use **`dependsOn`** for raw headers and other synthetic ids so evaluation order is defined; cycles are rejected. Later columns see **post-transform** values when using **`params.getValue`** on earlier synthetics (e.g. **`mean`** / **`std`** then an **`expr`** for μ±kσ bands). **Delta/diff** on Y: first point is `0` (synthetic anchor for stable uPlot Y scaling), then differences. **X** **delta/diff** drops the first chart row so the first plotted X is the first real step and stays numeric for uPlot. Plot transforms use **file row order**; the grid’s **Formula preset** (column editor) and context-menu transform actions use the same ids, with delta/diff on **AG Grid display order** (sort/filter) and min/max/mean/std as constants over **filtered** visible rows.
- ✅ **Overlay Plots**: Compare data from multiple files on one chart
- ✅ **Dashboards**: Summarize one or many files in a customizable panel (`per-file` / `aggregate` / `both` / `sections` / `composite`); JSON widgets, HTML `<vsp-*>` templates, or JS hooks; PASS/WARN/FAIL checks; **Export** to print-ready HTML — see the [Dashboards authoring guide](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/html-dashboards.md)
- ✅ **Custom file formats**: Workspace converters under `__formats__` (or `vsplotter.formatHandlers`) turn Parquet, HDF5, and other formats into CSV/JSON for the same plot/grid/dashboard pipeline — see [Custom file formats](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/custom-formats.md)
- ✅ **Summary Statistics**: View min/max/mean/median/std dev per column in grids
- ✅ **Custom Delimiters**: Auto-detect or manually select CSV delimiters (comma, tab, semicolon, pipe)
- ✅ Seamless integration with VS Code's interface

## Quick Start

1. Open the **VSPlotter** icon in the activity bar (Plots tree), or open a `.csv` file in the editor
2. Run `VSPlotter: Create Plot from file` (or `Ctrl+Alt+P`)
3. Select your x-axis and y-axis column(s)
4. View your plot in a new VS Code tab

Try **VSPlotter: Show Sample Dashboard** or **VSPlotter: Show Sample Plot** for bundled demos. For Parquet/HDF5, see [Custom file formats](#custom-file-formats) below.

## Commands

- `VSPlotter: Show Sample Grid Table`: Displays a sample grid to show the extension's capabilities
- `VSPlotter: Show Sample Plot`: Opens `media/data/sampledata.csv` with **Sin(x)** + **Cos(x)** in one subplot group, **EnumTest** (enumerated strings) in another, **vertical** layout, and saved **opts** so the plot-settings dialog demonstrates subgroups, enums, and the Series / Legend / Cursor tabs
- `VSPlotter: Create Plot from file`: Creates a plot from the selected data file
- `VSPlotter: Create Grid Table from file`: Creates a grid table from the selected data file
- `VSPlotter: Overlay Plot from Multiple Files`: Select multiple files and overlay their data on a single chart for comparison
- `VSPlotter: Open Dashboard`: Open a dashboard defined under `__dashboards__` in `.vscode/vsplotter.json` (also listed under **Dashboards** in the Plots tree, on the Plots view title bar, and a folder's right-click menu)
- `VSPlotter: Open as Dashboard`: Open an HTML dashboard template from the Explorer or editor (right-click a `.html` file). Uses registered `__dashboards__` config when the path matches, otherwise an embedded manifest or CSV picker
- `VSPlotter: New Dashboard from Template`: Scaffold a new HTML dashboard from bundled starters (Blank, Gate Card, Parameterized Rolling Checks, Run Report, Split Run, Finance, Feature Showcase) or workspace `__templates__` entries; registers it under `__dashboards__` (also available as **+** on the Dashboards tree section)
- `VSPlotter: Clean Converted Outputs`: Delete CSV/JSON files produced by custom format converters (paths recorded from `__formats__` / `formatHandlers`)
- `VSPlotter: Delete Dashboard`: Remove a dashboard from the Plots tree (optionally delete its HTML file) via the trash icon on a dashboard leaf
- `VSPlotter: Duplicate Dashboard`: Clone a `__dashboards__` entry under a new name (same `html` / `hook` paths) via the copy icon on a dashboard leaf
- `VSPlotter: Copy JSON Settings to Clipboard`: On JSON/hook dashboard leaves (no `html`), copy a paste-ready `__dashboards__` snippet (same command as for plots/grids)
- `VSPlotter: Show Sample Dashboard`: Open a bundled example dashboard (JSON, HTML, JS hook, sections, split-run composite) or any bundled HTML template (Gate Card, Parameterized Rolling Checks, Run Report, Split Run, Finance Dashboard, **Feature Showcase**) against sample data
- `VSPlotter: Export Dashboard`: Export the active (open) dashboard as self-contained HTML — **interactive** by default when size is reasonable (zoomable charts, filterable tables, Print button), or **static** (PNG charts) for large exports / print fidelity; also `vsplotter.exportDashboardTo` for tasks/CI
- `VSPlotter: Save Auto-Plot Configuration` - Export current configurations to a JSON file
- `VSPlotter: Load Auto-Plot Configuration` - Import configurations from a JSON file
- `VSPlotter: Open Settings` - Quick access to VSPlotter configuration

## Keyboard Shortcuts

All shortcuts use `Ctrl+Alt` (`⌃⌥` on Mac) to avoid conflicts with VS Code defaults.

| Shortcut | Command | Context |
|---|---|---|
| `Ctrl+Alt+P` | Create Plot from file | Active supported data file |
| `Ctrl+Alt+P` | Plot Selected Grid Columns | Active Grid Table panel |
| `Ctrl+Alt+G` | Create Grid Table from file | Active supported data file |
| `Ctrl+Alt+O` | Overlay Plot from Multiple Files | Any |
| `Ctrl+Alt+D` | Show Sample Chart | Any |
| `Ctrl+Alt+T` | Show Sample Grid Table | Any |
| `Ctrl+Alt+B` | Open Dashboard | Any |
| `Ctrl+Alt+R` | Refresh File Explorer | Any |

## Performance

VSPlotter is built on top of the [uPlot](https://github.com/leeoniya/uPlot) charting library, known for its exceptional performance and small footprint. This ensures that VSPlotter can handle large datasets with ease, providing a smooth and responsive plotting experience even for complex visualizations.

For data grid visualizations, [AG Grid](https://www.ag-grid.com/) is used for a full-featured, high-performance spreadsheet-like viewer for CSV files.

### Large File Optimizations

- **Progressive loading**: Datasets above 50K rows load in chunks in the webview; **pagination** and **page size** always follow your VS Code settings (`vsplotter.gridOptions.*`) and optional grid JSON — they are not forced by row count.
- **Streaming parser**: CSV files larger than 5MB use an incremental streaming parser to reduce peak memory usage.
- **Debounced filters**: Row and column filter inputs are debounced (200ms) to avoid excessive re-rendering while typing.
- **Cached cell rules**: Cell class rule functions are pre-compiled once rather than re-created on every cell render.
- **Row buffer**: 20 rows are pre-rendered above/below the viewport for smoother scrolling.

## Requirements

- Visual Studio Code v1.60.0 or higher

## Usage Examples

> Create a plot from a file

1. Open a `.csv` file or left-click the file from the Explorer window.
2. Select the `VSPlotter: Create Plot from file` from the command palette.
3. Select your desired X-Axis (default is the row number).
4. Select 1 or more columns for the Y-Axis.
5. Click `OK` to create the plot.
 - Hover over the graph to see point values.
 - Click, hold, and drag to zoom.
 - Double click to reset zoom.

![Create Plot from file](media/gifs/create-plot.gif)

---

> Create a plot from a grid table

1. Open a `.csv` file or left-click the file from the Explorer window.
2. Select the `VSPlotter: Create Grid Table from file` from the command palette.
3. Select your desired X-Axis in the dropdown menu (default is the row number).
4. Select one or more Y-axis columns by clicking column headers or the **name labels** next to the sidebar visibility checkboxes (click again to deselect). **Shift+click** a second header or label to add every **visible** column between that column and the previous non-Shift click to the selection (order follows the grid’s displayed columns).
5. Optional: right-click the grid and use the context menu — **Hide Selected Columns** hides the current selection; **Hide Other Columns** hides everything that is *not* selected so only those columns remain visible (restore columns with the sidebar checkboxes or **Show / Hide All**).
6. Optional: click **Save grid view to auto-plot config** in the sidebar to persist the current column visibility, filters, and column customizations into `.vscode/vsplotter.json` so the view auto-applies the next time you open matching files.
7. Click the `Plot Selected` button to generate the plot.

![Create Plot from grid table](media/gifs/create-grid.gif)

---

> Plot enumerated (string) data

String data is automatically detected and enumerated for plotting. Axis ticks show the string labels; the live legend hover preview shows `LABEL (index)` (e.g. `PASS (2)`) by default. Set `vsplotter.enumLegendShowIndex` to `false` to show the label only (e.g. `PASS`).

![Plot enumerated data](media/gifs/create-plot-enum.gif)

---

> Reusing Saved Plot Settings

Each unique X and Y-Axis combination is saved under the `Saved Plot Settings` section of the `VSPlotter Plots` Tree View in the **VSPlotter** activity-bar sidebar. These settings can be re-used for separate files with similar column data (e.g. stock data, time series data, etc.).

1. Click on the desired settings under `Saved Plot Settings`
2. Select a file with the same column data used in the saved settings.

![Reusing Saved Plot Settings](media/gifs/saved-plot-settings.gif)

---

> Selecting Saved Plots

Each time a plot is created, it is saved under both `File Explorer` and `Saved Plots` section of the `VSPlotter Plots` Tree View in the **VSPlotter** activity-bar sidebar.  

  - Click on the ✚ symbol to create a new plot from the same file
  - Click on the 🗂️ symbol to open the file in a Grid Table.
  - Click on the 📈 symbol to restore a previously created plot.
  - Click on the 🗑️ symbol to delete a saved plot.

![Select Saved Plot](media/gifs/saved-plots.gif)

---

> Auto-Plot Configuration

VSPlotter now supports auto-plot configurations that can be saved and loaded from JSON files. This allows you to:

1. Create plot configurations once and reuse them across multiple files
2. Save configurations to `.vscode/vsplotter.json` for workspace-specific settings
3. Export configurations to share with team members
4. Import configurations from other projects
5. **Multi-file overlays**: use the reserved top-level key `"__overlays__"` with an array of plot objects that include `"overlayFiles"` (two or more absolute paths), plus `"x"`, `"y"`, and optional `"opts"`. On load, entries appear under **Saved Plots → Overlays** and **Saved Plot Settings → Overlays** (templates without concrete paths).
6. **Grid presets**: grid entries in the same JSON file can set `userOptions` (filters, visible columns, **`columnTypes`**, etc.). Use `""` for **Saved Grid Settings** tree presets (click to apply — same as Saved Plot Settings; they are **not** auto-merged into every open). Use a regex file path for per-pattern defaults that auto-apply when you open a matching file (workspace `vsplotter.gridUserOptions` → file pattern → explicit saved grid entry). From an open grid, customize columns/filters in the UI and click the sidebar **Save grid view to auto-plot config** icon (`codicon-save-all`); you’ll be prompted for a name, then the view is written into `.vscode/vsplotter.json` under that file’s pattern (updates in place on later saves; no manual JSON merging). The existing **Save settings to file** icon still exports a standalone JSON file.

### Grid column types

First-row inference can mis-classify IDs, timestamps, or mixed columns. Override types in a **file-pattern** grid preset (auto-applied on open), or set workspace `vsplotter.gridUserOptions.columnTypes` for true defaults. Entries under `""` still accept `columnTypes`, but only when you click that Saved Grid Settings preset:

```json
{
  ".*sensor.*\\.csv$": [{
    "userOptions": {
      "columnTypes": {
        "Timestamp": "text",
        "Value": "number",
        "^ID$": "text",
        ".*Temp.*": "number"
      }
    }
  }]
}
```

Keys that match a header exactly apply literally; other keys are treated as JavaScript regex patterns. The same `columnTypes` object is available as the workspace setting `vsplotter.gridUserOptions.columnTypes`.


## Subplot Groups

When using subplot layouts (`vertical`, `horizontal`, or `grid`) on a **single-file** plot or a **multi-file overlay** (with two or more Y columns), you can group Y-axis columns so that each group shares a single subplot panel:

```json
{
  "x": "Time",
  "y": ["Temp", "Pressure", "Voltage", "Current"],
  "subplots": "vertical",
  "subplotGroups": [
    ["Temp", "Pressure"],
    ["Voltage", "Current"]
  ]
}
```

This produces 2 subplots instead of 4 — each panel renders its columns overlaid like a `subplots: "none"` plot. Colors are assigned continuously across all groups. Columns not assigned to any group automatically go into a catch-all panel.

You can also configure groups interactively via `Edit Plot Settings` → `Subplot Groups`, or set **Subplot layout** from the **VSPlotter Plots** sidebar (inline submenu on each saved plot with 2+ Y columns; updates the same `subplots` JSON field as the settings dialog).

## Dashboards

Dashboards compose plot and grid primitives into a single customizable panel that can summarize **one or many** data files — a report of the interesting points with interactive plots. They appear under **Dashboards** in the **VSPlotter** activity-bar Plots tree (one-click open). Use **+** on that section (or **VSPlotter: New Dashboard from Template**) to scaffold from a bundled/workspace template and register it under `__dashboards__`; use the **copy** icon to duplicate a tree entry (same HTML/hook file, new `__dashboards__` key); use the **trash** icon to delete the HTML file or only remove the tree entry. JSON/hook dashboards (no `html`) also offer **Copy JSON Settings** from the context menu. You can also open one with **VSPlotter: Open Dashboard** (`Ctrl+Alt+B`), the button on the **VSPlotter Plots** title bar, or by right-clicking a folder in the Explorer. Right-click an HTML template → **Open as Dashboard**. Try the bundled examples first with **VSPlotter: Show Sample Dashboard**.

> **Authoring guide (Marketplace-safe link):** [Dashboards — HTML, JSON & JS](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/html-dashboards.md) — cookbook recipes, tag/widget reference, expression language, and layout patterns.

HTML templates may embed a small JSON **manifest** (`<script type="application/vnd.vsplotter+json">`) for `title` / `mode` / `x` / `match` / `glob` / `files`. When you register the same file under `__dashboards__`, JSON fields you set win; fields you omit fall through to the HTML manifest (so templates stay reusable). Register workspace starters under **`__templates__`** for the template picker (scaffolding only — distinct from live `__dashboards__`).

Define dashboards under the reserved **`__dashboards__`** key in `.vscode/vsplotter.json`. The value is a map of dashboard name → definition:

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
        { "type": "stat", "label": "Crossings", "value": "crossings(col('Temp'), 100).length" },
        { "type": "plot", "span": 4, "x": "Time", "y": ["Temp", "Pressure"],
          "annotations": "crossings(col('Temp'), 100)" },
        { "type": "events", "span": 4, "title": "State transitions", "value": "transitions(col('State'))" }
      ]
    }
  }
}
```

### Selecting files

- **`match`**: a regular expression tested against workspace file paths (use `/` separators).
- **`glob`**: an alternative glob passed to VS Code's file search.
- If neither matches (or you right-click a folder), VSPlotter prompts with a multi-select QuickPick of workspace data files. If the workspace has none (or you choose **Browse folder…**), pick a folder to scan, then multi-select files under it. Right-clicking a folder restricts a `match`/`glob` dashboard to files under that folder.

### Folder modes (`mode`)

- **`per-file`** (default): one section at a time with a **File** switcher in the toolbar.
- **`aggregate`**: `plot` widgets overlay all files; `stat`/`events`/`check` widgets collapse into a one-row-per-file **summary table** (events show their count, checks show PASS/FAIL).
- **`both`**: the aggregate section on top, plus the per-file switcher below.
- **`sections`**: every matched file renders as its own stacked section (same widgets/HTML) on a **single pane** — no switcher. Useful for peer runs you want to scan together.
- **`composite`**: one pane whose widgets each bind to a CSV via optional **`source`** (basename / path suffix). Ideal when a **single logical run** is split across files with different columns — **no join required**.

Joining rows across CSVs is not required (and not provided). Use **`sections`** when every file should get the same widget set stacked, or **`composite`** + **`source`** when files have different columns.

#### Example: split run (`composite` + `source`)

```json
{
  "__dashboards__": {
    "Split run": {
      "match": ".*split/(telemetry|process)\\.csv$",
      "mode": "composite",
      "x": "Time",
      "widgets": [
        { "type": "stat", "source": "telemetry.csv", "label": "Peak Temp",
          "value": "max(col('Temp'))", "format": "1" },
        { "type": "stat", "source": "process.csv", "label": "State transitions",
          "value": "transitions(col('State')).length" },
        { "type": "plot", "source": "telemetry.csv", "span": 4,
          "x": "Time", "y": ["Temp", "Pressure"],
          "annotations": "crossings(col('Temp'), 100)" },
        { "type": "events", "source": "process.csv", "span": 4,
          "title": "State transitions", "value": "transitions(col('State'))" }
      ]
    }
  }
}
```

### Widget types

| Type | Fields | Description |
|---|---|---|
| `markdown` | `text` | Headings/paragraphs; supports `{{file.*}}` / `{{data.*}}` value tokens. |
| `stat` | `label`, `value`, `format?` | Evaluates a scalar expression; `format` is a decimal count. |
| `check` | `label`, `value?`, `limits?`, `timing?`, `when?`, `detail?`, `format?`, `link?` | Boolean `value`, declarative `limits` / `timing` / `when` → green **PASS** / amber **WARN** / red **FAIL**; optional `link` drills down to a plot widget. |
| `events` | `title`, `value` | Expression returning event points, rendered as a table. |
| `plot` | `x`, `y`, `annotations?`, `sigmaBounds?`, `referenceLines?`, `limits?`, plus the usual `PlotSettings` fields | A chart; `annotations` overlays detected events; `sigmaBounds` shades a ±k·σ band; `referenceLines` draws horizontal lines at a column min/max/mean/median or constant; `limits` draws a green/red min–max spec corridor with fail-interval bands. |
| `grid` | `gridOptions?`, `userOptions?` | An AG Grid table. Options merge on top of `vsplotter.gridOptions.*` (file auto-config presets are not applied to embedded dashboard grids). |
| `compare` | `columns[{label,expr}]`, `title?`, `limits?` | Aggregate-mode comparison table (per-file values + delta vs `baseline`). |

All widgets accept an optional **`span`** (1–4) for grid layout and an optional **`source`** string that binds the widget to a matched file (basename like `telemetry.csv`, path suffix, or absolute path). In `composite` mode (and optionally elsewhere), each widget evaluates against its own file.

A `File:` / `Files:` bar under the toolbar shows the current source file (it follows the **File** switcher) or, in `aggregate` / `sections` / `composite`, lists all source basenames (full paths in the tooltip). Toolbar **Open in Grid**, **Export**, **Refresh**, and **Live** controls are available; **Export** (also **VSPlotter: Export Dashboard** / `vsplotter.exportDashboardTo`) saves a self-contained HTML file — **interactive** when size is reasonable (embedded chart/table data, zoom/pan, Print button), otherwise **static** (charts as images, grids as tables with current filter/sort) for print/PDF. Dashboards support optional `report` metadata, declarative `params`, and a `baseline` for multi-run deltas.

#### Pass / warn / fail checks

Use `check` widgets for boolean expressions, declarative **`limits`** (optional `warnMin`/`warnMax`), **`timing`** (enter/hold/sequence/gap), or cross-file **`when`** (window+measure). Precedence: `when` > `timing` > `limits` > `value`. Freeform expr may return `'pass'|'warn'|'fail'` or use `severity: "warn"`.

```json
{ "type": "check", "label": "Peak temp ≤ 125°",
  "limits": { "column": "Temp", "max": 125, "warnMax": 120 }, "format": "1" }

{ "type": "check", "label": "Enter RUN within 50",
  "timing": { "column": "State", "enter": "RUN", "within": 50 } }

{ "type": "check", "label": "Ends in COOLDOWN",
  "value": "col('State')[data.rowCount - 1] === 'COOLDOWN'" }
```

#### Spec limits on plots

Add `limits` so a plot shares the same min/max as a check — dashed bound lines, green/amber/red Y corridors by status, and red vertical bands over **hard** out-of-spec episodes:

```json
{ "type": "plot", "x": "Time", "y": ["Temp"],
  "limits": { "column": "Temp", "max": 125, "warnMax": 120, "label": "max" } }
```

#### ±σ bands

Add a `sigmaBounds` object to any `plot` widget (default `k = 2`). Omit `mode` (or use `"control"`) for a horizontal process-control band; use `"series"` for a tube that follows the column at y ± k·σ (global population σ):

```json
{ "type": "plot", "x": "Time", "y": ["Temp"],
  "sigmaBounds": { "column": "Temp", "k": 2 } }

{ "type": "plot", "x": "X", "y": ["Sin(x)"],
  "sigmaBounds": { "column": "Sin(x)", "k": 2, "mode": "series" } }
```

#### Reference lines

Add `referenceLines` to draw horizontal dashed lines at a column's global `min` / `max` / `mean` / `median`, or at an explicit constant (`value`). Defaults to the first Y series and `stat: "max"` when only a bare object is needed. Skipped in aggregate/overlay mode (same as `sigmaBounds`):

```json
{ "type": "plot", "x": "Time", "y": ["Temp", "Pressure"],
  "referenceLines": { "column": "Temp", "stat": "max", "label": "peak" } }

{ "type": "plot", "x": "Time", "y": ["Temp"],
  "referenceLines": [
    { "column": "Temp", "stat": "min", "label": "min" },
    { "column": "Temp", "stat": "max", "label": "max" },
    { "value": 125, "label": "spec limit" }
  ] }
```

### Expressions & the analysis library

`stat`, `check`, `events`, and `annotations` are JavaScript expressions evaluated in the webview sandbox (the same trust boundary as computed columns — only the extension host reads disk). Available in scope:

- **`col(name)`** / **`x(name)`** — a column's values (numbers, or raw strings for categorical columns).
- **`file`** (`{ path, basename, dir }`), **`data`** (`{ rowCount, headers }`).
- **Scalars / series**: `min`, `max`, `mean`, `median`, `std`, `stdSample`, `variance`, `sum`, `count`, `percentile`, `quantiles`, `histogram`, `corr`, `rolling`, `cumsum`, `linfit`, `decimate`/`resample`, `numeric`, `delta`, `pct`.
- **`src(basename)`** (composite mode) — handle for another matched file (`col` / stats / events).
- **Event detectors** (bound to the dashboard's `x` column, falling back to the row index):
  - `crossings(series, level, dir?)`, `firstCross(...)`, `lastCross(...)` — threshold crossings (`dir` = `rising` | `falling` | `both`), returning points with an interpolated `.x`.
  - `transitions(series)` — one event per `A → B` change (`from`/`to`), including enum/string columns.
  - `pulses(series, level)` — above-threshold intervals with `width`/`area`.
  - `peaks(series, opts?)`, `plateaus(series, tol)`, `outliers(series, kSigma?)`, `dwell(series, value)` (total **x-duration**).
  - `countWhere(series, predicate)` / `regions(series, predicate)` — sample counts and contiguous episodes.
  - Temporal: `timeWhen`, `maxDwell`, `timeUntil`, `matchesSequence`; series-shape: `uniformStep` / `isMonotonic` (optional `modulus`); implication: `implies` / `violationCount`.

### HTML templates (`html`)

Point a dashboard at an HTML **fragment** for full layout control. Author normal markup/CSS and drop in `<vsp-*>` tags that hydrate into widgets. Paths are resolved from the workspace root:

```json
{ "html": ".vscode/dashboards/report.html", "mode": "per-file", "x": "Time" }
```

```html
<vsp-stat  label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
<vsp-stat  label="Samples > 110°" expr="countWhere(col('Temp'), v => v > 110)"></vsp-stat>
<vsp-plot  x="Time" y="Temp,Pressure" annotations="crossings(col('Temp'), 100)"></vsp-plot>
<vsp-plot  x="Time" y="Temp" sigma="2" sigma-column="Temp"></vsp-plot>
<vsp-plot  x="X" y="Sin(x)" sigma="2" sigma-column="Sin(x)" sigma-mode="series"></vsp-plot>
<vsp-plot  x="Time" y="Temp,Pressure" refline="min,max" refline-column="Temp"></vsp-plot>
<vsp-plot  x="Time" y="Temp" refline="125" refline-label="spec limit"></vsp-plot>
<vsp-check label="Peak temp ≤ 125°" expr="max(col('Temp')) <= 125" detail="max(col('Temp'))" format="1"></vsp-check>
<vsp-events title="State transitions" expr="transitions(col('State'))"></vsp-events>
<vsp-grid  visible="Time,Temp,Pressure,State" pagination="true" page-size="20"></vsp-grid>
```

For a **single run split across CSVs**, use `mode: "composite"` and bind tags with `source` (no join):

```json
{ "html": ".vscode/dashboards/split-report.html", "mode": "composite", "x": "Time",
  "match": ".*split/(telemetry|process)\\.csv$" }
```

```html
<vsp-stat source="telemetry.csv" label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
<vsp-plot source="telemetry.csv" x="Time" y="Temp,Pressure"
  annotations="crossings(col('Temp'), 100)"></vsp-plot>
<vsp-events source="process.csv" title="State transitions" expr="transitions(col('State'))"></vsp-events>
```

Wrap tags in `<section>` / headings / CSS to make the panel read like a deliverable — a hero banner with a PASS/FAIL verdict, a KPI band, a sticky table of contents with jump links, and CSS-numbered sections are all pure authoring (only `<vsp-*>` tags are hydrated). See the bundled [`media/data/dashboards/report.html`](media/data/dashboards/report.html) and [`media/data/dashboards/split-report.html`](media/data/dashboards/split-report.html).

**Full guide** (HTML-first, plus JSON widgets and JS hooks — shared config, tag/widget reference, expression language, layout patterns, and copy-paste cookbook recipes): **[Dashboards authoring guide](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/html-dashboards.md)**.

### JS hooks (`hook`)

For programmatic dashboards, point at a module that default-exports `async ({ files, api, ui }) => { … }`. Use `api.load(path)` (the one privileged call that reads disk via the host), `api.stats` / `api.events` / `api.exprEvents`, and `ui.stat` / `ui.check` / `ui.plot` / `ui.grid` / `ui.events` / `ui.markdown` to build the view. See `media/data/dashboards/summary.vsplotter.js` for a working example — and the **JS hooks** section in the **[Dashboards authoring guide](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/html-dashboards.md#js-hooks)** for the full `api` / `ui` reference.

## Custom file formats

VSPlotter can open non-CSV/JSON files (Parquet, HDF5, lab-specific binaries, …) without a separate extension. Declare a converter under **`__formats__`** in `.vscode/vsplotter.json` (or **`vsplotter.formatHandlers`** in settings): a command that writes CSV/JSON to a configured **`${output}`** path. VSPlotter runs it when the output is stale, then parses through the normal plot / grid / dashboard pipeline. Handler extensions are merged into discovery menus automatically (`vsplotter.supportedExtensions`).

**Quick start (Parquet)** — requires `pip install pyarrow`:

```json
{
  "__formats__": {
    "parquet": {
      "extensions": [".parquet"],
      "command": "python",
      "args": [
        "${extensionPath}/media/data/formats/parquet_to_csv.py",
        "${file}",
        "${output}"
      ],
      "output": "${workspaceFolder}/.vsplotter/converted/${fileBasenameNoExt}.csv"
    }
  }
}
```

Then open `media/data/sample.parquet` (or any `.parquet`) and use **Create Plot** / **Create Grid** as usual. Add `.vsplotter/` to `.gitignore`. Bundled HDF5 and Parquet scripts live under `media/data/formats/`.

- Outputs are cached by mtime + sidecar; set `vsplotter.formats.deleteOutputAfterLoad` (or per-handler `deleteOutputAfterLoad`) to reconvert every open.
- **VSPlotter: Clean Converted Outputs** deletes recorded `${output}` paths only.
- Workspace-declared converters require a trusted workspace and first-run **Allow** consent (same class of risk as `tasks.json`).

Full contract, variables, security notes, and HDF5 multi-dataset examples: **[Custom file formats](https://gitlab.com/rafyarvelo/vsplotter/-/blob/main/docs/custom-formats.md)**.

## Chart Export

Charts can be exported directly from the plot panel:

1. Open any plot (from a file, saved plot, or overlay).
2. Use the toolbar buttons at the top of the chart panel:
   - **Copy to Clipboard** – Copies the chart as a PNG image to the system clipboard.
   - **Save as PNG** – Opens a file dialog to save the chart as a `.png` file.

This works for both single plots and subplot layouts.

## Plot settings (chart webview)

From any chart panel, click **Settings** (gear icon) in the toolbar to open a modal editor (VS Code–style tabs and Codicons, similar to the grid column settings UI).

- **Data** – X column and Y columns (populated from CSV headers; for **overlay** plots, headers come from the first overlay file until you change the file list). For overlays, **Overlay files** lists the combined paths (**Add files…** opens a file picker; **Remove** keeps at least two files). **Overlay alignment** chooses **interpolate** (default) vs **row index** (first file’s X). Use **Select all** / **Unselect all** next to Y-axis columns when you want every column on or off the plot quickly.
- **Layout** – Title, width/height (leave empty for automatic sizing). Subplot layout and optional **subplot groups** (each group row has **Select all** / **Unselect all**) apply to **single-file** plots and to **multi-file overlays** when you have **two or more Y columns** (each subplot stacks the same metrics across overlay files; groups use the same rules as single-file plots). On overlays, the default title (`Overlay: … vs …`, or `Overlay: …` when X is the built-in `<Row>` column) is recomputed when you change X or Y only if the title was still that default for the *previous* columns; a customized title is kept.
- **Series** – Per–Y-series line options (label, stroke, fill, width, visibility, gaps, points).
- **Axes** – Labels, axis **side** (dropdown: top/right/bottom/left → uPlot 0–3), scale key, stroke, grid; add extra axes if needed.
- **Scales** – Time/auto flags, direction, numeric min/max range; add custom scale keys.
- **Legend / Cursor** – Legend and cursor visibility options.
- **Advanced** – Full `opts` object as JSON (functions and hooks cannot be round-tripped from the webview).

**Save** applies changes to saved plot settings (same tree update as the command **VSPlotter: Edit Plot Settings**) and reloads the chart **in the same panel** (no second tab). **Cancel** closes without saving. If the **Advanced** tab is active when you save, its JSON replaces the structured `opts` built from the other tabs for that save.

The command **VSPlotter: Edit Plot Settings** adds **Overlay files** and **Overlay alignment** when the item is a multi-file overlay, and **Subplots layout** / **Subplot groups** when the overlay has at least two Y columns, so you can change which workspace files are combined (each file must include the current X and Y columns) and how metrics are split across panels.

---

> Overlay Plot from Multiple Files

Compare data from different files side-by-side on a single chart:

1. Run the command `VSPlotter: Overlay Plot from Multiple Files` from the Command Palette.
2. Select 2 or more files from your workspace.
3. Choose the X-axis column and one or more Y-axis columns.
4. Choose **overlay X alignment** for this plot: the quick pick reflects **`vsplotter.defaultOverlayAlignMode`** when `overlayAlignMode` would be omitted from saved JSON, explains **interpolate** vs **row index**, and stores a per-plot choice (you can change it later in chart **Settings → Data** or **Edit Plot Settings**).
5. Each file's data is plotted as a separate series, with the filename prefix in the legend for easy identification.

**Overlay alignment** (chart **Settings → Data**, **Edit Plot Settings**, or JSON `overlayAlignMode`):

- **Workspace default when omitted**: set **`vsplotter.defaultOverlayAlignMode`** in VS Code Settings to `interpolate` or `index`. If a saved overlay omits `overlayAlignMode`, that setting is used. Per-plot `overlayAlignMode` in JSON always overrides.
- **Interpolate to common numeric X**: sorted union of all files’ numeric X values; each Y series is **linearly interpolated** onto that grid (`null` outside that series’ X range; no extrapolation). Suited to different sample rates or timestamps on a shared numeric axis.
- **Row index (first file’s X)** (`"overlayAlignMode": "index"`): only the first file’s X; Y values align by **row index** (legacy). Best when rows match across files or X is `<Row>`. Mismatched row lengths are padded/truncated (with a console warning); sampled X mismatch across files logs a hint to try interpolate.

If interpolation is not possible (no finite numeric X/Y pairs), VSPlotter falls back to row-index mode and shows a warning.

The overlay is saved automatically under **Saved Plots → Overlays** and **Saved Plot Settings → Overlays**, and is included when you use **Save Auto-Plot Configuration** (under the `"__overlays__"` key). In `.vscode/vsplotter.json`, use the `"__overlays__"` key or the empty pattern `""` for overlay entries; **regex file patterns skip overlay objects** when applying config per file (by design). Click an overlay entry or run **VSPlotter: Open Saved Overlay Plot** to reopen it. Edit, duplicate, delete, and copy JSON work like other saved plots.

---

> Summary Statistics

When opening a grid table, a **Summary Statistics** panel appears above the data grid:

- Click the **Summary Statistics** header to expand/collapse the panel.
- Shows per-column statistics for numeric columns: **Count**, **Nulls**, **Min**, **Max**, **Mean**, **Median**, and **Std Dev**.
- Text columns show count and null count.

---

> Datetime X columns

When **`vsplotter.datetimeColumns.enabled`** is on (default), VSPlotter detects ISO dates (`2004-09-01`), common timestamps, and epoch numeric columns on the **X axis** and plots them on a uPlot **time scale** (values stored as Unix seconds).

Per-plot overrides (chart **Settings → Data**, **Edit Plot Settings**, or JSON):

| Field | Values | Purpose |
|---|---|---|
| `xColumnType` | `auto`, `datetime`, `text`, `number` | Force or suppress datetime handling for this plot’s X column |
| `datetimeTimezone` | `utc`, `local` | Tick label display timezone |

`xColumnType: datetime` forces a time axis even when the workspace master switch is off.

---

> Live plot refresh

Reload open plots when data files change on disk (e.g. growing log CSVs):

1. **Manual**: chart toolbar **Refresh** or command **VSPlotter: Refresh Plot**; grid toolbar **Refresh** reloads the table from disk
2. **Automatic**: **`vsplotter.liveRefresh.enabled`** is on by default; open plots and grids refresh when their data files change on disk
3. **Per panel**: chart and grid toolbar **Live** toggles auto-refresh for that panel (overrides when global is off)

Related settings: **`vsplotter.liveRefresh.throttleMs`** (minimum ms between reloads while a file is changing; default 500 — match your stream rate, e.g. 100 for ~10 Hz), **`vsplotter.liveRefresh.refreshGrids`** (allow grids to participate in live refresh; default on), **`vsplotter.liveRefresh.maxFileSizeMb`** (skip huge files, default 50). Grid-linked charts replot when the source grid reloads; use each panel's **Live** toggle to opt in or out. Demo: `python3 scripts/live-refresh-demo.py init` then `stream --smooth` (plot the **sine** column).

---

> Custom Delimiter Support

VSPlotter supports CSV files with different delimiters:

- **Auto-detect** (default): Automatically detects comma, tab, semicolon, or pipe delimiters by analyzing the first few lines.
- **Manual override**: Set `vsplotter.csvDelimiter` in settings to force a specific delimiter:
  - `,` (comma – standard CSV)
  - `\t` (tab – TSV files)
  - `;` (semicolon – common in European locales)
  - `|` (pipe)

---

## Known Issues

- When opening large files (> 50 MB), the grid table may sometimes fail to render certain columns. This should not affect plotting.

## Release Notes

See the [CHANGELOG](CHANGELOG.md) for details on each release.

## Acknowledgements

VSPlotter is powered by [uPlot](https://github.com/leeoniya/uPlot) and [AG Grid](https://www.ag-grid.com/).

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE.md) file for details.

---

**Enjoy plotting with VSPlotter!**
