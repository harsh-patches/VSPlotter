# Local agent handoff: interactive export

Use this document to implement the plan without re-deriving product decisions. Canonical product plan: [`docs/interactive-export-plan.md`](interactive-export-plan.md).

## Mission

Implement **Phase 1** (interactive dashboard export) of the interactive export plan. Do **not** start Phase 2/3 unless Phase 1 is done and tests/docs are green.

**Outcome:** Dashboard **Export** produces a self-contained interactive HTML file by default when size is reasonable; otherwise defaults to today’s static flatten-to-PNG path, with a warning if the user still chooses interactive. Interactive files remount uPlot charts + lightweight tables from **embedded snapshots**, include a **Print** button, and embed manifest **`version: 2`**.

## Repo / git context (as of handoff)

| Item | Value |
|---|---|
| Branch | `feat/add-dashboards` |
| `package.json` version | `1.10.0` (**not** tagged — latest tag is `v1.9.0`) |
| Versioning rule | **Do not bump** version. Merge CHANGELOG bullets into existing `## [1.10.0]`. |
| Already created locally | `docs/interactive-export-plan.md` (untracked until committed) |
| Implementation status | **Not started** — only planning docs exist |

### AGENTS.md reminders

- Build: `npm run compile` · Lint: `npm run lint` · Test: `xvfb-run -a npm run test`
- User-facing features → update `README.md` + `docs/html-dashboards.md`
- Dashboards docs live in `docs/html-dashboards.md`
- Commit subjects: short imperative, vary the verb (not “Enhance …”)
- After screenshot/regression PNG work: link PNGs in the final response and ask for visual review

## Locked product decisions (do not reopen)

1. **Size-aware default** — prefer interactive when estimated size is OK; else default static and **warn** if interactive is still selected.
2. **Grid in browser** — lightweight sortable/filterable table (**not** AG Grid Community in the export).
3. **Data** — embed **rendered widget snapshots** (live `u.data` / filtered grid rows), not re-parse CSVs from disk.
4. **Print** — interactive HTML gets **Print / Save as PDF** (`window.print()`) + print CSS. Keep static flatten path for PDF fidelity / CI.
5. **Manifest** — **`version: 2` only**. No v1 compatibility. Update types, parsers, tests, fixtures. Interactive vs static = `mode` field on the same manifest.

Suggested size threshold to start: **~8 MB** estimated interactive payload (tune later; document the constant).

## Current export pipeline (what you are changing)

### Dashboard (primary)

```
Export btn / vsplotter.exportDashboard / vsplotter.exportDashboardTo
  → promptAndExportDashboard (scope pick)  [src/extension.ts]
  → postMessage exportDashboard { scope }
  → handleExport(scope)                    [media/dashboard.js ~3573]
  → flattenAndSerialize → PNG <img> + static tables
  → assembleDocument(bodyHtml)             [embeds manifest version: 1 today]
  → postMessage exportDashboardHtml
  → saveExportedDashboardHtml
```

Key symbols today:

| Location | Role |
|---|---|
| `media/dashboard.js` | `handleExport`, `flattenAndSerialize`, `plotHostToImg`, `assembleDocument`, `buildManifestScript`, `captureAllFileSections` |
| `media/export-uplot.js` | `VSPlotterExportUPlot.exportUPlotToCanvas` (static path — keep) |
| `media/dashboard.html` | Export toolbar button |
| `src/extension.ts` | `promptAndExportDashboard`, `saveExportedDashboardHtml`, `exportDashboard` / `exportDashboardTo` |
| `src/panelRegistry.ts` | `pendingExportOutputPath`, `pendingExportScope` |
| `src/dashboard.ts` | `ExportedDashboardManifest` (`version: 1` today), parse/build helpers |

Live state available at export time in the webview:

- `plotCharts[]` — `{ host, chart }` uPlot instances (`chart` has `.data`, opts)
- `gridInstances[]` — AG Grid APIs (already used for filter/sort snapshot)
- `payload` — dashboard def/files/report/params
- `paramValues`, `checkRollup`

### Chart panel (Phase 2 — out of scope for first PR unless Phase 1 is done)

- PNG only: `media/chart.html` `copyChartToClipboard` / `saveChartAsPng`
- Host clipboard fallback is **broken** (`copyChartToClipboard` case ignores `dataUrl` — fix in Phase 2)

## Implementation checklist (Phase 1)

### 1. Manifest → version 2

- [ ] `ExportedDashboardManifest` in `src/dashboard.ts`: `version: 2`; add `mode?: 'interactive' | 'static'`
- [ ] Builders/parsers: accept/emit only `2` (reject or ignore `1` — no dual path needed)
- [ ] `media/dashboard.js` `buildManifestScript`: emit `version: 2` + `mode`
- [ ] Update `src/test/dashboard.test.ts` assertions (`version` 1 → 2)
- [ ] Search repo for `version: 1` / manifest fixtures and update

### 2. New interactive runtime

- [ ] Add `media/export-runtime.js` (IIFE) that on `DOMContentLoaded`:
  - Finds `[data-vsp-plot]` / `[data-vsp-grid]` (or equivalent)
  - Reads embedded JSON payload(s)
  - Mounts `uPlot` with sanitized opts + data
  - Mounts lightweight table (column header click sort + simple text filter)
  - Wires **Print** button → `window.print()`
- [ ] Keep runtime dependency-free beyond inlined uPlot

### 3. Serialize + assemble interactive HTML

