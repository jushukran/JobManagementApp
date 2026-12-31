#!/usr/bin/env bash
# Applies every migration to a throwaway local Postgres and runs the access-rule checks.
# Usage: scripts/test-db.sh   (set PG_BIN if Postgres isn't at the default macOS installer path)
set -euo pipefail

PG_BIN="${PG_BIN:-/Library/PostgreSQL/16/bin}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PG_TEST_PORT:-54329}"

cleanup() { "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

"$PG_BIN/initdb" -D "$WORK/data" -U postgres --auth=trust --no-sync >/dev/null
# The database is thrown away, so nothing needs to survive a crash: skipping disk flushes makes a busy machine's run many times faster.
FAST="-c fsync=off -c synchronous_commit=off -c full_page_writes=off"
"$PG_BIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses='' $FAST" -l "$WORK/log" -w start >/dev/null

PSQL=("$PG_BIN/psql" -h "$WORK" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q)

"${PSQL[@]}" -f "$ROOT/supabase/tests/auth_stub.sql"
for m in "$ROOT"/supabase/migrations/*.sql; do
  echo "applying $(basename "$m")"
  "${PSQL[@]}" -f "$m"
done
for t in "$ROOT"/supabase/tests/[0-9]*_test.sql; do
  echo "running $(basename "$t")"
  "${PSQL[@]}" -f "$t"
done
