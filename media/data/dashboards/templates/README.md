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
| Run Report | `run-report.html` | Bundled `runs/run_001…004.csv` via `{{EXTENSION}}` |
| Split Run | `split-run.html` | Bundled `telemetry.csv` + `process.csv` via `{{EXTENSION}}` |
| Finance Dashboard | `finance-dashboard.html` | Bundled `finance/GOOG.csv` via `{{EXTENSION}}` |
| Feature Showcase | `feature-showcase.html` | Bundled run / split / `sampledata.csv` via `{{EXTENSION}}` |

When scaffolding into a workspace, non-blank starters **keep** `{{EXTENSION}}` sample `files` (so they open against bundled CSVs immediately). Other absolute `files` paths are dropped. Blank never gets bundled `files`.

See [docs/html-dashboards.md](../../../../docs/html-dashboards.md).
