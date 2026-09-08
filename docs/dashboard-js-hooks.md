# Dashboard JS hooks

Programmatic dashboards via a sandboxed module that **default-exports** an async builder. Hooks are a **curated JavaScript dialect**: you get `Math`, `JSON`, arrays, `Promise`, and the full analysis library — not the browser DOM, Node `fs`, or VS Code APIs.

Hub: [Dashboards](html-dashboards.md) · Full analysis reference: [dashboard-analysis-api.md](dashboard-analysis-api.md) · Expressions: [dashboard-expressions.md](dashboard-expressions.md) · Custom formats: [custom-formats.md](custom-formats.md)

---

## When to use a hook

| Prefer a hook when… | Prefer HTML/JSON when… |
|---|---|
| Multi-file loops with custom aggregation, ranking, or string-built tables | Deliverable-style reports with CSS layout |
| Logic that is awkward as one expression string | Quick aggregate / sections / composite layouts |
| You want imperative control while still using `ui.plot` / `ui.check` | Declarative tags are enough |

**Precedence** when more than one layer is set: **`hook` > `html` > `widgets`**.

---

## Registering a hook

```json
{
  "__dashboards__": {
    "Runs (JS hook)": {
      "match": ".*runs/run_.*\\.csv$",
      "mode": "per-file",
      "x": "Time",
      "hook": ".vscode/dashboards/summary.vsplotter.js"
    }
  }
}
```

Naming `*.vsplotter.js` is a convention only — any `.js` path works. Paths resolve from the workspace root (same as HTML templates).

---

## Module contract

```js
export default async function ({ files, api, ui, params }) {
  // build the view with ui.* and api.*
}
```

| Argument | Type | Meaning |
|---|---|---|
| `files` | `string[]` | Absolute paths of matched dashboard files |
| `api` | object | Data loaders + analysis (`load`, `stats`, `events`, …) |
| `ui` | object | Imperative widget builders (append to the panel) |
| `params` | `Record<string, number \| string>` | Toolbar parameter values (same as expression `params`) |

