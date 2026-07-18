# Handoff: dashboard-standalone (L2) — planning brief

**Audience:** next agent — produce a **detailed implementation plan** (not code yet), then implement only after the plan is reviewed.

**Related (already shipped / in flight):** interactive IDE export — [`docs/interactive-export-plan.md`](interactive-export-plan.md), [`docs/interactive-export-handoff.md`](interactive-export-handoff.md), MR work on `cursor/interactive-export-53f7`. That path is **IDE snapshot export**. This brief is a **different product**: CI/browser-first standalone dashboards.

---

## Mission (user intent)

Provide a way to **deploy dashboards automatically from pipeline jobs** where:

- End users **never open VS Code** — only a **browser**
- CI **binds a template + run data** and publishes HTML (Pages / artifacts / S3)
- Runtime should be **lightweight**, analogous to how **`plot-standalone.js`** works outside the extension

Chosen approach: **Option L2 — `dashboard-standalone`**, same *pattern* as plot-standalone (dual environment, data injected by the host environment), **not** headless full VS Code (L3), and **not** only frozen export snapshots (L1) as the long-term deploy path.

---

## Locked decisions (do not reopen in planning)

| # | Decision |
|---|---|
| 1 | **L2 standalone dashboard runtime** in the browser; CI prepares data + shell HTML |
| 2 | **New sibling entrypoint** (`dashboard-standalone.js` + shell HTML) — do **not** bolt this onto the 4k-line `media/plot-standalone.js` |
| 3 | **MVP template: Gate Card** (`media/data/dashboards/templates/gate-card.html`) — checks + annotated plots, `per-file`, bundled `runs/run_001.csv` |
| 4 | **Parse data in the packer (Node/CI)**, not in the browser, for the MVP (emit columnar/table JSON) |
| 5 | **Authoring stays in VS Code** for humans; CI **binds + deploys**, does not require QuickPicks / workbench |
| 6 | **Interactive IDE export** remains separate (snapshot of “what I see”); standalone is **data-bound template deploy** |
| 7 | Share mount helpers with interactive export where cheap (uPlot remount, print chrome, light tables later) — do not force CI through `exportDashboardTo` |

---

## Problem framing

```
Today:
  Human in VS Code → open dashboard → (optional) Export HTML → browser

Wanted:
  Pipeline → pack(template, CSVs, report meta) → artifact HTML → browser only
```

`dashboard.js` is VS Code–only (`acquireVsCodeApi` + `dashRequest` RPC for `plot` / tables / etc.).  
`plot-standalone.js` already demonstrates dual-runtime: VS Code messages **or** local/browser setup.

Standalone dashboards need the browser half of that pattern for the dashboard surface.

---

## Analogy to plot-standalone (keep this crisp in the plan)

| | `plot-standalone.js` | Proposed `dashboard-standalone.js` |
|---|---|---|
| VS Code | host posts `createPlot` / grid data | host still uses current `dashboard.js` + RPC (unchanged initially) |
| Browser | file input / sample data / local parse | load **pre-packed** def + tables (no file picker required for CI artifacts) |
| Shared | one script, env detection | one dashboard client core + thin adapters |
| CI | not the focus historically | **primary** consumer of browser mode |

**Important:** Browser mode for dashboards should prioritize **pre-packed artifacts** (CI), not a full CSV file picker on day one (optional later, like plot-standalone’s browse UI).

---

## MVP scope (Gate Card–shaped)

### In scope for v1

- HTML template dashboards that use **`vsp-check`**, **`vsp-plot`**, static HTML/CSS (Gate Card recipe cards)
- Manifest fields: `title`, `mode: "per-file"`, `x`, `files` (rewritten to packed table keys), optional `report`
- Client-side: evaluate checks, mount uPlot plots with limits/annotations **as Gate Card needs**
- Verdict / pass-warn-fail styling already driven by check DOM + CSS `:has(...)` in the template
- **Packer script** (Node): template + CSV paths + report metadata → deployable folder or single HTML
- Docs: how to run packer in GitLab CI and open the result in a browser
- Golden test: pack Gate Card against bundled `run_001.csv`, assert HTML contains expected markers / check outcome

