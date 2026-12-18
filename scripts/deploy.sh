#!/usr/bin/env bash
# Deploy / update on DirectAdmin (CloudLinux Node.js Selector + Phusion Passenger).
# Usage on server: ./scripts/deploy.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"

OLD_LOCK=""
[ -f package-lock.json ] && OLD_LOCK="$(sha256sum package-lock.json | awk '{print $1}')"

git pull --ff-only

NEW_LOCK=""
[ -f package-lock.json ] && NEW_LOCK="$(sha256sum package-lock.json | awk '{print $1}')"

# Activate CloudLinux Node 22 virtualenv if present; fallback to system alt-nodejs22.
VENV_ACTIVATE="$HOME/nodevenv/$(basename "$APP_DIR")/22/bin/activate"
if [ -f "$VENV_ACTIVATE" ]; then
  # shellcheck disable=SC1090
  source "$VENV_ACTIVATE"
elif [ -d /opt/alt/alt-nodejs22/root/usr/bin ]; then
  export PATH="/opt/alt/alt-nodejs22/root/usr/bin:$PATH"
fi

if [ "$OLD_LOCK" != "$NEW_LOCK" ] || [ ! -e node_modules ]; then
  # Use `npm install` (not `npm ci`) so CloudLinux Node.js Selector's `node_modules` symlink is preserved.
  npm install --omit=dev --no-audit --no-fund
fi

# Signal Phusion Passenger to restart the Node.js app cleanly.
mkdir -p tmp
touch tmp/restart.txt
echo "Deployed $(git rev-parse --short HEAD) and triggered Passenger restart."
