# VSPlotter CLI — plan (implemented baseline)

Status: **baseline implemented** on the `vsplotter` Node CLI (`out/cli.js`). See user guide: [`cli.md`](cli.md).

## Decision: no pack-dashboard

Do **not** ship Bash `pack-dashboard.sh`. Offline HTML and headless checks are owned by the Node CLI so they call the same TypeScript engine as the extension.

## Shipped (through 1.10.8)

- `vsplotter plot|grid|dash` → offline HTML folders
- `vsplotter dash --check` → limits/timing/`expr` gates via `dashboard.ts` + `parseFile`
- `vsplotter plot|grid|dash --pdf` via system Chrome/Chromium/Edge
- Prebuilt dashboard plot payloads (`__VSPLOTTER_CLI_PLOT_CACHE__`)
- `vsplotter serve` for sidecar **Plot Selected** (1.10.8)
- Large-file `grid-chunks/` sidecars, plot point budget, dashboard size-gate (1.10.8)
- vscode stub for Node import of `vsplotter.ts`
- Docs + [`examples/cli/`](../examples/cli/)

## Deferred

- Hook-only dashboard emit / check in Node (still IDE-only)
- Headless PNG as a first-class CLI flag (plot **Save as PNG** already downloads in the browser; PDF is shipped)
- Optional native binaries per OS/arch
