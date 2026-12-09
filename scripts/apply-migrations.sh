#!/usr/bin/env bash
# Applies supabase/migrations/*.sql to your Supabase database, in filename order, each exactly once.
# Each migration runs in its own transaction and is recorded in supabase_migrations.schema_migrations
# (the same table the Supabase CLI uses, so `supabase db push` later knows what's already applied).
#
# Usage:
#   scripts/apply-migrations.sh --dry-run   # list what would be applied; changes nothing
#   scripts/apply-migrations.sh             # apply pending migrations
#
# It asks for the connection string (Supabase dashboard → Connect → Session pooler) WITHOUT the
# password; psql then asks for the password itself, once, and nothing stores it.
# Env: PG_BIN (psql directory, default macOS installer path), DATABASE_URL (skip the prompt),
#      PGSSLMODE (default require).
set -euo pipefail

PG_BIN="${PG_BIN:-/Library/PostgreSQL/16/bin}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1

if [[ ! -x "$PG_BIN/psql" ]]; then
  echo "psql not found in $PG_BIN. Install PostgreSQL client tools or set PG_BIN." >&2
  exit 1
fi

URL="${DATABASE_URL:-}"
if [[ -z "$URL" ]]; then
  read -r -p "Paste the Session pooler connection string (without the password): " URL
fi
# Accept the dashboard's template as-is by dropping its password placeholder
# ("[YOUR-PASSWORD]" in older dashboards, "[YOUR-DATABASE-PASSWORD]" in newer ones).
URL="$(sed -E 's/:\[YOUR-[A-Z-]*PASSWORD\]@/@/' <<<"$URL")"
if [[ "$URL" =~ ^postgres(ql)?://[^/@:]+:[^/@]+@ ]]; then
  echo "That connection string contains a password. Remove ':<password>' and run again;" >&2
  echo "psql will ask for the password instead, so it never lands in your shell history." >&2
  exit 1
fi
export PGSSLMODE="${PGSSLMODE:-require}"

# One psql session for everything, so the password is asked for once.
DRIVER="$(mktemp)"
trap 'rm -f "$DRIVER"' EXIT
{
  echo '\set ON_ERROR_STOP 1'
  echo '\set QUIET 1'
  echo 'set client_min_messages = warning;'
  echo 'create schema if not exists supabase_migrations;'
  echo 'create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);'
  echo '\set QUIET 0'
  for f in "$ROOT"/supabase/migrations/*.sql; do
    base="$(basename "$f" .sql)"
    version="${base%%_*}"
    name="${base#*_}"
    echo "select exists (select 1 from supabase_migrations.schema_migrations where version = '$version') as applied \\gset"
    echo '\if :applied'
    echo "\\echo 'already applied: $base'"
    echo '\else'
    if [[ $DRY_RUN -eq 1 ]]; then
      echo "\\echo 'would apply:     $base'"
    else
      echo "\\echo 'applying:        $base'"
      echo '\set QUIET 1'
      echo 'begin;'
      echo "\\i '$f'"
      echo "insert into supabase_migrations.schema_migrations (version, name) values ('$version', '$name');"
      echo 'commit;'
      echo '\set QUIET 0'
    fi
    echo '\endif'
  done
} > "$DRIVER"

# The tracking table is created even on a dry run (empty, harmless) so the checks above can run.
"$PG_BIN/psql" "$URL" -X -q -v ON_ERROR_STOP=1 -f "$DRIVER"
if [[ $DRY_RUN -eq 1 ]]; then
  echo "Dry run: nothing was applied."
else
  echo "Done. Next: fill in .env, then run scripts/check-supabase.sh"
fi
