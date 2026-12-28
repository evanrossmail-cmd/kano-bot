#!/usr/bin/env bash
# Back up Kanto Bot: its database, files, agent workspaces and every agent's
# Hermes profile (conversations, personality, schedules, skills, memory files).
#
#   scripts/kano-backup.sh [destination-folder]     default: ~/.kanobot/backups
#
# Safe to run while Kanto Bot is running: each SQLite database is copied with
# SQLite's own online backup, so the copy is consistent.
#
# NOT included, on purpose:
#   - macOS Keychain items (separate from Kanto Bot's headless encrypted store at
#     ~/.kanobot/data/secrets.enc and .secrets.key, which ARE included). Keep
#     this archive private (mode 0600).
#   - the Hermes program and its Python toolchain (~/.kanobot/hermes-agent, and
#     the tools, installs and cache folders inside ~/.kanobot/hermes).
#     scripts/install-hermes.sh reinstalls the exact pinned version, and Hermes
#     rebuilds its environment the first time it starts.
#   - the agents' local computer (~/.kanobot/vm): a virtual machine's disk, tens of
#     gigabytes. Anything agents saved inside it that matters should be saved as a
#     Kanto Bot document, which IS backed up. scripts/kano-vm.sh create rebuilds an
#     empty machine.
#   - logs and earlier backups.
set -euo pipefail
umask 077
KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
DEST="${1:-$KANO_HOME/backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
[ -d "$KANO_HOME/data" ] || { echo "Nothing to back up: $KANO_HOME/data does not exist." >&2; exit 1; }
mkdir -p "$DEST"

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/kano-backup.XXXXXX")"
cleanup() { rm -rf "${STAGE:?}"; }
trap cleanup EXIT

/usr/bin/rsync -a \
  --exclude '/hermes-agent/' --exclude '/hermes/tools/' --exclude '/hermes/installs/' --exclude '/hermes/cache/' --exclude '/hermes/logs/' --exclude '/hindsight-venv/' --exclude '/logs/' --exclude '/backups/' --exclude '/pre-restore-*/' --exclude '/vm/' \
  --exclude '*.db' --exclude '*.db-wal' --exclude '*.db-shm' --exclude '*.sock' --exclude '*.sock.path' --exclude '*.pid' \
  "$KANO_HOME/" "$STAGE/kanobot/"

# Consistent copies of every database, placed where the originals are.
count=0
while IFS= read -r db; do
  rel="${db#"$KANO_HOME"/}"
  mkdir -p "$STAGE/kanobot/$(dirname "$rel")"
  /usr/bin/sqlite3 "$db" ".timeout 10000" ".backup '$STAGE/kanobot/$rel'"
  count=$((count + 1))
done < <(find "$KANO_HOME" -name '*.db' -type f \
  -not -path "$KANO_HOME/hermes-agent/*" -not -path "$KANO_HOME/hermes/tools/*" \
  -not -path "$KANO_HOME/hermes/installs/*" -not -path "$KANO_HOME/hermes/cache/*" \
  -not -path "$KANO_HOME/hindsight-venv/*" \
  -not -path "$KANO_HOME/backups/*" -not -path "$KANO_HOME/logs/*" -not -path "$KANO_HOME/pre-restore-*" -not -path "$KANO_HOME/vm/*")

{
  echo "Kanto Bot backup $STAMP"
  echo "from: $KANO_HOME"
  echo "databases: $count"
  [ -f "$(dirname "${BASH_SOURCE[0]}")/hermes-pin.env" ] && grep '^HERMES_PIN' "$(dirname "${BASH_SOURCE[0]}")/hermes-pin.env"
  echo "included: SQLite databases, encrypted secrets (~/.kanobot/data/secrets.enc), Knowledge Vault (~/.kanobot/vault), Hindsight data (~/.kanobot/hindsight-data), Hermes profiles, workspaces"
  echo "not included: macOS Keychain items, the Hermes & Hindsight Python toolchains, the agents' virtual machine, logs"
} > "$STAGE/kanobot/BACKUP-INFO.txt"

OUT="$DEST/kano-backup-$STAMP.tar.gz"
/usr/bin/tar -czf "$OUT" -C "$STAGE" kanobot
chmod 600 "$OUT"
echo "Backup written: $OUT ($(du -h "$OUT" | cut -f1), $count databases)"
echo "Backups in $DEST: $(find "$DEST" -maxdepth 1 -name 'kano-backup-*.tar.gz' | wc -l | tr -d ' ') (older ones are not removed automatically)"
