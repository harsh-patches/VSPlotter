#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
node out/cli.js dash gate-card --out out/examples/gate-card
echo "Open: $ROOT/out/examples/gate-card/index.html"
