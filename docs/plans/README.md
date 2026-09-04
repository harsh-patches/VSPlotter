# Implementation plans

Handoff specs for planned work. Each plan is self-contained: an agent can be pointed at **one** file and implement it end to end without reading the others.

| Plan | Outcome | Depends on |
|---|---|---|
| [plan-chart-decorations.md](plan-chart-decorations.md) | Limit corridors, sigma bands, reference lines, and annotations on standalone chart panels (IDE + CLI), authored from a new **Decorations** tab | none |
| [plan-data-export.md](plan-data-export.md) | **Copy / Save visible data as CSV** from chart panels (current zoom window) and grid panels (filtered, sorted, derived columns included) | none |
| [plan-plot-decimation.md](plan-plot-decimation.md) | Replace spike-destroying stride sampling with a min/max envelope; add viewport-aware decimation to standalone charts | none |

The three plans touch overlapping files (`media/chart.html`, `src/extension.ts`, `src/vsplotter.ts`) but no shared symbols, so they can be implemented in any order or in parallel branches. If running in parallel, expect merge conflicts only in the chart toolbar markup (`#export-toolbar`) and the chart message switch in `src/extension.ts`.

## Conventions that apply to every plan

- **Commits**: short imperative subjects, one commit per logical change, varied leading verbs. See [AGENTS.md](../../AGENTS.md#commit-messages).
- **Versioning**: run the release check in [AGENTS.md](../../AGENTS.md#versioning) *before* editing `CHANGELOG.md`. At the time these plans were written, `package.json` is `1.10.7` and `v1.10.7` is tagged, so the first user-facing change opens a new `## [1.10.8]` section and bumps `package.json` + `package-lock.json` in both places. Re-check — that may already have happened.
- **Build / lint / test**: `npm run compile`, `npm run lint`, `xvfb-run -a npm run test`. See [AGENTS.md](../../AGENTS.md#key-commands).
- **GUI evidence**: every plan lists the screenshots to capture. Production path and naming are in [agent-gui-regression.md](../agent-gui-regression.md).
- **CLI parity**: the CLI renders the *same* `media/` files as the IDE. Any new `media/*.js` must be added to the copy list in the relevant `src/cli/emit*.ts`, or offline HTML breaks with a 404 and a silent feature regression.

## Background

These plans came out of a gap analysis of the chart/grid interaction surface against the dashboard feature set. The short version: dashboard authoring is dense, but the standalone chart and grid panels cannot annotate, cannot export data, and thin out large files with an algorithm that deletes the spikes users open the file to find.
