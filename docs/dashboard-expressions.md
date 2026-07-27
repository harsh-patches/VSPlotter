# Dashboard expression language

Sandboxed JavaScript for HTML `expr`/`value` attributes and JSON `value` / `annotations` fields. The dashboard’s `x` field binds event detectors to that column on the **widget’s bound table** (else row index). JSON / HTML **`events`** and **`plot`** widgets may set their own `x` / `x="…"` to override that binding for that widget only (plot `x` also drives annotation markers).

**Full per-function signatures** (args, returns, examples): [Analysis API](dashboard-analysis-api.md). This chapter is the tutorial / cheat sheet.

Hub: [Dashboards](html-dashboards.md) · HTML tags: [dashboard-html-templates.md](dashboard-html-templates.md) · JSON: [dashboard-json-widgets.md](dashboard-json-widgets.md) · Hooks: [dashboard-js-hooks.md](dashboard-js-hooks.md)


Expressions are JavaScript evaluated with a fixed sandbox context. Used by **HTML** `expr`/`value` attributes and **JSON** `value` / `annotations` fields. The dashboard’s `x` field binds event detectors to that column on the widget’s bound table (else row index). **`events`** and **`plot`** widgets can override with widget / attribute `x`.

### Context

| Name | Meaning |
|---|---|
| `col('Name')` | Column values (numbers, or raw strings for categoricals) |
| `x('Name')` | Alias of `col` |
| `file` | `{ path, basename, dir }` |
| `data` | `{ rowCount, headers }` |
| `params` | Toolbar parameter map (`params.name`); also `{{params.name}}` in limits/text |
| `baseline` | Handle for the designated baseline file (same shape as `src()`), when set |
| `src('file.csv')` | Handle for another matched file (`col` / stats / events) — typically composite mode |
| `Math` | Standard `Math` object |

Scalars and detectors are available both as top-level names and under `stats.*` / `events.*`.

### Scalars

