# Implementation plans

Handoff specs for planned work. Each plan is self-contained: an agent can be pointed at **one** file and implement it end to end without reading the others.

## Implementation order (2026-09-03)

1. **Fixes first** — [`docs/fix-plan-2026-09.md`](../fix-plan-2026-09.md) (dashboard binding, grid formula chaining, tree refresh, sections TOC). Do not start the feature plans until that work is in.
2. **Then decorations + CSV export** — the two active rows below. They still share no symbols; either order is fine after the fix plan.
3. **Decimation shipped (extended)** — [`plan-plot-decimation.md`](plan-plot-decimation.md). Large files keep the series on the host and re-decimate the zoom window instead of shipping every point to the webview.

| Plan | Status | Outcome | Depends on |
|---|---|---|---|
| [plan-chart-decorations.md](plan-chart-decorations.md) | **done** | Limit corridors, sigma bands, reference lines, and annotations on standalone chart panels (IDE + CLI), authored from a new **Decorations** tab. Target **dashboard feature parity** where possible (expression annotations via the existing host evaluator). | none (after fixes) |
| [plan-data-export.md](plan-data-export.md) | **done** | **Copy / Save visible data as CSV** from chart panels (current zoom window) and grid panels (filtered, sorted, derived columns included) | none (after fixes) |
| [plan-plot-decimation.md](plan-plot-decimation.md) | **done** | Shared min/max envelope, default standalone point budget, host zoom RPC for large files | none |

Decorations and export touch overlapping files (`media/chart.html`, `src/extension.ts`, `src/vsplotter.ts`) but no shared symbols. If implemented in parallel after the fix plan, expect merge conflicts only in the chart toolbar markup (`#export-toolbar`) and the chart message switch in `src/extension.ts`.

## Conventions that apply to every plan

- **Commits**: short imperative subjects, one commit per logical change, varied leading verbs. See [AGENTS.md](../../AGENTS.md#commit-messages).
- **Versioning**: run the release check in [AGENTS.md](../../AGENTS.md#versioning) *before* editing `CHANGELOG.md`. `## [1.10.8]` is already open on `feat/v1.10.8_updates` — merge new bullets into that section; do not bump again and do not add a second heading.
- **Build / lint / test**: `npm run compile`, `npm run lint`, `xvfb-run -a npm run test`. See [AGENTS.md](../../AGENTS.md#key-commands).
- **GUI evidence**: every plan lists the screenshots to capture. Production path and naming are in [agent-gui-regression.md](../agent-gui-regression.md).
- **CLI parity**: the CLI renders the *same* `media/` files as the IDE. Any new `media/*.js` must be added to the copy list in the relevant `src/cli/emit*.ts`, or offline HTML breaks with a 404 and a silent feature regression.

## Background

These plans came out of a gap analysis of the chart/grid interaction surface against the dashboard feature set. Decorations, CSV export, and min/max plot decimation (host zoom RPC for large files) all shipped in 1.10.8.

## Adjacent extras (do not fold into the main features)

Called out in the plans as separate commits or out of scope. Confirm before touching:

| Item | Where | Decision |
|---|---|---|
| Saving the plot-settings modal silently drops `enumMap` (`draftOut` never copies it) | [plan-chart-decorations.md](plan-chart-decorations.md) §4.3 | **Fix in its own commit** when implementing decorations — not part of the Decorations tab changelog line |
| `buildFilteredPlotFileDataForFields` uses `forEachNodeAfterFilter` (no sort) | [plan-data-export.md](plan-data-export.md) §5 | **Fix** — honor filter *and* sort when plotting from the grid |
