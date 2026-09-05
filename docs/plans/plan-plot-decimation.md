# Plan — min/max decimation and viewport-aware plotting

**Status: implemented (2026-09-04), with a transport change.** The algorithm in this file shipped. For hundred-MB files the host keeps the full series and the webview receives only the budgeted envelope; zoom posts `vsplotterPlotViewport` instead of re-decimating a full copy in the page. Do not revert to “send every point to the webview” for large inputs.

**Outcome:** large plots keep their extremes. Stride sampling is replaced by a min/max envelope in a single shared, unit-tested module; standalone chart panels gain a point budget and recover full resolution as you zoom in; the UI says when a plot is decimated.

**Why:** `downsamplePlotData` keeps every *n*-th sample, which deletes exactly the transients users open a log to find. It is also duplicated verbatim in two files, has no test coverage, and emits **ragged series lengths** in a case that is easy to hit.

---

## 1. The two defects, reproduced

Both reproduce against the current implementation (identical in `src/extension.ts`, nested inside `activate()` around line 1210, and `src/cli/buildDashPlot.ts` ~136).

**Transients disappear.** 100k samples of `sin(i/500)` with a single sample set to `42`, decimated to 2000 points:

```
rows in: 100000 -> out: 2001
true max: 42   max after stride decimation: 0.9999999998864147
transient survived: false
```

The chart's apparent maximum is `1.0`. The spike is not small on screen — it is absent.

**Ragged series lengths.** The "keep the last sample" branch is evaluated **per series**, and its `kept[kept.length - 1] !== last` guard is data-dependent. A constant series (a status or mode column, very common) already ends on its final value, so it skips the push while the x array takes it. Ten rows, three series, `maxPoints = 3`:

```
stride result lengths: [ 4, 3, 3 ]
x: [0,4,8,9]
y: [5,5,5]
```

uPlot `AlignedData` requires equal-length columns. Any fix must select indices **once** and apply them to every series, which makes this class of bug unrepresentable.

Neither defect is covered by a test: nothing in `src/test/` references `downsamplePlotData`.

---

## 2. Phase 1 — extract and fix (do this first, ship it alone)

Small, self-contained, and a correctness fix rather than a feature. Phases 2 and 3 build on it.

### 2.1 New module `src/plotDecimate.ts`

```ts
export type DecimationMode = 'minmax' | 'stride' | 'off';

export type DecimateResult = {
    data: (number | null)[][];
    downsampled: boolean;
    totalPoints: number;
    drawnPoints: number;
};

/**
 * Reduce uPlot AlignedData (`[x, ...ys]`) to at most ~maxPoints samples while
 * preserving each series' extremes. All output columns have equal length.
 */
export function decimatePlotData(
    data: readonly (readonly (number | null)[])[],
    maxPoints: number,
    mode: DecimationMode = 'minmax'
): DecimateResult;
```

### 2.2 Algorithm

Index selection, then a single projection:

1. `total = data[0]?.length ?? 0`. Return a copy unchanged when `mode === 'off'`, `maxPoints <= 0`, or `total <= maxPoints`.
2. `ySeries = data.length - 1`. Each bucket can contribute up to two indices per series, so
   `buckets = Math.max(1, Math.floor(maxPoints / Math.max(1, 2 * ySeries)))`.
3. Walk buckets over the index range. Within each bucket, for each y series, record the index of the minimum and the index of the maximum **finite** value. Collect into a `Set`.
4. Always add index `0` and `total - 1` so the domain endpoints survive.
5. Sort the index set ascending and project **every** series through it. Equal lengths are structural, not a branch.

Properties worth asserting in tests: output is x-monotone if the input was; every series' global min and max survive; output length never exceeds `maxPoints + 2`; a series that is entirely null in a bucket simply contributes nothing.

Keep `mode: 'stride'` as the old behavior — one escape hatch, and it makes the before/after directly comparable in a test.

**Known limitation to document:** gap boundaries can shift by up to one bucket, so a `spanGaps: false` series may render its gap slightly narrower. Preserving exact gap edges would require also selecting the first and last null of each run; not worth the point budget in v1. Say so in the doc comment.

