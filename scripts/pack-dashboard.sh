#!/usr/bin/env bash
# Pack a VSPlotter HTML dashboard for browser-only deploy (no VS Code / Node).
#
# Portable Bash for Linux and Git Bash: mkdir, cp, sed, awk, find, grep, mktemp.
#
#   ./scripts/pack-dashboard.sh gate-card
#   ./scripts/pack-dashboard.sh path/to/my-dashboard.html --out dist/report
#   ./scripts/pack-dashboard.sh my.html --files a.csv --report-run-id "$CI_COMMIT_SHORT_SHA"
#
# Resolves manifest files[] and source="…" from disk ({{EXTENSION}} → repo/extension
# root) and embeds them so index.html opens offline (file://).
#
# Shipped in the VSIX and in the git checkout under scripts/.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
CALLER_CWD="$(pwd)"
TEMPLATES_DIR="$ROOT/media/data/dashboards/templates"
MEDIA="$ROOT/media"
DASHBOARDS_DATA="$ROOT/media/data/dashboards"

TEMPLATE=""
OUT=""
TITLE=""
REPORT_RUN_ID=""
EMBED_DATA=1
DO_CHECK=0
ALLOW_WARN=0
EXTRA_FILES=()

usage() {
  cat <<'EOF'
Usage:
  pack-dashboard.sh <template-id|path.html> [--out <dir>] [options]

Options:
  --files a.csv …       Extra/override CSV paths
  --title <str>         Override manifest title
  --report-run-id <str> Set report.runId
  --no-embed-data       Skip CSV embed (FileReader-only page)
  --check               After pack, evaluate declarative limits checks; exit 1 if verdict ≠ PASS
  --allow-warn          With --check, treat WARN as success (only FAIL fails the exit code)
  --help

Default --out: out/<template-stem>/  (under the current working directory)
Needs Bash + cp/mkdir/sed/awk/find/grep. No Node, Python, npm, or VS Code.

Headless --check supports <vsp-check> tags that use limits-* (same as IDE limits gates).
Checks that only use expr / timing / when are reported as SKIP and do not affect the verdict.
EOF
  exit "${1:-0}"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage 0 ;;
    --template) TEMPLATE="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    --title) TITLE="${2:-}"; shift 2 ;;
    --report-run-id) REPORT_RUN_ID="${2:-}"; shift 2 ;;
    --no-embed-data) EMBED_DATA=0; shift ;;
    --check) DO_CHECK=1; shift ;;
    --allow-warn) ALLOW_WARN=1; shift ;;
    --files)
      shift
      while [[ $# -gt 0 && "$1" != --* ]]; do
        EXTRA_FILES+=("$1"); shift
      done
      ;;
    --*)
      echo "Unknown flag: $1" >&2
      usage 1
      ;;
    *)
      if [[ -z "$TEMPLATE" ]]; then
        TEMPLATE="$1"
      else
        EXTRA_FILES+=("$1")
      fi
      shift
      ;;
  esac
done

[[ -n "$TEMPLATE" ]] || usage 1

json_escape() {
  awk -v s="$1" 'BEGIN {
    gsub(/\\/, "\\\\", s)
    gsub(/"/, "\\\"", s)
    gsub(/\t/, "\\t", s)
    gsub(/\r/, "", s)
    gsub(/\n/, "\\n", s)
    printf "%s", s
  }'
}

resolve_template() {
  local spec="$1" as_path candidate index_file file dir base
  if [[ "$spec" = /* ]]; then
    as_path="$spec"
  else
    as_path="$CALLER_CWD/$spec"
  fi
  if [[ -f "$as_path" ]]; then
    case "$as_path" in
      *.html|*.htm|*.HTML|*.HTM)
        dir="$(cd "$(dirname "$as_path")" && pwd)"
        base="$(basename "$as_path")"
        printf '%s/%s\n' "$dir" "$base"
        return 0
        ;;
    esac
  fi
  index_file="$TEMPLATES_DIR/index.json"
  if [[ -f "$index_file" ]]; then
    file="$(awk -v id="$spec" '
      /"id"[[:space:]]*:/ {
        line=$0
        sub(/.*"id"[[:space:]]*:[[:space:]]*"/, "", line)
        sub(/".*/, "", line)
        cur=line
      }
      /"file"[[:space:]]*:/ && cur == id {
        line=$0
        sub(/.*"file"[[:space:]]*:[[:space:]]*"/, "", line)
        sub(/".*/, "", line)
        print line
        exit
      }
    ' "$index_file")"
    if [[ -n "$file" && -f "$TEMPLATES_DIR/$file" ]]; then
      printf '%s\n' "$TEMPLATES_DIR/$file"
      return 0
    fi
  fi
  candidate="$TEMPLATES_DIR/$spec"
  case "$spec" in
    *.html|*.htm) ;;
    *) candidate="$TEMPLATES_DIR/${spec}.html" ;;
  esac
  if [[ -f "$candidate" ]]; then
    printf '%s\n' "$candidate"
    return 0
  fi
  return 1
}

