#!/usr/bin/env bash
# Starts the Kanto Bot server. This is what the launchd service runs.
# Settings are read from ~/.kanobot/kano.env (see config/kano.env.example).
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

# Only plain KANO_NAME=value lines are taken from the settings file; nothing in it is executed.
ENV_FILE="$KANO_HOME/kano.env"
if [ -f "$ENV_FILE" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      KANO_[A-Z_]*=*) export "${line%%=*}=${line#*=}" ;;
    esac
  done < "$ENV_FILE"
fi

NODE="${KANO_NODE:-$(command -v node || true)}"
if [ -z "$NODE" ]; then echo "kano-run: node was not found. Install Node 22.12 or newer." >&2; exit 127; fi
if [ ! -f "$REPO/server/dist/index.js" ] || [ ! -f "$REPO/web/dist/index.html" ]; then
  echo "kano-run: Kanto Bot is not built. Run 'npm ci && npm run build' in $REPO." >&2; exit 1
fi

# launchd's own output file only ever holds start-up errors; keep it small.
LAUNCHD_LOG="$KANO_HOME/logs/launchd.log"
mkdir -p "$KANO_HOME/logs"
if [ -f "$LAUNCHD_LOG" ] && [ "$(stat -f%z "$LAUNCHD_LOG" 2>/dev/null || echo 0)" -gt 2097152 ]; then
  tail -c 262144 "$LAUNCHD_LOG" > "$LAUNCHD_LOG.tmp" && mv "$LAUNCHD_LOG.tmp" "$LAUNCHD_LOG"
fi

cd "$REPO/server"
exec "$NODE" dist/index.js