### 2.3 Replace both call sites

- `src/cli/buildDashPlot.ts` — delete the local `downsamplePlotData`, import `decimatePlotData`, and keep the export as a thin re-export if anything outside references it (check `src/test/cli.test.ts` imports before removing).
- `src/extension.ts` — delete the nested copy inside `activate()` and import the shared one. This is what makes the logic reachable from tests at all.

Read the decimation mode from a new `UserSettings` field (§4.2). Thread it alongside the existing `maxPlotPoints` argument rather than reading settings inside the pure function — keep `plotDecimate.ts` dependency-free so it stays trivially testable.

### 2.4 Tests — new `src/test/plotDecimate.test.ts`

Port the two reproductions in §1 into assertions; they are the regression guard:

- a single-sample transient survives decimation to a point budget 50× smaller;
- a constant series plus a ramping x yields **equal-length** columns (the `[4,3,3]` case);
- global min/max of every series are present in the output;
- `total <= maxPoints` returns the data unchanged and `downsampled === false`;
- `maxPoints <= 0` and `mode: 'off'` disable decimation;
- empty data, single-row data, and all-null series do not throw;
- `mode: 'stride'` still matches the legacy output (freeze the old behavior deliberately);
- output length stays within budget for 1, 2, and 10 y series.

---

## 3. Phase 2 — tell the user

`downsampled` and `totalPoints` are already carried on serialized plot payloads (`serializePlotInfo` in `src/extension.ts`, `CliDashPlotPayload` in `src/cli/buildDashPlot.ts`) and **never read by any UI**. A decimated plot is currently indistinguishable from a complete one, which is how the spike bug stayed invisible.

- **Chart panel** — `media/chart.html` has a `#file-info` bar with `Rows: <span id="row-count-text">`. Render `Rows: 1,000,000 (drawn 8,000)` when `downsampled`, with a `title` explaining that zooming in restores detail (true after Phase 3).
- **Dashboard** — `media/dashboard.js` mounts plots via `mountUplot`; add the same note to the widget's caption or `title` attribute. Keep it quiet: a tooltip, not a banner.

Thread `drawnPoints` through the payloads so the UI does not recompute it.

---

## 4. Phase 3 — viewport decimation for standalone charts

Standalone chart panels apply **no point cap today** — `createPlot` posts the full `PlotInfo`. That is why they stay accurate, and also why a multi-million-row CSV is slow to render.

### 4.1 Decimate in the webview, not the host

Host-side capping would throw the data away before the webview could ever recover it on zoom. So: **keep sending full data to the chart panel, and decimate client-side at render time, re-running on zoom.**

- New **`media/plot-decimate.js`** exposing `window.VSPlotterPlotDecimate.decimate(data, maxPoints, mode)` — a direct port of §2.2.
- Load it from `media/chart.html`; add it to **`PLOT_MEDIA_ROOT`** in `src/cli/emitPlot.ts`.
- In `createPlot` / `createSinglePlot` / `createSubplots`, keep the full payload in a variable (`lastChartPayload.data` already persists) and pass the decimated array to `new uPlot(...)`.
- Add a `setScale` hook for the `x` scale: on zoom, decimate **the sub-range** to the same budget and `chart.setData(next, false)`. Zooming into 1/100th of the file gives 100× the resolution — the interaction users expect from an oscilloscope, and the thing that makes a point budget acceptable at all.
- Debounce the re-decimation (~50 ms) so a drag-zoom does not recompute on every frame, and skip it when the range change is trivial.
- Interaction with the incremental-update path: `canIncrementalChartUpdate` (~3381) drives `chart.setData` for same-shape payloads; make sure decimation is applied there too or an incremental update will quietly restore full data.

**Parity test:** mirror `src/test/analysis-mirror.test.ts`, which loads a `media/*.js` file into a `vm` and asserts it matches its TypeScript twin. Do the same for `plot-decimate.js` against `src/plotDecimate.ts` over a set of random and adversarial inputs. Two implementations of one algorithm will drift otherwise.

