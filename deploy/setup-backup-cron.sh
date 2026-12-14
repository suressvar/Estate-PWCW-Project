#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 3 || ( "$1" != .env.vps-* && "$1" != .env.dokploy* ) ]]; then
  echo "Usage: bash deploy/setup-backup-cron.sh .env.vps-environment|.env.dokploy [backup_dir] [retention_days]" >&2
  exit 2
fi

env_file=$1
backup_dir=${2:-"$HOME/ranga-estate-backups"}
retention_days=${3:-30}
project_dir=$(pwd)

if [[ ! -f "$project_dir/$env_file" ]]; then
  echo "Environment file not found: $project_dir/$env_file" >&2
  exit 1
fi
if ! [[ "$retention_days" =~ ^[0-9]+$ ]] || [[ "$retention_days" -lt 1 ]]; then
  echo "Retention days must be a positive integer." >&2
  exit 2
fi

umask 077
mkdir -p "$backup_dir"
chmod 700 "$backup_dir"

marker="# ranga-estate-backup:${env_file}"
cron_cmd="0 2 * * * cd \"$project_dir\" && /usr/bin/env bash deploy/backup.sh \"$env_file\" \"$backup_dir/ranga-estate-\$(date -u +\\%Y\\%m\\%d-\\%H\\%M\\%S).dump\" && find \"$backup_dir\" -maxdepth 1 -name 'ranga-estate-*.dump' -type f -mtime +\"$retention_days\" -delete $marker"

existing=$(crontab -l 2>/dev/null || true)
filtered=$(printf '%s\n' "$existing" | grep -vF "$marker" || true)
{
  [[ -n "$filtered" ]] && printf '%s\n' "$filtered"
  printf '%s\n' "$cron_cmd"
} | crontab -

echo "Installed daily backup cron job ($env_file -> $backup_dir, retention ${retention_days}d)."
