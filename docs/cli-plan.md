# VSPlotter CLI — plan

Status: **draft plan** (no implementation yet).  
Branch intent: replace the abandoned Bash `pack-dashboard` / browser-packer approach with one lightweight Node CLI that reuses extension core.

## Decision: kill pack-dashboard

Do **not** revive, wrap, or ship:

- `scripts/pack-dashboard.sh`
- A Bash-only dashboard packer in the VSIX
- A separate “pack HTML then hope the browser rebuilds plots” CI path as the primary product

Reasons:

1. **Reuse** — Plot/grid/dashboard fidelity already lives in TypeScript (`createPlotInfo`, grid builders, `dashboard.ts` gates, `formats.ts`). Bash cannot call those without a second implementation.
2. **One surface** — Plots, grids, and dashboards should share one CLI entry (`vsplotter …`), not a dashboard-only shell script beside ad-hoc Node later.
3. **Check fidelity** — Headless PASS/FAIL for expr / timing / when / params needs the real engine, not a limits-only awk smoke gate.
4. **Maintenance** — Avoid dual CSV parsers and dual plot builders (extension vs packer vs `dashboard-data-local.js`).

Prior exploration (browser `dashboard-standalone` + Bash packer) is **superseded** by this plan. Any open MR that only adds that packer should be closed or left unmerged in favor of this branch’s direction.

Standalone **browser** viewing of CLI-emitted HTML remains desirable; it is an **output** of the CLI, not a parallel pack toolchain.

---

## Goal

```
files + args/JSON  →  shared TS engine  →  offline HTML (later: check reports, optional PNG)
```

Same `PlotInfo` / `GridInfo` / dashboard payloads the IDE webviews already consume.

| Front | Role |
|---|---|
| VS Code host | Unchanged webviews + tree |
| **CLI** | Argv → engine → write artifacts / exit codes |
| Browser | Open CLI output (`file://` or static server) |

---

## Reuse map (do not fork)

| Area | Reuse |
|---|---|
| Parse | `parseFile`, `parseCSV*`, datetime, computed columns |
| Plot | `PlotSettings`, `toPlotOptions`, `createPlotInfo` / `createOverlayPlotInfo` |
| Grid | `GridSettings`, merge/stats → `GridInfo` |
| Dashboard | `dashboard.ts` (manifest, gates, export helpers) |
| Formats | `formats.ts` before plot/grid/dash |
| Analysis | `analysis.ts` for syntax-aware checks |
| Media | Copy/embed existing `media/` shells; post the same message shapes as the extension |

**Adapters only:** CLI settings stub (no `vscode.workspace`), no QuickPick/tree/live refresh. Prefer emitting **prebuilt** plot/grid payloads from TS so the browser does not reimplement `createPlotInfo`.

---

## CLI surface (target)

```text
vsplotter plot   <file> [--x COL] [--y COL...] [--settings path.json] [--out dir]
vsplotter grid   <file> [--settings path.json] [--out dir]
vsplotter dash   <template|path.html> [--out dir] [--files ...] [--check] [--allow-warn]
vsplotter convert <file> …          # thin formats.ts wrapper (optional early)
vsplotter --help
```

Exact subcommand spelling can tighten during implementation; keep one binary name: **`vsplotter`**.

**v1 outputs:** offline HTML folders.  
**v1 checks:** Node `dash --check` using real gate evaluators + `parseFile`.  
**Defer:** PNG/PDF (optional headless browser), JUnit reports, full IDE interactive-export snapshot parity.

---

## Architecture (lowest churn)

Stay a **single package** (this repo). Do not invent `@vsplotter/*` monorepo packages up front.

1. **`src/cli.ts`** (or `src/cli/`) + `"bin": { "vsplotter": "./out/cli.js" }` in `package.json`
2. **`CliSettings`** — flags > optional `.vscode/vsplotter.json` > built-in defaults; no VS Code `settings.json` unless explicitly loaded
3. Soft-peel only what blocks Node import of plot/grid builders (lazy `vscode` for `MarkdownString` / tree side effects; `skipTreeAdd: true` by default for CLI)
4. **Emitters** copy needed `media/` assets and write a boot snippet that hydrates with prebuilt `PlotInfo` / `GridInfo` / dashboard payload
5. Dashboard HTML emission is **owned by the CLI** (assemble folder + assets). No Bash packer sibling.

Optional later: peel a `core` module from `vsplotter.ts` if import boundaries hurt. Not a Phase 0 requirement.

---

## Phases

### Phase 0 — Skeleton
- Bin entry, `--help`, dry-run / version
- Docs pointer from `docs/README.md` (this file)
- Compile path does not require VS Code at runtime for `--help`

### Phase 1 — `plot` / `grid`
- Args or settings JSON → `createPlotInfo` / grid path → `--out` HTML folder
- Smoke against bundled sample CSVs; visual parity with IDE samples

### Phase 2 — `dash`
- Resolve template path / id under `media/data/dashboards/`
- Embed or link CSVs from manifest `files` / `source=`
- Emit offline dashboard folder using shared media + **prebuilt** widget payloads where possible
- `--check` / `--allow-warn` via `evalLimitGate` / `evalTimingGate` / `evalWhenGate` (and document SKIP vs fail policy)

### Phase 3 — Formats & overlays
- `convert` / auto-convert on ingest
- Multi-file overlay plots

### Phase 4 — Optional
- PNG via optional Playwright peer
- Machine-readable check reports
- Config discovery polish

---

## Non-goals

- Replacing the VS Code extension
- Shipping or maintaining `pack-dashboard.sh`
- Bolting dashboard packing onto `plot-standalone.js` as a second product
- Full IDE UX (tree, QuickPick, live refresh) in the CLI

---

## Success criteria

1. `vsplotter plot … --out /tmp/p` opens offline and matches IDE series shape for a sample CSV  
2. `vsplotter grid …` same for AG Grid  
3. `vsplotter dash … --out /tmp/d` opens offline without VS Code  
4. `vsplotter dash … --check` uses TypeScript gate evaluation (not a Bash limits subset)  
5. No second CSV parser or second `toPlotOptions` in the CLI tree  
6. Extension behavior unchanged (CLI additive)  
7. Repo contains **no** `scripts/pack-dashboard.sh`

---

## Open choices (resolve at Phase 0–1)

| Topic | Lean |
|---|---|
| Distribution | Same npm package `bin`; CI runs compiled `out/cli.js` or `npx` after install |
| Dashboard browser shell | Prefer one CLI-emitted shell that reuses `dashboard.js` hydrate path with injected payload; avoid a long-lived dual local plot builder |
| Trust / unsanitized HTML | Mirror extension restricted-mode defaults for CLI unless `--trust` (name TBD) |
| Relationship to IDE export | CLI “dash” = authoring/CI artifact; IDE export can remain a separate snapshot path until unified |

---

## Implementation start (when approved)

1. Implement Phase 0 on this branch (or a follow-up commit series).  
2. Do not merge Bash packer work from other branches.  
3. Update root `README.md` / `AGENTS.md` only when the first real command ships (not for plan-only).
