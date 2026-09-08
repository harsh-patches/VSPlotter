# Dashboard analysis API

Reference for every public helper in [`src/analysis.ts`](../src/analysis.ts) (mirrored as `window.VSPlotterAnalysis` in [`media/dashboard-analysis.js`](../media/dashboard-analysis.js)).

Hub: [Dashboards](html-dashboards.md) · Expressions: [dashboard-expressions.md](dashboard-expressions.md) · JS hooks: [dashboard-js-hooks.md](dashboard-js-hooks.md)

Pure functions: no VS Code or DOM. Numeric detectors skip non-finite values (`null` / `undefined` / `NaN`); categorical helpers (`transitions`, `dwell`, …) skip `null` / `undefined` only. When an `x` series is omitted or non-finite at an index, the **sample index** is used as the x coordinate.

---

## Expressions vs hooks (arity)

| Surface | How X is supplied | Example |
|---|---|---|
| **HTML / JSON expressions** | X pre-bound from the widget `"x"` override (plot / events), else the dashboard `"x"` column on **that widget’s bound table** (else row index). Detectors are **Y-first**. | `crossings(col('Temp'), 100)` |
| **`api.exprEvents`** | Same as expressions, after the last `api.load` (uses dashboard `"x"` on that table). | `api.exprEvents.crossings(t.col('Temp'), 100)` |
| **`api.events` / `api.analysis`** | Full library arity — pass **`(x, y, …)`** when the function takes X. | `api.events.crossings(t.col('Time'), t.col('Temp'), 100)` |
| **`api.stats`** | Scalars / series helpers — usually `(y, …)` only; `linfit` is `(x?, y)`. | `api.stats.mean(t.col('Temp'))` |

In expressions, helpers are also available under `stats.*` / `events.*` and as top-level names (`mean`, `crossings`, …). Hooks should prefer `api.stats` / `api.events` / `api.analysis` (or `api.exprEvents` for expression-identical arity).

```js
const t = await api.load(files[0]);
const n1 = api.events.crossings(t.col('Time'), t.col('Temp'), 100).length;
const n2 = api.exprEvents.crossings(t.col('Temp'), 100).length; // same when dashboard x is Time
```

---

## Shared types

### `EventPoint`

Detected point or interval of interest.

| Field | Type | Meaning |
|---|---|---|
| `index` | `number` | Sample index (start index for intervals) |
| `x` | `number` | X coordinate (interpolated for crossings / pulse edges) |
| `y?` | `number` | Y at the event when meaningful (peak height, outlier value, …) |
| `kind` | `string` | Discriminator: `rising` \| `falling` \| `transition` \| `pulse` \| `peak` \| `plateau` \| `outlier` \| `region` \| `where` \| `step` \| `mono` \| `violation` \| … |
| `from?` / `to?` | `number \| string \| null` | Previous / new value for transitions (also used by step/mono violations) |
| `endIndex?` | `number` | End sample index for intervals |
| `xEnd?` | `number` | End X for intervals |
| `width?` | `number` | `xEnd − x` (or dwell-aligned forward width for regions) |
| `area?` | `number` | Integral of `(y − level)` over a pulse |
| `color?` | `string` | Optional canvas CSS color for plot annotations |

### Series aliases

| Type | Meaning |
|---|---|
| `NumericSeries` | `ReadonlyArray<number \| null \| undefined>` |
| `AnySeries` | `ReadonlyArray<number \| string \| null \| undefined>` |
| `SeriesPredicate` | `(value, index) => unknown` — truthy keeps / matches the sample |
| `IndexPredicate` | `(index) => unknown` — used by implication helpers |

### Option / result objects

#### `CrossDirection`

`'rising' | 'falling' | 'both'` — filter for threshold crossings (default `'both'`).

#### `PeakOptions`

| Field | Type | Default | Meaning |
|---|---|---|---|
| `minProminence?` | `number` | `0` | Minimum vertical drop to the higher neighbouring valley |
| `minDistance?` | `number` | `0` | Minimum x-distance between kept peaks; taller peaks win |

#### `StepOptions`

| Field | Type | Default | Meaning |
|---|---|---|---|
| `modulus?` | `number` | — | Unsigned wrap (e.g. `65536` for uint16) |
| `tol?` | `number` | `0` | Absolute tolerance on forward delta vs expected `step` |

#### `MonoOptions`

| Field | Type | Default | Meaning |
|---|---|---|---|
| `direction?` | `'increasing' \| 'nondecreasing' \| 'decreasing' \| 'nonincreasing'` | `'nondecreasing'` | Required monotonicity |
| `modulus?` | `number` | — | Unsigned wrap; gaps compared modularly |
| `tol?` | `number` | `0` | Float noise on the non-modular path |

#### `RollingStat`

