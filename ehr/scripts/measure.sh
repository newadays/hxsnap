#!/usr/bin/env bash
# Report what the simulated EHR holds and how much disk it uses.
# Usage: scripts/measure.sh [synthea fhir folder]
set -euo pipefail
EHR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$EHR"
psql() { docker compose exec -T db psql -U hapi -d hapi -AtF $'\t' -c "$1"; }

echo "== Resources in HAPI (current versions)"
psql "select res_type, count(*) from hfj_resource where res_deleted_at is null
      group by 1 order by 2 desc" | column -t
echo "total: $(psql "select count(*) from hfj_resource where res_deleted_at is null")"

echo; echo "== Postgres"
echo "database: $(psql "select pg_size_pretty(pg_database_size('hapi'))")"
echo "largest tables (with indexes and TOAST):"
psql "select relname, pg_size_pretty(pg_total_relation_size(c.oid))
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
      order by pg_total_relation_size(c.oid) desc limit 8" | column -t
echo "data directory (includes WAL): $(docker compose exec -T db du -sh /var/lib/postgresql/data | cut -f1)"

echo; echo "== Disk"
docker system df --format 'table {{.Type}}\t{{.Size}}'
df -h / | tail -1 | awk '{print "root filesystem: " $3 " used of " $2 " (" $5 ")"}'
if [ -n "${1:-}" ]; then
  echo "Synthea input: $(du -sh "$1" | cut -f1) in $(ls "$1" | wc -l) files"
fi