In `media/dashboard.js` (prefer shared helpers; avoid duplicating uPlot opt sanitization later for charts):

- [ ] `estimateInteractiveExportBytes()` — rough size of series + rows + inlined assets
- [ ] `serializeInteractiveBody(scope)` — clone layout like flatten, but replace plots/grids with placeholders + JSON, **not** PNG/tables
- [ ] `assembleInteractiveDocument(bodyHtml, assets)` — inline:
  - `media/lib/uPlot.iife.min.js`
  - `media/lib/uPlot.min.css`
  - `export-runtime.js`
  - dashboard/export CSS + print rules
  - Print toolbar button
  - manifest `version: 2`, `mode: 'interactive'`
- [ ] Keep existing `flattenAndSerialize` / `assembleDocument` for `mode: 'static'`
- [ ] Sanitize plot opts: series, axes, scales, legend, cursor; strip functions/hooks that won’t survive JSON

**Inlining assets:** webview cannot `fetch` extension files freely the same way as the host. Prefer one of:

- Host reads asset files and posts them into the webview before assemble, **or**
- Host assembles the final HTML from a body + payload message (webview sends structured JSON; extension wraps with inlined libs)

Prefer **host-side final assembly** if inlining from the webview is awkward (extension has `fs` + `context.extensionPath`). Either way, the saved file must be **offline single-file**.

### 4. UX: format pick + size-aware default

Extend the export flow (after or combined with existing scope pick):

1. Webview or host estimates interactive size (host can estimate after receiving a payload message).
2. Quick pick options:
   - **Interactive HTML** — default when size ≤ threshold
   - **Static (print/PDF)** — default when size > threshold; description includes “Interactive would be ~X MB”
3. If user picks Interactive while oversized → `showWarningMessage` modal confirm.

Message protocol sketch (adapt as needed):

```
webview → requestExportOptions { estimatedInteractiveBytes, … }
host    → exportDashboard { scope, format: 'interactive' | 'static' }
webview → exportDashboardHtml { html, suggestedName }           // static, or fully assembled
     or → exportDashboardInteractive { bodyHtml, payload, … } // if host assembles
```

### 5. `exportDashboardTo` CI API

- [ ] Extend args: `{ name, output, scope?, format?: 'interactive' | 'static' }`
- [ ] Omit `format` → size-aware default
- [ ] **GUI regression tests** (`src/test/guiRegression.screenshots.test.ts`, `formatDemo.screenshots.test.ts`) should pass **`format: 'static'`** so harness size/string assertions stay stable unless you intentionally update them for interactive markers

### 6. Docs + CHANGELOG

- [ ] `README.md` — Export bullet: interactive default + static fallback + Print
- [ ] `docs/html-dashboards.md` — Export section rewrite (mode, size warning, `format` on `exportDashboardTo`, Print button, limitations for JS-hook custom canvases)
- [ ] `CHANGELOG.md` under `## [1.10.0]` — merge bullets (no new version heading)
- [ ] Keep `docs/interactive-export-plan.md` (commit it)

### 7. Tests

- [ ] Unit: manifest v2 round-trip; `mode` field
- [ ] Unit or integration: interactive HTML contains uPlot bootstrap + plot data markers; static path still has `export-plot-img` when forced
- [ ] Update GUI regression to force static **or** assert interactive markers if you change the harness
- [ ] `npm run compile` + `npm run lint` + `xvfb-run -a npm run test`

## Out of scope for Phase 1

- Chart panel interactive HTML (Phase 2)
- Theme toggle, zip packaging, downsample banner polish (Phase 3)
- Replacing PNG chart toolbar actions
- Embedding full AG Grid in exports

## Suggested implementation order

1. Manifest v2 types/tests (small, unblocks everything)
2. Serialization helpers + static path still works with `mode: 'static'`
3. `export-runtime.js` + assemble interactive document (host or webview)
4. Size estimate + Export UX / `exportDashboardTo.format`
5. Point GUI tests at `format: 'static'`
6. Docs + CHANGELOG
7. Full test run

## Pitfalls

- **Don’t break** `exportDashboardTo` as render-complete signal for screenshot tests.
- Multi-file `scope: 'all'` mutates the live file switcher today — preserve restore behavior for both formats.
- Escape `</script>` in embedded JSON (`<` → `\u003c`) like current `buildManifestScript`.
- Large TypedArrays / series: `JSON.stringify` on full `u.data` — estimate size **before** full stringify if possible (row×col×bytes heuristic).
- CSP / offline: no CDN URLs in exported HTML.
- JS-hook non-uPlot canvases: fall back to PNG or placeholder; document limitation.

## Commands

```bash
npm install          # if needed
npm run compile
npm run lint
xvfb-run -a npm run test
```

## Done criteria (Phase 1)

- [ ] Exporting a sample dashboard yields interactive HTML that zooms/pans in a normal browser
- [ ] Oversized estimate defaults to static and warns on interactive override
- [ ] Static format still works and is used by CI/screenshot export calls
- [ ] Print button works on interactive export
- [ ] Manifest is `version: 2`; Re-open live still works in VS Code
- [ ] README + html-dashboards.md + CHANGELOG updated; no version bump
- [ ] Compile, lint, tests pass

## Conversation provenance

Planned in Cursor cloud agent “Interactive export plan”. Decisions refined with the user: size-aware default, light tables, embedded data, Print button yes, manifest v2-only (unreleased — no v1 compat). User then asked to implement locally and to export this handoff for a local agent takeover.
