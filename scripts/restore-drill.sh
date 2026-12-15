#!/usr/bin/env bash
set -euo pipefail

# Restore the newest Ranga Estates backup archive into a disposable PostgreSQL database and print row counts.
compose_file=${COMPOSE_FILE:-docker-compose.dokploy.yml}
backup_dir=${BACKUP_DIR:-"$HOME/ranga-estates-backups"}
archive=${1:-$(ls -1t "$backup_dir"/daily/ranga-estates-*.dump "$backup_dir"/*.dump 2>/dev/null | head -n 1 || true)}

if [[ -z "$archive" || ! -s "$archive" ]]; then
  echo "No non-empty backup archive found. Pass path as first argument or set BACKUP_DIR." >&2
  exit 2
fi

compose=(docker compose -f "$compose_file")
if [[ -n "${ENV_FILE:-}" ]]; then
  compose+=(--env-file "$ENV_FILE")
fi

disposable_db="estate_restore_drill_$(date -u +%Y%m%d%H%M%S)_$$"
"${compose[@]}" exec -T db createdb -U postgres "$disposable_db"
trap '"${compose[@]}" exec -T db dropdb -U postgres --if-exists "$disposable_db" >/dev/null 2>&1 || true' EXIT

"${compose[@]}" exec -T db pg_restore -U postgres --exit-on-error --dbname="$disposable_db" < "$archive"

echo "Restore drill archive: $archive"
"${compose[@]}" exec -T db psql -X -v ON_ERROR_STOP=1 -U postgres -d "$disposable_db" -c "
  SELECT 'estate_state' AS table_name, count(*) AS row_count FROM public.estate_state
  UNION ALL
  SELECT 'estate_reset_history', count(*) FROM public.estate_reset_history
  UNION ALL
  SELECT 'estate_login_attempts', count(*) FROM public.estate_login_attempts;
"
