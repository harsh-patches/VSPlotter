# VSPlotter documentation

Navigation index for authoring guides and contributor docs. Product overview and commands live in the root [`README.md`](../README.md).

## Getting started

- [README — Features & Quick Start](../README.md)
- [README — Dashboards](../README.md#dashboards)
- [README — Custom file formats](../README.md#custom-file-formats)

## Data ingestion

- [Custom file formats](custom-formats.md) — Parquet, HDF5, subprocess / JS converters, freshness, trust
- [Large files](large-files.md) — shipped 1.10.8: lazy IDE grids, CLI `grid-chunks/`, plot decimation, dashboard size-gate (plus the measured baseline behind those defaults)

## Dashboards

| Doc | Role |
|---|---|
| [html-dashboards.md](html-dashboards.md) | **Stable hub** (Marketplace / bookmark URL) — orientation, quick start, troubleshooting |
| [dashboard-cookbook.md](dashboard-cookbook.md) | Decision tree, sample schemas, Recipes A–K (incl. Market Comparison) |
| [dashboard-configuration.md](dashboard-configuration.md) | Registration, modes, params, baseline, export, samples, custom-format data sources |
| [dashboard-html-templates.md](dashboard-html-templates.md) | `<vsp-*>` tags and CSS layout patterns |
| [dashboard-json-widgets.md](dashboard-json-widgets.md) | Widget reference, aggregate/composite, `compare` |
| [dashboard-js-hooks.md](dashboard-js-hooks.md) | Hook contract, curated stdlib (`Math`, …), `api` / `ui` |
| [dashboard-expressions.md](dashboard-expressions.md) | Expression sandbox, detectors, `src()`, baseline helpers |
| [dashboard-analysis-api.md](dashboard-analysis-api.md) | Full per-function analysis API (args, returns, examples) |

## Schemas and samples

- JSON schema: [`schemas/vsplotter.json`](../schemas/vsplotter.json)
- Dashboard samples: [`media/data/dashboards/`](../media/data/dashboards/)
- Format demo: [`media/data/format-demo/`](../media/data/format-demo/)
- Market peers CSVs: [`media/data/finance/market/`](../media/data/finance/market/)

## CLI

- [cli.md](cli.md) — `vsplotter` plot / grid / dash / serve / `--check` user guide
- [cli-plan.md](cli-plan.md) — shipped baseline and deferred items
- Harnesses: [`scripts/large-file-bench.js`](../scripts/large-file-bench.js), [`scripts/large-file-spike/`](../scripts/large-file-spike/)
- Examples: [`examples/cli/`](../examples/cli/)

## Contributor / release

- [AGENTS.md](../AGENTS.md) — Cursor Cloud commands and conventions
- [Implementation plans](plans/README.md) — 1.10.8 handoff specs (decorations, CSV export, decimation); shipped
- [Desktop capabilities proposal](plans/desktop/00-executive-summary.md) — trade study for movable windows, user backends, and streaming; [package-manager revision](plans/desktop/03-revision-package-manager.md) is the current recommendation (not implemented)
- [Releasing](releasing.md) — Marketplace VSIX + optional npm CLI publish
- [Agent GUI regression](agent-gui-regression.md)
- [GUI regression prompt](prompts/gui-regression-run.md)
- [fix-plan-2026-09.md](fix-plan-2026-09.md) — shipped 1.10.8: dashboard file binding, grid formula chaining, tree-view refresh
- Offline webview probe: [`scripts/offline-dash-probe.js`](../scripts/offline-dash-probe.js) — inspect a CLI-emitted dashboard/grid page in headless Chrome (no Playwright)