`min`, `max`, `mean`, `median`, `std`, `stdSample`, `variance`, `sum`, `count`, `percentile`, `quantiles`, `histogram`, `corr`, `rolling`, `cumsum`, `linfit`, `decimate` / `resample`, `numeric`, `delta`, `pct` — each takes a series from `col(…)` (except `corr(a,b)`, `linfit(y)` / `linfit(x,y)`, and `delta`/`pct` which take scalars). See [Analysis API — scalars](dashboard-analysis-api.md#scalars--series-helpers-apistats) for full signatures (`linfit` → `{ slope, intercept, r2 }`, `histogram` → bins, `rolling` window/`stat`, …).

```html
<vsp-stat label="Mean Pressure" expr="mean(col('Pressure'))" format="2"></vsp-stat>
<vsp-stat label="Temp std" expr="std(col('Temp'))" format="2"></vsp-stat>
<vsp-stat label="P95 Temp" expr="percentile(col('Temp'), 95)" format="1"></vsp-stat>
<vsp-stat label="Rolling mean (last)" expr="rolling(col('Temp'), 5, 'mean').filter(v => v != null).slice(-1)[0]" format="1"></vsp-stat>
```

### Baseline, `delta`, and `pct`

When the dashboard sets `baseline` to a matched file (basename or path fragment), expressions gain a `baseline` handle (same shape as `src()`) plus scalar helpers:

```html
<vsp-stat label="Peak" expr="max(col('Temp'))" format="1"></vsp-stat>
<vsp-stat label="Baseline peak" expr="max(baseline.col('Temp'))" format="1"></vsp-stat>
<vsp-stat label="Δ peak" expr="delta(max(col('Temp')), max(baseline.col('Temp')))" format="1"></vsp-stat>
<vsp-stat label="% peak" expr="pct(max(col('Temp')), max(baseline.col('Temp')))" format="1"></vsp-stat>
```

### Finance-style series tips

Daily-return columns often have an empty/NaN first row. Skip it before aggregating:

```js
std(col('Daily Return (%)').slice(1))
min(col('Daily Return (%)').slice(1))
Math.max.apply(null, col('Daily Return (%)').slice(1).map(v => Math.abs(v)))
```

See [Cookbook Recipe H](dashboard-cookbook.md#recipe-h--market-comparison-aggregate) for a full peer-ticker aggregate.

### Event detectors

Detectors are Y-first: X comes from the widget `x` override (plot / events), else the dashboard `x` column on **this** table (or sample index). In composite mode, always set `source` so a shared name like `Time` is read from the intended file. Prefer `src('other.csv').crossings(…)` (handle-bound) over ambient `crossings(src('other.csv').col(…), …)` so X and Y stay on the same file.

| Helper | Returns | Typical use |
|---|---|---|
| `crossings(series, level, dir?)` | points | Threshold crossings; `dir` = `'rising'` \| `'falling'` \| `'both'` |
| `firstCross(...)` / `lastCross(...)` | one point or `null` | First/last crossing time via `?.x` |
| `transitions(series)` | points with `from`/`to` | Enum / state changes |
| `pulses(series, level)` | intervals (`width`, `area`) | Above-threshold episodes |
| `peaks(series, opts?)` | points | Local maxima |
| `plateaus(series, tol)` | intervals | Flat regions |
| `outliers(series, kSigma?)` | points | σ outliers (default 3) |
| `dwell(series, value)` | number | **Total x-duration** where `y === value` (sum of forward Δx intervals) |
| `countWhere(series, predicate)` | number | Arbitrary sample counts |
| `where(series, predicate)` | points | Every matching sample (`kind: 'where'`); use in `events` tables |
| `regions(series, predicate)` | intervals | Contiguous episodes; `.length` = episode count |
| `firstWhere(series, pred)` / `timeWhen(series, pred)` | point / x | First sample matching a predicate |
| `maxDwell(series, value)` / `maxRegionWidth(series, pred)` | number | Longest contiguous episode width (no `minDwell` — use `Math.min(...regions(…).map(r => r.width))` for shortest) |
| `timeUntil(series, from, to)` | number or `null` | Elapsed from leaving `from` to entering `to` |
| `statePath(series)` / `matchesSequence(series, seq)` | path / boolean | Contiguous state-path subsequence match |
| `forwardDelta(prev, next, modulus?)` | number | Forward step with optional uint wrap (building block for step gates) |
| `uniformStep(series, step, opts?)` / `stepViolations(...)` | boolean / points | Constant forward step (`opts.modulus` / `opts.tol`) |
| `isMonotonic(series, opts?)` / `monotonicViolations(...)` | boolean / points | Monotonicity (`direction`, optional `modulus`) |
| `implies(n, ante, cons)` / `violationCount` / `violations` | boolean / number / points | Per-sample “if A then B” |
| `withColor(events, color)` | points | Shallow-copy events with a canvas CSS `color` for plot annotations |

Option objects (`PeakOptions`, `StepOptions`, `MonoOptions`) and every return shape: [Analysis API](dashboard-analysis-api.md).

```html
<!-- Snippets -->
<vsp-stat label="First 100° (t)" expr="firstCross(col('Temp'), 100)?.x" format="1"></vsp-stat>
<vsp-stat label="Rising only" expr="crossings(col('Temp'), 100, 'rising').length"></vsp-stat>
<vsp-stat label="In RUN" expr="countWhere(col('State'), v => v === 'RUN')"></vsp-stat>
<vsp-events title="Temp above 110°" expr="where(col('Temp'), v => v > 110)"></vsp-events>
<vsp-events title="Temp during RUN" expr="where(col('Temp'), (v, i) => col('State')[i] === 'RUN')"></vsp-events>
<vsp-stat label="Hot episodes" expr="regions(col('Temp'), v => v > 100).length"></vsp-stat>
<vsp-stat label="Enter RUN (t)" expr="timeWhen(col('State'), v => v === 'RUN')" format="1"></vsp-stat>
<vsp-plot x="Time" y="Temp"
  annotations="withColor(violations(data.rowCount, i => col('State')[i] === 'RUN', i => col('Temp')[i] <= 120), 'rgba(241,76,76,0.85)')"
  title="RUN ⇒ Temp ≤ 120 (red markers)"></vsp-plot>
```

### Cross-file `src(basename)`

In **`mode: "composite"`**, all matched files are prefetched so expressions can call `src('telemetry.csv')` synchronously. The handle exposes `col`, `file`, `data`, plus the same stats/events helpers bound to that table’s x. Resolve rules match widget `source` (exact path → suffix → basename). Unresolved/unloaded `src()` throws (check shows ERROR) with a hint to use composite mode.

```html
<vsp-check
  label="Telemetry peak OK and process ends COOLDOWN"
  expr="max(src('telemetry.csv').col('Temp')) <= 125
     && src('process.csv').col('State')[src('process.csv').data.rowCount - 1] === 'COOLDOWN'"></vsp-check>
```

**`when` vs `implies`:** declarative `when` answers aggregate/cross-file questions (“max Temp during RUN”). `implies` answers per-sample gated requirements in one file (equal row counts if combining `src()` series by index).

### Indexing rows and combining checks

```html
<!-- Last row of a categorical column -->
<vsp-check
  label="Ends in COOLDOWN"
  expr="col('State')[data.rowCount - 1] === 'COOLDOWN'"
  detail="'final state: ' + col('State')[data.rowCount - 1]"></vsp-check>

<!-- Compound boolean -->
<vsp-check
  label="Temp &amp; pressure OK"
  expr="max(col('Temp')) <= 125 && max(col('Pressure')) < 3.0"
  detail="max(col('Temp'))" format="1"></vsp-check>

<!-- Per-sample implication -->
<vsp-check
  label="RUN ⇒ Temp ≤ 120"
  expr="implies(data.rowCount,
    i => col('State')[i] === 'RUN',
    i => col('Temp')[i] <= 120)"
  detail="violationCount(data.rowCount,
    i => col('State')[i] === 'RUN',
    i => col('Temp')[i] <= 120) + ' violations'"></vsp-check>
```

`detail` is itself an expression: return a number (optionally `format`ed) or build a string with `+`.

### Verifying requirements (recipe map)

| Requirement shape | Mechanism |
|---|---|
| Amplitude band / peak | Declarative `limits` (+ `limits-warn-*`) |
| Boot / dwell / sequence / leave→enter | Declarative `timing-*` or temporal helpers |
| Counter +N / monotonic (optional uint wrap) | `uniformStep` / `isMonotonic` (+ violation annotations; tint with `withColor`) |
| If state/condition A then property B (per sample) | `implies` / `violationCount` / `violations` (+ `withColor` on plot annotations) |
| Aggregate metric while in a state (esp. cross-file) | Declarative `when-*` |
| Multi-file boolean compound | `src('…')` in expr |
| Soft vs hard fail | `warn*` thresholds / `severity="warn"` / expr `'warn'` |
| Escape hatch | JS hook + `api.analysis` / `ui.check` |

---

