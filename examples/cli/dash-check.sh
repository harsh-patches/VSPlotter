#!/usr/bin/env bash
# Gate Card includes an intentional FAIL (Temp ≤ 120 while data peaks ~124).
# Exit code 1 is expected success for this smoke script's "check works" assertion.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
set +e
node out/cli.js dash gate-card --check --json
code=$?
set -e
echo "exit=$code (expect 1 for intentional FAIL)"
if [[ "$code" -ne 1 ]]; then
  echo "Unexpected exit code" >&2
  exit 1
fi
echo "OK: check reported FAIL as expected"
