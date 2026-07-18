# Interactive export plan

Turn VSPlotter exports from static PNG-heavy snapshots into portable, self-contained interactive HTML — with a size-aware default and a static fallback for print/CI.

## Decisions (locked)

| Topic | Decision |
|---|---|
| Default mode | **Size-aware**: prefer **interactive** when estimated size is reasonable; otherwise default to **static** and **warn** if the user still picks interactive |
| Grid in browser | **Lightweight sortable/filterable table** (not full AG Grid) |
| Data | **Embed rendered widget snapshots** (what you see), not re-read CSVs from disk |
| Print | Interactive HTML includes a **Print / Save as PDF** button (`window.print()`) plus print CSS |
| Manifest | Single format: **`version: 2`** as the first (and only) version — no v1 compatibility path; update all builders, parsers, fixtures, and templates to `2` |

## Current state

| Surface | Today | Interactive? |
|---|---|---|
| **Chart panel** | Copy / Save as **PNG** only (`media/chart.html`) | No |
| **Dashboard** | Self-contained **HTML**, but charts → PNG `<img>`, grids → static tables (`media/dashboard.js` `flattenAndSerialize`) | No in the browser; only “Re-open live” inside VS Code via embedded manifest |

Dashboard export already produces HTML + an embedded manifest (`application/vnd.vsplotter.dashboard+json`). The intentional gap is that the browser file is a **print/PDF snapshot**, not a live viewer.

## Goal

Make the default export a **portable, self-contained interactive HTML** file that opens in any browser with:

- Zoom / pan / legend / tooltips on charts (uPlot)
- Sortable / filterable grids (lightweight table)
- Same report header / verdict / multi-file scope behavior
- A **Print** control for browser → PDF
- **Static / print** mode kept for oversized exports, explicit PDF fidelity, and CI

## Architecture

Reuse the existing export shell (`handleExport` → assemble → save dialog / `exportDashboardTo`) and branch before `flattenAndSerialize`.

```mermaid
flowchart TB
  A[Export trigger] --> B[Estimate interactive size]
  B --> C{Size OK?}
  C -->|yes| D[Default: Interactive]
  C -->|no| E[Default: Static + note size]
  D --> F[User confirms / overrides]
  E --> F
  F -->|interactive oversized| G[Warn then continue]
  F -->|interactive| H[Serialize plot/grid payloads]
  H --> I[assembleInteractiveDocument]
  I --> J[Inline uPlot + export-runtime + data]
  J --> K[.html with Print button]
  F -->|static| L[flattenAndSerialize PNGs + tables]
  L --> M[assembleDocument - current]
  M --> K
  K --> N[Browser: interact or Print]
  K --> O[VS Code: Re-open live via manifest v2]
```

## Size-aware default

Before writing the file:

1. Estimate interactive payload size (series data + table rows + inlined uPlot/CSS/runtime).
2. If under threshold (starting point: **~5–10 MB**): default pick = **Interactive HTML**.
3. If over threshold: default pick = **Static (print/PDF)**; show a note like “Interactive would be ~X MB”.
4. If the user still selects Interactive when oversized: confirm with a warning (“Large file (~X MB). Continue?”).

Same rule for `exportDashboardTo`: omit `format` → size-aware default; explicit `format: "interactive" | "static"` always wins (CI can force static).

## Manifest (`version: 2`)

The manifest is the small JSON blob embedded in exported `.html` so VS Code can:

- Recognize “this is a VSPlotter export”
- Offer **Re-open live** (reload against source CSVs) vs open in browser
- Carry `mode: "interactive" | "static"` and dashboard def / files / params

Because export is unreleased as a shipped format baseline for this work:

- Use **`version: 2` only** — no dual-version or migration path
- Update TypeScript types, builders, parsers, tests, fixtures, and any templates that embed a manifest to `2`
- Interactive vs static is a field on the same manifest, not a separate generation

## Print support

Interactive exports include:

- Toolbar **Print / Save as PDF** → `window.print()`
- `@media print` CSS so chrome hides and charts/tables paginate cleanly

Keep **Static mode** as the dedicated “flatten charts to PNG” path for maximum print fidelity and CI snapshots. Interactive + Print covers the common “open in browser → PDF” flow without forcing a second export.

## Phased work

### Phase 1 — Interactive dashboard export (first slice)

1. **Capture live widget state instead of bitmaps**
   - Plots (`plotCharts`): serialize `u.data`, sanitized opts (series/axes/scales/legend/cursor), host size, title
   - Grids (`gridInstances`): headers + rows after filter/sort + enough column metadata for a light table
   - Stats / checks / markdown / events: keep cloned HTML

2. **`assembleInteractiveDocument`**
   - Header, verdict, Print button, print CSS
   - Placeholder hosts (`data-vsp-plot`, `data-vsp-grid`) instead of `<img>` / static tables
   - Inline `uPlot.iife.min.js`, `uPlot.min.css`, lightweight table runtime, `export-runtime.js`
   - Embed manifest **`version: 2`** with `mode`

3. **UX**
   - Toolbar **Export** → size-aware default; warn on large interactive
   - `exportDashboardTo` optional `format: "interactive" | "static"`
   - Update button tooltip, README, `docs/html-dashboards.md`

4. **Tests**
   - Interactive HTML contains uPlot bootstrap + plot data (not only `export-plot-img`)
   - Manifest v2 parse / re-open live
   - GUI regression: interactive markers; static path still covered for print/CI

**Touch points:** `media/dashboard.js`, new `media/export-runtime.js`, `src/dashboard.ts`, `src/extension.ts`, docs, CHANGELOG, tests/fixtures/templates.

### Phase 2 — Interactive chart-panel export

1. Add **Export interactive HTML** beside Copy / Save PNG in `media/chart.html`
2. Serialize single/multi-subplot uPlot state with the same runtime as Phase 1
3. Same size-aware default
4. Keep PNG + clipboard (fix broken clipboard fallback while touching this: host currently ignores `dataUrl`)

### Phase 3 — Polish

- Tune size threshold; downsample banner when capped (`maxPlotPoints`-aware)
- Theme toggle (dark/light) in exported file
- File-size progress for multi-file “all” interactive exports
- Optional zip of HTML + assets only if inlining becomes too large (prefer single-file first)

## Risks

- **File size:** large series + many plots can produce multi‑MB HTML — size-aware default + warn mitigates
- **Opts fidelity:** sanitize opts subset; skip non-serializable hooks/plugins
- **JS-hook custom canvases:** may not remount — document static-fallback only
- **CI/tests:** `exportDashboardTo` is a render-complete harness — allow forcing `format: "static"` so interactive default does not break screenshot/export size assumptions

## First slice to ship

Phase 1: size-aware Export default, embedded data, light tables, Print button on interactive HTML, static fallback preserved, manifest `version: 2` everywhere, docs/tests updated.
