#!/usr/bin/env bash
# Health check for Kanto Bot.
#
#   scripts/kano-health.sh           print the health report; exit 0 if healthy
#   scripts/kano-health.sh --heal    as run by launchd every few minutes: after two
#                                    failed checks in a row, restart the service
set -uo pipefail
export KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
PORT=8787
if [ -f "$KANO_HOME/kano.env" ]; then
  P="$(sed -n 's/^KANO_PORT=\([0-9][0-9]*\)$/\1/p' "$KANO_HOME/kano.env" | tail -1)"
  [ -n "$P" ] && PORT="$P"
fi
URL="http://127.0.0.1:$PORT/api/health"
BODY="$(/usr/bin/curl -fsS --max-time 8 "$URL" 2>/dev/null)"
OK=$?
case "$BODY" in *'"ok":true'*) ;; *) OK=1 ;; esac

if [ "${1:-}" != "--heal" ]; then
  if [ $OK -eq 0 ]; then echo "healthy: $BODY"; else echo "NOT healthy at $URL${BODY:+: $BODY}"; fi
  exit $OK
fi

LOGS="$KANO_HOME/logs"
LOG="$LOGS/health.log"
STATE="$LOGS/health.fails"
mkdir -p "$LOGS"
NOW="$(date '+%Y-%m-%d %H:%M:%S')"
if [ $OK -eq 0 ]; then
  [ -s "$STATE" ] && echo "$NOW recovered" >> "$LOG"
  : > "$STATE"
else
  FAILS=$(( $(cat "$STATE" 2>/dev/null || echo 0) + 1 ))
  echo "$FAILS" > "$STATE"
  echo "$NOW unhealthy (check $FAILS)${BODY:+: $BODY}" >> "$LOG"
  if [ "$FAILS" -ge 2 ]; then
    echo "$NOW restarting com.kanobot.server" >> "$LOG"
    /bin/launchctl kickstart -k "gui/$(id -u)/com.kanobot.server" >> "$LOG" 2>&1
    : > "$STATE"
  fi
fi
# Keep the health log short.
if [ -f "$LOG" ] && [ "$(wc -l < "$LOG")" -gt 500 ]; then tail -n 300 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"; fi
exit 0
