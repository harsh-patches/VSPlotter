# Plan — decorations on standalone chart panels

**Outcome:** a chart panel can draw limit corridors, μ±kσ bands, reference lines, and annotation markers, authored from a new **Decorations** tab in the plot-settings modal and persisted in saved plot JSON. Offline CLI plots render the same decorations. **Target dashboard feature parity** on the four decoration fields — including expression annotations — rather than a literal-only v1.

**Sequence:** implement after [`docs/fix-plan-2026-09.md`](../fix-plan-2026-09.md). Decimation is a separate follow-up; do not mix it in.

**Why:** the drawing engine already exists and ships today — `media/plot-decor.js` is loaded by `media/dashboard.js` and `media/export-runtime.js`, but never by `media/chart.html`. A chart cannot show so much as a spec limit line. This plan reuses `plot-decor.js` unchanged and adds the missing config + compute + wiring layers.

---

## 1. Design decisions

### 1.1 Compute decorations on the host, in TypeScript

`media/dashboard.js` computes its decor bundle in the webview (`computeLimitOverlays`, `computeSigmaBands`, `computeReferenceLines`) because it needs the dashboard expression sandbox and `ctx.col`. A chart has none of that.

**Decision: compute the decor bundle host-side in TypeScript and ship it inside `PlotInfo`.** The webview only calls `VSPlotterPlotDecor.buildDecorPlugins(decor)`.

This buys three things. The math already exists in TypeScript (`mean`, `std`, `min`, `max`, `median` in `src/analysis.ts`), so no logic is duplicated in JS. The result is a plain JSON object, so CLI parity is free through `serializePlotInfoForCli` in `src/cli/serialize.ts`. And the compute step becomes a pure function that unit tests can call directly, unlike the dashboard versions, which no test touches today.

Rejected: porting the `dashboard.js` compute helpers into the chart webview. It would duplicate three functions in a second place, drag `dashboard-analysis.js` into the chart page, and stay untestable.

### 1.2 `decor` is a top-level `PlotSettings` field, not part of `opts`

`opts` round-trips to `.vscode/vsplotter.json` and is handed to uPlot verbatim. uPlot plugins are functions and cannot survive JSON, and `schemas/vsplotter.json` deliberately does not declare `opts.plugins`. Decoration *config* is declarative data and belongs beside `x` / `y` / `enumMap`.

### 1.3 Annotation and limit parity with dashboards

Dashboard `annotations` may be a literal `EventPoint[]` **or** an expression string (`transitions(col("State"))`, `where(...)`, …) evaluated in the sandbox. Charts have no webview sandbox, but the host already evaluates the same language in TypeScript: [`src/cli/evalDashExpr.ts`](../../src/cli/evalDashExpr.ts) mirrors `media/dashboard.js` `buildCtx` / `evalExpr` over `src/analysis.ts` for `dash --check`.

**Decision (2026-09-03): accept the same authored shapes as a dashboard plot widget.**

- `annotations?: string | EventPoint[]`. Evaluate a string host-side through `evalDashExpr` (or a thin shared helper extracted from it) at `computePlotDecor` time, using the plot's post-transform columns as the table. A failed / non-array result is an empty annotation list plus a validation message in the Decorations tab — same as a dashboard widget that throws.
- `LimitSpec` bounds stay `number | string`. Charts have no params toolbar, so a leftover `{{params.name}}` cannot resolve. Accept the type so a dashboard snippet pastes in; at compute time skip any spec whose bounds are still unresolved placeholders and surface that in the modal. Do **not** add a chart params toolbar in this plan.
- Overlay σ skip stays as in §1.4 — that *is* dashboard parity (`computeSigmaBands` bails in aggregate).

Rejected: ignoring expression annotations, or dragging `dashboard-analysis.js` into `chart.html`. Host-side eval is the parity path that stays unit-testable.

### 1.4 Scope limits that match dashboard behavior

