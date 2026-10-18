# VSPlotter

Plot, grid, and dashboard tabular data inside Visual Studio Code, or ship the same view as a standalone HTML page.

VSPlotter turns CSV, TSV, JSON, and Parquet into interactive charts, spreadsheet-style tables, and pass/fail reports. Stay in the editor, or use the `vsplotter` CLI to write the page for a browser or for CI.

## Dashboards

Acceptance checks sit next to the series they judge — pass, warn, or fail at a glance.

![Gate cards: a passing temperature limit and pressure limit, with the traces beside them](docs/images/readme/dashboard-gates.png)

A run becomes a report: headline numbers, acceptance checks, and the trace.

![Run report with KPIs, passing checks, and a temperature plot](docs/images/readme/dashboard-report.png)

## Charts

Drag to zoom. Double-click to reset. Spec bands and reference lines come from chart settings or saved JSON.

![Sin and Cos with a full-scale band and a mean line](docs/images/readme/plot-decor.png)

## Grids

Open any file as a sortable, filterable table with per-column statistics — then select columns and plot them in a click.

![Grid table with controls and summary statistics](docs/images/readme/grid.png)

## What you can do

- Create plots and AG Grid tables from a file, and overlay several files on one chart
- Build dashboards from JSON widgets, HTML templates, or a JavaScript hook, then export them to HTML
- Save plot settings, subplot groups, and decorations so the next file with the same columns opens the same way
- Open large CSV and TSV files from an index, so a multi-gigabyte table does not have to sit in memory
- Read Parquet out of the box, and other formats through a workspace converter
- Generate the same plots, grids, and dashboards from the terminal, including headless `dash --check`

## Try it

1. Open the **VSPlotter** icon in the activity bar, or open a `.csv` file.
2. Run **VSPlotter: Create Plot from file** (`Ctrl+Alt+P` / `⌃⌥P`).
3. Choose the X column and one or more Y columns.

**VSPlotter: Show Sample Plot** and **VSPlotter: Show Sample Dashboard** open the bundled demos.

```bash
# Point --x / --y at columns in your own CSV; the folder opens in any browser.
npx vsplotter plot your-data.csv --x time --y value --out ./vsplotter-out
npx vsplotter dash gate-card --out ./gate-card
```

> The `media/data/sampledata.csv` used elsewhere in these docs ships inside the repo; from an `npx` install, use a file of your own.

Visual Studio Code 1.60 or newer. The CLI needs Node.js 18 or newer.

## Read next

| Topic | Guide |
|---|---|
| Feature walkthrough, commands & settings | [User guide](docs/usage.md) |
| Dashboards | [Dashboard hub](docs/html-dashboards.md) |
| CLI | [CLI](docs/cli.md) |
| Large files | [Large files](docs/large-files.md) |
| Parquet, HDF5, and other formats | [Custom file formats](docs/custom-formats.md) |
| Full index | [Documentation](docs/README.md) |
| Releases | [Changelog](CHANGELOG.md) |

MIT — see [LICENSE](LICENSE.md). Charts use [uPlot](https://github.com/leeoniya/uPlot). Tables use [AG Grid](https://www.ag-grid.com/).
