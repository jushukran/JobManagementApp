#!/usr/bin/env bash
# Every local check in one command, the same ones CI runs: typecheck, lint, phone session storage, DB tests, web build. They don't depend on
# each other, so they run side by side; a failed one prints its output.
# Usage: scripts/verify.sh [--no-db] [--no-build]      Exit code 0 = all passed. Touches nothing live.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
DB=1
BUILD=1
for a in "$@"; do
  case "$a" in
    --no-db) DB=0 ;;
    --no-build) BUILD=0 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

node_major="$(node -p 'process.versions.node.split(".")[0]')"
if (( node_major < 22 )); then
  echo "Node $(node -v) is too old (Expo needs >= 22.13): run 'nvm use' (.nvmrc)." >&2
  exit 1
fi
[[ -d node_modules ]] || { echo "No node_modules: run 'npm ci' first (a worktree doesn't share the parent's)." >&2; exit 1; }
[[ -f expo-env.d.ts ]] || printf '/// <reference types="expo/types" />\n' > expo-env.d.ts

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
names=""
start() { # name, command...
  local name="$1"; shift
  names="$names $name"
  ( code=0; "$@" >"$OUT/$name.log" 2>&1 || code=$?; echo "$code" >"$OUT/$name.code" ) &
}
start typecheck npx tsc --noEmit
start lint npx expo lint
start session-storage node scripts/test-session-storage.mts
if (( DB )); then start db-tests scripts/test-db.sh; fi
if (( BUILD )); then start web-build npx expo export -p web --output-dir "$OUT/web"; fi
wait

failed=0
for name in $names; do
  if [[ "$(cat "$OUT/$name.code")" == 0 ]]; then
    echo "ok      $name"
  else
    failed=1
    echo "FAILED  $name"
    tail -40 "$OUT/$name.log"
  fi
done
if (( DB )); then echo "$(grep -c 'NOTICE:  ok' "$OUT/db-tests.log" || true) database checks passed"; fi
(( failed == 0 )) && echo "All checks passed."
exit "$failed"
