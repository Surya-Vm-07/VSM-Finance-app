#!/usr/bin/env bash
# Bundle HANDOFF.md + live repo state into HANDOFF_BUNDLE.md: one file to paste
# into a reviewer (Gemini) session. Never fails half-way: each check's exit
# code is recorded in the bundle instead of aborting the script.
#
#   scripts/generate-handoff.sh            # diff against the previous commit
#   HANDOFF_BASE=f52a497 scripts/generate-handoff.sh   # diff against a chosen base
set -uo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$ROOT"
OUT="$ROOT/HANDOFF_BUNDLE.md"
BASE="${HANDOFF_BASE:-HEAD~1}"
# First commit (or a bad base): diff against the empty tree so the stat is never blank.
if ! git rev-parse --verify --quiet "$BASE^{commit}" >/dev/null; then
  echo "Base '$BASE' not found; diffing against the empty tree." >&2
  BASE="$(git hash-object -t tree /dev/null)"
fi
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

strip_ansi() { sed -E 's/\x1B\[[0-9;?]*[A-Za-z]//g'; }
fence() { printf '```%s\n' "${1:-}"; cat; printf '```\n'; }

echo "Running typecheck..." >&2
NO_COLOR=1 npm run --silent typecheck >"$TMP/tsc.txt" 2>&1
TSC_EXIT=$?
echo "Running tests..." >&2
NO_COLOR=1 npx vitest run >"$TMP/test.txt" 2>&1
TEST_EXIT=$?

status_word() { [ "$1" -eq 0 ] && echo "PASS" || echo "FAIL (exit $1)"; }

{
  echo "# VSM Finance · Handoff Bundle"
  echo
  echo "| | |"
  echo "|---|---|"
  echo "| Generated (UTC) | $(date -u +%Y-%m-%dT%H:%M:%SZ) |"
  echo "| Branch | \`$(git rev-parse --abbrev-ref HEAD)\` |"
  echo "| HEAD | \`$(git rev-parse --short HEAD)\` $(git log -1 --format=%s) |"
  echo "| Diff base | \`$(git rev-parse --short "$BASE")\` |"
  echo "| Typecheck | $(status_word $TSC_EXIT) |"
  echo "| Tests | $(status_word $TEST_EXIT) |"
  echo
  echo "## 1. Test summary"
  echo
  strip_ansi <"$TMP/test.txt" | grep -E '^ *(Test Files|Tests|Duration)|FAIL|✗|×|AssertionError|Error:' | grep -v ExperimentalWarning | head -80 | fence text
  echo
  echo "## 2. TypeScript compiler check"
  echo
  if [ "$TSC_EXIT" -eq 0 ]; then
    echo "All projects compile under strict mode (0 errors)."
  else
    strip_ansi <"$TMP/tsc.txt" | grep -E 'error TS|\.tsx?\(' | head -80 | fence text
  fi
  echo
  echo "## 3. git status"
  echo
  git status --short --branch | fence text
  echo
  echo "## 4. git log -n 5"
  echo
  git log -n 5 --oneline | fence text
  echo
  echo "## 5. Diff stat ($(git rev-parse --short "$BASE") → working tree)"
  echo
  git diff --stat "$BASE" 2>/dev/null | tail -60 | fence text
  echo
  echo "---"
  echo
  echo "# HANDOFF.md (verbatim)"
  echo
  cat HANDOFF.md
} | strip_ansi >"$OUT"

echo "Wrote $OUT (typecheck: $(status_word $TSC_EXIT), tests: $(status_word $TEST_EXIT))" >&2
[ "$TSC_EXIT" -eq 0 ] && [ "$TEST_EXIT" -eq 0 ]
