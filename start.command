#!/bin/bash
# macOS: double-click in Finder to start crowd-watch and open it in the browser. Close the window to stop.
cd "$(dirname "$0")"
PORT=${PORT:-8787}
if curl -s "http://localhost:$PORT/api/state" >/dev/null 2>&1; then
  open "http://localhost:$PORT"
  exit 0
fi
(sleep 2; open "http://localhost:$PORT") &
exec node server.mjs
