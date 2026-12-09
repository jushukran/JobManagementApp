#!/usr/bin/env bash
# Writes each pending-or-not migration as a file ready to paste into the Supabase SQL Editor, for when
# connecting with psql isn't an option. Each output file runs in one transaction, refuses to run if its
# version is already recorded, and records itself in supabase_migrations.schema_migrations (the table
# scripts/apply-migrations.sh and the Supabase CLI use), so the two routes never double-apply.
#
# Usage: scripts/sql-editor-bundle.sh <output-dir>
# Copy a file to the clipboard as UTF-8 (plain pbcopy without a UTF-8 locale garbles non-ASCII):
#   LC_CTYPE=UTF-8 pbcopy < <output-dir>/<file>.sql
# The editor will offer to enable RLS on supabase_migrations.schema_migrations; either choice is safe
# (that schema isn't exposed through the API).
set -euo pipefail

OUT="${1:?usage: scripts/sql-editor-bundle.sh <output-dir>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$OUT"
for f in "$ROOT"/supabase/migrations/*.sql; do
  base="$(basename "$f" .sql)"
  version="${base%%_*}"
  name="${base#*_}"
  {
    echo "-- CleanOps migration $base (wrapped for the SQL Editor: one transaction, applied once)"
    echo "begin;"
    echo "create schema if not exists supabase_migrations;"
    echo "create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);"
    echo "do \$guard\$ begin if exists (select 1 from supabase_migrations.schema_migrations where version = '$version') then raise exception 'already applied: $base'; end if; end \$guard\$;"
    cat "$f"
    echo
    echo "insert into supabase_migrations.schema_migrations (version, name) values ('$version', '$name');"
    echo "commit;"
  } > "$OUT/$base.sql"
  echo "$OUT/$base.sql  sha256 $(shasum -a 256 "$OUT/$base.sql" | cut -c1-16)…"
done