`computeSigmaBands` and `computeReferenceLines` in `dashboard.js` bail out in aggregate mode. The chart equivalent:

- **Sigma bands are skipped for overlay plots** (`overlayFiles.length >= 2`). "μ±kσ of which file?" has no good answer, and the dashboard already declines to answer it. Limits, reference lines with an explicit `value`, and annotations still apply.
- **Reference lines with `stat` on an overlay** reduce over the first overlay file's column, and the modal says so. A reference line with an explicit `value` is unambiguous and always applies.

---

## 2. Data model

### 2.1 Reuse the dashboard types — do not redeclare them

`src/dashboard.ts` already exports `LimitSpec` (~131), `SigmaBounds` (~234), and `ReferenceLine` (~248), and `src/vsplotter.ts` **already imports from `./dashboard`** (~line 29). The dependency runs vsplotter → dashboard, so importing three more type names adds no cycle. `src/analysis.ts` is a leaf module with no local imports, so `EventPoint` can come from there the same way.

```ts
import { type LimitSpec, type ReferenceLine, type SigmaBounds } from './dashboard';
import { type EventPoint } from './analysis';

/** Declarative chart decorations. Same vocabulary as the dashboard plot widget. */
export type PlotDecorConfig = {
    limits?: LimitSpec | LimitSpec[];
    sigmaBounds?: SigmaBounds | SigmaBounds[];
    referenceLines?: ReferenceLine | ReferenceLine[];
    annotations?: string | EventPoint[];
};
```

One source of truth means a chart decoration config is literally copy-pasteable to and from a dashboard plot widget, and `docs/dashboard-json-widgets.md` stays the only place the vocabulary is defined.

Two deltas to enforce at the chart's validation layer rather than in the types:

- `LimitSpec` bounds are `LimitBound = number | string`. Accept both (dashboard paste). Unresolved `{{params.name}}` strings are valid config but produce no overlay — warn in the Decorations tab.
- `annotations` may be a string (expression) or an array. `plot-decor.js` still reads only `x`, `xEnd`, `kind`, and `color` off each computed point; other `EventPoint` fields are accepted and ignored, which is what makes detector output paste in cleanly.

### 2.2 `PlotSettings` changes (`src/vsplotter.ts`)

Follow the existing `enumMap` field precisely — it is the closest analogue (optional, object-valued, deep-cloned on serialize).

1. Constructor (~1066–1104): add `public decor?: PlotDecorConfig`.
2. `toJSON()` (~1347): add `decor` to both the return type and the local `result` type, then

   ```ts
   if (this.decor && Object.keys(this.decor).length > 0) {
       result.decor = JSON.parse(JSON.stringify(this.decor)) as PlotDecorConfig;
   }
   ```
3. `fromJSON()` (~1428): add `decor?: PlotDecorConfig` to the parameter type and pass it through.
4. `isValid` (~1253): reject a malformed `decor` rather than letting it reach the canvas. Write the predicates as exported functions so tests can call them:
   `isValidPlotLimitSpec`, `isValidPlotSigmaBounds`, `isValidPlotReferenceLine`, `isValidPlotAnnotations`. Mirror `isValidLimitSpec` / `isValidSigmaBounds` / `isValidReferenceLine` in `src/dashboard.ts` — same rules, minus the string-bound param case.

Rules worth stating explicitly, because they are the ones that bite:

- A limit spec with neither `min` nor `max` (nor a warn bound) is invalid, not a silent no-op.
- `k` must be finite and `> 0`.
- A reference line needs a finite `value` **or** a non-empty `column` string.
- An annotation needs a finite `x`; `xEnd`, when present, must be finite and `>= x`.
- `annotations` given as a string is valid (see 1.3); evaluate it host-side. A non-string, non-array value is invalid.

### 2.3 `PlotInfo` change (`src/vsplotter.ts` ~2008)

```ts
export type PlotInfo = {
    // ...existing fields
    decor?: PlotDecorBundle;   // computed, ready for buildDecorPlugins
};
```

