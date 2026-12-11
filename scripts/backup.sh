#!/usr/bin/env bash
# Nightly PostgreSQL backup of the expense-tracker database. See DEPLOYMENT.md, "Backups".
#
# Cron (crontab -e):
#   0 2 * * * $HOME/expense-api/current/scripts/backup.sh >> $HOME/backups/backup.log 2>&1
#
# - Reads DATABASE_URL from ~/expense-api/.env, so no password goes into the crontab.
# - Writes a compressed custom-format dump (restore with pg_restore).
# - Keeps a dump only if pg_restore can read it and it contains tables.
# - Deletes old dumps only after tonight's dump was checked, so failing nights never
#   remove good backups. Any failure is logged and exits non-zero.
set -euo pipefail

ROOT="${EXPENSE_API_ROOT:-$HOME/expense-api}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"

log() { echo "$(date '+%F %T') $*"; }
fail() { log "FAILED: $*" >&2; exit 1; }

# Prisma accepts URL options that libpq (pg_dump) rejects; drop them.
libpq_url() {
  local url="$1" base query param kept=()
  base="${url%%\?*}"
  [ "$base" = "$url" ] && { echo "$url"; return; }
  query="${url#*\?}"
  IFS='&' read -r -a params <<<"$query"
  for param in "${params[@]}"; do
    case "${param%%=*}" in
      schema | connection_limit | pool_timeout | pgbouncer | statement_cache_size | \
        socket_timeout | sslaccept | sslidentity) ;;
      *) kept+=("$param") ;;
    esac
  done
  if [ "${#kept[@]}" -eq 0 ]; then
    echo "$base"
  else
    (IFS='&'; echo "$base?${kept[*]}")
  fi
}

main() {
  local url name final tmp tables
  command -v pg_dump >/dev/null || fail "pg_dump is not installed (DEPLOYMENT.md, Backups)"
  [ -f "$ROOT/.env" ] || fail "Missing $ROOT/.env"
  url="$(grep -m1 -E '^DATABASE_URL=' "$ROOT/.env" | cut -d= -f2- | tr -d "\"'\r" || true)"
  [ -n "$url" ] || fail "DATABASE_URL not found in $ROOT/.env"
  url="$(libpq_url "$url")"

  name="${url%%\?*}"
  name="${name##*/}"
  mkdir -p "$BACKUP_DIR"
  final="$BACKUP_DIR/${name:-expense}_$(date +%F_%H%M%S).dump"
  tmp="$final.partial"
  trap 'rm -f "$tmp"' EXIT

  log "Backing up database '$name' to $final"
  pg_dump --format=custom --no-owner --no-privileges --dbname="$url" --file="$tmp" ||
    fail "pg_dump failed; old backups were kept"

  tables="$(pg_restore --list "$tmp" | grep -c ' TABLE ' || true)"
  [ "$tables" -gt 0 ] || fail "The dump contains no tables; old backups were kept"

  mv "$tmp" "$final"
  trap - EXIT
  log "OK: $tables tables, $(du -h "$final" | cut -f1)"

  # Only reached after a checked backup.
  find "$BACKUP_DIR" -maxdepth 1 -name "${name:-expense}_*.dump" -mtime +"$KEEP_DAYS" -print -delete
}

main "$@"
