#!/bin/bash
# Starts the BeanBoss API in the background and the web app in the foreground,
# so `make dev` is one command. The API's host/port come from
# backend/config.yaml (backend/serve.py reads them). The API is stopped
# automatically when the app exits or the session is interrupted (Ctrl-C
# reaches both: same process group for the signal, the trap for a clean app
# exit).
set -u

APP_PORT="${APP_PORT:-3030}"

# Make sure the uv-managed environment is up to date (a no-op when current).
uv sync --quiet

# A fresh pull has no node_modules (it is gitignored), and `npm run dev`
# below would die with `next: command not found`. Install the JS
# dependencies here - the counterpart of `uv sync` above on the Python
# side - so `make dev` really is one command. The check is keyed on the
# binary the app runs, not the directory, so a half-finished install
# re-runs instead of failing later. `npm install` (not `npm ci`) so a
# package.json edit without a refreshed lockfile still boots; CI keeps
# `npm ci` for reproducibility. Runs before the API starts so a failed
# install exits cleanly instead of leaving a started service behind.
if [ ! -x node_modules/.bin/next ]; then
  echo "BeanBoss: node_modules missing - installing npm dependencies (one time)..."
  if ! npm install; then
    echo "BeanBoss: npm install failed - the web app cannot start." >&2
    exit 1
  fi
fi

# Port (for the health-wait URL and the echo) from backend/config.yaml.
API_PORT="${API_PORT:-$(.venv/bin/python -c 'from backend.config import server_port; print(server_port())' 2>/dev/null || echo 8100)}"

echo "BeanBoss: API on http://localhost:${API_PORT} (config: backend/config.yaml)"
echo "BeanBoss: app on http://localhost:${APP_PORT} — Ctrl-C stops both"

# Launch the venv's serve entry point directly so $! is the service's own PID
# and the EXIT trap below stops exactly that process.
.venv/bin/python -m backend.serve --reload &
api_pid=$!
trap 'kill "$api_pid" >/dev/null 2>&1 || true' EXIT INT TERM

# Wait for the API's health endpoint so the first page load gets data
# immediately. The app self-heals regardless (it retries while the service is
# down) - this just keeps the waiting banner off-screen.
for _ in $(seq 1 60); do
  if curl -fs -o /dev/null "http://127.0.0.1:${API_PORT}/api/v1/health" 2>/dev/null; then
    break
  fi
  sleep 0.25
done
if ! curl -fs -o /dev/null "http://127.0.0.1:${API_PORT}/api/v1/health" 2>/dev/null; then
  echo "BeanBoss: warning — the API has not answered yet; the app will wait and self-heal."
fi

# Foreground app; when it exits, the EXIT trap above stops the API.
npm run dev
