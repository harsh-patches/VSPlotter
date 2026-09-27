# CLI examples

Run these from the **repository root** after `npm run compile`.

```bash
./examples/cli/plot-sample.sh
./examples/cli/grid-sample.sh
./examples/cli/dash-gate-card.sh
./examples/cli/dash-feature-showcase.sh
./examples/cli/dash-check.sh
```

Or invoke the CLI directly — see [`docs/cli.md`](../../docs/cli.md).

| File | Purpose |
|---|---|
| `plot-sample.sh` | Sample CSV → offline plot |
| `grid-sample.sh` | Sample CSV → offline grid (`vsplotter serve out/…` for sidecar Plot Selected) |
| `plot-formats.sh` | Built-in Parquet + custom `__formats__` converter smoke |
| `dash-gate-card.sh` | Bundled Gate Card template → offline dashboard |
| `dash-feature-showcase.sh` | Bundled Feature Showcase template → offline dashboard |
| `dash-check.sh` | Headless `--check`: **PASS** / **WARN** / **FAIL** / expr / when (+ `list` / install smoke) |
| `ci-gate-expr.json` | JSON expr checks → PASS |
| `ci-gate-when.json` | JSON when + `src()` checks → PASS |
| `json-gate.json` | JSON `gate` + `kpis` + `verdict` + thermal `rollup` against bundled `run_001.csv` |
| `ci-gate-pass.html` | Minimal dashboard (Peak temp ≤ 125° → PASS) |
| `ci-gate-warn.html` | Minimal dashboard (warn@120 / max 125 → WARN; use `--allow-warn` for exit 0) |
| `ci-gate-fail.html` | Minimal dashboard (Peak temp ≤ 120° → FAIL) |
| `plot-settings.json` | Example Saved Plot Settings for `--settings` |
| `plot-decor.json` | Chart decorations (limits / σ / reflines / annotations) for `plot --settings` |
| `plot-decor-rolling.json` | Rolling μ±kσ tube example for `plot --settings` |
| `grid-settings.json` | Example grid options for `--settings` |
| `config-overrides.json` | Example `--config` overrides |
