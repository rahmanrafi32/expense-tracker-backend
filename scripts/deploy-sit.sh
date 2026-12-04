#!/usr/bin/env bash
# Deploy the expense-tracker backend to the SIT VM.
# Run on the VM:  ./scripts/deploy-sit.sh [branch]   (default: development)
set -euo pipefail

BRANCH="${1:-development}"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE="expense-api"
HEALTH_URL="http://127.0.0.1:${PORT:-3000}/health"

cd "$APP_DIR"
echo "==> Deploying branch '$BRANCH' in $APP_DIR"

[ -f .env ] || { echo "Missing .env in $APP_DIR"; exit 1; }

PREV_COMMIT="$(git rev-parse HEAD)"
git fetch --prune origin
git checkout "$BRANCH"
git reset --hard "origin/$BRANCH"
echo "==> $PREV_COMMIT -> $(git rev-parse HEAD)"

echo "==> Installing dependencies"
yarn install --frozen-lockfile   # postinstall runs prisma generate

echo "==> Building"
NODE_OPTIONS="--max-old-space-size=768" yarn build

echo "==> Running migrations"
npx prisma migrate deploy

echo "==> Restarting $SERVICE"
sudo systemctl restart "$SERVICE"

echo "==> Health check"
for i in $(seq 1 15); do
  if curl -fsS "$HEALTH_URL" >/dev/null; then
    echo "==> Deploy OK ($(git rev-parse --short HEAD))"
    exit 0
  fi
  sleep 2
done

echo "!! Health check failed. Recent logs:"
sudo journalctl -u "$SERVICE" -n 50 --no-pager
exit 1
