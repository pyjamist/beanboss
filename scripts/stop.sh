#!/bin/bash
# Stops whatever is listening on the BeanBoss API and app ports (`make stop`).
# The API port defaults to the value in backend/config.yaml (overridable via
# the API_PORT env var, as `make stop` does).
set -u

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
API_PORT="${API_PORT:-$(cd "$ROOT_DIR" && .venv/bin/python -c 'from backend.config import server_port; print(server_port())' 2>/dev/null || echo 8100)}"
APP_PORT="${APP_PORT:-3030}"

stopped=0
for port in "$API_PORT" "$APP_PORT"; do
  pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "BeanBoss: stopping port ${port} PID(s): $(printf '%s' "$pids" | tr '\n' ' ')"
    kill $pids >/dev/null 2>&1 || true
    stopped=1
  fi
done
if [ "$stopped" -eq 0 ]; then
  echo "BeanBoss: nothing was listening on ports ${API_PORT} or ${APP_PORT}."
fi
