# VSPlotter — User Guide

Create interactive **plots**, spreadsheet-style **grids**, and multi-file **dashboards** from CSV, TSV, JSON, and Parquet — without leaving VS Code. This guide is a feature walkthrough; for a one-minute tour see the [README](../README.md).

![A VSPlotter chart: sine and cosine plotted from a CSV](images/walkthrough/plot.png)

**Jump to:** [Install & first plot](#install-and-first-plot) · [Plots](#plots) · [Grids](#grids) · [Saved plots](#saved-plots-and-settings) · [Dashboards](#dashboards) · [Large files](#large-files) · [Custom formats](#custom-file-formats) · [CLI](#command-line-cli) · [Reference](#reference)

---

## Install and first plot

1. Install **VS Plotter** from the Marketplace (or an `.vsix`), then reload VS Code.
2. Open the **VSPlotter** icon in the activity bar, or open a `.csv` file in the editor.
3. Run **VSPlotter: Create Plot from file** (`Ctrl+Alt+P` / `⌃⌥P`).
4. Pick an X column and one or more Y columns — your chart opens in a new tab.

![Creating a plot from a file](../media/gifs/create-plot.gif)

> **Just exploring?** Run **VSPlotter: Show Sample Plot**, **Show Sample Grid Table**, or **Show Sample Dashboard** for bundled demos — no data of your own required.

---

## Plots

VSPlotter charts are powered by [uPlot](https://github.com/leeoniya/uPlot): fast, light, and interactive.

- **Hover** a point to read its value in the live legend.
- **Click-drag** to zoom; **double-click** to reset.
- Edit everything from the toolbar **Settings** (gear) dialog — columns, layout, series, axes, scales, decorations, legend/cursor, and raw `opts` JSON.

### Create a plot from a grid

Already looking at a table? Select the columns you want and plot them directly.

1. Open a file as a grid (**VSPlotter: Create Grid Table from file**, `Ctrl+Alt+G`).
2. Choose the **X-Axis** in the sidebar dropdown (default is the row number).
3. Select Y columns by clicking column headers (or the name labels next to the visibility checkboxes). **Shift-click** to select a range.
4. Click **Plot Selected** (`Ctrl+Alt+P`).

Charts created this way stay **linked to the grid**: row filters, sort order, and `valueGetter` columns follow through, and **Save** replots from the live grid.

![Plotting selected columns from a grid](../media/gifs/create-grid.gif)

### Overlay plots

Compare the same metric across several files on one chart.

![Two files overlaid on a single chart](images/walkthrough/overlay.png)

1. Run **VSPlotter: Overlay Plot from Multiple Files** (`Ctrl+Alt+O`), or the **+** on **Saved Plots → Overlays**.
2. Select two or more files, then the X and Y columns.
3. Choose an **alignment**: **interpolate** (default — a shared numeric X grid, each series interpolated onto it) or **row index** (align by row; best when rows match or X is `<Row>`).

Each file is a separate series with the filename in the legend. The default (`vsplotter.defaultOverlayAlignMode`) applies when a saved overlay omits `overlayAlignMode`.

### Subplots & groups

Stack related series in their own panels. On a single-file plot (or an overlay with 2+ Y columns), set a **subplot layout** (`vertical`, `horizontal`, `grid`) and optionally **group** Y columns so each group shares a panel.

![Grouped subplots: sine/cosine together, a ramp below](images/walkthrough/subplots.png)

```json
{
  "x": "X",
  "y": ["Sin(x)", "Cos(x)", "X^2 +47"],
  "subplots": "vertical",
  "subplotGroups": [["Sin(x)", "Cos(x)"], ["X^2 +47"]]
}
```

Columns left out of every group fall into a catch-all panel. Configure it interactively in **Settings → Layout → Subplot groups**, or from the **Subplot layout** submenu on a saved plot.

### Enumerated (string) data

String columns are detected and plotted automatically: axis ticks show the labels, and the legend shows `LABEL (index)` (e.g. `PASS (2)`). Set `vsplotter.enumLegendShowIndex` to `false` for the label only.

![A string column plotted with labelled ticks](images/walkthrough/enum.png)

Already have **numeric codes** (state machines, mode bits)? Label them without editing the CSV using `enumMap`:

```json
{
  "x": "Time",
  "y": ["State"],
  "enumMap": {
    "State": { "values": { "0": "IDLE", "1": "RUN", "2": "COOLDOWN" }, "default": "UNKNOWN" }
  }
}
```

Codes are densely remapped to evenly-spaced ticks; unmapped values use `default` (or are dropped). Edit in **Settings → Data → Enum maps**.

### Computed columns

Add synthetic series from a row expression or a transform of another column — no edits to your data file. Author them in **Settings → Computed columns** (shared with the grid's **Insert Custom Column…**), or in plot JSON.

```json
{
  "plotComputedColumns": {
    "__vp:rate": { "expr": "params.data[\"Temp\"] - params.prev[\"Temp\"]" },
    "__vp:tempC": { "source": "TempF", "transform": "abs" }
  }
}
```

- **`expr`** — a JavaScript row expression: `params.data["col"]`, `params.getValue("id")`, `params.prev` (previous file row).
- **`source`** + **`transform`** — copy a column and apply a built-in: `delta`/`diff`, `log`, `log10`, `log1p`, `sqrt`, `abs`, `exp`, `sin`, `cos`, `tan`, or the scalars `min`/`max`/`mean`/`std`.
- Use **`dependsOn`** to order columns that reference each other (cycles are rejected). The synthetic prefix (`__vp:` by default) is hidden in the legend and titles.

> In **Restricted Mode** (untrusted workspaces) `expr` columns are disabled; `source`/`transform` columns still work.

### Chart decorations

Overlay spec corridors, μ±kσ bands, reference lines, and annotation markers — from **Settings → Decorations**, saved-plot `decor` JSON, or a file-pattern auto-plot entry.

![A chart with a spec corridor, a mean line, and threshold crossings](images/walkthrough/decorations.png)

```json
{
  "decor": {
    "limits":        { "column": "Temp", "min": 95, "max": 120, "label": "Temp spec" },
    "sigmaBounds":   { "column": "Temp", "k": 2, "mode": "control" },
    "referenceLines":{ "column": "Temp", "stat": "mean", "label": "μ Temp" },
    "annotations":   "crossings(col(\"Temp\"), 115)"
  }
}
```

- **limits** — a pass/fail corridor (optional warn band); out-of-range intervals are shaded.
- **sigmaBounds** — μ±kσ control band, or a rolling tube with `window` (skipped on overlays).
- **referenceLines** — an explicit `value`, or a `stat` (`min`/`max`/`mean`/`median`) of a column.
- **annotations** — a detector expression (`crossings`, `transitions`, `peaks`, `regions`, …) or a literal `{ x, xEnd?, kind?, color? }[]`.

Full detector catalog and more examples: **Settings → Decorations** and [chart-decorations reference](#chart-decorations-reference).

### Datetime X axes

With `vsplotter.datetimeColumns.enabled` on (default), ISO dates (`2004-09-01`), timestamps, and epoch columns on the **X axis** plot on a real time scale. Per-plot overrides live in **Settings → Data**:

| Field | Values | Purpose |
|---|---|---|
| `xColumnType` | `auto`, `datetime`, `text`, `number` | Force or suppress datetime handling |
| `datetimeTimezone` | `utc`, `local` | Tick-label timezone |

### Export a chart

The chart toolbar exports what you see:

- **Copy to Clipboard** / **Save as PNG** — the chart image.
- **Copy data (CSV)** / **Save data as CSV** — the plotted series for the **current zoom window** (enum series export the label; datetime as ISO 8601). Copy confirms above 50k rows and refuses above 200k — use **Save** for large windows.

---

## Grids

Open any supported file as a high-performance [AG Grid](https://www.ag-grid.com/) table (**Create Grid Table from file**, `Ctrl+Alt+G`).

![The grid view with controls and columns](images/walkthrough/grid.png)

- **Filter rows / columns**, show/hide columns, and autofit from the left **Grid Controls** sidebar.
- **Summary Statistics** (top panel) shows Count, Nulls, Min, Max, Mean, Median, and Std Dev per numeric column — click the header to expand.
- **Plot Columns** turns a selection into a chart (see [Plot from a grid](#create-a-plot-from-a-grid)).

**Column types** are inferred from the first row; override mis-classified IDs/timestamps with `vsplotter.gridUserOptions.columnTypes` or a file-pattern preset. **Delimiters** auto-detect (comma, tab, `;`, `|`) or force one with `vsplotter.csvDelimiter`.

**Export** — the sidebar download icon (or **Export visible data as CSV…**) writes every matching row in the current **filter and sort** order, displayed columns only, including derived `valueGetter` results.

---

## Saved plots and settings

Every plot you create appears under **File Explorer** and **Saved Plots** in the VSPlotter sidebar for the session. Persist the ones you want:

- **Save to workspace** (chart toolbar) writes **one** basename-anchored entry to `.vscode/vsplotter.json` — it does *not* dump the rest of your session.
- **Saved Plot Settings** stores each unique X/Y combination so you can re-apply it to another file with the same columns.
- Right-click a data file → **Open Saved Plot** to pick a saved plot or grid for that filename.

| Reuse a recipe on new data | Reopen a saved plot |
|---|---|
| ![Reusing saved plot settings](../media/gifs/saved-plot-settings.gif) | ![Selecting a saved plot](../media/gifs/saved-plots.gif) |

For sharing a whole config across a team, **Save Auto-Plot Configuration** exports the full set (plots, overlays, grid presets, dashboards) to JSON; **Load Auto-Plot Configuration** merges it into `.vscode/vsplotter.json`.

---

## Dashboards

Dashboards compose plots, grids, stats, and **PASS/WARN/FAIL checks** over one or many files into a single panel — authored as JSON widgets, HTML `<vsp-*>` templates, or JS hooks.

| Gate cards: checks beside the series they judge | A run report: KPIs, checks, and the trace |
|---|---|
| ![Dashboard gate cards](images/readme/dashboard-gates.png) | ![Dashboard run report](images/readme/dashboard-report.png) |

Open a dashboard from the **Dashboards** tree, **VSPlotter: Open Dashboard** (`Ctrl+Alt+B`), a data-file right-click (matching defs plus **Quick stats** / **Numeric overview** / **Categories**), or **Open as Dashboard** on an `.html` file. Scaffold a new one with **New Dashboard from Template** (Gate Card, Run Report, Finance, Feature Showcase, …).

Define dashboards under **`__dashboards__`** in `.vscode/vsplotter.json`:

```json
{
  "__dashboards__": {
    "Run Summary": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "per-file",
      "x": "Time",
      "widgets": [
        { "type": "stat", "label": "Peak Temp", "value": "max(col('Temp'))", "format": "1" },
        { "type": "plot", "span": 4, "x": "Time", "y": ["Temp", "Pressure"] }
      ]
    }
  }
}
```

Modes: `per-file`, `aggregate`, `both`, `sections`, `composite`. JSON dashboards support an in-panel **Edit layout** editor (drag widgets, add checks, Save/Save-as). **Export** produces size-aware interactive or static HTML, and headless `dash --check` gates CI (see [CLI](#command-line-cli)).

**Authoring guides:** [hub](html-dashboards.md) · [cookbook](dashboard-cookbook.md) · [configuration](dashboard-configuration.md) · [HTML templates](dashboard-html-templates.md) · [JSON widgets](dashboard-json-widgets.md) · [JS hooks](dashboard-js-hooks.md) · [expressions](dashboard-expressions.md) · [analysis API](dashboard-analysis-api.md).

---

## Large files

VSPlotter opens multi-gigabyte files without loading every row into memory. The key thresholds:

| Setting | Default | Effect |
|---|---|---|
| `largeFiles.lazyGridThresholdMb` | 25 MB | CSV/TSV grids and plots at/above this use an on-disk offset index (infinite-scroll grid; streamed min/max plot envelope with zoom-from-file). |
| `largeFiles.maxClientSideRows` | 2,000,000 | Oversized client-side opens (JSON, or CSV under the threshold) offer preview/lazy instead of a silent full load. |
| `dashboard.maxFullEvalFileMb` | 25 MB | Opening a dashboard over a bigger file prompts Cancel / Preview / Load full. |
| `plot.maxRenderPoints` · `dashboard.maxPlotPoints` | 100,000 · 50,000 | Series above this draw a min/max envelope so spikes survive; `decimationMode` = `stride`/`off` to change it. |

Lazy grids keep header filters off and skip computed formula columns — plot the source columns, or open below the threshold. Full details and the CLI sidecar workflow: [`docs/large-files.md`](large-files.md).

---

## Custom file formats

**Parquet is built-in** (via [`hyparquet`](https://www.npmjs.com/package/hyparquet)). Other formats (HDF5, …) convert through workspace **`__formats__`** entries — a subprocess (`command` + `args`) or an in-process JS `module` that writes CSV/JSON, which VSPlotter re-runs when stale.

The **Formats** node in the sidebar lists every registered converter. Workspace converters require a trusted workspace and first-run **Allow** consent. See [`docs/custom-formats.md`](custom-formats.md).

---

## Live refresh

Open plots and grids reload when their data file changes on disk — handy for growing logs.

- **Automatic** — `vsplotter.liveRefresh.enabled` is on by default.
- **Per panel** — the chart/grid **Live** toggle.
- **Manual** — the toolbar **Refresh** button.

Tune with `liveRefresh.throttleMs` (default 100 ≈ 10 Hz), `refreshGrids`, and `maxFileSizeMb`. Try it via **Show Sample Dashboard → Live Refresh Dashboard**.

---

## Command-line (CLI)

The `vsplotter` CLI builds the same offline HTML from a terminal — no VS Code needed (Node.js 18+). Great for reports and CI.

```bash
# Install
npx vsplotter doctor          # or: npm install -g vsplotter

# Build offline HTML (open out/.../index.html in a browser)
vsplotter plot media/data/sampledata.csv --x X --y "Sin(x)" "Cos(x)" --out out/sample-plot
vsplotter grid media/data/sampledata.csv --out out/sample-grid
vsplotter serve out/sample-grid          # host a folder (enables grid Plot Selected)
vsplotter dash gate-card --out out/gate-card

# Print to PDF (system Chrome/Chromium/Edge)
vsplotter plot media/data/sampledata.csv --x X --y "Sin(x)" --pdf out/plot.pdf
vsplotter dash gate-card --pdf out/gate.pdf --pdf-theme dark

# Headless CI gates (exit 1 on FAIL; --allow-warn makes WARN pass)
vsplotter dash examples/cli/ci-gate-expr.json --check --json
vsplotter list                            # discover dashboards / formats / templates
vsplotter doctor                          # install diagnostics
```

Full reference: [`docs/cli.md`](cli.md) · copy-paste scripts & samples: [`examples/cli/`](../examples/cli/).

---

## Reference

### Commands

| Command | What it does |
|---|---|
| **Create Plot from file** | Plot the selected data file (`Ctrl+Alt+P`) |
| **Create Grid Table from file** | Open the file as a grid (`Ctrl+Alt+G`) |
| **Overlay Plot from Multiple Files** | Overlay several files on one chart (`Ctrl+Alt+O`) |
| **Open Dashboard** | Open a `__dashboards__` dashboard (`Ctrl+Alt+B`) |
| **Open as Dashboard** | Open an HTML dashboard template (right-click a `.html`) |
| **New Dashboard from Template** | Scaffold a dashboard from a bundled starter |
| **Export Dashboard** / **…to Path** | Save a dashboard as self-contained HTML |
| **Show Sample Plot / Grid / Dashboard** | Open bundled demos |
| **Save / Load Auto-Plot Configuration** | Export/import the full config to/from JSON |
| **Clean Converted Outputs** | Delete files produced by format converters |
| **Open Settings** | Jump to VSPlotter settings |

Dashboard-tree context actions (right-click a leaf): **Edit Dashboard Settings**, **Duplicate**, **Delete**, **Copy JSON Settings to Clipboard**.

### Keyboard shortcuts

All use `Ctrl+Alt` (`⌃⌥` on macOS).

| Shortcut | Command | Context |
|---|---|---|
| `Ctrl+Alt+P` | Create Plot from file | A supported data file |
| `Ctrl+Alt+P` | Plot Selected Grid Columns | A grid panel |
| `Ctrl+Alt+G` | Create Grid Table from file | A supported data file |
| `Ctrl+Alt+O` | Overlay Plot from Multiple Files | Any |
| `Ctrl+Alt+D` | Show Sample Plot | Any |
| `Ctrl+Alt+T` | Show Sample Grid Table | Any |
| `Ctrl+Alt+B` | Open Dashboard | Any |
| `Ctrl+Alt+R` | Refresh File Explorer | Any |

### Settings

All settings live under `vsplotter.*` (Settings UI → search "VSPlotter"). The most-used:

| Setting | Default | Description |
|---|---|---|
| `datetimeColumns.enabled` | `true` | Auto-detect datetime X columns → time axis. |
| `enumLegendShowIndex` | `true` | Legend shows `LABEL (index)` for enum series. |
| `liveRefresh.enabled` | `true` | Reload open panels when the data file changes. |
| `plot.maxRenderPoints` | `100000` | Decimate series above this (min/max envelope). |
| `decimationMode` | `minmax` | `minmax` / `stride` / `off`. |
| `largeFiles.lazyGridThresholdMb` | `25` | Lazy grids/plots at/above this size. |
| `dashboard.maxTableRows` · `maxPlotPoints` | `100000` · `50000` | Cap dashboard widget payloads. |
| `gridAutoApplyFilePatternPresets` | `false` | Auto-apply file-pattern grid presets on open. |
| `csvDelimiter` | `auto` | Force a delimiter (`,` `\t` `;` `|`). |
| `builtinFormats.parquet` | `true` | Enable the built-in Parquet reader. |

<details>
<summary>Appearance & file-explorer settings</summary>

| Setting | Default | Description |
|---|---|---|
| `tickFont` | `"12px Arial"` | Tick-label font. |
| `gridStroke` | `"#333"` | Grid-line color. |
| `plotWidth` / `plotHeight` | `null` | Fixed chart size; null/0 = fill the panel. |
| `seriesWidth` | `2` | Series line width. |
| `seriesColors` | *(palette)* | Default series colors. |
| `enumerateStrings` | `true` | Enumerate string columns so they can plot. |
| `computeColumnStatistics` | `true` | Compute grid summary statistics. |
| `autoRefreshFileExplorer` | `false` | Auto-refresh the file explorer on changes. |
| `fileExplorerIncludePattern` / `…ExcludePattern` | `""` | Regex filters for the file explorer. |
| `retainPlotContextWhenHidden` / `retainGridContextWhenHidden` | `true` | Keep hidden webviews alive. |
| `defaultOpenAllPlotsMax` | `4` | Max saved plots to open without prompting. |
| `autoOpenAfterEdit` | `true` | Open a plot after editing its settings. |

</details>

### Chart decorations reference

Decorations accept the four fields shown in [Chart decorations](#chart-decorations): `limits`, `sigmaBounds`, `referenceLines`, `annotations` — the same spec a [dashboard plot widget](dashboard-json-widgets.md) uses. Annotation expressions use the `dash --check` detector language (`crossings`, `transitions`, `peaks`, `regions`, `withColor`, …); enum columns compare as labels (`v === "FAIL"`). Changing X/Y drops decorations whose `column` no longer resolves. CLI: `vsplotter plot <file> --settings examples/cli/plot-decor.json`.

### Requirements

- **Extension:** VS Code 1.60.0+
- **CLI only:** Node.js 18+ (VS Code not required)

### Known issues

Lazy (large-file) grids keep header column filters off and skip computed formula columns when plotting; lazy dashboard grids also read file order (no sort). Plot the source columns, or open below `largeFiles.lazyGridThresholdMb`. See [`docs/large-files.md`](large-files.md).

---

Release notes: [CHANGELOG](../CHANGELOG.md) · Maintainer steps: [`docs/releasing.md`](releasing.md). VSPlotter is powered by [uPlot](https://github.com/leeoniya/uPlot) and [AG Grid](https://www.ag-grid.com/), and licensed under [MIT](../LICENSE.md).
