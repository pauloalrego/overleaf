#!/usr/bin/env bash
# One-command local dev instance: Keycloak (https :8443), MongoDB, Redis and the
# web app on http://127.0.0.1:3000. TEST ONLY.
# Needs the frontend bundle: run ./dev-build.sh once (writes public/, git-ignored).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WEB="$(cd "$HERE/../../../.." && pwd)"
LOG="${DEV_LOG:-/tmp/oidc-dev-web.log}"
PIDFILE="${DEV_PIDFILE:-/tmp/oidc-dev-web.pid}"
YARN="npx -y corepack@latest yarn"

running() { docker ps --format '{{.Names}}' | grep -qx "$1"; }

if ! running oidc-test-keycloak; then "$HERE/run-keycloak.sh"; fi
running oidc-test-mongo || { echo "start oidc-test-mongo (mongo replica set) first" >&2; exit 1; }
running oidc-test-redis || { echo "start oidc-test-redis first" >&2; exit 1; }

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "web already running, PID $(cat "$PIDFILE")"; exit 0
fi

cd "$WEB"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
export NODE_ENV=production
export MONGO_CONNECTION_STRING='mongodb://127.0.0.1:27017/sharelatex?directConnection=true'
export WEB_API_USER=overleaf WEB_API_PASSWORD=dev-only-api-password
export REDIS_HOST=127.0.0.1 OVERLEAF_APP=server-ce
export OVERLEAF_CONFIG="$HERE/dev-settings.js"
# DEV ONLY: Keycloak uses a self-signed certificate
export NODE_TLS_REJECT_UNAUTHORIZED=0
nohup $YARN node app.mjs > "$LOG" 2>&1 &
echo $! > "$PIDFILE"
for _ in $(seq 1 90); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/login)" = 200 ] && break
  sleep 1
done
echo "web PID $(cat "$PIDFILE"), log $LOG"
echo "open http://127.0.0.1:3000/login"
