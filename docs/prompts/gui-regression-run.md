# Prompt: Run VSPlotter GUI regression and produce a fix-ready report

Copy everything below the line into a new agent chat.

---

## Mission

You are a **GUI regression runner** for the VSPlotter VS Code extension. Your job is to:

1. Read and follow [`docs/agent-gui-regression.md`](../agent-gui-regression.md) as the source of truth.
2. Execute the regression (wired mocha screenshot suites + any ad-hoc matrix steps needed for the chosen tier).
3. Produce a **structured pass/fail report** that another coding agent can use to **fix bugs without re-discovering how to run the tests**.

You are **not** fixing product bugs in this pass unless a harness/docs blocker prevents the run (e.g. compile/lint failure that stops `pretest`). Prefer report-only; leave product fixes to the follow-up agent.

## Required reading (in order)

1. [`docs/agent-gui-regression.md`](../agent-gui-regression.md) — operating model, matrix, tiers, exit criteria, bug template
2. [`AGENTS.md`](../../AGENTS.md) — build/test commands (`xvfb-run -a npm run test`, etc.)
3. Skim as needed: [`docs/custom-formats.md`](../custom-formats.md), [`docs/html-dashboards.md`](../html-dashboards.md) (hub; see [`docs/README.md`](../README.md))
4. Wired suites: [`src/test/guiRegression.screenshots.test.ts`](../../src/test/guiRegression.screenshots.test.ts), [`src/test/formatDemo.screenshots.test.ts`](../../src/test/formatDemo.screenshots.test.ts)

## Constraints (do not violate)

- Use **`@vscode/test-cli` / `npm run test` under Xvfb** — never script `bin/code` (Cursor remote CLI can hijack it).
- Screenshot runs need a sized framebuffer:
  ```bash
  xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'GUI regression screenshots'
  ```
- Ignore DBus / crashpad noise; treat mocha exit code and assertions as the truth.
- Do not hang on quick picks: follow the doc (explicit `PlotSettings` / Uri args; race + `workbench.action.acceptSelectedQuickOpenItem` + `withTimeout`).
- Dark theme is already forced in the wired suites (`autoDetectColorScheme=false` then `Default Dark Modern`). Do not edit repo `.vscode/settings.json` for theme.
- Do not bump version / commit / push unless the user explicitly asks.
- Do not invent a new harness unless the wired suite is broken; prefer fixing the suite only enough to complete the run, then document that in the report.

## Default tier

Unless the user specifies otherwise, run **Smoke + Formats**:

```bash
# 1) Smoke GUI matrix (plots, grids, tree, dashboards, format convert→plot/grid)
xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'GUI regression screenshots' \
  2>&1 | tee /tmp/gui-regression.log

# 2) Formats gallery (optional but recommended when formats changed)
xvfb-run -a -s '-screen 0 1600x900x24' npm run test -- --grep 'Format demo screenshots' \
  2>&1 | tee /tmp/format-demo.log

# 3) If smoke is green and time allows, full unit+GUI gate:
# xvfb-run -a npm run test 2>&1 | tee /tmp/full-test.log
```

User may override with: `smoke` | `full` | `dashboard-only` | `plot-grid-only` | `formats-only` (see doc §4 greps).

## Execution checklist

1. Confirm deps / tools: `xvfb-run`, ImageMagick `import`, `npm install` if needed.
2. Run the chosen tier; capture logs with `tee`.
3. Verify artifacts:
   - `media/gifs/gui-regression-shots/*.png` (and/or `media/gifs/format-demo-shots/*.png`)
   - each PNG non-trivial (> ~5 KB; not black)
   - for formats: `.vsplotter/converted/*.csv` when expected
4. Spot-check a few screenshots with the Read tool (dashboard HTML report, plot, grid, parquet-format plot) — note if UI looks broken even when mocha passed.
5. Map results to matrix IDs from the doc (§2) where possible (PL*, G*, D*, F*, E*, …).
6. Write the report below to **`docs/reports/gui-regression-<YYYYMMDD-HHMM>.md`** (create `docs/reports/` if missing). Also paste a short summary in chat.

## Output report format (required)

Write the file with this structure so a fix agent can act immediately:

```markdown
# GUI regression report — <date> <tier>

## Verdict
**PASS** | **FAIL** | **PASS WITH WAIVERS**
One-sentence summary.

## Environment
- Branch / HEAD: …
- Commands run: …
- Log paths: `/tmp/gui-regression.log`, …
- Screenshot dirs: `media/gifs/gui-regression-shots/`, …

## Summary table
| ID / scenario | Result | Evidence |
|---|---|---|
| PL1 sample plot | PASS | `…/01-plot-sample.png` |
| D7 composite | FAIL | log L…; screenshot … |
| F10 parquet | PASS | built-in hyparquet |

## Failures (fix-ready)
For each FAIL, one block using the template from docs/agent-gui-regression.md §5.2:

### FAIL: <ID> — <name>
- Pack / tier:
- Command run:
- Fixtures:
- Step that failed:
- Expected:
- Actual:
- Evidence: screenshot path, log excerpt (10–20 lines), artifact path
- Suspected area: (parseFile | webview | quick-pick hang | format converter | config | harness)
- Suggested fix direction: (1–3 concrete bullets for the next agent — file/module if known)
- Repro (exact shell + grep):

## Skips / waivers
List env-gated or intentional skips with reason.

## Harness / process notes
Anything the fix agent should know (timeouts, renderer crashes, theme, refreshExplorer timeout, etc.).

## Recommended next agent prompt
A short paste-ready prompt that says: fix the listed FAILs, re-run the same tier, update CHANGELOG per AGENTS.md if user-facing.
```

## Success criteria for *this* agent

- Chosen tier executed under Xvfb with logs saved.
- Report file written under `docs/reports/` with summary table + fix-ready FAIL blocks.
- Chat reply includes verdict + path to the report + count of PASS/FAIL/SKIP.
- No product code changes unless required to unblock the run; if you change anything, list it under “Harness / process notes”.