`'mean' | 'min' | 'max' | 'sum' | 'std' | 'median'` — statistic for [`rolling`](#rolling).

#### `LinFitResult`

| Field | Type | Meaning |
|---|---|---|
| `slope` | `number` | OLS slope |
| `intercept` | `number` | OLS intercept |
| `r2` | `number` | Coefficient of determination |

#### `HistogramBin`

| Field | Type | Meaning |
|---|---|---|
| `x0` | `number` | Inclusive lower edge |
| `x1` | `number` | Exclusive upper edge (inclusive on the last bin) |
| `count` | `number` | Samples in the bin |

---

## Scalars / series helpers (`api.stats`)

Available in expressions as top-level names and `stats.*`. In hooks: `api.stats.*` or `api.analysis.*` (same arity unless noted for `linfit`).

### `numeric`

| | |
|---|---|
| **Expr** | `numeric(y)` |
| **Hook** | `api.stats.numeric(y)` |
| **Args** | `y: NumericSeries` |
| **Returns** | `number[]` — finite values in order |

```html
<vsp-stat label="Finite temps" expr="numeric(col('Temp')).length"></vsp-stat>
```

```js
const vals = api.stats.numeric(t.col('Temp'));
```

**Suggested usage:** Strip nulls/NaNs before custom math.

---

### `count`

| | |
|---|---|
| **Expr** | `count(y)` |
| **Hook** | `api.stats.count(y)` |
| **Args** | `y: NumericSeries` |
| **Returns** | `number` — count of finite values |

```html
<vsp-stat label="Samples" expr="count(col('Temp'))"></vsp-stat>
```

```js
ui.stat('Samples', api.stats.count(t.col('Temp')));
```

**Suggested usage:** Valid-sample count for coverage checks.  
**See also:** [`numeric`](#numeric), [`countWhere`](#countwhere)

---

### `sum`

| | |
|---|---|
| **Expr** | `sum(y)` |
| **Hook** | `api.stats.sum(y)` |
| **Args** | `y: NumericSeries` |
| **Returns** | `number` |

```html
<vsp-stat label="Energy" expr="sum(col('Power'))" format="1"></vsp-stat>
```

```js
const total = api.stats.sum(t.col('Power'));
```

**Suggested usage:** Aggregate totals over a numeric column.

---

### `min` / `max`

| | |
|---|---|
| **Expr** | `min(y)` / `max(y)` |
| **Hook** | `api.stats.min(y)` / `api.stats.max(y)` |
| **Args** | `y: NumericSeries` |
| **Returns** | `number` (`NaN` if empty) |

```html
<vsp-stat label="Peak Temp" expr="max(col('Temp'))" format="1"></vsp-stat>
```

```js
ui.stat('Peak', api.stats.max(t.col('Temp')).toFixed(1));
```

**Suggested usage:** Peak / floor for limits and baseline deltas.

---

### `mean` / `median`

| | |
|---|---|
| **Expr** | `mean(y)` / `median(y)` |
| **Hook** | `api.stats.mean(y)` / `api.stats.median(y)` |
| **Args** | `y: NumericSeries` |
| **Returns** | `number` (`NaN` if empty) |

```html
<vsp-stat label="Mean Pressure" expr="mean(col('Pressure'))" format="2"></vsp-stat>
```

```js
const mid = api.stats.median(t.col('Pressure'));
```

**Suggested usage:** Central tendency for summary cards.

---

### `std` / `stdSample` / `variance`

| | |
|---|---|
| **Expr** | `std(y)` / `stdSample(y)` / `variance(y)` |
| **Hook** | `api.stats.std(y)` / … |
| **Args** | `y: NumericSeries` |
| **Returns** | `number` (`NaN` if empty; `stdSample` needs ≥ 2 finite values) |

`std` and `variance` use population formulas (divide by **N**), matching grid/plot transforms. `stdSample` divides by **N−1**.

```html
<vsp-stat label="Temp σ" expr="std(col('Temp'))" format="2"></vsp-stat>
```

```js
const s = api.stats.stdSample(t.col('Temp'));
```

**Suggested usage:** Spread metrics; prefer `stdSample` for small-sample inference.  
**See also:** [`outliers`](#outliers), [`percentile`](#percentile)

---

### `percentile`

| | |
|---|---|
| **Expr** | `percentile(y, p)` |
| **Hook** | `api.stats.percentile(y, p)` |
| **Args** | `y: NumericSeries`, `p: number` in `[0, 100]` |
| **Returns** | `number` — linear-interpolated percentile (`NaN` if empty / bad `p`) |

```html
<vsp-stat label="P95 Temp" expr="percentile(col('Temp'), 95)" format="1"></vsp-stat>
```

```js
const p95 = api.stats.percentile(t.col('Temp'), 95);
```

**Suggested usage:** Tail thresholds without assuming normality.  
**See also:** [`quantiles`](#quantiles)

---

### `quantiles`

| | |
|---|---|
| **Expr** | `quantiles(y, ps?)` |
| **Hook** | `api.stats.quantiles(y, ps?)` |
| **Args** | `y: NumericSeries`, `ps?: ReadonlyArray<number>` (default `[0, 25, 50, 75, 100]`) |
| **Returns** | `Record<string, number>` — keys `p0`, `p25`, … |

```html
<vsp-stat label="IQR" expr="quantiles(col('Temp')).p75 - quantiles(col('Temp')).p25" format="2"></vsp-stat>
```

```js
const q = api.stats.quantiles(t.col('Temp'), [10, 50, 90]);
```

**Suggested usage:** Batch several percentiles in one call.

---

### `histogram`

| | |
|---|---|
| **Expr** | `histogram(y, bins?)` |
| **Hook** | `api.stats.histogram(y, bins?)` |
| **Args** | `y: NumericSeries`, `bins?: number` — default Sturges (`ceil(log2(n))+1`, clamped to `[1, 50]`) |
| **Returns** | [`HistogramBin[]`](#histogrambin) |

```html
<vsp-stat label="Bins" expr="histogram(col('Temp'), 10).length"></vsp-stat>
```

```js
const bins = api.stats.histogram(t.col('Temp'), 12);
```

**Suggested usage:** Distribution summaries or custom bar charts in hooks.

---

### `corr`

| | |
|---|---|
| **Expr** | `corr(a, b)` |
| **Hook** | `api.stats.corr(a, b)` |
| **Args** | `a, b: NumericSeries` — paired finite samples only |
| **Returns** | `number` — Pearson r (`NaN` if &lt; 2 pairs or zero variance) |

```html
<vsp-stat label="Temp↔Pressure" expr="corr(col('Temp'), col('Pressure'))" format="3"></vsp-stat>
```

```js
const r = api.stats.corr(t.col('Temp'), t.col('Pressure'));
```

**Suggested usage:** Quick association between two numeric columns.

---

### `rolling`

| | |
|---|---|
| **Expr** | `rolling(y, window, stat?)` |
| **Hook** | `api.stats.rolling(y, window, stat?)` |
| **Args** | `y: NumericSeries`, `window: number`, `stat?: RollingStat` (default `'mean'`) |
| **Returns** | `Array<number \| null>` — same length as `y`; leading / non-finite → `null` |

Trailing window over **finite** values only; a non-finite input clears the buffer.

```html
<vsp-stat label="Roll5 last"
  expr="rolling(col('Temp'), 5, 'mean').filter(v => v != null).slice(-1)[0]" format="1"></vsp-stat>
```

```js
const smooth = api.stats.rolling(t.col('Temp'), 5, 'median');
```

**Suggested usage:** Smoothing or trailing volatility before plotting. Chart `sigmaBounds.window` uses the same trailing window (mean + std) for rolling σ bands.  
**See also:** [`cumsum`](#cumsum)

---

### `cumsum`

| | |
|---|---|
| **Expr** | `cumsum(y)` |
| **Hook** | `api.stats.cumsum(y)` |
| **Args** | `y: NumericSeries` |
| **Returns** | `Array<number \| null>` — running sum; non-finite → `null` (does not advance) |

```html
<vsp-stat label="Total energy" expr="cumsum(col('Power')).filter(v => v != null).slice(-1)[0]" format="1"></vsp-stat>
```

```js
const cum = api.stats.cumsum(t.col('Power'));
```

**Suggested usage:** Integrated quantities over time.

---

### `linfit`

| | |
|---|---|
| **Expr** | `linfit(y)` → fit vs default X · `linfit(x, y)` → fit vs explicit X |
| **Hook** | `api.stats.linfit(x, y)` — pass `undefined` for index-as-x |
| **Args** | `x?: NumericSeries`, `y: NumericSeries` |
| **Returns** | [`LinFitResult`](#linfitresult) (`NaN` fields if &lt; 2 paired finite samples) |

```html
<vsp-stat label="Temp slope" expr="linfit(col('Temp')).slope" format="4"></vsp-stat>
```

```js
const fit = api.stats.linfit(t.col('Time'), t.col('Temp'));
ui.stat('R²', fit.r2.toFixed(3));
```

**Suggested usage:** Drift / trend slope on a telemetry series.  
**See also:** [`corr`](#corr)

---

### `decimate` / `resample`

| | |
|---|---|
| **Expr** | `decimate(y, n, align?)` · `resample` is an alias |
| **Hook** | `api.stats.decimate(y, n, align?)` |
| **Args** | `y: NumericSeries`, `n: number` (keep every n-th finite sample), `align?: boolean` (default `true`) |
| **Returns** | `Array<number \| null>` — aligned length with `null` gaps when `align`; compacted when `align === false` |

```html
<vsp-stat label="Kept" expr="count(decimate(col('Temp'), 10))"></vsp-stat>
```

```js
const thin = api.stats.decimate(t.col('Temp'), 20, false);
```

**Suggested usage:** Downsample dense series for overlays or export.

---

## Event detectors (`api.events` / expressions)

Y-first in expressions / `api.exprEvents`. Full `(x, y, …)` on `api.events` and `api.analysis` unless noted.

### `crossings`

Threshold crossings with interpolated x; `y === level` on each event.

| | |
|---|---|
| **Expr** | `crossings(y, level, dir?)` |
| **Hook** | `api.events.crossings(x, y, level, dir?)` |
| **Args** | `x?: NumericSeries`, `y: NumericSeries`, `level: number`, `dir?: CrossDirection` (default `'both'`) |
| **Returns** | `EventPoint[]` (`kind: 'rising' \| 'falling'`) |

```html
<vsp-stat label="100° crossings" expr="crossings(col('Temp'), 100).length"></vsp-stat>
```

```js
const pts = api.events.crossings(t.col('Time'), t.col('Temp'), 100, 'rising');
```

**Suggested usage:** Count or annotate threshold trips.  
**See also:** [`firstCross`](#firstcross), [`lastCross`](#lastcross), [`pulses`](#pulses)

---

### `firstCross` / `lastCross`

| | |
|---|---|
| **Expr** | `firstCross(y, level, dir?)` / `lastCross(…)` |
| **Hook** | `api.events.firstCross(x, y, level, dir?)` / `lastCross(…)` |
| **Args** | same as [`crossings`](#crossings) |
| **Returns** | `EventPoint \| null` |

```html
<vsp-stat label="First 100° (t)" expr="firstCross(col('Temp'), 100)?.x" format="1"></vsp-stat>
```

```js
const t0 = api.events.firstCross(t.col('Time'), t.col('Temp'), 100)?.x;
```

**Suggested usage:** Timing of first/last threshold event.  
**See also:** [`timeWhen`](#timewhen)

---

### `transitions`

Value changes between consecutive non-null samples (numeric or categorical).

| | |
|---|---|
| **Expr** | `transitions(y)` |
| **Hook** | `api.events.transitions(x, y)` |
| **Args** | `x?: NumericSeries`, `y: AnySeries` |
| **Returns** | `EventPoint[]` (`kind: 'transition'`, with `from` / `to`) |

```html
<vsp-stat label="State changes" expr="transitions(col('State')).length"></vsp-stat>
```

```js
ui.events('State', api.events.transitions(t.col('Time'), t.col('State')));
```

**Suggested usage:** Enum / mode change timelines.  
**See also:** [`statePath`](#statepath), [`dwell`](#dwell)

---

### `pulses`

Above-threshold episodes with width, area, and peak `y`.

| | |
|---|---|
| **Expr** | `pulses(y, level)` |
| **Hook** | `api.events.pulses(x, y, level)` |
| **Args** | `x?: NumericSeries`, `y: NumericSeries`, `level: number` |
| **Returns** | `EventPoint[]` (`kind: 'pulse'`, `width`, `area`, `xEnd`, `endIndex`) |

```html
<vsp-stat label="Hot pulse width" expr="pulses(col('Temp'), 100)[0]?.width" format="2"></vsp-stat>
```

```js
const hot = api.events.pulses(t.col('Time'), t.col('Temp'), 100);
```

**Suggested usage:** Episode duration / integral above a limit.  
**See also:** [`regions`](#regions), [`crossings`](#crossings)

---

### `peaks`

Local maxima filtered by prominence and optional min x-distance.

| | |
|---|---|
| **Expr** | `peaks(y, opts?)` |
| **Hook** | `api.events.peaks(x, y, opts?)` |
| **Args** | `x?: NumericSeries`, `y: NumericSeries`, `opts?: PeakOptions` |
| **Returns** | `EventPoint[]` (`kind: 'peak'`) |

```html
<vsp-stat label="Peaks" expr="peaks(col('Temp'), { minProminence: 2 }).length"></vsp-stat>
```

```js
const pks = api.events.peaks(t.col('Time'), t.col('Temp'), { minDistance: 5 });
```

**Suggested usage:** Annotate local maxima without noise.  
**See also:** [`plateaus`](#plateaus), [`outliers`](#outliers)

---

### `plateaus`

Flat runs (≥ 2 samples within `tol` of the run’s first value); `y` is the mean over the region.

| | |
|---|---|
| **Expr** | `plateaus(y, tol)` |
| **Hook** | `api.events.plateaus(x, y, tol)` |
| **Args** | `x?: NumericSeries`, `y: NumericSeries`, `tol: number` |
| **Returns** | `EventPoint[]` (`kind: 'plateau'`, interval fields) |

```html
<vsp-stat label="Settled" expr="plateaus(col('Temp'), 0.5).length"></vsp-stat>
```

```js
const flats = api.events.plateaus(t.col('Time'), t.col('Temp'), 0.25);
```

**Suggested usage:** Detect settled / hold regions.

---

### `outliers`

Points beyond `kSigma` population standard deviations from the mean.

| | |
|---|---|
| **Expr** | `outliers(y, kSigma?)` |
| **Hook** | `api.events.outliers(x, y, kSigma?)` |
| **Args** | `x?: NumericSeries`, `y: NumericSeries`, `kSigma?: number` (default `3`) |
| **Returns** | `EventPoint[]` (`kind: 'outlier'`) |

```html
<vsp-stat label="Outliers" expr="outliers(col('Temp'), 3).length"></vsp-stat>
```

```js
const bad = api.events.outliers(t.col('Time'), t.col('Temp'), 3);
```

**Suggested usage:** Flag extreme samples for review.  
**See also:** [`std`](#std--stdsample--variance)

---

### `dwell`

Total x-duration where `y === value` (sum of forward intervals `x[i+1] − x[i]`).

| | |
|---|---|
| **Expr** | `dwell(y, value)` |
| **Hook** | `api.events.dwell(x, y, value)` |
| **Args** | `x?: NumericSeries`, `y: AnySeries`, `value: number \| string` |
| **Returns** | `number` |

```html
<vsp-stat label="Time in RUN" expr="dwell(col('State'), 'RUN')" format="1"></vsp-stat>
```

```js
const inRun = api.events.dwell(t.col('Time'), t.col('State'), 'RUN');
```

**Suggested usage:** Total time spent in a state.  
**See also:** [`maxDwell`](#maxdwell), [`regions`](#regions)

---

### `countWhere`

Count samples matching an arbitrary predicate. **No X argument** in either surface.

| | |
|---|---|
| **Expr** | `countWhere(y, pred)` |
| **Hook** | `api.events.countWhere(y, pred)` |
| **Args** | `y: AnySeries`, `pred: SeriesPredicate` |
| **Returns** | `number` |

```html
<vsp-stat label="In RUN" expr="countWhere(col('State'), v => v === 'RUN')"></vsp-stat>
```

```js
const n = api.events.countWhere(t.col('Temp'), v => v > 110);
```

**Suggested usage:** Flexible sample filters (`v > 10 && v < 15`, …).  
**See also:** [`where`](#where), [`regions`](#regions), [`firstWhere`](#firstwhere)

---

### `where`

Every sample where `pred(y[i], i)` is truthy (one `EventPoint` per match). Intended for **`events`** widgets / plot annotations when you want the matching values, not just a count or the first hit.

| | |
|---|---|
| **Expr** | `where(y, pred)` |
| **Hook** | `api.events.where(x, y, pred)` |
| **Args** | `x?: NumericSeries`, `y: AnySeries`, `pred: SeriesPredicate` |
| **Returns** | `EventPoint[]` (`kind: 'where'`) — numeric `y` stored on each point; categoricals leave `y` undefined |

```html
<vsp-events title="Temp above 110°" expr="where(col('Temp'), v => v > 110)"></vsp-events>
<vsp-events title="Temp during RUN"
  expr="where(col('Temp'), (v, i) => col('State')[i] === 'RUN')"></vsp-events>
```

```js
const hot = api.events.where(t.col('Time'), t.col('Temp'), v => v > 110);
const duringRun = api.exprEvents.where(t.col('Temp'), (v, i) => t.col('State')[i] === 'RUN');
```

**Suggested usage:** List column values under a condition; use the index form to predicate on another column. Prefer [`countWhere`](#countwhere) for counts, [`firstWhere`](#firstwhere) for the first hit, and a `grid` + `columnFilters` for multi-column row browsing.  
**See also:** [`countWhere`](#countwhere), [`firstWhere`](#firstwhere), [`regions`](#regions)

---

### `regions`

Contiguous episodes where a predicate holds (one `EventPoint` per episode). `width` uses dwell-like forward-interval semantics.

| | |
|---|---|
| **Expr** | `regions(y, pred)` |
| **Hook** | `api.events.regions(x, y, pred)` |
| **Args** | `x?: NumericSeries`, `y: AnySeries`, `pred: SeriesPredicate` |
| **Returns** | `EventPoint[]` (`kind: 'region'`) — episode count is `.length` |

```html
<vsp-stat label="Hot episodes" expr="regions(col('Temp'), v => v > 100).length"></vsp-stat>
```

```js
const eps = api.events.regions(t.col('Time'), t.col('Temp'), v => v > 100);
```

**Suggested usage:** Episode counts and widths for conditional stretches.  
**See also:** [`maxRegionWidth`](#maxregionwidth), [`pulses`](#pulses), [`where`](#where)

---

## Temporal / state / series-shape / implication

### `firstWhere`

First sample where `pred(y[i], i)` is truthy.

| | |
|---|---|
| **Expr** | `firstWhere(y, pred)` |
| **Hook** | `api.events.firstWhere(x, y, pred)` |
| **Args** | `x?: NumericSeries`, `y: AnySeries`, `pred: SeriesPredicate` |
| **Returns** | `EventPoint \| null` (`kind: 'where'`) |

```html
<vsp-stat label="Enter RUN idx" expr="firstWhere(col('State'), v => v === 'RUN')?.index"></vsp-stat>
```

```js
const ev = api.events.firstWhere(t.col('Time'), t.col('State'), v => v === 'RUN');
```

**Suggested usage:** Locate the first matching sample.  
**See also:** [`where`](#where), [`timeWhen`](#timewhen)

---

### `timeWhen`

X of [`firstWhere`](#firstwhere), or `null`.

| | |
|---|---|
| **Expr** | `timeWhen(y, pred)` |
| **Hook** | `api.events.timeWhen(x, y, pred)` |
| **Args** | same as `firstWhere` |
| **Returns** | `number \| null` |

```html
<vsp-stat label="Enter RUN (t)" expr="timeWhen(col('State'), v => v === 'RUN')" format="1"></vsp-stat>
```

```js
const tx = api.events.timeWhen(t.col('Time'), t.col('State'), v => v === 'RUN');
```

**Suggested usage:** Timing gates (“enter RUN by t ≤ …”).

---

### `maxDwell`

Longest contiguous episode width where `y === value` (via `regions`).

| | |
|---|---|
| **Expr** | `maxDwell(y, value)` |
| **Hook** | `api.events.maxDwell(x, y, value)` |
| **Args** | `x?: NumericSeries`, `y: AnySeries`, `value: number \| string` |
| **Returns** | `number` (`0` if value never appears) |

```html
<vsp-stat label="Longest RUN" expr="maxDwell(col('State'), 'RUN')" format="1"></vsp-stat>
```

```js
const longest = api.events.maxDwell(t.col('Time'), t.col('State'), 'RUN');
```

**Suggested usage:** Longest continuous stay in a state.  
**See also:** [`dwell`](#dwell) (total), [`maxRegionWidth`](#maxregionwidth)

---

### `maxRegionWidth`

`Math.max(0, …regions(…).map(r => r.width))`.

| | |
|---|---|
| **Expr** | `maxRegionWidth(y, pred)` |
| **Hook** | `api.events.maxRegionWidth(x, y, pred)` |
| **Args** | `x?: NumericSeries`, `y: AnySeries`, `pred: SeriesPredicate` |
| **Returns** | `number` |

```html
<vsp-stat label="Longest hot" expr="maxRegionWidth(col('Temp'), v => v > 100)" format="1"></vsp-stat>
```

```js
const w = api.events.maxRegionWidth(t.col('Time'), t.col('Temp'), v => v > 100);
```

**Suggested usage:** Longest predicate episode; for shortest use `Math.min(...regions(...).map(r => r.width))`.

---

### `timeUntil`

Elapsed x from leaving `from` to entering `to` (handles indirect paths, e.g. `RUN → X → COOLDOWN`).

| | |
|---|---|
| **Expr** | `timeUntil(y, from, to)` |
| **Hook** | `api.events.timeUntil(x, y, from, to)` |
| **Args** | `x?: NumericSeries`, `y: AnySeries`, `from: number \| string`, `to: number \| string` |
| **Returns** | `number \| null` — null if never entered / never left / never reached `to` |

```html
<vsp-stat label="RUN→COOLDOWN" expr="timeUntil(col('State'), 'RUN', 'COOLDOWN')" format="1"></vsp-stat>
```

```js
const dt = api.events.timeUntil(t.col('Time'), t.col('State'), 'RUN', 'COOLDOWN');
```

**Suggested usage:** Transition latency between modes.  
**See also:** [`matchesSequence`](#matchessequence)

---

### `statePath`

Initial non-null value followed by each transition’s `to`.

| | |
|---|---|
| **Expr** | `statePath(y)` |
| **Hook** | `api.events.statePath(y)` |
| **Args** | `y: AnySeries` |
| **Returns** | `Array<string \| number>` |

```html
<vsp-stat label="Path len" expr="statePath(col('State')).length"></vsp-stat>
```

```js
const path = api.events.statePath(t.col('State'));
```

**Suggested usage:** Compact state sequence for logging / sequence checks.  
**See also:** [`transitions`](#transitions), [`matchesSequence`](#matchessequence)

---

### `matchesSequence`

True when `sequence` is a contiguous subsequence of [`statePath`](#statepath). Extra states before/after OK; gaps inside fail.

| | |
|---|---|
| **Expr** | `matchesSequence(y, sequence)` |
| **Hook** | `api.events.matchesSequence(y, sequence)` |
| **Args** | `y: AnySeries`, `sequence: ReadonlyArray<string \| number>` |
| **Returns** | `boolean` |

```html
<vsp-check label="Idle→Run→Cool"
  expr="matchesSequence(col('State'), ['IDLE', 'RUN', 'COOLDOWN'])"></vsp-check>
```

```js
const ok = api.events.matchesSequence(t.col('State'), ['IDLE', 'RUN', 'COOLDOWN']);
```

**Suggested usage:** Assert expected state order without caring about dwells.

---

### `forwardDelta`

| | |
|---|---|
| **Expr** | `forwardDelta(prev, next, modulus?)` |
| **Hook** | `api.events.forwardDelta(prev, next, modulus?)` |
| **Args** | `prev: number`, `next: number`, `modulus?: number` |
| **Returns** | `number` — `next − prev`, or modular wrap when `modulus > 0` |

```html
<vsp-stat label="Δ" expr="forwardDelta(10, 12)"></vsp-stat>
```

```js
const d = api.events.forwardDelta(prev, next, 65536);
```

**Suggested usage:** Building block for counter / wrap math.  
**See also:** [`uniformStep`](#uniformstep), [`isMonotonic`](#ismonotonic)

---

### `uniformStep`

Whether every consecutive finite pair has `forwardDelta === step` (within `tol`). Empty / single-point → `true`.

| | |
|---|---|
| **Expr** | `uniformStep(y, step, opts?)` |
| **Hook** | `api.events.uniformStep(y, step, opts?)` |
| **Args** | `y: NumericSeries`, `step: number`, `opts?: StepOptions` |
| **Returns** | `boolean` |

```html
<vsp-check label="Counter +1" expr="uniformStep(col('Seq'), 1)"></vsp-check>
```

```js
const ok = api.events.uniformStep(t.col('Seq'), 1, { modulus: 65536 });
```

**Suggested usage:** Validate counters / sample indices.  
**See also:** [`stepViolations`](#stepviolations)

---

### `stepViolations`

One event per bad step (`kind: 'step'`, `index` = next sample, `y` = actual forward delta).

| | |
|---|---|
| **Expr** | `stepViolations(y, step, opts?)` |
| **Hook** | `api.events.stepViolations(x, y, step, opts?)` |
| **Args** | `x?: NumericSeries`, `y: NumericSeries`, `step: number`, `opts?: StepOptions` |
| **Returns** | `EventPoint[]` |

```html
<vsp-plot x="Time" y="Seq"
  annotations="withColor(stepViolations(col('Seq'), 1), 'rgba(241,76,76,0.85)')"
  title="Step gaps"></vsp-plot>
```

```js
const gaps = api.events.stepViolations(t.col('Time'), t.col('Seq'), 1);
```

**Suggested usage:** Annotate counter discontinuities on plots.

---

### `isMonotonic`

Whether consecutive finite samples obey a monotonicity direction (optional wrap).

| | |
|---|---|
| **Expr** | `isMonotonic(y, opts?)` |
| **Hook** | `api.events.isMonotonic(y, opts?)` |
| **Args** | `y: NumericSeries`, `opts?: MonoOptions` |
| **Returns** | `boolean` |

```html
<vsp-check label="Time ↑" expr="isMonotonic(col('Time'), { direction: 'increasing' })"></vsp-check>
```

```js
const ok = api.events.isMonotonic(t.col('Time'), { direction: 'nondecreasing' });
```

**Suggested usage:** Guard sorted time / counters.  
**See also:** [`monotonicViolations`](#monotonicviolations)

---

### `monotonicViolations`

One event per violating pair (`kind: 'mono'`).

| | |
|---|---|
| **Expr** | `monotonicViolations(y, opts?)` |
| **Hook** | `api.events.monotonicViolations(x, y, opts?)` |
| **Args** | `x?: NumericSeries`, `y: NumericSeries`, `opts?: MonoOptions` |
| **Returns** | `EventPoint[]` |

```html
<vsp-stat label="Time glitches" expr="monotonicViolations(col('Time')).length"></vsp-stat>
```

```js
const bad = api.events.monotonicViolations(t.col('Time'), t.col('Time'), { direction: 'increasing' });
```

**Suggested usage:** Plot / list monotonicity failures.

---

### `implies`

Sample-wise implication: for every `i ∈ [0, n)`, `!ante(i) || cons(i)`. Vacuously true when antecedent never holds. **No X.**

| | |
|---|---|
| **Expr** | `implies(n, ante, cons)` |
| **Hook** | `api.events.implies(n, ante, cons)` |
| **Args** | `n: number`, `ante: IndexPredicate`, `cons: IndexPredicate` |
| **Returns** | `boolean` |

```html
<vsp-check label="RUN ⇒ Temp ≤ 120"
  expr="implies(data.rowCount, i => col('State')[i] === 'RUN', i => col('Temp')[i] <= 120)"></vsp-check>
```

```js
const ok = api.events.implies(
  t.rows.length,
  i => t.col('State')[i] === 'RUN',
  i => t.col('Temp')[i] <= 120
);
```

**Suggested usage:** Boolean “if A then B” over aligned rows.  
**See also:** [`violationCount`](#violationcount), [`violations`](#violations)

---

### `violationCount`

Count of indices where antecedent holds and consequent does not. **No X.**

| | |
|---|---|
| **Expr** | `violationCount(n, ante, cons)` |
| **Hook** | `api.events.violationCount(n, ante, cons)` |
| **Args** | same as [`implies`](#implies) |
| **Returns** | `number` |

```html
<vsp-stat label="Violations"
  expr="violationCount(data.rowCount, i => col('State')[i] === 'RUN', i => col('Temp')[i] <= 120)"></vsp-stat>
```

```js
const n = api.events.violationCount(t.rows.length, ante, cons);
```

**Suggested usage:** Severity / rate for implication checks.

---

### `violations`

One [`EventPoint`](#eventpoint) per implication failure (`kind: 'violation'`).

| | |
|---|---|
| **Expr** | `violations(n, ante, cons)` — X pre-bound |
| **Hook** | `api.events.violations(x, n, ante, cons)` |
| **Args** | `x?: NumericSeries`, `n: number`, `ante: IndexPredicate`, `cons: IndexPredicate` |
| **Returns** | `EventPoint[]` |

```html
<vsp-plot x="Time" y="Temp"
  annotations="withColor(violations(data.rowCount, i => col('State')[i] === 'RUN', i => col('Temp')[i] <= 120), 'rgba(241,76,76,0.85)')"
  title="RUN ⇒ Temp ≤ 120"></vsp-plot>
```

```js
const v = api.events.violations(
  t.col('Time'),
  t.rows.length,
  i => t.col('State')[i] === 'RUN',
  i => t.col('Temp')[i] <= 120
);
```

**Suggested usage:** Annotate implication failures on plots.  
**See also:** [`withColor`](#withcolor)

---

## Baseline helpers (`delta` / `pct`)

Scalar arithmetic for comparing a run to a designated `baseline` handle (expressions) or any two numbers (hooks). Same arity everywhere; also on `api.stats` / `api.analysis`.

### `delta`

| | |
|---|---|
| **Expr / Hook** | `delta(a, b)` · `api.stats.delta(a, b)` |
| **Args** | `a: number`, `b: number` |
| **Returns** | `number` — `a − b` (`NaN` if either non-finite) |

```html
<vsp-stat label="Δ peak"
  expr="delta(max(col('Temp')), max(baseline.col('Temp')))" format="1"></vsp-stat>
```

```js
const d = api.stats.delta(api.stats.max(t.col('Temp')), api.stats.max(base.col('Temp')));
```

**Suggested usage:** Absolute delta vs baseline peak / mean.  
**See also:** [Expressions — baseline](dashboard-expressions.md#baseline-delta-and-pct)

---

### `pct`

| | |
|---|---|
| **Expr / Hook** | `pct(a, b)` · `api.stats.pct(a, b)` |
| **Args** | `a: number`, `b: number` |
| **Returns** | `number` — `(a − b) / b * 100` (`NaN` if `b === 0` or either non-finite) |

```html
<vsp-stat label="% peak"
  expr="pct(max(col('Temp')), max(baseline.col('Temp')))" format="1"></vsp-stat>
```

```js
const p = api.stats.pct(cur, ref);
```

**Suggested usage:** Relative change vs baseline.

---

## `withColor`

Shallow-copy event points with a canvas CSS `color` for plot annotations. Does not mutate the input. Non-array `events` → `[]`. Empty / non-string `color` → shallow copy without tint. Non-object entries pass through.

| | |
|---|---|
| **Expr** | `withColor(events, color)` |
| **Hook** | `api.events.withColor(events, color)` / `api.analysis.withColor(…)` |
| **Args** | `events: unknown` (typically `EventPoint[]`), `color: string` |
| **Returns** | `EventPoint[]` |

```html
<vsp-plot x="Time" y="Temp"
  annotations="withColor(crossings(col('Temp'), 100, 'rising'), '#4ec9b0')"
  title="Rising crossings"></vsp-plot>
```

```js
const marked = api.events.withColor(
  api.events.peaks(t.col('Time'), t.col('Temp')),
  'rgba(241,76,76,0.85)'
);
ui.plot({ x: 'Time', y: ['Temp'], annotations: marked });
```

**Suggested usage:** Tint detector results in `annotations` / `ui.events` / `ui.plot`.  
**See also:** [`violations`](#violations), [`stepViolations`](#stepviolations), [`peaks`](#peaks)

---

## Quick index

| Group | Helpers | Hook namespace |
|---|---|---|
| Scalars / series | `numeric`, `count`, `sum`, `min`, `max`, `mean`, `median`, `std`, `stdSample`, `variance`, `percentile`, `quantiles`, `histogram`, `corr`, `rolling`, `cumsum`, `linfit`, `decimate`, `resample` | `api.stats` |
| Baseline | `delta`, `pct` | `api.stats` |
| Detectors | `crossings`, `firstCross`, `lastCross`, `transitions`, `pulses`, `peaks`, `plateaus`, `outliers`, `dwell`, `countWhere`, `where`, `regions` | `api.events` / `api.exprEvents` |
| Temporal / state | `firstWhere`, `timeWhen`, `maxDwell`, `maxRegionWidth`, `timeUntil`, `statePath`, `matchesSequence` | `api.events` / `api.exprEvents` |
| Series shape | `forwardDelta`, `uniformStep`, `stepViolations`, `isMonotonic`, `monotonicViolations` | `api.events` / `api.exprEvents` |
| Implication | `implies`, `violationCount`, `violations` | `api.events` / `api.exprEvents` |
| Annotations | `withColor` | `api.events` / `api.analysis` |

`api.analysis` mirrors the full TypeScript module (full arity for every function).

---

## Related

- [dashboard-expressions.md](dashboard-expressions.md) — sandbox context, `src()`, baseline
- [dashboard-js-hooks.md](dashboard-js-hooks.md) — `api` / `ui` contract
- [dashboard-cookbook.md](dashboard-cookbook.md) — recipes using detectors
- Source: [`src/analysis.ts`](../src/analysis.ts) · Webview: [`media/dashboard-analysis.js`](../media/dashboard-analysis.js)