### Explicitly out of scope for v1

- JS `hook` dashboards
- Custom format converters inside the browser (CI must preconvert)
- Full AG Grid in standalone (use light table only if a later template needs grid; Gate Card does not)
- `aggregate` / `both` / `sections` / `composite` / baseline compare
- Toolbar params, Live refresh, Open in Grid, IDE Export from standalone
- Replacing or merging into `plot-standalone.js`
- Headless VS Code / Xvfb as the deploy path (may remain for IDE export CI only)

### Stretch (plan may mention, not require for MVP)

- `run-report.html` (adds events/grid/stats) as second template
- Single-file inlined artifact vs folder (`index.html` + `data.json`)
- Optional browser file picker for local demos (plot-standalone parity)

---

## Suggested architecture (for the planner to refine)

```
scripts/pack-dashboard.mjs          # CI entry (Node, no Electron)
  inputs:  --template gate-card | path/to.html
           --files a.csv b.csv
           --report-run-id … --out dir/
  steps:   read template HTML + embedded manifest
           parse CSVs → tables { key: { headers, rows or columnar } }
           rewrite file refs to table keys
           emit index.html + data payload (embed or sibling JSON)
           copy/inline: uPlot, dashboard-analysis, dashboard-standalone, CSS

media/dashboard-standalone.js       # browser runtime
  - detect: no acquireVsCodeApi (or explicit standalone flag)
  - read def + tables from script tags / fetch sibling JSON
  - local data provider replacing dashRequest for: table, plot series build
  - reuse factored render helpers from dashboard.js (or shared module)

media/dashboard.js                  # IDE path stays; gradually import shared core
media/export-runtime.js             # IDE interactive export only; share uPlot mount utils if useful
```

### Data provider contract (sketch — planner should nail exact JSON)

```json
{
  "version": 1,
  "def": {
    "title": "Gate Card",
    "mode": "per-file",
    "x": "Time",
    "files": ["run_001.csv"],
    "report": { "runId": "abc1234" }
  },
  "tables": {
    "run_001.csv": {
      "headers": ["Time", "Temp", "..."],
      "rows": [ { "Time": 0, "Temp": 1.2 } ]
    }
  },
  "htmlBody": "<!-- optional if shell wraps external body -->"
}
```

Planner should decide:

- Row-oriented vs columnar (columnar closer to uPlot; rows closer to current grid export)
- Whether template HTML body is embedded whole or referenced
- How `{{EXTENSION}}` sample paths are resolved at pack time

### Runtime responsibilities

| Concern | Packer (CI/Node) | Standalone (browser) |
|---|---|---|
| CSV/Parquet/HDF5 → table | yes | no |
| Template CSS / recipe markup | copy through | render as DOM |
| Check / limit evaluation | optional precompute | **yes** (keep live interactivity) |
| uPlot mount | no | yes |
| `api.load` / disk | yes (read files) | in-memory tables only |

---

## Relationship to interactive export (avoid confusion)

| | Interactive export (IDE) | dashboard-standalone (this) |
|---|---|---|
| Trigger | Export button / `exportDashboardTo` | `pack-dashboard` in CI |
| Data | Snapshot of rendered widgets | Fresh bind from source files at pack time |
| Goal | Share what you see | Deploy a template for a run |
| VS Code required at build | Yes (today) | **No** |
| Consumer | Browser | Browser |

Plans should **reuse** small pieces (uPlot sanitize/mount, print button, light tables) but **not** make standalone a wrapper around `exportDashboardTo`.

---

## Key files to read before planning