### 4.2 Settings

Add to `contributes.configuration` in `package.json`, and to `UserSettings` in `src/vsplotter.ts` (beside `dashboardMaxPlotPoints`, ~5233):

| Setting | Type | Default | Meaning |
|---|---|---|---|
| `vsplotter.plot.maxRenderPoints` | number | `100000` | Point budget for a standalone chart panel. `0` disables decimation |
| `vsplotter.decimationMode` | `minmax` \| `stride` \| `off` | `minmax` | Algorithm for charts **and** dashboards; `stride` restores pre-1.10.8 behavior |

Leave the *behavior* of `vsplotter.dashboard.maxPlotPoints` (default 50000) alone — it is documented and released, and it keeps governing dashboards only. Its description in `package.json` does need editing: it currently reads "Larger series are downsampled (stride)", which is shown verbatim in the VS Code Settings UI and becomes wrong the moment Phase 1 lands.

---

## 5. Verification

```bash
npm run compile && npm run lint && xvfb-run -a npm run test
```

Generate a large fixture rather than committing one:

```bash
python3 - <<'PY'
import math
with open('/tmp/decimation-demo.csv','w') as f:
    f.write('Time,Signal,Status\n')
    for i in range(1_000_000):
        spike = 42 if i == 431_170 else 0
        f.write(f'{i},{math.sin(i/500)+spike},1\n')
PY
```

Plot `Signal` against `Time` and confirm the spike is visible at full zoom-out. Under the old code it is not. Then zoom into its neighbourhood and confirm the trace sharpens as the sub-range is re-decimated.

Also run `node out/cli.js dash feature-showcase --out out/decim-dash` and diff against a pre-change render — CLI dashboards go through the same function.

**Screenshots** into `media/gifs/gui-regression-shots/` with the `shot(name)` helper in `src/test/guiRegression.screenshots.test.ts`, continuing the ordinal naming: `NN-plot-decimation-spike-visible`, `NN-plot-decimation-zoomed-detail`, `NN-plot-decimation-row-count-note`.

Expect **incidental pixel diffs in existing dashboard shots** — plots over the 50k cap now select different sample indices. Re-capture the affected shots in the same commit and say so in the commit body, so a reviewer does not read the churn as an unrelated regression.

## 6. Docs

- `README.md` — document both settings under **Large File Optimizations**, and replace the "Progressive loading" wording that implies stride sampling. State plainly that extremes are preserved and that zooming restores detail.
- `docs/dashboard-configuration.md` — the performance section mentions `maxPlotPoints`; note the algorithm change and the `stride` escape hatch.
- `CHANGELOG.md` — this is user-visible and behavioral. Run the release check (see [plans README](README.md#conventions-that-apply-to-every-plan)); a **Fixed** bullet for the ragged-length and dropped-extremes bugs, and **Added** bullets for the settings.

## 7. Risks

**Behavior change on a released default.** Every dashboard over the cap renders slightly differently after this. That is the point, but it must be in the changelog with the `stride` escape hatch named.

**Point budget inflation with many series.** The budget divides by `2 × seriesCount`; a 20-series plot gets few buckets and can look blocky. The division is what keeps the output within budget — if it reads too coarse in practice, raise the default budget rather than removing the divisor, or a 20-series plot will emit 40× the requested points.

**Two implementations drifting.** Mitigated by the parity test in §4.1. Do not skip it.

**Zoom-time recomputation cost.** 1M points through the bucket walk is a few tens of milliseconds — fine debounced, janky if run per mousemove. Measure before shipping Phase 3.

## 8. Definition of done

`decimatePlotData` exists once, is imported by both former call sites, and is covered by the §2.4 tests including both §1 reproductions; a 1M-row plot shows its transient at full zoom-out; zooming re-decimates; the row-count readout reports decimation; the JS and TS implementations agree in the parity test; affected regression screenshots are re-captured; lint and the full suite pass.