`PlotDecorBundle` is the *computed* shape `plot-decor.js` consumes — keep it distinct from `PlotDecorConfig`, which is the *authored* shape:

```ts
export type PlotDecorBundle = {
    overlays?: Array<{
        min?: number; max?: number; warnMin?: number; warnMax?: number;
        label?: string; scale?: string; status?: 'pass' | 'warn' | 'fail';
        series?: string;   // chart-only: which Y column this belongs to (subplot routing)
    }>;
    annotations?: Array<{ x: number; xEnd?: number; kind?: string; color?: string }>;
    bands?: Array<
        | { mode: 'control'; center: number; lower: number; upper: number; k: number; scale?: string; series?: string }
        | { mode: 'series'; values: (number | null)[]; half: number; k: number; scale?: string; series?: string }
    >;
    refLines?: Array<{ value: number; label?: string; color?: string; scale?: string; series?: string }>;
};
```

The `series` field is additive and ignored by `plot-decor.js`; it exists only so the webview can route a decoration to the correct subplot panel (§4.2).

### 2.4 Schema (`schemas/vsplotter.json`)

The schema already defines `LimitSpec`, `SigmaBounds`, `ReferenceLine`, and `EventPoint` (they back the dashboard `PlotWidget`), so this is small: add **one** new definition, `PlotDecorConfig`, whose four properties `$ref` those existing definitions, and add a `decor` property to `#/definitions/PlotSettings` (the block starting ~150) pointing at it.

```json
"PlotDecorConfig": {
  "type": "object",
  "description": "Chart decorations. Same fields as the dashboard plot widget, including expression annotations. Unresolved {{params}} limit bounds produce no overlay (charts have no params toolbar).",
  "properties": {
    "limits": { "oneOf": [{ "$ref": "#/definitions/LimitSpec" }, { "type": "array", "items": { "$ref": "#/definitions/LimitSpec" } }] },
    "sigmaBounds": { "oneOf": [{ "$ref": "#/definitions/SigmaBounds" }, { "type": "array", "items": { "$ref": "#/definitions/SigmaBounds" } }] },
    "referenceLines": { "oneOf": [{ "$ref": "#/definitions/ReferenceLine" }, { "type": "array", "items": { "$ref": "#/definitions/ReferenceLine" } }] },
    "annotations": {
      "oneOf": [
        { "type": "string", "description": "Dashboard-style detector expression, evaluated host-side." },
        { "type": "array", "items": { "$ref": "#/definitions/EventPoint" } }
      ]
    }
  },
  "additionalProperties": false
}
```

Reusing the `$ref`s rather than cloning the shapes is what keeps the two surfaces from drifting. Before editing, confirm no test asserts an exact definition count (`src/test/extension.test.ts` walks the schema for formats).

---

## 3. Host-side compute

New file: **`src/plotDecor.ts`**. Keep it out of `src/vsplotter.ts`, which is already 8k lines.

```ts
export function computePlotDecor(
    config: PlotDecorConfig | undefined,
    series: { name: string; values: (number | null)[] }[],
    xValues: (number | null)[],
    options?: { isOverlay?: boolean }
): PlotDecorBundle | undefined;
```

Returns `undefined` when there is nothing to draw, so `PlotInfo.decor` stays absent and the webview skips plugin construction entirely.

**Behavior, per decoration type.** Port these from `media/dashboard.js`, substituting `src/analysis.ts` for `window.VSPlotterAnalysis`:

- **Limits** → one overlay per spec. Column defaults to the first Y series. Compute `status` by gating the column's finite values: any value outside `[min, max]` → `'fail'`; otherwise any value outside `[warnMin, warnMax]` → `'warn'`; else `'pass'`. Default `scale` to `'numeric'`, matching the dashboard.
  When `status === 'fail'`, also emit fail-region annotations, exactly as `computeLimitOverlays` does: use `regions()` from `src/analysis.ts` over the out-of-spec predicate, and emit `{ x, xEnd, kind: 'limit-fail', color: 'rgba(241,76,76,0.16)' }`. Append them to `bundle.annotations` — they are annotations, not overlays. Getting this wrong is the most likely porting mistake.