| Path | Why |
|---|---|
| `media/plot-standalone.js` | Env detection + `setupLocalDocument` pattern (`isVsCodeEnvironment`) |
| `media/dashboard.js` | HTML tag upgrade (`vsp-*`), `request()` RPC kinds, plot/check render |
| `media/dashboard-analysis.js` | Client analysis helpers (already browser-usable) |
| `media/dashboard.html` | IDE shell / CSP / script order |
| `media/data/dashboards/templates/gate-card.html` | MVP template |
| `media/data/dashboards/templates/index.json` | Template ids |
| `media/data/dashboards/runs/run_001.csv` | MVP data |
| `media/export-runtime.js` | Existing offline uPlot/table mount (steal ideas, don’t conflate products) |
| `src/dashboard.ts` | Def validation, embedded manifest parse |
| `docs/html-dashboards.md` | Authoring semantics for Gate / checks / plots |
| `docs/interactive-export-plan.md` | What export already covers |

---

## Repo / git context (update when picking up)

| Item | Value at authoring time |
|---|---|
| Branch with export work | `cursor/interactive-export-53f7` (may be merged; re-check) |
| Preferred base for new work | `feat/add-dashboards` or current default integration branch |
| Version | `1.10.0` in-progress (unreleased vs `v1.9.0`) — merge CHANGELOG, don’t bump unless release rules say so |
| This document | `docs/dashboard-standalone-handoff.md` |

Follow [`AGENTS.md`](../AGENTS.md): compile / lint / `xvfb-run -a npm run test`; update README + `docs/html-dashboards.md` when user-facing.

---

## Deliverable expected from the next agent (phase 0)

Produce a **detailed plan** document (e.g. `docs/dashboard-standalone-plan.md`) that includes:

1. **Goals / non-goals** (refined from this brief)
2. **MVP user journey** — one GitLab job sketch + local `node scripts/pack-dashboard.mjs …` example using Gate Card + `run_001.csv`
3. **Module breakdown** — what moves out of `dashboard.js`, new files, public packer CLI flags
4. **Exact artifact format** — single-file vs multi-file; script MIME types; schema for packed JSON
5. **Parity matrix** — Gate Card features vs IDE dashboard (must / defer)
6. **Testing strategy** — unit tests for packer + DOM/runtime smoke without full VS Code if possible; optional GUI later
7. **Docs updates** — new section in `html-dashboards.md` (“Deploy without VS Code”)
8. **Phased milestones** — MVP Gate Card → Run Report → optional picker / more modes
9. **Risks** — expression sandbox, path keys, large CSV size, CSS `:has` / vscode theme vars in plain browser
10. **Open questions** — list any blockers that need a human decision (with recommendation)

**Stop after the plan** unless the user explicitly says to implement.

---

## Open questions for the planner (with starter recommendations)

| Question | Recommendation |
|---|---|
| Single-file or folder for MVP? | **Folder** (`index.html` + `data.json`) for debuggability; optional `--inline` later |
| Row vs columnar tables? | **Rows** for MVP (matches template/grid mental model); columnar optimization later |
| Where does check eval run? | **Browser** via existing analysis helpers so the page stays “live” |
| Theme vars (`--vscode-*`)? | Provide a small **fallback theme CSS** in the standalone shell for non-VS Code |
| Should packer live in `scripts/` or a tiny package? | `scripts/pack-dashboard.mjs` + shared parse from `out/` or a thin TS module compiled for Node |
| Reuse interactive export runtime? | Share **utilities** only; keep `export-runtime.js` focused on IDE snapshots |

---

## Success criteria (for the eventual implementation)

- [ ] `node scripts/pack-dashboard.mjs --template gate-card --files <run.csv> --out <dir>` produces browser-openable output with **no VS Code**
- [ ] Opening `index.html` locally (or via simple static server) shows Gate Card checks + plots against that run
- [ ] CI can upload `out/` as artifacts / Pages without Xvfb
- [ ] IDE dashboard path for Gate Card still works unchanged
- [ ] Docs explain the deploy flow clearly
- [ ] Plan called out what was deferred (hooks, composite, AG Grid, etc.)

---

## Conversation provenance

User wanted automatic dashboard deploy from pipelines where consumers only use a browser. Brainstorm rejected “create in IDE” as the center; chose **L2 dashboard-standalone** analogous to plot-standalone; MVP minimized around **Gate Card**; parse-in-CI; don’t extend `plot-standalone.js` itself. Interactive export remains a separate IDE feature.
