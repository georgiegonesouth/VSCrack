#!/usr/bin/env bash
# Launch VSCrack from a source checkout as a Chromium app window.
set -e
APP_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
URL="http://127.0.0.1:8099"
PROFILE="$HOME/.config/vscrack-chromium"

cd "$APP_DIR"

# Start the server if it isn't already listening.
if ! curl -s -o /dev/null "$URL/api/config" 2>/dev/null; then
  nohup node server.js >/tmp/vscrack.log 2>&1 &
  for i in $(seq 1 40); do
    curl -s -o /dev/null "$URL/api/config" 2>/dev/null && break
    sleep 0.25
  done
fi

exec chromium \
  --app="$URL" \
  --user-data-dir="$PROFILE" \
  --class=VSCrack \
  --window-size=1500,950 \
  --no-first-run --no-default-browser-check
