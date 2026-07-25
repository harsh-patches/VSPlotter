# Telemetry architecture moved

The telemetry engine is a **separate product**, not part of VSPlotter.

Canonical docs live in the **`telemetry`** repository:

- Planned GitLab path: [`https://gitlab.com/rafyarvelo/telemetry`](https://gitlab.com/rafyarvelo/telemetry)
- Entry point: `docs/architecture.md` (stream graph N↔M, binary envelopes for media + tabular, plugin IPC)

VSPlotter may integrate later as one of several display clients (gRPC control + WebSocket binary subscribe). Device ownership and recording stay in `telemetryd`.

If that GitLab project is not created yet, bootstrap from a local checkout with a personal token:

```bash
export GITLAB_TOKEN=glpat-...   # api + write_repository
./scripts/bootstrap-gitlab.sh
```
