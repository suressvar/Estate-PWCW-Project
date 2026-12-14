#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ $# -lt 2 || $# -gt 3 || ( "$1" != .env.vps-* && "$1" != .env.dokploy* ) ]]; then
  echo "Usage: bash deploy/backup.sh .env.vps-environment|.env.dokploy /private/path/ranga-estate.dump [compose-file]" >&2
  exit 2
fi
compose_file=${3:-${ESTATE_COMPOSE_FILE:-$([[ "$1" == .env.dokploy* ]] && echo "compose.dokploy.yaml" || echo "compose.yaml")}}
compose=(docker compose -f "$compose_file" --env-file "$1")
target=$2
temporary=$(mktemp "${target}.XXXXXX")
trap 'rm -f -- "$temporary"' EXIT
"${compose[@]}" exec -T db pg_dump -U postgres -Fc --dbname=estate > "$temporary"
"${compose[@]}" exec -T db pg_restore --list < "$temporary" > /dev/null
ln -T -- "$temporary" "$target"
