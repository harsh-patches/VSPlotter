#!/usr/bin/env bash
# Wrapper for live-refresh-demo.py — run from repo root.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
exec python3 "$ROOT/scripts/live-refresh-demo.py" "$@"