- **Sigma bands** → skip entirely when `options.isOverlay`. Otherwise `mean`/`std` over the column's finite values; `control` mode yields `{ center, lower: center - k*s, upper: center + k*s }`, `series` mode yields `{ values, half: k*s }`.
- **Reference lines** → use `value` when finite, else reduce `column` with `stat` (default `'max'`).
- **Annotations** → if `config.annotations` is a string, evaluate it with the host dashboard-expression helper (`evalDashExpr` / extracted shared function) against the plot's post-transform columns; coerce a non-array result to `[]` and record the error for the modal. If it is an array, validate and pass through literal entries. Concatenate limit-fail regions afterward (same as dashboards).

Every emitted entry carries `series` = the resolved column name.

**Wire it in** at the two builders that produce `PlotInfo`: `createPlotInfo` (~7616) and `createOverlayPlotInfo` (~7425) in `src/vsplotter.ts`. Compute after the plot data is assembled — the series arrays passed to `computePlotDecor` must be the **post-transform** values (after computed columns, enum mapping, and datetime conversion), or a sigma band will describe numbers the user cannot see. For overlays, pass `{ isOverlay: true }` and use the first file's series for stat reduction.

---

## 4. Webview rendering

### 4.1 Load `plot-decor.js` in the chart page

In `media/chart.html`, add the script tag alongside the other `{{MEDIA_URI}}` script tags, **before** the inline chart script:

```html
<script src="{{MEDIA_URI}}/plot-decor.js"></script>
```

`plot-decor.js` attaches `window.VSPlotterPlotDecor` and depends only on a global `uPlot` at draw time. It has no dashboard coupling: no expression evaluator, no `src()`, no dashboard CSS. Colors are hardcoded `rgba(...)` constants inside the file.

For the CLI, add `'plot-decor.js'` to **`PLOT_MEDIA_ROOT`** in `src/cli/emitPlot.ts`. `DASH_MEDIA_ROOT` in `src/cli/emitDash.ts` already lists it. Miss this and offline plots 404 on the script and silently lose decorations.

### 4.2 Attach plugins at uPlot construction

The chart webview builds each uPlot in `createSinglePlot` (~2863) and `createSubplots` (~2887), both called from `createPlot` (~2806), which destroys and recreates on every payload. There is no `plugins` array today; `toPlotOptions` does not emit one and subplot zoom sync uses `opts.hooks`.

Add a helper in the inline script:

```js
function decorPluginsFor(decor, seriesNames) {
    if (!decor || !window.VSPlotterPlotDecor) { return []; }
    const keep = seriesNames ? new Set(seriesNames) : null;
    const pick = arr => (arr || []).filter(d => !keep || !d.series || keep.has(d.series));
    return window.VSPlotterPlotDecor.buildDecorPlugins({
        overlays: pick(decor.overlays),
        annotations: decor.annotations || [],   // x-space, applies to every panel
        bands: pick(decor.bands),
        refLines: pick(decor.refLines)
    });
}
```

Call it with `undefined` in `createSinglePlot` (all decorations apply) and with the panel's Y column names in `createSubplots`, then assign `opts.plugins = [...]` before `new uPlot(...)`. Annotations are drawn in x-space and are meaningful on every panel, so they are not filtered.

Two details that will otherwise cost debugging time:

