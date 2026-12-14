#!/usr/bin/env bash
set -euo pipefail
if [[ $# -lt 2 || $# -gt 3 || ( "$1" != .env.vps-* && "$1" != .env.dokploy* ) || ! -s "$2" ]]; then
  echo "Usage: bash deploy/restore-check.sh .env.vps-environment|.env.dokploy /private/path/ranga-estate.dump [compose-file]" >&2
  exit 2
fi
compose_file=${3:-${ESTATE_COMPOSE_FILE:-$([[ "$1" == .env.dokploy* ]] && echo "compose.dokploy.yaml" || echo "compose.yaml")}}
compose=(docker compose -f "$compose_file" --env-file "$1")
database="estate_restore_$(date -u +%Y%m%d%H%M%S)_${BASHPID}"
"${compose[@]}" exec -T db createdb -U postgres "$database"
trap '"${compose[@]}" exec -T db dropdb -U postgres "$database"' EXIT
"${compose[@]}" exec -T db pg_restore -U postgres --exit-on-error --dbname="$database" < "$2"
verified=$("${compose[@]}" exec -T db psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d "$database" -c "
  SELECT (
    to_regclass('public.estate_state') IS NOT NULL
    AND to_regclass('public.estate_reset_history') IS NOT NULL
    AND to_regclass('public.estate_login_attempts') IS NOT NULL
    AND (SELECT count(*) FROM public.estate_state WHERE singleton AND jsonb_typeof(payload) = 'object') = 1
  )::int;
")
[[ "$verified" == 1 ]]
echo "Restored and verified the Ranga Estates snapshot and schema in a disposable database."
