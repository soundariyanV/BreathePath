#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-live}" in
  demo) export DEMO_MODE=true ;;
  live) export DEMO_MODE=false ;;
  *) echo "Usage: scripts/dev.sh [live|demo]" >&2; exit 2 ;;
esac
if [[ ! -x .venv/bin/python ]]; then python3 -m venv .venv; fi
.venv/bin/python -m pip install -q -r backend/requirements.txt
if [[ ! -x frontend/node_modules/.bin/vite ]]; then (cd frontend && npm ci); fi
.venv/bin/python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
(cd frontend && npm run dev)
