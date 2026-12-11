#!/usr/bin/env bash
# Switches the expense-tracker API on the SIT VM between releases that CI built.
# Nothing is built here. See DEPLOYMENT.md.
#
#   release.sh activate <name>   (run by CI) make releases/<name> live
#   release.sh rollback [name]   go back to the release before the live one, or to <name>
#   release.sh list              list releases; * marks the live one
#
# Layout (EXPENSE_API_ROOT, default ~/expense-api):
#   .env                 config shared by every release
#   releases/<name>/     one unpacked release per deploy
#   current -> releases/<name>
set -euo pipefail

ROOT="${EXPENSE_API_ROOT:-$HOME/expense-api}"
RELEASES="$ROOT/releases"
CURRENT="$ROOT/current"
SERVICE="expense-api"
UNIT_PATH="/etc/systemd/system/$SERVICE.service"
UNIT_BACKUP="$ROOT/$SERVICE.service.before-ci"
KEEP=5
HEALTH_TRIES=30 # 2 seconds apart

export CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1

log() { echo "==> $*"; }
die() { echo "!! $*" >&2; exit 1; }

env_value() { # env_value KEY: the value of KEY in the shared .env, unquoted
  grep -E "^$1=" "$ROOT/.env" | tail -n 1 | cut -d= -f2- | tr -d "\"' \r" || true
}

health_url() {
  local port
  port="$(env_value PORT)"
  echo "http://127.0.0.1:${port:-3000}/health/ready"
}

live_release() {
  if [ -L "$CURRENT" ] && [ -e "$CURRENT" ]; then basename "$(readlink "$CURRENT")"; fi
}

release_info() { # release_info NAME KEY
  grep -E "^$2=" "$RELEASES/$1/RELEASE" 2>/dev/null | cut -d= -f2- || true
}

point_current_at() { # atomic: `current` always names a whole release
  ln -sfn "releases/$1" "$ROOT/current.next"
  mv -Tf "$ROOT/current.next" "$CURRENT"
}

restart() {
  sudo systemctl restart "$SERVICE"
}

