#!/usr/bin/env bash
# Manage Kanto Bot as a background service on the Mac (a per-user launchd agent).
#
#   scripts/kano-service.sh check       validate ~/.kanobot/kano.env and show what would be used
#   scripts/kano-service.sh install     install and start the service and its health check
#   scripts/kano-service.sh uninstall   stop and remove both (your data is not touched)
#   scripts/kano-service.sh start | stop | restart | status | logs
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
AGENTS="$HOME/Library/LaunchAgents"
DOMAIN="gui/$(id -u)"

need_build() {
  if [ ! -f "$REPO/server/dist/index.js" ] || [ ! -f "$REPO/web/dist/index.html" ]; then
    echo "Kanto Bot is not built yet. Run: npm ci && npm run build" >&2; exit 1
  fi
}
check_config() {
  need_build
  (
    if [ -f "$KANO_HOME/kano.env" ]; then
      while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in KANO_[A-Z_]*=*) export "${line%%=*}=${line#*=}" ;; esac
      done < "$KANO_HOME/kano.env"
    fi
    PATH="/opt/homebrew/bin:/opt/homebrew/opt/node@22/bin:/usr/local/bin:$PATH" "${KANO_NODE:-node}" "$REPO/server/dist/check-config.js"
  )
}
loaded() { /bin/launchctl print "$DOMAIN/$1" >/dev/null 2>&1; }
install_one() {
  local label="$1"
  if loaded "$label"; then
    /bin/launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
    # bootout returns before the old process has finished stopping; registering again too early fails.
    for _ in $(seq 1 60); do loaded "$label" || break; sleep 1; done
  fi
  sed -e "s|__REPO__|$REPO|g" -e "s|__HOME__|$HOME|g" "$REPO/deploy/$label.plist" > "$AGENTS/$label.plist"
  /usr/bin/plutil -lint "$AGENTS/$label.plist" >/dev/null
  local try
  for try in 1 2 3 4 5; do
    /bin/launchctl bootstrap "$DOMAIN" "$AGENTS/$label.plist" 2>/dev/null && return 0
    sleep 2
  done
  /bin/launchctl bootstrap "$DOMAIN" "$AGENTS/$label.plist"
}

case "${1:-}" in
  check) check_config ;;
  install)
    check_config >/dev/null || { echo "The settings in $KANO_HOME/kano.env are not valid. Run: scripts/kano-service.sh check" >&2; exit 1; }
    [ -x "$KANO_HOME/hermes-agent/.hermes/bin/hermes" ] || { echo "Hermes is not installed. Run: scripts/install-hermes.sh" >&2; exit 1; }
    mkdir -p "$AGENTS" "$KANO_HOME/logs"
    install_one com.kanobot.server
    install_one com.kanobot.health
    # macOS can hold back the first start of a newly added background item, so ask for it explicitly.
    /bin/launchctl kickstart "$DOMAIN/com.kanobot.server" >/dev/null 2>&1 || true
    echo "Installed. Kanto Bot starts now and at every login."
    echo "Waiting for it to answer..."
    for _ in $(seq 1 60); do "$REPO/scripts/kano-health.sh" >/dev/null 2>&1 && break; sleep 2; done
    "$REPO/scripts/kano-health.sh" || { echo "It has not become healthy yet. See: scripts/kano-service.sh logs" >&2; exit 1; }
    ;;
  uninstall)
    if loaded com.kanobot.health; then /bin/launchctl bootout "$DOMAIN/com.kanobot.health" || true; fi
    if loaded com.kanobot.server; then /bin/launchctl bootout "$DOMAIN/com.kanobot.server" || true; fi
    # The two service definitions are moved to the Trash-like backups folder rather than deleted.
    mkdir -p "$KANO_HOME/backups/removed-service"
    for f in "$HOME/Library/LaunchAgents/com.kanobot.server.plist" "$HOME/Library/LaunchAgents/com.kanobot.health.plist"; do
      [ -f "$f" ] && mv "$f" "$KANO_HOME/backups/removed-service/"
    done
    echo "Removed the service. Your data in $KANO_HOME is untouched."
    ;;
  start)   /bin/launchctl kickstart "$DOMAIN/com.kanobot.server" ;;
  stop)    /bin/launchctl kill SIGTERM "$DOMAIN/com.kanobot.server" || true
           echo "Stopped. launchd leaves it stopped after a clean exit; 'start' brings it back." ;;
  restart) /bin/launchctl kickstart -k "$DOMAIN/com.kanobot.server" ;;
  status)
    if loaded com.kanobot.server; then /bin/launchctl print "$DOMAIN/com.kanobot.server" | grep -E "state =|pid =|last exit code" || true; else echo "The service is not installed."; fi
    "$REPO/scripts/kano-health.sh" || true
    ;;
  logs)
    for f in kano-server.log hermes-gateway.log launchd.log health.log; do
      if [ -f "$KANO_HOME/logs/$f" ]; then echo "===== $f"; tail -n "${2:-40}" "$KANO_HOME/logs/$f"; fi
    done
    ;;
  *) sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
