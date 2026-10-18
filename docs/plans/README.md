# Implementation plans

Handoff specs. Shipped plans are kept for diagnosis notes; do not re-implement them.

## Shipped in 1.11.0

| Plan | Status | Outcome |
|---|---|---|
| [plan-lazy-plots-dashboards.md](plan-lazy-plots-dashboards.md) | **done** (1.11.0) | Lazy CSV plots and dashboards on the same offset index as grids, in the IDE and the CLI (`plot-series/`, `dash-grids/`, `vsplotter serve` `/vsp/viewport`). |

## Shipped in 1.10.9

| Plan | Status | Outcome |
|---|---|---|
| [plan-dashboard-editor.md](plan-dashboard-editor.md) | **done** (1.10.9) | JSON **Edit layout** (ephemeral draft, Save / Save as / Discard; inspector **title** / **match** / **mode**) + **Open Dashboard** on a CSV with generic starters; **`gate` / `verdict` / `rollup` / `kpis`**. The plan text still says Save / Cancel and “match is out of inspector v1” — that is the original spec, not the shipped editor. |

## Shipped in 1.10.8

1. **Fixes** — [`docs/fix-plan-2026-09.md`](../fix-plan-2026-09.md) (dashboard binding, grid formula chaining, tree refresh, sections TOC).
2. **Decorations + CSV export** — the two feature rows below.
3. **Decimation** — [`plan-plot-decimation.md`](plan-plot-decimation.md). Large files keep the series on the host and re-decimate the zoom window instead of shipping every point to the webview.

| Plan | Status | Outcome |
|---|---|---|
| [plan-chart-decorations.md](plan-chart-decorations.md) | **done** (1.10.8) | Limit corridors, sigma bands, reference lines, and annotations on standalone chart panels (IDE + CLI), authored from a **Decorations** tab |
| [plan-data-export.md](plan-data-export.md) | **done** (1.10.8) | **Copy / Save visible data as CSV** from chart panels (current zoom window) and grid panels (filtered, sorted, derived columns included) |
| [plan-plot-decimation.md](plan-plot-decimation.md) | **done** (1.10.8) | Shared min/max envelope, default standalone point budget, host zoom RPC for large files |

## Conventions (for later work)

- **Commits**: short imperative subjects, one commit per logical change, varied leading verbs. See [AGENTS.md](../../AGENTS.md#commit-messages).
- **Versioning**: run the release check in [AGENTS.md](../../AGENTS.md#versioning) *before* editing `CHANGELOG.md`. If `package.json` already has a matching `vX.Y.Z` tag, open a new `## [x.y.z]` section and bump; otherwise merge into the existing top heading.
- **Build / lint / test**: `npm run compile`, `npm run lint`, `xvfb-run -a npm run test`. See [AGENTS.md](../../AGENTS.md#key-commands).
- **GUI evidence**: screenshot path and naming are in [agent-gui-regression.md](../agent-gui-regression.md).
- **CLI parity**: the CLI renders the *same* `media/` files as the IDE. Any new `media/*.js` must be added to the copy list in the relevant `src/cli/emit*.ts`, or offline HTML breaks with a 404 and a silent feature regression.

## Background

These plans came out of a gap analysis of the chart/grid interaction surface against the dashboard feature set. Decorations, CSV export, and min/max plot decimation (host zoom RPC for large files) all shipped in 1.10.8.

## Adjacent extras (also shipped in 1.10.8)

| Item | Where | Outcome |
|---|---|---|
| Saving the plot-settings modal silently dropped `enumMap` | [plan-chart-decorations.md](plan-chart-decorations.md) §4.3 | **Fixed** — Save keeps `enumMap` on the draft |
| `buildFilteredPlotFileDataForFields` used `forEachNodeAfterFilter` (no sort) | [plan-data-export.md](plan-data-export.md) §5 | **Fixed** — plot-from-grid honors filter and sort |
