#!/usr/bin/env bash
# Restore Kanto Bot from a backup made by scripts/kano-backup.sh.
#
#   scripts/kano-restore.sh <kano-backup-YYYYMMDD-HHMMSS.tar.gz>
#
# What is there now is not deleted: it is moved to ~/.kanobot/pre-restore-<time>/
# so a restore can itself be undone. Kanto Bot must be stopped first; if the
# launchd service is installed this script stops it and starts it again after.
set -euo pipefail
KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
ARCHIVE="${1:-}"
[ -n "$ARCHIVE" ] && [ -f "$ARCHIVE" ] || { echo "Usage: scripts/kano-restore.sh <backup.tar.gz>" >&2; exit 2; }
/usr/bin/tar -tzf "$ARCHIVE" | grep -x 'kanobot/data/kano.db' >/dev/null || { echo "That file is not a Kanto Bot backup (no kanobot/data/kano.db in it)." >&2; exit 1; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOMAIN="gui/$(id -u)"
SERVICE=0
if /bin/launchctl print "$DOMAIN/com.kanobot.server" >/dev/null 2>&1; then
  SERVICE=1
  echo "Stopping the Kanto Bot service..."
  /bin/launchctl bootout "$DOMAIN/com.kanobot.health" 2>/dev/null || true
  /bin/launchctl bootout "$DOMAIN/com.kanobot.server" 2>/dev/null || true
fi
for _ in $(seq 1 30); do "$HERE/kano-health.sh" >/dev/null 2>&1 || break; sleep 1; done
if "$HERE/kano-health.sh" >/dev/null 2>&1; then
  echo "Kanto Bot is still running. Stop it, then run this again." >&2; exit 1
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
ASIDE="$KANO_HOME/pre-restore-$STAMP"
mkdir -p "$ASIDE/hermes"
for item in data workspaces vault hindsight-data kano.env; do
  [ -e "$KANO_HOME/$item" ] && mv "$KANO_HOME/$item" "$ASIDE/"
done
# Everything in the Hermes home except its toolchain, environment and caches, which are not part of a backup.
if [ -d "$KANO_HOME/hermes" ]; then
  for entry in "$KANO_HOME/hermes"/* "$KANO_HOME/hermes"/.[!.]*; do
    [ -e "$entry" ] || continue
    case "$(basename "$entry")" in tools|installs|cache|logs) continue ;; esac
    mv "$entry" "$ASIDE/hermes/"
  done
fi

mkdir -p "$KANO_HOME"
/usr/bin/tar -xzf "$ARCHIVE" -C "$KANO_HOME" --strip-components 1
chmod 700 "$KANO_HOME" "$KANO_HOME/data" 2>/dev/null || true
echo "Restored from $ARCHIVE"
echo "What was there before is in $ASIDE"

if [ ! -x "$KANO_HOME/hermes-agent/.hermes/bin/hermes" ] || [ ! -d "$KANO_HOME/hermes/tools" ]; then
  echo
  echo "Hermes itself is not installed here. Run: scripts/install-hermes.sh"
fi
if [ ! -x "$KANO_HOME/hindsight-venv/bin/hindsight-api" ]; then
  echo
  echo "Hindsight memory engine is not installed here. Run: scripts/kano-hindsight-setup.sh"
fi
echo
echo "macOS Keychain items are not part of a backup. On a new Mac, add your keys again in Settings → Connections and Settings → Secrets"
echo "(provider sign-ins: scripts/kano-hermes -p <profile> auth add <provider>)."
if [ "$SERVICE" = 1 ]; then
  echo
  echo "Starting the service again..."
  "$HERE/kano-service.sh" install
fi