- **Scale keys.** `resolveSigmaScaleKey` tries `[preferred, 'numeric', 'y']` and takes the first key present on `u.scales`. Single charts use `numeric`; subplots and overlays use `y`. Leaving `scale` unset in the computed bundle is therefore *safer* than guessing — set it only when the author set it explicitly.
- **Incremental updates.** `updatePlot` can take the `chart.setData(...)` fast path when `canIncrementalChartUpdate` (~3381) is true. Plugins are bound at construction, so a decor change would not appear. Extend that predicate to return `false` when the incoming `decor` differs from the rendered one (a `JSON.stringify` comparison is fine at this size), forcing a rebuild.

### 4.3 Decorations tab in the plot-settings modal

Tabs are static markup, not a registry: buttons carry `data-tab`, panels are `#tab-ps-*`, and `switchPlotSettingsTab` (~1587) toggles `.active` and calls the matching render function.

1. Add a `ps-decor` tab button and panel between **Scales** and **Legend / Cursor** — decorations are Y-space objects and belong near the scale controls.
2. Add `renderPlotSettingsDecorTab()` and dispatch to it from `switchPlotSettingsTab`. Pre-render it from `openPlotSettingsModal` (~1636) like the other tabs.
3. Model the UI on the existing repeatable-row tabs (`renderPlotSettingsAxesTab` has the add/remove pattern): four sections — Limits, Sigma bands, Reference lines, Annotations. Limits / sigma / reflines are repeatable rows. Annotations is **either** a single expression textarea (dashboard paste) **or** a list of literal rows — a toggle matching the two authored shapes. Column pickers populate from the same header list the Data tab uses. Show the host-eval error inline when an expression fails.
4. Read the rows in `collectPlotSettingsFromDom` (~2256) into `plotSettingsDraft.decor`, dropping empty rows.
5. In `savePlotSettingsFromModal` (~2446), copy `decor` into `draftOut` before the `postMessage`.

