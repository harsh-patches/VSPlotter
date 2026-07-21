# Bundled dashboard HTML templates

Starter HTML fragments for **VSPlotter: New Dashboard from Template**. Each file may include an embedded manifest:

```html
<script type="application/vnd.vsplotter+json" id="vsp-dashboard">
{ "title": "…", "mode": "per-file", "x": "Time", "match": "…" }
</script>
```

| Template | File | Default data |
|---|---|---|
| Blank | `blank.html` | Workspace `match` for any CSV/TSV — no bundled samples |
| Gate Card | `gate-card.html` | Bundled `runs/run_001.csv` — check↔plot recipe cards (copy-paste shell) |
| Parameterized Rolling Checks | `parameterized-rolling.html` | Bundled `runs/run_001.csv` — toolbar parameters driving raw and rolling-window checks, plus on-chart shaded bands where the rolling mean exceeds the limit |
| Run Report | `run-report.html` | Bundled `runs/run_001.csv`, `run_002.csv`, `run_003/data.csv`, `run_004/data.csv` via `{{EXTENSION}}` |
| Split Run | `split-run.html` | Bundled `telemetry.csv` + `process.csv` via `{{EXTENSION}}` |
| Finance Dashboard | `finance-dashboard.html` | Bundled `finance/GOOG.csv` via `{{EXTENSION}}` |
| Feature Showcase | `feature-showcase.html` | Bundled runs / split / `sampledata.csv` — params (Temp sensitivity), intentional Pressure fail, baseline, report/verdict, statistics helpers, limits/timing, multi-Y / EnumTest grid |

When scaffolding into a workspace, non-blank starters **keep** `{{EXTENSION}}` sample `files` (so they open against bundled CSVs immediately). Other absolute `files` paths are dropped. Blank never gets bundled `files`.

See [docs/html-dashboards.md](../../../../docs/html-dashboards.md) (hub) and [docs/dashboard-cookbook.md](../../../../docs/dashboard-cookbook.md).