csv_to_table_json() {
  awk '
  function esc(s) {
    gsub(/\\/, "\\\\", s)
    gsub(/"/, "\\\"", s)
    gsub(/\t/, "\\t", s)
    gsub(/\r/, "", s)
    return s
  }
  function isnum(s) {
    return (s ~ /^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/)
  }
  {
    sub(/\r$/, "", $0)
    n = split($0, c, /,/)
    if (NR == 1) {
      nh = n
      for (i = 1; i <= n; i++) {
        h = c[i]
        gsub(/^"/, "", h); gsub(/"$/, "", h)
        headers[i] = h
      }
      next
    }
    rc++
    for (i = 1; i <= nh; i++) {
      v = (i <= n ? c[i] : "")
      gsub(/^"/, "", v); gsub(/"$/, "", v)
      rows[rc, i] = v
    }
  }
  END {
    printf "{\"headers\":["
    for (i = 1; i <= nh; i++) {
      if (i > 1) printf ","
      printf "\"%s\"", esc(headers[i])
    }
    printf "],\"rows\":["
    for (r = 1; r <= rc; r++) {
      if (r > 1) printf ","
      printf "{"
      for (i = 1; i <= nh; i++) {
        if (i > 1) printf ","
        v = rows[r, i]
        printf "\"%s\":", esc(headers[i])
        if (v == "") printf "\"\""
        else if (isnum(v)) printf "%s", v
        else printf "\"%s\"", esc(v)
      }
      printf "}"
    }
    printf "]}"
  }
  ' "$1"
}

extract_manifest() {
  awk '
    BEGIN { grab=0; buf="" }
    tolower($0) ~ /<script[^>]*type=["'\'']application\/vnd\.vsplotter\+json["'\'']/ { grab=1; next }
    tolower($0) ~ /<script[^>]*id=["'\'']vsp-dashboard["'\'']/ { grab=1; next }
    grab && /<\/script>/ {
      printf "%s", buf
      exit
    }
    grab { buf = buf $0 "\n" }
  ' "$1"
}

strip_manifest() {
  awk '
    BEGIN { skip=0 }
    tolower($0) ~ /<script[^>]*type=["'\'']application\/vnd\.vsplotter\+json["'\'']/ { skip=1; next }
    tolower($0) ~ /<script[^>]*id=["'\'']vsp-dashboard["'\'']/ { skip=1; next }
    skip && /<\/script>/ { skip=0; next }
    !skip { print }
  ' "$1"
}

