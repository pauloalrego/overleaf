#!/usr/bin/env bash
# Stops the dev web app (containers are left alone; see README to remove them).
PIDFILE="${DEV_PIDFILE:-/tmp/oidc-dev-web.pid}"
if [ -f "$PIDFILE" ]; then
  PID="$(cat "$PIDFILE")"
  pkill -P "$PID" 2>/dev/null || true
  kill "$PID" 2>/dev/null || true
  rm -f "$PIDFILE"
fi
pkill -f "app.mjs" 2>/dev/null || true
echo stopped
