#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d /tmp/support-delivery-regression.XXXXXX)"
pg_bin="$(dirname "$(readlink -f "$(command -v initdb)")")"
runner=(); db_user="$(id -un)"
if [ "$(id -u)" = 0 ]; then
 db_user=lovable; chown "$(id -u "$db_user"):$(id -g "$db_user")" "$tmp"
 runner=(setpriv --reuid="$(id -u "$db_user")" --regid="$(id -g "$db_user")" --clear-groups)
fi
cleanup() { "${runner[@]}" "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$tmp"; }
trap cleanup EXIT
"${runner[@]}" "$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -E UTF8 >"$tmp/init.log"
"${runner[@]}" "$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/server.log" -o "-k $tmp -p 5432 -c listen_addresses=''" -w start >/dev/null
psql -X -h "$tmp" -p 5432 -U "$db_user" -d postgres -v ON_ERROR_STOP=1 -f "$root/src/test/supportDeliveryResponses.database.sql"

if [ -n "${1:-}" ]; then psql -X -h "$tmp" -p 5432 -U "$db_user" -d postgres -v ON_ERROR_STOP=1 -f "$1"; fi
