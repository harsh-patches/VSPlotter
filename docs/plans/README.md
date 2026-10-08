# Implementation plans

Handoff specs that shipped in **1.10.8**. Kept for diagnosis notes; do not re-implement.

## Proposed (not implemented)

| Plan | Status | Scope |
|---|---|---|
| [desktop/00-executive-summary.md](desktop/00-executive-summary.md) | **proposal** | Human-readable summary of the desktop-capabilities trade study |
| [desktop/01-trade-study-and-implementation-plan.md](desktop/01-trade-study-and-implementation-plan.md) | **proposal** | Agent handoff: repository findings, alternatives, weighted study, recommended two-tier architecture (VS Code floating windows + loopback service/browser windows), work packages WP-001…024 |
| [desktop/02-decision-register.md](desktop/02-decision-register.md) | **proposal** | Decisions, owner approvals (`OWN-*`), assumptions, unresolved questions, risks |
| [desktop/03-revision-package-manager.md](desktop/03-revision-package-manager.md) | **current** | 2026-10-08 rescore: a Cargo-installed desktop executable is allowed outside the VSIX; the September hybrid stays the default build |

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
- **Versioning**: run the release check in [AGENTS.md](../../AGENTS.md#versioning) *before* editing `CHANGELOG.md`. `## [1.10.8]` is the in-progress release until `v1.10.8` is tagged — merge new bullets into that section; do not bump again and do not add a second heading.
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
