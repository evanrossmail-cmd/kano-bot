#!/usr/bin/env bash
# Kanto Bot's local computer: one Linux virtual machine on this Mac, run by Lima.
# Kanto Bot normally manages it from the Computer tab; this script does the same
# things by hand, for setup, recovery and looking inside.
#
#   scripts/kano-vm.sh status     is it there, is it running, which desktops are up
#   scripts/kano-vm.sh create     create and start it (downloads Debian; a few minutes)
#   scripts/kano-vm.sh start      start it
#   scripts/kano-vm.sh stop       shut it down (files are kept)
#   scripts/kano-vm.sh shell      a shell inside it, as its administrator
#   scripts/kano-vm.sh logs       why the last start went wrong
#   scripts/kano-vm.sh delete     delete it and every file in it (asks first)
#
# The machine lives in ~/.kanobot/vm, apart from any other Lima machines you have.
set -euo pipefail
KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
export LIMA_HOME="${KANO_VM_HOME:-$KANO_HOME/vm}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAME=kanobot

command -v limactl >/dev/null 2>&1 || { echo "Lima is not installed. Install it with: brew install lima" >&2; exit 1; }
exists() { limactl list --format '{{.Name}}' 2>/dev/null | grep -qx "$NAME"; }
state() { limactl list --format '{{.Name}} {{.Status}}' 2>/dev/null | awk -v n="$NAME" '$1==n {print $2}'; }
need() { exists || { echo "There is no local computer yet. Create it with: scripts/kano-vm.sh create" >&2; exit 1; }; }

case "${1:-status}" in
  status)
    if ! exists; then echo "No local computer has been created (looked in $LIMA_HOME)."; exit 0; fi
    limactl list "$NAME"
    if [ "$(state)" = Running ]; then
      echo
      echo "Desktops running (display, Linux user):"
      limactl shell --workdir / "$NAME" -- sudo -n /usr/local/bin/kano-screens | sed 's/^/  /' || true
      echo
      limactl shell --workdir / "$NAME" -- bash -c 'free -h | sed -n 1,2p; df -h / | tail -1'
    fi
    ;;
  create)
    if exists; then echo "It already exists (status: $(state)). Use: scripts/kano-vm.sh start"; exit 0; fi
    CPUS="${KANO_VM_CPUS:-4}"; MEM="${KANO_VM_MEMORY_GB:-6}"; DISK="${KANO_VM_DISK_GB:-30}"
    mkdir -p "$LIMA_HOME"; chmod 700 "$LIMA_HOME"
    echo "Creating the local computer: $CPUS cores, $MEM GB memory, $DISK GB disk. This downloads Debian and installs a desktop and browser."
    limactl create --name="$NAME" --cpus="$CPUS" --memory="$MEM" --disk="$DISK" --tty=false "$REPO/deploy/kano-vm.yaml"
    limactl start --tty=false --timeout 40m "$NAME"
    echo "Ready. Kanto Bot will find it by itself (Computer tab, or Settings → Computer → Check again)."
    ;;
  start)  need; limactl start --tty=false "$NAME" ;;
  stop)   need; limactl stop "$NAME" ;;
  shell)  need; shift; if [ "$#" -gt 0 ]; then limactl shell --workdir / "$NAME" -- "$@"; else limactl shell --workdir / "$NAME"; fi ;;
  logs)
    need
    for f in ha.stderr.log serial.log; do [ -f "$LIMA_HOME/$NAME/$f" ] && { echo "--- $f (last 40 lines)"; tail -40 "$LIMA_HOME/$NAME/$f"; }; done
    ;;
  delete)
    need
    echo "This deletes the virtual machine and every file your agents saved inside it. It cannot be undone."
    printf 'Type "delete" to go ahead: '
    read -r answer
    [ "$answer" = delete ] || { echo "Nothing was deleted."; exit 1; }
    limactl stop --force "$NAME" 2>/dev/null || true
    limactl delete --force "$NAME"
    echo "Deleted. In Kanto Bot, open Settings → Computer and choose Check again."
    ;;
  *) echo "Usage: scripts/kano-vm.sh status|create|start|stop|shell|logs|delete" >&2; exit 2 ;;
esac
