# Dashboard JS hooks

Programmatic dashboards via a sandboxed module that **default-exports** an async builder.

Hub: [Dashboards](html-dashboards.md) · Expressions: [dashboard-expressions.md](dashboard-expressions.md) · Custom formats: [custom-formats.md](custom-formats.md)


For programmatic dashboards, point `hook` at a module that **default-exports** an async builder:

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

Naming `*.vsplotter.js` is a convention only — any `.js` path works. There is no `fs` / `require` / `vscode` in the module; the only disk access is `api.load` (host-mediated, workspace-scoped).

### Module shape

```js
export default async function ({ files, api, ui }) {
  // build the view with ui.* and api.*
}
```

The host strips `export default` and evaluates the module in the webview sandbox.

### `api` — data & analysis

| Member | Role |
|---|---|
| `api.load(path)` | Privileged read → `{ path, headers, rows, col(name) }` |
| `api.files` | Same file list as `files` |

`api.load` (and JSON/HTML plot/grid widgets) use the same host `parseFile` path as charts and grids. Registered converters under [`__formats__`](custom-formats.md) work with **no dashboard API changes**. Multi-dataset formats that need interactive params must be pinned first — see [Data sources and custom formats](dashboard-configuration.md#data-sources-and-custom-formats).

| `api.stats` | Scalars + series helpers (`min`…`count`, `percentile`, `rolling`, `histogram`, `corr`, `linfit`, …) — take a **raw series** (`t.col('Temp')`) |
| `api.events` | Detectors with **full `(x, y, …)` signatures** (unlike expression helpers) |
| `api.exprEvents` | Same detectors with **expression arity** (X pre-bound from the dashboard `x` column of the last `api.load`) |
| `api.analysis` | Full analysis mirror (`countWhere`, `regions`, and everything else) |

**Arity tip:** expression helpers bind X from the dashboard’s `x` field (`crossings(col('Temp'), 100)`). Hook `api.events` expects explicit X and Y series; `api.exprEvents` matches expression arity:

```js
const t = await api.load(files[0]);
const n = api.events.crossings(t.col('Time'), t.col('Temp'), 100).length;
const n2 = api.exprEvents.crossings(t.col('Temp'), 100).length; // same when dashboard x is Time
```

`api.events` exposes the full detector set with `(x, y, …)` arity: `crossings`, `firstCross`, `lastCross`, `transitions`, `pulses`, `peaks`, `plateaus`, `outliers`, `dwell`, `countWhere`, `regions`, temporal helpers (`firstWhere`, `timeWhen`, `maxDwell`, `timeUntil`, `statePath`, `matchesSequence`), series-shape (`uniformStep`, `stepViolations`, `isMonotonic`, `monotonicViolations`), implication (`implies`, `violationCount`, `violations`), and `withColor` (tint event points for plot annotations). The same functions also live on `api.analysis`.

```js
api.events.countWhere(t.col('Temp'), v => v > 110);
api.events.regions(t.col('Time'), t.col('Temp'), v => v > 100);
api.events.timeWhen(t.col('Time'), t.col('State'), v => v === 'RUN');
```

### `ui` — builders (computed values, not expressions)

Unlike HTML/JSON, hook UI helpers take **already-computed** values:

| Builder | Signature | Notes |
|---|---|---|
| `ui.markdown(text)` | string | Simple markdown |
| `ui.stat(label, value, format?)` | value already computed | |
| `ui.check(label, passOrSpec, detail?)` | boolean / `'pass'\|'warn'\|'fail'`, **or** LimitSpec / TimingSpec / when-spec objects (async when loading tables — prefer `await`); not an expr | |
| `ui.events(title, eventPoints[])` | array of points | |
| `ui.plot({ x, y, annotations?, limits?, title?, file? })` | `y` is a string array; `annotations` may still be an **expression string**; `limits` is a `LimitSpec` (or array); `file` defaults to last `api.load` | |
| `ui.grid({ columns?, options?, title?, file? })` | AG Grid widget; `file` defaults to last `api.load` | |

```js
await ui.check('Peak temp ≤ 125°', { column: 'Temp', max: 125, warnMax: 120 });
await ui.check('Enter RUN within 50', { column: 'State', enter: 'RUN', within: 50 });
await ui.check('Temp during RUN', {
  window: { source: 'process.csv', column: 'State', equals: 'RUN' },
  measure: { source: 'telemetry.csv', column: 'Temp', agg: 'max', max: 125 }
});
await ui.plot({
  x: 'Time',
  y: ['Temp'],
  limits: { column: 'Temp', max: 125, warnMax: 120, label: 'max' }
});
```

### Complete hook example

This mirrors the bundled [`summary.vsplotter.js`](../media/data/dashboards/summary.vsplotter.js):

```js
/*
 * VSPlotter dashboard JS hook.
 * api.load is the only call that reaches disk (via the host).
 */
export default async function ({ files, api, ui }) {
  ui.markdown('# Folder summary (JS hook)\nComputed across ' + files.length + ' runs.');

  for (const f of files) {
    const t = await api.load(f);
    const temp = t.col('Temp');
    const time = t.col('Time');
    const peak = api.stats.max(temp);
    const nCross = api.events.crossings(time, temp, 100).length;
    const base = f.split(/[\\/]/).pop();
    ui.stat(base, peak.toFixed(1) + '°  ·  ' + nCross + ' crossings');
    ui.check(base + ' — ≤ 5 crossings of 100°', nCross <= 5, nCross + ' crossings');
  }

  const first = await api.load(files[0]);
  ui.plot({
    x: 'Time',
    y: ['Temp', 'Pressure'],
    annotations: "crossings(col('Temp'), 100)",
    title: 'First run — Temp / Pressure'
  });
  ui.events(
    'First run — state transitions',
    api.events.transitions(first.col('Time'), first.col('State'))
  );
}
```

### When to prefer a hook

- Multi-file loops with custom aggregation (per-file cards, ranked lists, custom tables).
- Logic that is awkward as a single expression string.
- You want imperative control while still using `ui.plot` / `ui.check` for the final UI.

For a polished per-file report layout, prefer [HTML](dashboard-html-templates.md). For a quick aggregate summary table, prefer [JSON](dashboard-json-widgets.md).

---

