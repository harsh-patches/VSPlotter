#!/usr/bin/env bash
# Demonstrate dash --check exit codes after evaluating <vsp-check> gates:
#   PASS           → exit 0
#   WARN           → exit 1  (default)
#   WARN + --allow-warn → exit 0
#   FAIL           → exit 1  (even with --allow-warn)
# Uses tiny templates under examples/cli/ (not the full Gate Card gallery).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

pass_tpl="$ROOT/examples/cli/ci-gate-pass.html"
warn_tpl="$ROOT/examples/cli/ci-gate-warn.html"
fail_tpl="$ROOT/examples/cli/ci-gate-fail.html"

echo "== PASS case (Peak temp ≤ 125°) =="
set +e
pass_json="$(node out/cli.js dash "$pass_tpl" --check --json)"
pass_code=$?
set -e
echo "$pass_json"
echo "exit=$pass_code (expect 0)"
if [[ "$pass_code" -ne 0 ]]; then
  echo "Expected PASS exit 0" >&2
  exit 1
fi
echo "$pass_json" | grep -q '"verdict": "PASS"' || {
  echo "Expected JSON verdict PASS" >&2
  exit 1
}
echo "OK: PASS → exit 0"
echo

echo "== WARN case without --allow-warn (Peak temp warn@120 / max 125) =="
set +e
warn_json="$(node out/cli.js dash "$warn_tpl" --check --json)"
warn_code=$?
set -e
echo "$warn_json"
echo "exit=$warn_code (expect 1)"
if [[ "$warn_code" -ne 1 ]]; then
  echo "Expected WARN exit 1 without --allow-warn" >&2
  exit 1
fi
echo "$warn_json" | grep -q '"verdict": "WARN"' || {
  echo "Expected JSON verdict WARN" >&2
  exit 1
}
echo "OK: WARN → exit 1 (default)"
echo

echo "== WARN case with --allow-warn =="
set +e
warn_ok_json="$(node out/cli.js dash "$warn_tpl" --check --allow-warn --json)"
warn_ok_code=$?
set -e
echo "$warn_ok_json"
echo "exit=$warn_ok_code (expect 0)"
if [[ "$warn_ok_code" -ne 0 ]]; then
  echo "Expected WARN exit 0 with --allow-warn" >&2
  exit 1
fi
echo "$warn_ok_json" | grep -q '"verdict": "WARN"' || {
  echo "Expected JSON verdict WARN" >&2
  exit 1
}
echo "OK: WARN + --allow-warn → exit 0"
echo

echo "== FAIL case (Peak temp ≤ 120°, intentional) =="
set +e
fail_json="$(node out/cli.js dash "$fail_tpl" --check --json)"
fail_code=$?
set -e
echo "$fail_json"
echo "exit=$fail_code (expect 1)"
if [[ "$fail_code" -ne 1 ]]; then
  echo "Expected FAIL exit 1" >&2
  exit 1
fi
echo "$fail_json" | grep -q '"verdict": "FAIL"' || {
  echo "Expected JSON verdict FAIL" >&2
  exit 1
}
echo "OK: FAIL → exit 1"
echo

echo "== FAIL still fails with --allow-warn =="
set +e
fail_aw_json="$(node out/cli.js dash "$fail_tpl" --check --allow-warn --json)"
fail_aw_code=$?
set -e
echo "$fail_aw_json"
echo "exit=$fail_aw_code (expect 1)"
if [[ "$fail_aw_code" -ne 1 ]]; then
  echo "Expected FAIL exit 1 even with --allow-warn" >&2
  exit 1
fi
echo "OK: FAIL + --allow-warn → exit 1"
echo

echo "== JSON single-def PASS (examples/cli/ci-gate-pass.json) =="
set +e
json_pass="$(node out/cli.js dash "$ROOT/examples/cli/ci-gate-pass.json" --check --json)"
json_pass_code=$?
set -e
echo "$json_pass"
echo "exit=$json_pass_code (expect 0)"
if [[ "$json_pass_code" -ne 0 ]]; then
  echo "Expected JSON PASS exit 0" >&2
  exit 1
