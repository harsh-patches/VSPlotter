#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
node out/cli.js plot media/data/sampledata.csv \
  --x X --y "Sin(x)" "Cos(x)" \
  --title "Sample sine/cosine" \
  --out out/examples/sample-plot
echo "Open: $ROOT/out/examples/sample-plot/index.html"
