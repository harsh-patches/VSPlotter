#!/usr/bin/env bash
# Smoke: CLI format converters (built-in Parquet + __formats__ JS plugin).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

echo "== Parquet (built-in) =="
node out/cli.js plot media/data/format-demo/run.parquet \
  --x time --y temp pressure --out out/cli-smoke-parquet
test -f out/cli-smoke-parquet/index.html
test -f .vsplotter/converted/run.csv
echo "OK: parquet plot"

echo "== .vspexample (--formats demo catalog) =="
node out/cli.js plot media/data/format-demo/run.vspexample \
  --formats media/data/format-demo/vsplotter.formats.example.json \
  --x time --y temp --out out/cli-smoke-vspex
test -f out/cli-smoke-vspex/index.html
echo "OK: vspexample plot"

echo "All format converter smokes OK"