fi
echo "$json_pass" | grep -q '"verdict": "PASS"' || {
  echo "Expected JSON verdict PASS" >&2
  exit 1
}
echo "OK: JSON single-def PASS → exit 0"
echo

echo "== JSON gate/kpis/verdict WARN (examples/cli/json-gate.json, peak Temp warn@120) =="
set +e
json_gate="$(node out/cli.js dash "$ROOT/examples/cli/json-gate.json" --check --json)"
json_gate_code=$?
set -e
echo "$json_gate"
echo "exit=$json_gate_code (expect 1)"
if [[ "$json_gate_code" -ne 1 ]]; then
  echo "Expected JSON gate WARN exit 1" >&2
  exit 1
fi
echo "$json_gate" | grep -q '"verdict": "WARN"' || {
  echo "Expected JSON gate verdict WARN" >&2
  exit 1
}
echo "OK: JSON gate/kpis/verdict WARN → exit 1"
echo

echo "== JSON catalog name FAIL (ci-gates.json#CI Gate FAIL) =="
set +e
json_fail="$(node out/cli.js dash "CI Gate FAIL" --settings "$ROOT/examples/cli/ci-gates.json" --check --json)"
json_fail_code=$?
set -e
echo "$json_fail"
echo "exit=$json_fail_code (expect 1)"
if [[ "$json_fail_code" -ne 1 ]]; then
  echo "Expected JSON FAIL exit 1" >&2
  exit 1
fi
echo "$json_fail" | grep -q '"verdict": "FAIL"' || {
  echo "Expected JSON verdict FAIL" >&2
  exit 1
}
echo "OK: JSON catalog FAIL → exit 1"
echo

echo "== JSON expr PASS (examples/cli/ci-gate-expr.json) =="
set +e
expr_pass="$(node out/cli.js dash "$ROOT/examples/cli/ci-gate-expr.json" --check --json)"
expr_code=$?
set -e
echo "$expr_pass"
echo "exit=$expr_code (expect 0)"
if [[ "$expr_code" -ne 0 ]]; then
  echo "Expected expr PASS exit 0" >&2
  exit 1
fi
echo "$expr_pass" | grep -q '"verdict": "PASS"' || {
  echo "Expected JSON verdict PASS for expr" >&2
  exit 1
}
echo "OK: JSON expr PASS → exit 0"
echo

echo "== JSON when + src() PASS (examples/cli/ci-gate-when.json) =="
set +e
when_pass="$(node out/cli.js dash "$ROOT/examples/cli/ci-gate-when.json" --check --json)"
when_code=$?
set -e
echo "$when_pass"
echo "exit=$when_code (expect 0)"
if [[ "$when_code" -ne 0 ]]; then
  echo "Expected when PASS exit 0" >&2
  exit 1
fi
echo "$when_pass" | grep -q '"kind": "when"' || {
  echo "Expected a when check result" >&2
  exit 1
}
echo "OK: JSON when PASS → exit 0"
echo

echo "== list dashboards/formats/templates =="
list_json="$(node out/cli.js list --json)"
echo "$list_json" | grep -q '"dashboards"' || {
  echo "Expected list --json dashboards" >&2
  exit 1
}
echo "$list_json" | grep -q '"templates"' || {
  echo "Expected list --json templates" >&2
  exit 1
}
echo "OK: list --json"
echo

echo "== doctor =="
set +e
doctor_json="$(node out/cli.js doctor --json)"
doctor_code=$?
set -e
echo "$doctor_json" | grep -q '"ok": true' || {
  echo "Expected doctor ok=true" >&2
  echo "$doctor_json" >&2
  exit 1
}
if [[ "$doctor_code" -ne 0 ]]; then
  echo "Expected doctor exit 0" >&2
  exit 1
fi
echo "$doctor_json" | grep -q '"rootVia"' || {
  echo "Expected doctor rootVia" >&2
  exit 1
}
echo "OK: doctor"
echo
echo "All check verdicts OK"
