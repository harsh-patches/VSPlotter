# Bundled dashboard HTML templates

Starter HTML fragments for **VSPlotter: New Dashboard from Template**. Each file may include an embedded manifest:

```html
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{ "title": "…", "mode": "per-file", "x": "Time", "match": "…" }
</script>
```

| Template | File | Intended data |
|---|---|---|
| Blank | `blank.html` | Any CSV/TSV — minimal live shell + commented widget examples |
| Run Report | `run-report.html` | `runs/run_*.csv` with `Time`, `Temp`, `Pressure`, `State` |
| Split Run | `split-run.html` | `telemetry.csv` + `process.csv` (composite `source`) |
| Finance Dashboard | `finance-dashboard.html` | `Date`, `Adj Close` (optional `Volume`) |
| Feature Showcase | `feature-showcase.html` | Bundled sample CSVs via `{{EXTENSION}}` paths; includes a full declarative-limits walkthrough (max/min/band, FAIL demo, check↔plot pairing) |

When scaffolding into a workspace, absolute `files` / `{{EXTENSION}}` entries are rewritten to workspace-friendly `match` patterns.

See [docs/html-dashboards.md](../../../../docs/html-dashboards.md).