wait_healthy() {
  local url i
  url="$(health_url)"
  for i in $(seq 1 "$HEALTH_TRIES"); do
    if curl -fs -o /dev/null --max-time 5 "$url"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# The app's logs can hold user data. A deploy's output ends up in the GitHub Actions
# log, which is public for a public repository, so the logs are printed only when a
# person runs this in a terminal on the VM.
show_logs() {
  if [ -t 1 ]; then
    echo "!! Recent logs:"
    sudo journalctl -u "$SERVICE" -n 80 --no-pager || true
  else
    echo "!! See the app's logs on the VM: journalctl -u $SERVICE -n 100 --no-pager"
  fi
}

# Installs the systemd unit shipped with a release when it differs from the one installed.
# The first time, the unit that ran the app before CI deploys is kept in $UNIT_BACKUP.
install_unit() {
  local dir="$1" node rendered
  node="$(command -v node)"
  rendered="$(mktemp)"
  sed -e "s#__USER__#$(id -un)#g" \
    -e "s#__ROOT__#$ROOT#g" \
    -e "s#__NODE__#$node#g" \
    "$dir/scripts/$SERVICE.service" >"$rendered"

  if [ -f "$UNIT_PATH" ] && cmp -s "$rendered" "$UNIT_PATH"; then
    rm -f "$rendered"
    return 0
  fi
  if [ -f "$UNIT_PATH" ] && [ ! -f "$UNIT_BACKUP" ]; then
    cp "$UNIT_PATH" "$UNIT_BACKUP"
    log "Saved the previous service unit to $UNIT_BACKUP"
  fi
  log "Installing $UNIT_PATH"
  sudo install -m 644 "$rendered" "$UNIT_PATH"
  rm -f "$rendered"
  sudo systemctl daemon-reload
  sudo systemctl enable "$SERVICE" >/dev/null 2>&1
}

prune() {
  local live="$1" previous="$2" name
  # Release names start with a UTC timestamp, so name order is age order.
  ls -1 "$RELEASES" | sort | head -n "-$KEEP" | while read -r name; do
    if [ -n "$name" ] && [ "$name" != "$live" ] && [ "$name" != "$previous" ]; then
      rm -rf "${RELEASES:?}/$name"
      log "Removed old release $name"
    fi
  done
}

# A release that fails to activate is deleted, so `rollback` can never pick it.
DISCARD=""
discard_failed_release() {
  if [ -n "$DISCARD" ]; then
    rm -rf "$DISCARD"
    echo "!! Deleted the failed release $(basename "$DISCARD")" >&2
  fi
}

activate() {
  local name="${1:?usage: release.sh activate <name>}"
  local dir="$RELEASES/$name" previous

  # Only ever a folder directly inside releases/: a failed one is deleted.
  [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "Not a release name: $name"
  [ -d "$dir" ] || die "No release at $dir"
  DISCARD="$dir"
  trap discard_failed_release EXIT
  [ -f "$ROOT/.env" ] || die "Missing $ROOT/.env (DEPLOYMENT.md, step 3)"
  [ -n "$(env_value DATABASE_URL)" ] || die "DATABASE_URL is not set in $ROOT/.env"
  command -v node >/dev/null ||
    die "node is not on the PATH of a non-interactive SSH session; install Node.js from NodeSource (DEPLOYMENT.md, step 1)"

  log "Activating $name (branch $(release_info "$name" branch), commit $(release_info "$name" commit))"
  ln -sfn ../../.env "$dir/.env"

  local built_with node_now
  built_with="$(release_info "$name" node)"
  node_now="$(node -p 'process.versions.node')"
  if [ "${built_with%%.*}" != "${node_now%%.*}" ]; then
    echo "!! Warning: built with Node $built_with, but this VM runs Node $node_now"
  fi

  log "Checking native modules"
  (cd "$dir" && node -e "require('bcrypt').hashSync('check', 4)") ||
    die "bcrypt does not load on this VM: the release was built for another CPU or OS (DEPLOYMENT.md, Troubleshooting)"

  log "Running database migrations"
  (cd "$dir" && node node_modules/prisma/build/index.js migrate deploy) ||
    die "Migrations failed; the live release is unchanged"

  install_unit "$dir"

  previous="$(live_release)"
  point_current_at "$name"
  log "Restarting $SERVICE, then waiting for $(health_url)"
  if restart && wait_healthy; then
    log "Live: $name"
    DISCARD=""
    prune "$name" "$previous"
    return 0
  fi

  show_logs
  if [ -n "$previous" ] && [ "$previous" != "$name" ]; then
    log "Switching back to $previous"
    point_current_at "$previous"
    if restart && wait_healthy; then
      log "Back on $previous"
    else
      echo "!! $previous is not healthy either"
    fi
  elif [ -f "$UNIT_BACKUP" ]; then
    # First deploy: put back the service as it was before CI deploys.
    log "Restoring the service unit from before CI deploys"
    rm -f "$CURRENT"
    sudo install -m 644 "$UNIT_BACKUP" "$UNIT_PATH"
    sudo systemctl daemon-reload
    restart || true
  else
    rm -f "$CURRENT"
  fi
  die "$name failed its health check"
}

rollback() {
  local live target="${1:-}"
  live="$(live_release)"
  [ -n "$live" ] || die "No live release"

  if [ -z "$target" ]; then
    target="$(ls -1 "$RELEASES" | sort | grep -B1 -Fx "$live" | head -n 1)"
    [ -n "$target" ] && [ "$target" != "$live" ] || die "No release older than $live"
  fi
  [ -d "$RELEASES/$target" ] || die "No release named $target (see: release.sh list)"
  [ "$target" != "$live" ] || die "$target is already live"

  log "Rolling back $live -> $target (code only: database migrations are not reverted)"
  point_current_at "$target"
  if restart && wait_healthy; then
    log "Live: $target"
  else
    show_logs
    die "$target failed its health check. Switch with: release.sh rollback <name>"
  fi
}

list() {
  local live name mark
  live="$(live_release)"
  [ -d "$RELEASES" ] || die "No releases in $RELEASES"
  ls -1 "$RELEASES" | sort | while read -r name; do
    mark=" "
    [ "$name" = "$live" ] && mark="*"
    echo "$mark $name  $(release_info "$name" branch)"
  done
}

case "${1:-}" in
  activate) shift; activate "$@" ;;
  rollback) shift; rollback "$@" ;;
  list) list ;;
  *) die "usage: release.sh activate <name> | rollback [name] | list" ;;
esac
