#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
node out/cli.js dash feature-showcase --out out/examples/feature-showcase
echo "Open: $ROOT/out/examples/feature-showcase/index.html"
echo "Note: Feature Showcase includes an intentional FAIL (tight Pressure gate)."
