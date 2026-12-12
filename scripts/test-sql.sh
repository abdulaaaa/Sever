#!/usr/bin/env bash
# Runs supabase/queue.sql against a throwaway local PostgreSQL cluster.
# Not part of CI (CI has no PostgreSQL). Never touches a real Supabase project.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -z "${PG_BIN:-}" ]; then
  if command -v pg_config >/dev/null 2>&1; then
    PG_BIN="$(pg_config --bindir)"
  else
    PG_BIN=/opt/homebrew/opt/postgresql@15/bin
  fi
fi

DIR="$(mktemp -d)"
PORT=$((20000 + RANDOM % 30000))
cleanup() {
  "$PG_BIN/pg_ctl" -D "$DIR/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DIR"
}
trap cleanup EXIT

"$PG_BIN/initdb" -D "$DIR/data" -A trust -U postgres >/dev/null
"$PG_BIN/pg_ctl" -D "$DIR/data" -w -l "$DIR/log" \
  -o "-p $PORT -k $DIR -c listen_addresses=''" start >/dev/null

run() { "$PG_BIN/psql" -h "$DIR" -p "$PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 "$@"; }

run -f supabase/test-stubs.sql
run -f supabase/schema.sql
run -f supabase/queue.sql
run -f supabase/queue.sql # must be safe to run twice
run -f supabase/queue.test.sql
# With no demo user the seed must fail with a clear message.
if run -f supabase/demo.sql >"$DIR/demo.out" 2>&1; then
  echo "FAIL: demo.sql should raise when the demo user is missing"; exit 1
fi
grep -q "demo user demo@sever-dashboard.app not found: create it in Authentication > Users first" "$DIR/demo.out" \
  || { echo "FAIL: unclear error without demo user"; cat "$DIR/demo.out"; exit 1; }
run -f supabase/demo.test.sql
echo "sql tests passed"