> **Adjacent bug, fix in its own commit (confirmed).** `enumMap` is cleaned onto `plotSettingsDraft` but never copied into `draftOut`, so saving the modal silently drops it. Same function, same line region. Fix it separately from this feature so the changelog entry is honest, and add a regression test. See [plans README — Adjacent extras](README.md#adjacent-extras-do-not-fold-into-the-main-features).

Grey out the sigma section with an inline note when the plot is an overlay (`chartEditorMeta.isOverlay`), matching §1.4.

### 4.4 Host save path

No new message is needed. `savePlotSettings` already carries `{ draft, previousSettingsJson }`; the host handler (~3635) runs `PlotSettings.fromJSON(draft)` + `isValid`, then `applySavedPlotSettingsUpdate` (~427), then rebuilds via `createPlotInfo` / `createOverlayPlotInfo` and posts `updatePlot`. Because §3 computes decor inside those builders, the rebuilt payload carries the new bundle automatically.

Confirm `realignPlotSettingsAfterColumnChange` does not need to touch `decor`. It probably should: if a Y column is renamed or removed, a limit spec pointing at it becomes a dangling reference. Minimum viable behavior — drop decorations whose `column` no longer resolves, and mention it in the docs. Do not silently retarget them at another column.

---

## 5. Tests

| Test | File | Assertions |
|---|---|---|
| `computePlotDecor` | new `src/test/plotDecor.test.ts` | pass/warn/fail gating at boundaries (a value exactly on `max` is in spec); fail regions emitted as `kind: 'limit-fail'` annotations, not overlays; sigma control vs series shapes; `k` default 2; refline `stat` default `max`; refline with explicit `value` ignores `column`; sigma suppressed when `isOverlay`; returns `undefined` for empty/absent config; non-finite and all-null columns do not produce `NaN` bounds; a string `annotations` expression (e.g. `transitions(col("State"))`) produces points; unresolved `{{params.name}}` limits emit no overlay |
| `PlotSettings` round-trip | `src/test/extension.test.ts` (beside the existing `enumMap` / computed-column round-trip cases) | `decor` survives `toJSON` → `fromJSON`; absent when empty; deep-cloned, not aliased; `isValid` rejects each malformed case from §2.2 |
| `plot-decor.js` contract | new `src/test/plotDecor.mirror.test.ts` | Load `media/plot-decor.js` in a `vm` — copy the harness from `src/test/analysis-mirror.test.ts` or `src/test/dashboardHookRealm.test.ts` — and assert `buildDecorPlugins` returns one plugin per overlay/band/refline plus one for the annotation set, in the documented order (limits → annotations → sigma → reflines), each exposing `hooks.draw`. This is the first test of any kind on `plot-decor.js` |
| CLI parity | `src/test/cli.test.ts` | emitted plot HTML references `plot-decor.js`, the file is copied into the output dir, and `__VSPLOTTER_CLI_PAYLOAD__` contains the `decor` bundle |

Run: `npm run compile && npm run lint && xvfb-run -a npm run test`.

## 6. Manual verification and screenshots

Add a decorated case to the GUI regression suite (`src/test/guiRegression.screenshots.test.ts`), following the existing `shot(name)` helper — it writes `media/gifs/gui-regression-shots/${name}.png` via `import -window root` and skips when `DISPLAY` is unset.

Capture, using the existing zero-padded-ordinal kebab naming:

- `NN-chart-decor-limits` — sample plot with a failing limit corridor, so the red fail band and the corridor both appear.
- `NN-chart-decor-sigma-refline` — μ±2σ control band plus a `mean` reference line.
- `NN-chart-decor-settings-tab` — the Decorations tab with rows populated.
- `NN-chart-decor-subplots` — a vertical subplot layout where a limit lands only on its own panel. This is the one that catches broken `series` routing.

Pick `NN` by reading the existing shot names in that suite and continuing the sequence.

Then run the CLI and open the output to confirm parity:

```bash
# a settings JSON carrying x / y / decor — --x and --y are only required without --settings
node out/cli.js plot media/data/sampledata.csv --settings examples/cli/plot-decor.json --out out/decor-plot
```

Add that settings file to [`examples/cli/`](../../examples/cli/) beside the existing `plot-settings.json`, so the decoration syntax has a runnable example.

Per [AGENTS.md](../../AGENTS.md#visual-regression-handoff), link every generated PNG in the final response and ask the user to confirm the visuals.

## 7. Docs

- `README.md` — a **Chart decorations** subsection under **Plot settings (chart webview)**, the new Decorations tab in the tab list, and a JSON example. Mention the overlay sigma limitation, that annotation expressions use the same host evaluator as `dash --check`, and that `{{params}}` limit bounds cannot resolve on a chart (no params toolbar).
- `docs/dashboard-json-widgets.md` — one line noting that the same four fields now work on saved plots.
- `docs/plans/README.md` — mark this plan done.
- `CHANGELOG.md` — run the release check first (§ *Conventions*).

## 8. Risks

**Silent CLI regression.** Forgetting `plot-decor.js` in `emitPlot.ts` produces a 404 and no decorations, with a chart that otherwise looks fine. The CLI parity test in §5 is the guard.

**Decor computed against pre-transform data.** Computing before computed columns / enum mapping / datetime conversion yields bands in the wrong units — plausible-looking and wrong, the worst failure mode. Assert in tests that a sigma band on a `log`-transformed column uses transformed values.

**Stale decor on the incremental path.** Covered by §4.2, but easy to skip and easy to miss in review because it only reproduces on a settings save that changes *only* decor.

**Scale-key mismatch on subplots.** A decoration on a scale key absent from `u.scales` silently draws nothing. Prefer leaving `scale` unset and letting `resolveSigmaScaleKey` fall back.

## 9. Definition of done

A saved plot with `decor` in `.vscode/vsplotter.json` renders corridors, bands, lines, and markers in the IDE and in `vsplotter plot` output — including expression annotations evaluated host-side; the Decorations tab round-trips every field (literal rows and an expression string); subplot routing puts each decoration on the right panel; overlays degrade per §1.4; `npm run lint` and the full test suite pass; the four screenshots are captured and linked.
