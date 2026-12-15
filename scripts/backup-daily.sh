#!/usr/bin/env bash
set -euo pipefail
umask 077

# Automated daily PostgreSQL backup for Ranga Estates (7 daily + 4 weekly retention)
# Required env: COMPOSE_PROJECT_NAME (or run from project dir), BACKUP_DIR (default: $HOME/ranga-estates-backups)
# Optional env: COMPOSE_FILE (default: docker-compose.dokploy.yml), ENV_FILE, RCLONE_REMOTE, RCLONE_CONFIG, HEALTHCHECKS_PING_URL

compose_file=${COMPOSE_FILE:-docker-compose.dokploy.yml}
backup_dir=${BACKUP_DIR:-"$HOME/ranga-estates-backups"}
daily_dir="$backup_dir/daily"
weekly_dir="$backup_dir/weekly"
mkdir -p "$daily_dir" "$weekly_dir"
chmod 700 "$backup_dir" "$daily_dir" "$weekly_dir"

compose=(docker compose -f "$compose_file")
if [[ -n "${ENV_FILE:-}" ]]; then
  compose+=(--env-file "$ENV_FILE")
fi

ping_fail() {
  if [[ -n "${HEALTHCHECKS_PING_URL:-}" ]]; then
    curl -fsS -m 10 --retry 2 "${HEALTHCHECKS_PING_URL}/fail" >/dev/null 2>&1 || true
  fi
}

cleanup() {
  local exit_code=$?
  rm -f -- "${tmp_file:-}"
  if [[ $exit_code -ne 0 ]]; then
    ping_fail
  fi
}
trap cleanup EXIT

stamp=$(date -u +%Y%m%d-%H%M%S)
target="$daily_dir/ranga-estates-${stamp}.dump"
tmp_file=$(mktemp "${target}.XXXXXX")

low_prio=()
if command -v nice >/dev/null 2>&1; then low_prio+=(nice -n 19); fi
if command -v ionice >/dev/null 2>&1; then low_prio+=(ionice -c3); fi

"${low_prio[@]}" "${compose[@]}" exec -T db pg_dump -U postgres -Fc --dbname=estate > "$tmp_file"
"${low_prio[@]}" "${compose[@]}" exec -T db pg_restore --list < "$tmp_file" >/dev/null
ln -T -- "$tmp_file" "$target"
rm -f -- "$tmp_file"
tmp_file=""

# Keep weekly archive every Sunday (day of week 7)
if [[ $(date -u +%u) == "7" ]]; then
  cp -p "$target" "$weekly_dir/ranga-estates-weekly-${stamp}.dump"
fi

# Retention: 7 daily + 4 weekly
ls -1t "$daily_dir"/ranga-estates-*.dump 2>/dev/null | tail -n +8 | xargs -r rm -f --
ls -1t "$weekly_dir"/ranga-estates-weekly-*.dump 2>/dev/null | tail -n +5 | xargs -r rm -f --

# Optional encrypted offsite upload via rclone crypt
if [[ -n "${RCLONE_REMOTE:-}" ]]; then
  rclone_args=(copy "$target" "$RCLONE_REMOTE/daily/" --checksum)
  if [[ -n "${RCLONE_CONFIG:-}" ]]; then
    rclone_args+=(--config "$RCLONE_CONFIG")
  fi
  rclone "${rclone_args[@]}"
  if [[ $(date -u +%u) == "7" ]]; then
    rclone_weekly=(copy "$weekly_dir/ranga-estates-weekly-${stamp}.dump" "$RCLONE_REMOTE/weekly/" --checksum)
    if [[ -n "${RCLONE_CONFIG:-}" ]]; then
      rclone_weekly+=(--config "$RCLONE_CONFIG")
    fi
    rclone "${rclone_weekly[@]}"
  fi
fi

if [[ -n "${HEALTHCHECKS_PING_URL:-}" ]]; then
  curl -fsS -m 10 --retry 2 "$HEALTHCHECKS_PING_URL" >/dev/null
fi

echo "Backup completed and verified: $target"
