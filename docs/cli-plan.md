# VSPlotter CLI — plan (implemented baseline)

Status: **baseline implemented** on the `vsplotter` Node CLI (`out/cli.js`). See user guide: [`cli.md`](cli.md).

## Decision: no pack-dashboard

Do **not** ship Bash `pack-dashboard.sh`. Offline HTML and headless checks are owned by the Node CLI so they call the same TypeScript engine as the extension.

## Shipped in baseline

- `vsplotter plot|grid|dash` → offline HTML folders
- `vsplotter dash --check` → limits/timing gates via `dashboard.ts` + `parseFile`
- vscode stub for Node import of `vsplotter.ts`
- Docs + [`examples/cli/`](../examples/cli/)

## Deferred

- Headless PNG/PDF via a browser automation driver (CLI plot **Save as PNG** already downloads in the browser)
- Hook-only dashboard emit / check in Node (still IDE-only)
- Prebuilt dashboard plot payloads (IDE-parity) instead of browser local builder
- Optional native binaries per OS/arch
