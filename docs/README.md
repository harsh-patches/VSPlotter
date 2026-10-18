# VSPlotter documentation

The product tour is the root [`README.md`](../README.md). This is the full documentation index.

## Start here

| Guide | What's inside |
|---|---|
| [User guide](usage.md) | Illustrated walkthrough — plots, grids, overlays, subplots, dashboards, large files, settings, shortcuts |
| [Dashboards](html-dashboards.md) | Authoring hub — quick start, choosing a layer, troubleshooting |
| [CLI](cli.md) | `vsplotter` plot / grid / dash / serve / `--check` for the terminal and CI |
| [Custom file formats](custom-formats.md) | Parquet (built-in), HDF5, and your own converters |
| [Large files](large-files.md) | How multi-gigabyte files stay fast — lazy grids, plot decimation, CLI sidecars |

## Dashboard authoring

The [dashboard hub](html-dashboards.md) links these chapters; go straight to one if you know what you need:

| Chapter | Role |
|---|---|
| [Cookbook](dashboard-cookbook.md) | Decision tree + ready-to-copy recipes (A–K) |
| [Configuration](dashboard-configuration.md) | `__dashboards__`, modes, params, baseline, export |
| [HTML templates](dashboard-html-templates.md) | `<vsp-*>` tags and CSS layout |
| [JSON widgets](dashboard-json-widgets.md) | Widget reference, `gate` / `verdict` / `rollup` / `kpis`, **Edit layout** |
| [JS hooks](dashboard-js-hooks.md) | Programmatic dashboards — hook contract, `api` / `ui` |
| [Expression language](dashboard-expressions.md) | Scalars, detectors, `src()`, baseline helpers |
| [Analysis API](dashboard-analysis-api.md) | Per-function signatures (args, returns, examples) |

## Schemas & samples

- JSON schema: [`schemas/vsplotter.json`](../schemas/vsplotter.json)
- Dashboard samples: [`media/data/dashboards/`](../media/data/dashboards/)
- CLI examples: [`examples/cli/`](../examples/cli/)
- Format demo: [`media/data/format-demo/`](../media/data/format-demo/)

## Contributing & releasing

- [AGENTS.md](../AGENTS.md) — build/test commands and conventions
- [Releasing](releasing.md) — Marketplace VSIX + optional npm CLI publish
- [Implementation plans](plans/README.md) — design/handoff specs
- [Changelog](../CHANGELOG.md)