The host strips `export default` and evaluates the module in the **hook realm** (see [Stdlib](#stdlib--the-js-you-can-use)). There is no `fs` / `require` / `vscode` / `document` / `fetch`. Disk access is only via `api.load` / `api.src` / `api.loadBaseline` (host-mediated, workspace-scoped).

Hooks are **disabled in untrusted workspaces**.

---

## JS primer for non-JS authors

You only need a little JavaScript:

| Idea | Example |
|---|---|
| `async` / `await` | `const t = await api.load(files[0]);` — wait for the table before using it |
| Arrays | `files.length`, `temp.slice(1)`, `ranked.sort((a, b) => b.peak - a.peak)` |
| Arrow predicates | `v => v > 110` (same as expression `countWhere`) |
| Optional chaining | `firstCross(...)?.x` — use `undefined` safely when nothing matched |
| Template strings | `` `peak ${peak.toFixed(1)}°` `` |
| `Math` | `Math.max(a, b)`, `Math.abs(delta)`, `Math.round(x)` |

Always **`await`** `api.load`, `api.src`, `api.loadBaseline`, and preferably `ui.check` / `ui.plot` / `ui.grid` when they return a Promise (declarative gate specs and charts/grids are async).

---

## Stdlib — the JS you can use

Hooks intentionally receive a **curated** set of language fundamentals. These are bound into the module scope (not “whatever happens to be on `window`”).

### Allowed

| Binding | Typical use |
|---|---|
| `Math` | `Math.max`, `Math.min`, `Math.abs`, `Math.sqrt`, `Math.round`, … |
| `Number`, `String`, `Boolean` | Coercion / constructors |
| `Array`, `Object`, `JSON` | `JSON.stringify`, `Object.keys`, array methods |
| `Date` | Timestamps / ISO strings |
| `Map`, `Set`, `WeakMap`, `WeakSet` | Lookups and uniqueness |
| `Promise` | `await Promise.resolve(...)`, `Promise.all` |
| `Error`, `TypeError`, `RangeError` | `throw new Error('…')` |
| `parseInt`, `parseFloat`, `isFinite`, `isNaN` | Parsing / checks |
| `Infinity`, `NaN` | Sentinels |
| `console` | `console.log` / `warn` / `error` (devtools only) |

```js
const spread = Math.abs(hottest.peak - coolest.peak);
const label = JSON.stringify({ file: base, peak });
const unique = [...new Set(states)];
```

### Forbidden (shadowed / unavailable)

| Category | Examples |
|---|---|
| DOM | `document`, `window`, `globalThis`, `navigator`, `location` |
| Network | `fetch`, `XMLHttpRequest`, `WebSocket` |
| Storage | `localStorage`, `sessionStorage`, `indexedDB` |
| Host | `vscode`, `require`, `process`, `Buffer` |
| Code loading | `eval`, `Function`, `importScripts` |
| Timers / workers | `setTimeout`, `Worker`, … |

**UI ceiling:** you cannot append arbitrary HTML/DOM. Render only through **`ui.*`** builders. Analysis is open-ended; layout is deliberate.

---

## `api` — data & analysis

### `api.load(path)`

| | |
|---|---|
| **Signature** | `async (path: string) => LoadedTable` |
| **Returns** | `{ path, headers, rows, col(name) }` |
| **Side effect** | Sets the “current file” used as the default for `ui.plot` / `ui.grid` / declarative `ui.check` |

```js
const t = await api.load(files[0]);
const temp = t.col('Temp');          // any[] — missing column → []
const n = t.rows.length;             // same as headers-aligned row objects
const headers = t.headers;           // string[]
```

`rows` are objects keyed by header name (`row['Temp']`). `api.load` uses the same host `parseFile` path as charts/grids — registered [`__formats__`](custom-formats.md) converters work with **no dashboard API changes**.

### `api.files` / `api.params` / `api.x` / `api.mode` / `api.title`

| Member | Type | Meaning |
|---|---|---|
| `api.files` | `string[]` | Same list as `files` |
| `api.params` | `Record<string, number \| string>` | Same as top-level `params` |
| `api.x` | `string \| undefined` | Dashboard default X column |
| `api.mode` | string | `per-file` \| `aggregate` \| … |
| `api.title` | string | Panel title / name |

### `api.src(name)` / `api.baseline` / `api.baselineFile` / `api.loadBaseline()`

| Member | Signature | Returns |
|---|---|---|
| `api.src(name)` | `async (basename \| path) => SrcHandle` | Handle like expression `src()` (`col`, `file`, `data`, bound `stats`/`events`, flattened helpers) |
| `api.baselineFile` | — | Absolute baseline path, or `null` |
| `api.baseline` | getter | `SrcHandle \| null` if already cached |
| `api.loadBaseline()` | `async () => SrcHandle \| null` | Ensures baseline is loaded |

```js
const tele = await api.src('telemetry.csv');
const peak = tele.stats.max(tele.col('Temp')); // or max(tele.col('Temp')) on the handle

const base = await api.loadBaseline();
if (base) {
  const d = api.stats.delta(peak, base.stats.max(base.col('Temp')));
  ui.stat('Δ peak vs baseline', d, '1');
}
```

Resolve rules match widget `source` (exact path → suffix → basename). Unlike expression `src()` (which needs `mode: "composite"` prefetch), **`api.src` loads on demand**.

### `api.stats`

Scalars and series helpers — pass a **raw series** from `t.col('…')`.

Full signatures: [Analysis API — scalars](dashboard-analysis-api.md#scalars--series-helpers-apistats).

| Helpers | Notes |
|---|---|
| `min` `max` `mean` `median` `std` `stdSample` `variance` `sum` `count` | Basic reducers |
| `percentile` `quantiles` `histogram` | Distributions |
| `corr` `rolling` `cumsum` `linfit` | Relationships / windows / fit |
| `decimate` `resample` `numeric` | Series shaping |
| `delta` `pct` | Baseline-style scalar compare |

```js
const p95 = api.stats.percentile(temp, 95);
const roll = api.stats.rolling(temp, 5, 'mean');
const fit = api.stats.linfit(time, temp); // { slope, intercept, r2 }
```

### `api.events` / `api.exprEvents` / `api.analysis`

| Member | Arity | Use |
|---|---|---|
| `api.events` | Full `(x, y, …)` | Explicit series (recommended in hooks) |
| `api.exprEvents` | Expression Y-first | Same as HTML after `api.load` |
| `api.analysis` | Full library mirror | Escape hatch — everything on `VSPlotterAnalysis` |

**Arity tip:** expressions bind X from the dashboard `x` field. Hook `api.events` expects explicit X and Y:

```js
const t = await api.load(files[0]);
const n = api.events.crossings(t.col('Time'), t.col('Temp'), 100).length;
const n2 = api.exprEvents.crossings(t.col('Temp'), 100).length; // same when dashboard x is Time
```

Detectors include: `crossings`, `firstCross`, `lastCross`, `transitions`, `pulses`, `peaks`, `plateaus`, `outliers`, `dwell`, `countWhere`, `where`, `regions`, `firstWhere`, `timeWhen`, `maxDwell`, `maxRegionWidth`, `timeUntil`, `statePath`, `matchesSequence`, `forwardDelta`, `uniformStep`, `stepViolations`, `isMonotonic`, `monotonicViolations`, `implies`, `violationCount`, `violations`, `withColor`.

Full signatures: [Analysis API](dashboard-analysis-api.md).

```js
api.events.countWhere(t.col('Temp'), v => v > 110);
ui.events('Temp above 110°', api.exprEvents.where(t.col('Temp'), v => v > 110));
api.events.regions(t.col('Time'), t.col('Temp'), v => v > 100);
api.events.timeWhen(t.col('Time'), t.col('State'), v => v === 'RUN');
```

---

## `ui` — builders (computed values, not expressions)

Unlike HTML/JSON, hook UI helpers take **already-computed** values (except plot `annotations`, which may still be an **expression string**).

Each builder **appends** a widget to the panel and returns `void` or a `Promise` (await async ones).

### `ui.markdown(text)`

| | |
|---|---|
| **Signature** | `(text: string) => void` |
| **Markdown** | `#` / `##` / `###`, paragraphs, `` `code` `` only (no bold/lists) |

```js
ui.markdown('# Folder summary\nComputed across ' + files.length + ' runs.');
```

### `ui.stat(label, value, format?)`

| | |
|---|---|
| **Signature** | `(label: string, value: any, format?: string) => void` |
| **format** | Decimal places when `value` is a number (`'0'`, `'1'`, …) |

```js
ui.stat('Peak Temp', api.stats.max(temp), '1');
ui.stat(base, peak.toFixed(1) + '° · ' + nCross + ' crossings');
```

### `ui.check(label, passOrSpec, detail?)`

| | |
|---|---|
| **Signature** | `(label, passOrSpec, detail?) => void \| Promise<void>` |
| **passOrSpec** | `boolean` \| `'pass'\|'warn'\|'fail'` \| **LimitSpec** \| **TimingSpec** \| **WhenSpec** |
| **detail** | Optional supporting text (already computed string/number) |
| **Precedence** | when > timing > limits > boolean / status string |

**Prefer `await`** when passing limit/timing/when objects (they load tables).

```js
ui.check('≤ 5 crossings', nCross <= 5, nCross + ' crossings');
ui.check('Soft fail demo', false); // FAIL
ui.check('Explicit warn', 'warn', 'review');

await ui.check('Peak temp ≤ 125°', { column: 'Temp', max: 125, warnMax: 120 });
await ui.check('Enter RUN within 50', { column: 'State', enter: 'RUN', within: 50 });
await ui.check('Temp during RUN', {
  window: { source: 'process.csv', column: 'State', equals: 'RUN' },
  measure: { source: 'telemetry.csv', column: 'Temp', agg: 'max', max: 125 }
});
```

#### LimitSpec (object fields)

| Field | Type | Meaning |
|---|---|---|
| `column` | string | Column to gate |
| `min` / `max` | number | Hard bounds (at least one) |
| `warnMin` / `warnMax` | number? | Soft band → WARN |
| `label` | string? | Caption |
| `file` | string? | Override table (default: last `api.load`) |

#### TimingSpec

| Field | Meaning |
|---|---|
| `column` | State / categorical column |
| `enter` / `within` / `warnWithin` | First-enter deadline from series start |
| `hold` / `holdMin` / `holdMax` / `warnHoldMin` | Contiguous dwell via `maxDwell` |
| `sequence` | Array of contiguous state-path tokens |
| `from` / `to` / `gapMax` / `warnGapMax` | Leave→enter gap via `timeUntil` |
| `file` | Optional file override |

#### WhenSpec (window → measure)

| Field | Meaning |
|---|---|
| `window.source` / `column` / `equals` | Window file + state |
| `measure.source` / `column` / `agg` | `min` \| `max` \| `mean` |
| `measure.min` / `max` / `warnMin` / `warnMax` | Aggregate bounds |

### `ui.events(title, eventPoints[])`

| | |
|---|---|
| **Signature** | `(title: string, eventPoints: EventPoint[]) => void` |

```js
ui.events('State transitions', api.events.transitions(time, state));
```

### `ui.plot(widget)`

| | |
|---|---|
| **Signature** | `async (widget: PlotWidget) => void` |
| **Required** | `y: string[]` (column names) |
| **Common** | `x?`, `title?`, `span?`, `annotations?` (expr string), `limits?`, `file?` |
| **Also accepted** | `subplots`, `subplotGroups`, `sigmaBounds`, `referenceLines`, … (same as JSON plot widgets) |
| **Default `file`** | Last `api.load` / `api.src` |

```js
await ui.plot({
  x: 'Time',
  y: ['Temp'],
  annotations: "crossings(col('Temp'), 100)",
  limits: { column: 'Temp', max: 125, warnMax: 120, label: 'max' },
  title: 'Temp with corridor',
  opts: {
    axes: [
      { label: 'Time' },
      { scale: 'numeric', label: '°C', precision: 4 }
    ]
  }
});
```

Optional `opts.axes[].precision` (integer 1–12) sets significant figures for that Y axis’s ticks and live legend; omit for auto. Same field as chart Settings → Axes and CLI `--settings`.

### `ui.grid(widget)`

| | |
|---|---|
| **Signature** | `async (widget) => void` |
| **Hook-style** | `{ columns?: string[], options?: object, title?, file? }` |
| **JSON aliases** | `userOptions.visibleColumns` ↔ `columns`; `gridOptions` ↔ `options` |
| **Default `file`** | Last `api.load` |

```js
await ui.grid({ columns: ['Time', 'Temp', 'State'], title: 'Samples' });
await ui.grid({
  gridOptions: { pagination: true, paginationPageSize: 25 },
  userOptions: { visibleColumns: ['Time', 'Temp'] }
});
```

---

## Complete example

Bundled sample: [`summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js).

```js
export default async function ({ files, api, ui, params }) {
  const limitHint = (params && params.tempLimit != null) ? params.tempLimit : 125;
  ui.markdown('# Folder summary\n' + files.length + ' runs. Gate hint: ' + limitHint + '°');

  const ranked = [];
  for (const f of files) {
    const t = await api.load(f);
    const temp = t.col('Temp');
    const time = t.col('Time');
    const peak = api.stats.max(temp);
    const nCross = api.events.crossings(time, temp, 100).length;
    const base = f.split(/[\\/]/).pop();
    ranked.push({ base, peak, nCross, file: f });
    ui.stat(base, peak.toFixed(1) + '° · ' + nCross + ' crossings');
    ui.check(base + ' — ≤ 5 crossings', nCross <= 5, nCross + ' crossings');
  }

  ranked.sort((a, b) => b.peak - a.peak);
  if (ranked.length) {
    const hottest = ranked[0];
    ui.markdown('## Hottest\n`' + hottest.base + '` @ ' + hottest.peak.toFixed(1) +
      '° (spread ' + Math.abs(hottest.peak - ranked[ranked.length - 1].peak).toFixed(1) + '°)');
  }

  await ui.plot({
    span: 4,
    x: 'Time',
    y: ['Temp', 'Pressure'],
    annotations: "crossings(col('Temp'), 100)",
    title: 'First run — Temp / Pressure'
  });
}
```

---

## Recipes

### Rank files by a metric

```js
const rows = [];
for (const f of files) {
  const t = await api.load(f);
  rows.push({ file: f, peak: api.stats.max(t.col('Temp')) });
}
rows.sort((a, b) => b.peak - a.peak);
ui.markdown(rows.map((r, i) => (i + 1) + '. ' + r.file.split(/[\\/]/).pop() +
  ' — ' + r.peak.toFixed(1)).join('\n'));
```

### Markdown table from computed rows

```js
let md = '# Peaks\nFile | Peak\n';
for (const f of files) {
  const t = await api.load(f);
  md += f.split(/[\\/]/).pop() + ' | ' + api.stats.max(t.col('Temp')).toFixed(1) + '\n';
}
ui.markdown(md); // note: tiny markdown has no real tables — use " | " lines or ui.stat cards
```

Prefer `ui.stat` cards or JSON `compare` for true tables; markdown is headings + paragraphs + code only.

### Declarative limits / timing / when

```js
await ui.check('Peak ≤ 125', { column: 'Temp', max: 125, warnMax: 120 });
await ui.check('Enter RUN ≤ 50', { column: 'State', enter: 'RUN', within: 50 });
```

### Baseline delta

```js
const t = await api.load(files[0]);
const base = await api.loadBaseline();
const peak = api.stats.max(t.col('Temp'));
if (base) {
  const bPeak = base.stats.max(base.col('Temp'));
  ui.stat('Δ peak', api.stats.delta(peak, bPeak), '1');
  ui.stat('% peak', api.stats.pct(peak, bPeak), '1');
}
```

### Rolling / percentile gate

```js
const t = await api.load(files[0]);
const lastRoll = api.stats.rolling(t.col('Temp'), 5, 'mean').filter(v => v != null).slice(-1)[0];
ui.stat('Rolling mean (last)', lastRoll, '1');
ui.check('P95 ≤ 120', api.stats.percentile(t.col('Temp'), 95) <= 120);
```

### Multi-file via `api.src`

```js
const tele = await api.src('telemetry.csv');
const proc = await api.src('process.csv');
ui.stat('Peak Temp', tele.stats.max(tele.col('Temp')), '1');
ui.stat('Transitions', api.events.transitions(proc.col('Time'), proc.col('State')).length);
```

---

## Errors & trust

| Situation | Behavior |
|---|---|
| Untrusted workspace | Hook does not run; error banner |
| Missing default export function | Throws at compile time |
| Bad column name | `col` returns `[]`; reducers often yield `NaN` |
| `api.src` unknown file | Throws with a hint to include it in the dashboard file list |
| `ui.plot` / `ui.grid` failure | Error widget in the panel |

---

## Related

- [Analysis API](dashboard-analysis-api.md) — every detector and scalar  
- [HTML templates](dashboard-html-templates.md) — richer layout  
- [JSON widgets](dashboard-json-widgets.md) — aggregate / `compare`  
- [Cookbook Recipe G](dashboard-cookbook.md#recipe-g--js-hook-multi-file-cards)  
- Bundled sample: [`summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js)