manifest_file_refs() {
  awk '
    /"files"[[:space:]]*:[[:space:]]*\[/ {
      infiles=1
      # Only scan after the opening [
      sub(/.*"files"[[:space:]]*:[[:space:]]*\[/, "")
    }
    infiles {
      while (match($0, /"[^"]+"/)) {
        s = substr($0, RSTART+1, RLENGTH-2)
        print s
        $0 = substr($0, RSTART+RLENGTH)
      }
      if (/\]/) exit
    }
  ' "$1"
}

collect_sources() {
  grep -oE 'source[[:space:]]*=[[:space:]]*"[^"]+"' "$1" 2>/dev/null \
    | sed -E 's/^source[[:space:]]*=[[:space:]]*"//; s/"$//' || true
}

find_by_basename() {
  local base="$1" dir found
  for dir in "$2" "$(dirname "$2")" "$DASHBOARDS_DATA" "$CALLER_CWD"; do
    [[ -d "$dir" ]] || continue
    found="$(find "$dir" -maxdepth 5 -type f -name "$base" 2>/dev/null | head -n 1 || true)"
    if [[ -n "$found" ]]; then
      printf '%s\n' "$found"
      return 0
    fi
  done
  return 1
}

resolve_data_file() {
  local ref="$1" template_dir="$2" s candidate base
  s="$ref"
  s="${s//\{\{EXTENSION\}\}/$ROOT}"
  s="$(printf '%s' "$s" | sed -E "s/\\{\\{[[:space:]]*EXTENSION[[:space:]]*\\}\\}/$(printf '%s' "$ROOT" | sed 's/[&/\]/\\&/g')/g")"

  if [[ "$s" = /* ]]; then
    [[ -f "$s" ]] && { printf '%s\n' "$s"; return 0; }
  else
    for candidate in "$CALLER_CWD/$s" "$template_dir/$s" "$ROOT/$s" "$DASHBOARDS_DATA/$s"; do
      if [[ -f "$candidate" ]]; then
        printf '%s\n' "$candidate"
        return 0
      fi
    done
  fi
  base="$(basename "$s")"
  find_by_basename "$base" "$template_dir"
}

file_to_json_string() {
  awk '
    BEGIN { ORS="" }
    {
      line=$0
      gsub(/\\/, "\\\\", line)
      gsub(/"/, "\\\"", line)
      gsub(/\t/, "\\t", line)
      gsub(/\r/, "", line)
      if (NR > 1) printf "\\n"
      printf "%s", line
    }
  ' "$1"
}

# --- resolve template / out ---------------------------------------------------

TEMPLATE_PATH="$(resolve_template "$TEMPLATE" || true)"
if [[ -z "${TEMPLATE_PATH:-}" || ! -f "$TEMPLATE_PATH" ]]; then
  echo "Template not found: $TEMPLATE" >&2
  exit 1
fi

STEM="$(basename "$TEMPLATE_PATH")"
STEM="${STEM%.*}"
if [[ -z "$OUT" ]]; then
  OUT="$CALLER_CWD/out/$STEM"
elif [[ "$OUT" != /* ]]; then
  OUT="$CALLER_CWD/$OUT"
fi

mkdir -p "$OUT/lib"
for rel in \
  lib/uPlot.min.css \
  lib/uPlot.iife.min.js \
  lib/ag-grid-community.min.js \
  darktheme.css \
  export-uplot.js \
  plot-decor.js \
  dashboard-analysis.js \
  dashboard-data-local.js \
  dashboard.js \
  dashboard-standalone.js
do
  src="$MEDIA/$rel"
  [[ -f "$src" ]] || { echo "Missing media asset: $rel" >&2; exit 1; }
  mkdir -p "$(dirname "$OUT/$rel")"
  cp "$src" "$OUT/$rel"
done

TMP="$(mktemp -d "${TMPDIR:-/tmp}/vsplotter-pack.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

extract_manifest "$TEMPLATE_PATH" > "$TMP/manifest.json" || true
[[ -s "$TMP/manifest.json" ]] || echo '{}' > "$TMP/manifest.json"
strip_manifest "$TEMPLATE_PATH" > "$TMP/body.html"

# Build def JSON: start from manifest, override title/report/files via a rebuilt object.
# Keep original manifest text when possible; inject overrides with a small awk pass.
DEF_SRC="$TMP/manifest.json"
if [[ -n "$TITLE" ]]; then
  awk -v title="$TITLE" '
    BEGIN { done=0 }
    {
      if (!done && /"title"[[:space:]]*:/) {
        sub(/"title"[[:space:]]*:[[:space:]]*"[^"]*"/, "\"title\": \"" title "\"")
        done=1
      }
      print
    }
    END {
      if (!done) {
        # cannot easily inject; leave as-is (title still in packed htmlBody context)
      }
    }
  ' "$DEF_SRC" > "$TMP/manifest2.json"
  DEF_SRC="$TMP/manifest2.json"
fi
if [[ -n "$REPORT_RUN_ID" ]]; then
  if grep -q '"runId"' "$DEF_SRC"; then
    sed -E 's/"runId"[[:space:]]*:[[:space:]]*"[^"]*"/"runId": "'"$REPORT_RUN_ID"'"/' "$DEF_SRC" > "$TMP/manifest3.json"
    DEF_SRC="$TMP/manifest3.json"
  else
    # prepend report field after opening brace
    sed -E 's/\{/{\n  "report": { "runId": "'"$REPORT_RUN_ID"'" },/' "$DEF_SRC" > "$TMP/manifest3.json"
    DEF_SRC="$TMP/manifest3.json"
  fi
fi

TEMPLATE_DIR="$(dirname "$TEMPLATE_PATH")"
FILE_KEYS=()
MISSING=()
echo '{}' > "$TMP/tables.json"

if [[ "$EMBED_DATA" -eq 1 ]]; then
  REFS=()
  while IFS= read -r ref; do
    [[ -n "$ref" ]] && REFS+=("$ref")
  done < <(manifest_file_refs "$DEF_SRC")
  while IFS= read -r ref; do
    [[ -n "$ref" ]] || continue
    dup=0
    for e in "${REFS[@]+"${REFS[@]}"}"; do
      [[ "$e" == "$ref" ]] && dup=1 && break
    done
    [[ $dup -eq 0 ]] && REFS+=("$ref")
  done < <(collect_sources "$TMP/body.html")
  for f in "${EXTRA_FILES[@]+"${EXTRA_FILES[@]}"}"; do
    REFS+=("$f")
  done

  PARTS=()
  SEEN="|"
  : > "$TMP/csv_map"
  for ref in "${REFS[@]+"${REFS[@]}"}"; do
    abs="$(resolve_data_file "$ref" "$TEMPLATE_DIR" || true)"
    if [[ -z "${abs:-}" ]]; then
      MISSING+=("$ref")
      continue
    fi
    case "$SEEN" in
      *"|$abs|"*) continue ;;
    esac
    SEEN="${SEEN}${abs}|"
    key="$(basename "$abs")"
    tj="$(csv_to_table_json "$abs")"
    rows="$(printf '%s' "$tj" | awk 'BEGIN{RS="{"; ORS=""} NR>2{c++} END{print c+0}')"
    echo "Embedded $key ($rows rows) ← ${abs#$ROOT/}"
    PARTS+=("\"$(json_escape "$key")\":$tj")
    FILE_KEYS+=("$key")
    printf '%s\t%s\n' "$key" "$abs" >> "$TMP/csv_map"
  done

  {
    printf '{'
    first=1
    for p in "${PARTS[@]+"${PARTS[@]}"}"; do
      [[ $first -eq 1 ]] || printf ','
      first=0
      printf '%s' "$p"
    done
    printf '}'
  } > "$TMP/tables.json"

  if [[ ${#MISSING[@]} -gt 0 ]]; then
    echo "Warning: could not resolve on disk:" >&2
    for m in "${MISSING[@]}"; do echo "  - $m" >&2; done
  fi
fi

# Force def.files to embedded keys when present
if [[ ${#FILE_KEYS[@]} -gt 0 ]]; then
  FILES_JSON='['
  first=1
  for k in "${FILE_KEYS[@]}"; do
    [[ $first -eq 1 ]] || FILES_JSON+=','
    first=0
    FILES_JSON+="\"$(json_escape "$k")\""
  done
  FILES_JSON+=']'
  # Drop existing files array then inject after {
  awk -v files="$FILES_JSON" '
    BEGIN { skip=0; injected=0 }
    {
      if (skip) {
        if (/\]/) { skip=0; next }
        next
      }
      if (/"files"[[:space:]]*:/) {
        # remove this line through ]
        line=$0
        if (line ~ /\]/) {
          # single-line files — strip it
          sub(/"files"[[:space:]]*:[^,}]*/, "", line)
          # fall through to print with inject later
        } else {
          skip=1
          next
        }
      }
      if (!injected && /\{/) {
        sub(/\{/, "{ \"files\": " files ",", $0)
        injected=1
      }
      print
    }
  ' "$DEF_SRC" > "$TMP/def.json"
  DEF_SRC="$TMP/def.json"
fi

BODY_ESC="$(file_to_json_string "$TMP/body.html")"

# Drop trailing commas before } or ] (invalid JSON left by files rewrite)
tr '\n' ' ' < "$DEF_SRC" \
  | sed -E -e 's/,[[:space:]]*\}/}/g' -e 's/,[[:space:]]*\]/]/g' \
  > "$TMP/def.clean.json"
DEF_SRC="$TMP/def.clean.json"

{
  printf '{\n  "version": 1,\n  "def": '
  cat "$DEF_SRC"
  printf ',\n  "tables": '
  if [[ "$EMBED_DATA" -eq 1 ]]; then
    cat "$TMP/tables.json"
  else
    printf '{}'
  fi
  printf ',\n  "htmlBody": "%s"\n}\n' "$BODY_ESC"
} > "$TMP/payload.json"

cp "$TMP/payload.json" "$OUT/data.json"

SHELL_SRC="$MEDIA/dashboard-standalone.html"
[[ -f "$SHELL_SRC" ]] || { echo "Missing $SHELL_SRC" >&2; exit 1; }

awk -v pf="$TMP/payload.json" '
  BEGIN {
    while ((getline line < pf) > 0) {
      if (have) payload = payload ORS line
      else { payload = line; have=1 }
    }
    close(pf)
  }
  /id="vsp-standalone-payload"/ {
    print
    print payload
    while (getline > 0) {
      if (/<\/script>/) { print; next }
    }
  }
  { print }
' "$SHELL_SRC" > "$OUT/index.html"

echo "Template: ${TEMPLATE_PATH#$ROOT/}"
echo "Packed dashboard → $OUT"
echo "Open: $OUT/index.html"
if [[ "$EMBED_DATA" -ne 1 || ${#FILE_KEYS[@]} -eq 0 ]]; then
  echo "Note: no CSV embedded — use the page file picker / drop zone to load data."
fi

# --- headless check (declarative limits-*) ------------------------------------

attr_of() {
  local blob="$1" name="$2"
  printf '%s' "$blob" | sed -nE 's/.*'"$name"'[[:space:]]*=[[:space:]]*"([^"]*)".*/\1/p' | head -n 1
}

lookup_csv() {
  local key="$1" k p
  if [[ -f "$TMP/csv_map" ]]; then
    while IFS=$'\t' read -r k p; do
      if [[ "$k" == "$key" ]]; then
        printf '%s\n' "$p"
        return 0
      fi
    done < "$TMP/csv_map"
  fi
  resolve_data_file "$key" "$TEMPLATE_DIR"
}

# Prints: status<TAB>label<TAB>detail
eval_limits_check() {
  local blob="$1"
  local label col src csv min max wmin wmax
  label="$(attr_of "$blob" label)"
  col="$(attr_of "$blob" limits-column)"
  [[ -n "$col" ]] || { printf 'skip\t%s\tno limits-column\n' "${label:-check}"; return 0; }
  min="$(attr_of "$blob" limits-min)"
  max="$(attr_of "$blob" limits-max)"
  wmin="$(attr_of "$blob" limits-warn-min)"
  wmax="$(attr_of "$blob" limits-warn-max)"
  if [[ -z "$min" && -z "$max" ]]; then
    printf 'skip\t%s\tno limits-min/max\n' "${label:-check}"
    return 0
  fi
  src="$(attr_of "$blob" source)"
  if [[ -z "$src" ]]; then
    if [[ ${#FILE_KEYS[@]} -gt 0 ]]; then
      src="${FILE_KEYS[0]}"
    else
      printf 'skip\t%s\tno CSV source\n' "${label:-check}"
      return 0
    fi
  fi
  csv="$(lookup_csv "$(basename "$src")" || true)"
  if [[ -z "${csv:-}" || ! -f "$csv" ]]; then
    printf 'fail\t%s\tCSV not found: %s\n' "${label:-check}" "$src"
    return 0
  fi
  awk -v col="$col" -v minv="$min" -v maxv="$max" -v wmin="$wmin" -v wmax="$wmax" -v label="$label" '
    function isnum(s) { return (s ~ /^-?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/) }
    BEGIN { FS=","; colidx=0; smin=""; smax=""; n=0; dead=0 }
    NR==1 {
      for (i=1; i<=NF; i++) {
        h=$i; gsub(/^"/,"",h); gsub(/"$/,"",h)
        if (h==col) colidx=i
      }
      if (!colidx) { printf "fail\t%s\tcolumn not found: %s\n", label, col; dead=1; exit }
      next
    }
    dead { next }
    {
      v=$colidx; gsub(/^"/,"",v); gsub(/"$/,"",v); gsub(/\r/,"",v)
      if (v=="" || !isnum(v)) next
      x=v+0; n++
      if (smin=="" || x<smin) smin=x
      if (smax=="" || x>smax) smax=x
    }
    END {
      if (dead) exit
      if (n==0) { printf "fail\t%s\tno numeric samples\n", label; exit }
      status="pass"
      if (minv!="" && smin+0 < minv+0) status="fail"
      if (maxv!="" && smax+0 > maxv+0) status="fail"
      if (status=="pass") {
        if (wmin!="" && smin+0 < wmin+0) status="warn"
        if (wmax!="" && smax+0 > wmax+0) status="warn"
      }
      printf "%s\t%s\tmin=%s, max=%s\n", status, label, smin, smax
    }
  ' "$csv"
}

run_headless_check() {
  local html="$1"
  local tags_file="$TMP/checks.txt"
  local stripped="$TMP/body.nocomment.html"
  # Drop HTML comments so commented skeletons are not evaluated.
  awk '
    BEGIN { skip=0 }
    {
      line=$0
      while (length(line)) {
        if (!skip) {
          if (match(line, /<!--/)) {
            printf "%s", substr(line, 1, RSTART-1)
            line = substr(line, RSTART+3)
            skip=1
            continue
          }
          print line
          break
        } else {
          if (match(line, /-->/)) {
            line = substr(line, RSTART+3)
            skip=0
            continue
          }
          break
        }
      }
    }
  ' "$html" > "$stripped"

  awk '
    BEGIN { grab=0; buf="" }
    {
      line=$0
      if (!grab && line ~ /<vsp-check([[:space:]/>]|$)/) {
        grab=1
        buf=line
        if (line ~ /\/>/ || line ~ />/) {
          print buf
          grab=0; buf=""
        }
        next
      }
      if (grab) {
        buf=buf " " line
        if (line ~ /\/>/ || line ~ />/) {
          print buf
          grab=0; buf=""
        }
      }
    }
  ' "$stripped" > "$tags_file"

  local pass=0 warn=0 fail=0 skip=0 worst=pass
  local status label detail line rest

  if [[ ! -s "$tags_file" ]]; then
    echo "Check: no <vsp-check> tags found."
    return 0
  fi

  echo "── Headless check ──"
  while IFS= read -r tag; do
    [[ -n "$tag" ]] || continue
    if printf '%s' "$tag" | grep -q 'limits-column'; then
      line="$(eval_limits_check "$tag")"
    else
      label="$(attr_of "$tag" label)"
      line="$(printf 'skip\t%s\texpr/timing/when not evaluated headlessly\n' "${label:-check}")"
    fi
    status="${line%%$'\t'*}"
    rest="${line#*$'\t'}"
    label="${rest%%$'\t'*}"
    detail="${rest#*$'\t'}"
    case "$status" in
      pass) pass=$((pass+1)); printf '  PASS  %s (%s)\n' "$label" "$detail" ;;
      warn)
        warn=$((warn+1))
        printf '  WARN  %s (%s)\n' "$label" "$detail"
        [[ "$worst" == pass ]] && worst=warn
        ;;
      fail)
        fail=$((fail+1))
        printf '  FAIL  %s (%s)\n' "$label" "$detail"
        worst=fail
        ;;
      *)
        skip=$((skip+1))
        printf '  SKIP  %s (%s)\n' "$label" "$detail"
        ;;
    esac
  done < "$tags_file"

  local verdict
  case "$worst" in
    pass) verdict=PASS ;;
    warn) verdict=WARN ;;
    *) verdict=FAIL ;;
  esac
  echo "Verdict: $verdict  ($pass pass · $warn warn · $fail fail · $skip skip)"

  if [[ "$worst" == fail ]]; then
    return 1
  fi
  if [[ "$worst" == warn && "$ALLOW_WARN" -ne 1 ]]; then
    echo "(WARN fails the check; pass --allow-warn to accept warnings)"
    return 1
  fi
  return 0
}

if [[ "$DO_CHECK" -eq 1 ]]; then
  if [[ "$EMBED_DATA" -ne 1 ]]; then
    echo "Error: --check requires embedded CSV data (omit --no-embed-data)." >&2
    exit 2
  fi
  if [[ ! -f "$TMP/csv_map" || ! -s "$TMP/csv_map" ]]; then
    echo "Error: --check needs resolvable CSVs (none embedded)." >&2
    exit 2
  fi
  if ! run_headless_check "$TMP/body.html"; then
    exit 1
  fi
fi
