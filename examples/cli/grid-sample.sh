#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
node out/cli.js grid media/data/sampledata.csv \
  --settings examples/cli/grid-settings.json \
  --title "Sample grid" \
  --out out/examples/sample-grid
echo "Open: $ROOT/out/examples/sample-grid/index.html"
