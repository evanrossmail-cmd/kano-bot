#!/usr/bin/env bash
# One-command deploy from your MacBook to the headless Mac mini server.
#
# Usage:
#   npm run deploy:mini                              # deploy server to Mac mini
#   npm run deploy:all                               # deploy server + rebuild local Kanto Bot.app
#   scripts/deploy-mac-mini.sh [options]
#
# Options:
#   --host <user@host>   SSH target (default: $KANO_REMOTE_HOST, else auto-discovered from Kanto Bot app's saved server address or Evans-Mac-mini.local)
#   --user <username>    SSH username when auto-discovering host (default: $KANO_REMOTE_USER or evan)
#   --dir <path>         Remote repo directory (default: auto-detected from launchd plist, ~/Kano-live, or ~/kanobot)
#   --rsync              Sync code directly over SSH with rsync (skips git push/pull)
#   --no-push            In GitHub mode, skip local `git push` before remote `git pull`
#   --mac-app            Also rebuild and install /Applications/Kanto Bot.app locally
#   --skip-hindsight     Skip checking/setting up the Hindsight Python venv on the Mac mini
#   -h, --help           Show this help
#
# Modes:
#   1. GitHub mode (automatic when both local and Mac mini have an `origin` remote):
#      pushes your current branch to GitHub, then fast-forward pulls on the Mac mini.
#   2. Direct rsync mode (automatic fallback when no GitHub remote is configured, or with --rsync):
#      streams your repo code straight over SSH without touching ~/.kanobot data or secrets.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_HOST="${KANO_REMOTE_HOST:-}"
REMOTE_USER="${KANO_REMOTE_USER:-evan}"
REMOTE_DIR="${KANO_REMOTE_DIR:-}"
FORCE_RSYNC=0
NO_PUSH=0
BUILD_MAC_APP=0
SKIP_HINDSIGHT=0

while [ $# -gt 0 ]; do
  case "$1" in
    --host) REMOTE_HOST="${2:?--host requires a value}"; shift 2 ;;
    --user) REMOTE_USER="${2:?--user requires a value}"; shift 2 ;;
    --dir) REMOTE_DIR="${2:?--dir requires a value}"; shift 2 ;;
    --rsync) FORCE_RSYNC=1; shift ;;
    --no-push) NO_PUSH=1; shift ;;
    --mac-app) BUILD_MAC_APP=1; shift ;;
    --skip-hindsight) SKIP_HINDSIGHT=1; shift ;;
    -h|--help)
      sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1 (try --help)" >&2
      exit 2
      ;;
  esac
done

# Auto-discover SSH host if not explicitly set:
# 1) Kanto Bot Mac app's configured remote server (e.g. Tailscale *.ts.net host — works on any network)
# 2) Evans-Mac-mini.local (LAN fallback)
if [ -z "$REMOTE_HOST" ]; then
  CANDIDATES=()
  APP_ORIGIN="$(defaults read com.kanobot.desktop kano.remoteWorkspaceOrigin 2>/dev/null || true)"
  if [ -n "$APP_ORIGIN" ]; then
    APP_HOST="$(printf '%s' "$APP_ORIGIN" | sed -E 's|^https?://||; s|/.*$||; s|:.*$||')"
    [ -n "$APP_HOST" ] && CANDIDATES+=("$APP_HOST")
  fi
  CANDIDATES+=("Evans-Mac-mini.local")

  for cand in "${CANDIDATES[@]}"; do
    if /usr/bin/nc -z -G 3 "$cand" 22 >/dev/null 2>&1; then
      REMOTE_HOST="${REMOTE_USER}@${cand}"
      break
    fi
  done

  if [ -z "$REMOTE_HOST" ]; then
    echo "Could not reach your Mac mini on SSH port 22 (tried: ${CANDIDATES[*]})." >&2
    echo "Make sure Tailscale is connected or pass --host user@host / set KANO_REMOTE_HOST." >&2
    exit 1
  fi
elif [[ "$REMOTE_HOST" != *@* ]]; then
  REMOTE_HOST="${REMOTE_USER}@${REMOTE_HOST}"
fi

# Multiplex SSH over a single ControlMaster socket so password auth only prompts once.
CTRL_SOCK="/tmp/kano-deploy-$$.sock"
SSH_OPTS=(
  -o ConnectTimeout=10
  -o ServerAliveInterval=15
  -o ControlMaster=auto
  -o "ControlPath=$CTRL_SOCK"
  -o ControlPersist=120
)

cleanup() {
  ssh -o "ControlPath=$CTRL_SOCK" -O exit "$REMOTE_HOST" >/dev/null 2>&1 || true
  rm -f "$CTRL_SOCK" 2>/dev/null || true
}
trap cleanup EXIT

echo "==> Connecting to $REMOTE_HOST over SSH..."
ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" 'true' || {
  echo "Could not authenticate to $REMOTE_HOST over SSH." >&2
  echo "Tip: pass --host user@host or set KANO_REMOTE_HOST." >&2
  exit 1
}

# Auto-detect the live server repo path on the Mac mini if not explicitly provided.
if [ -z "$REMOTE_DIR" ]; then
  REMOTE_DIR="$(ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" 'bash -s' <<'EOF'
set -euo pipefail
PLIST="$HOME/Library/LaunchAgents/com.kanobot.server.plist"
if [ -f "$PLIST" ]; then
  wd="$(/usr/libexec/PlistBuddy -c "Print :WorkingDirectory" "$PLIST" 2>/dev/null || true)"
  if [ -n "$wd" ] && [ -d "$wd" ]; then
    echo "$wd"
    exit 0
  fi
fi
for candidate in "$HOME/Kano-live" "$HOME/kanobot"; do
  if [ -f "$candidate/package.json" ]; then
    echo "$candidate"
    exit 0
  fi
done
echo "$HOME/Kano-live"
EOF
)"
fi

echo "==> Target: $REMOTE_HOST:$REMOTE_DIR"

normalize_origin() {
  printf '%s' "$1" \
    | sed -E 's|^git@([^:]+):|https://\1/|; s|^ssh://git@([^/]+)/|https://\1/|; s|\.git$||; s|/$||'
}

# Decide between GitHub mode and direct rsync mode.
MODE="rsync"
LOCAL_ORIGIN="$(git -C "$REPO" remote get-url origin 2>/dev/null || true)"
LOCAL_BRANCH="$(git -C "$REPO" rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"

if [ "$FORCE_RSYNC" -eq 0 ] && [ -n "$LOCAL_ORIGIN" ] && [ "$LOCAL_BRANCH" != "HEAD" ]; then
  REMOTE_ORIGIN="$(ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" "git -C $(printf '%q' "$REMOTE_DIR") remote get-url origin 2>/dev/null || true")"
  if [ -n "$REMOTE_ORIGIN" ] && [ "$(normalize_origin "$REMOTE_ORIGIN")" = "$(normalize_origin "$LOCAL_ORIGIN")" ]; then
    MODE="github"
  elif [ -n "$REMOTE_ORIGIN" ]; then
    echo "==> Remote origin ($REMOTE_ORIGIN) differs from local origin ($LOCAL_ORIGIN); using direct SSH rsync."
  else
    echo "==> Local repo has GitHub remote, but $REMOTE_HOST:$REMOTE_DIR does not yet; falling back to direct rsync."
  fi
elif [ "$FORCE_RSYNC" -eq 0 ]; then
  echo "==> No GitHub 'origin' remote configured yet; using direct SSH rsync."
fi

if [ "$MODE" = "github" ]; then
  if [ "$NO_PUSH" -eq 0 ]; then
    if [ -n "$(git -C "$REPO" status --porcelain)" ]; then
      echo "Local repo has uncommitted changes." >&2
      echo "Commit them first (for GitHub deploy), or re-run with --rsync to sync your working tree directly." >&2
      exit 1
    fi
    echo "==> Pushing branch '$LOCAL_BRANCH' to GitHub..."
    git -C "$REPO" push origin "$LOCAL_BRANCH"
  fi
  echo "==> Pulling '$LOCAL_BRANCH' on $REMOTE_HOST..."
  ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" \
    "REMOTE_DIR=$(printf '%q' "$REMOTE_DIR") LOCAL_BRANCH=$(printf '%q' "$LOCAL_BRANCH") bash -s" <<'EOF'
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
cd "$REMOTE_DIR"
if [ -n "$(git status --porcelain)" ]; then
  echo "Remote checkout $REMOTE_DIR has local modifications; refusing to overwrite." >&2
  git status --short >&2
  exit 1
fi
git fetch --quiet origin
git checkout "$LOCAL_BRANCH" 2>/dev/null || git checkout -b "$LOCAL_BRANCH" "origin/$LOCAL_BRANCH"
git pull --ff-only origin "$LOCAL_BRANCH"
EOF
else
  echo "==> Syncing code to $REMOTE_HOST:$REMOTE_DIR via rsync (user data in ~/.kanobot is untouched)..."
  ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" "mkdir -p $(printf '%q' "$REMOTE_DIR")"
  rsync -az --delete \
    -e "ssh ${SSH_OPTS[*]}" \
    --exclude '.git/' \
    --exclude 'node_modules/' \
    --exclude 'server/node_modules/' \
    --exclude 'web/node_modules/' \
    --exclude 'server/dist/' \
    --exclude 'web/dist/' \
    --exclude '.unslop-anything/' \
    --exclude 'mobile/ios/build/' \
    --exclude 'desktop/macos/build/' \
    --exclude '.DS_Store' \
    --exclude '.env' \
    --exclude '.env.*' \
    --exclude 'data/' \
    --exclude '*.db' \
    --exclude '*.db-wal' \
    --exclude '*.db-shm' \
    "$REPO/" "$REMOTE_HOST:$REMOTE_DIR/"
fi

echo "==> Building and restarting Kanto Bot on $REMOTE_HOST..."
ssh "${SSH_OPTS[@]}" "$REMOTE_HOST" \
  "REMOTE_DIR=$(printf '%q' "$REMOTE_DIR") SKIP_HINDSIGHT=$(printf '%q' "$SKIP_HINDSIGHT") bash -s" <<'EOF'
set -euo pipefail
export KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
export PATH="/opt/homebrew/bin:/opt/homebrew/opt/node@22/bin:/opt/homebrew/opt/node/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

# Pick up KANO_NODE from ~/.kanobot/kano.env if configured.
if [ -f "$KANO_HOME/kano.env" ]; then
  KANO_NODE_CFG="$(sed -n 's/^KANO_NODE=\(.*\)$/\1/p' "$KANO_HOME/kano.env" | tail -1)"
  if [ -n "$KANO_NODE_CFG" ] && [ -x "$KANO_NODE_CFG" ]; then
    export PATH="$(dirname "$KANO_NODE_CFG"):$PATH"
  fi
fi

# Pick up common Node version managers (nvm, fnm, volta, mise, asdf) and login shell PATH.
if ! command -v npm >/dev/null 2>&1; then
  for d in \
    "$HOME/.volta/bin" \
    "$HOME/.fnm/current/bin" \
    "$HOME/.local/share/fnm/aliases/default/bin" \
    "$HOME/Library/Application Support/fnm/aliases/default/bin" \
    "$HOME/.local/share/mise/shims" \
    "$HOME/.asdf/shims"; do
    [ -x "$d/npm" ] && export PATH="$d:$PATH"
  done
fi
if ! command -v npm >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1090
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi
if ! command -v npm >/dev/null 2>&1; then
  NVM_BIN="$(ls -d "$HOME/.nvm/versions/node"/v*/bin 2>/dev/null | sort -V | tail -1 || true)"
  [ -n "$NVM_BIN" ] && [ -x "$NVM_BIN/npm" ] && export PATH="$NVM_BIN:$PATH"
fi
if ! command -v npm >/dev/null 2>&1 && [ -x /bin/zsh ]; then
  ZSH_PATH="$(/bin/zsh -ilc 'printf "%s" "$PATH"' 2>/dev/null | tail -1 || true)"
  [ -n "$ZSH_PATH" ] && export PATH="$ZSH_PATH:$PATH"
fi

if ! command -v npm >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
  echo "Could not find node/npm on $HOSTNAME (PATH=$PATH)." >&2
  echo "Set KANO_NODE=/path/to/node in ~/.kanobot/kano.env or install Node 22+." >&2
  exit 127
fi
echo "  -> Using node $(node -v) ($(command -v node))"

cd "$REMOTE_DIR"

chmod +x scripts/*.sh 2>/dev/null || true

LOCK_HASH="$(shasum -a 256 package-lock.json 2>/dev/null | awk '{print $1}' || echo none)"
STAMP_FILE="$REMOTE_DIR/node_modules/.kano-lockhash"
PREV_HASH="$(cat "$STAMP_FILE" 2>/dev/null || true)"

if [ ! -d "$REMOTE_DIR/node_modules" ] || [ "$LOCK_HASH" != "$PREV_HASH" ]; then
  echo "  -> Installing dependencies (npm ci)..."
  npm ci
  printf '%s\n' "$LOCK_HASH" > "$STAMP_FILE"
else
  echo "  -> Dependencies unchanged (skipping npm ci)."
fi

echo "  -> Building web + server..."
npm run build

if [ "$SKIP_HINDSIGHT" -eq 0 ] && [ ! -x "$KANO_HOME/hindsight-venv/bin/python" ] && [ -x "$REMOTE_DIR/scripts/kano-hindsight-setup.sh" ]; then
  echo "  -> Setting up Hindsight memory engine venv..."
  bash "$REMOTE_DIR/scripts/kano-hindsight-setup.sh" || echo "  -> Warning: Hindsight setup failed; server will still start."
fi

PLIST="$HOME/Library/LaunchAgents/com.kanobot.server.plist"
PLIST_WD=""
if [ -f "$PLIST" ]; then
  PLIST_WD="$(/usr/libexec/PlistBuddy -c "Print :WorkingDirectory" "$PLIST" 2>/dev/null || true)"
fi

if [ "$PLIST_WD" = "$REMOTE_DIR" ] && /bin/launchctl print "gui/$(id -u)/com.kanobot.server" >/dev/null 2>&1; then
  echo "  -> Restarting launchd service..."
  bash "$REMOTE_DIR/scripts/kano-service.sh" restart
else
  echo "  -> Installing/updating launchd service for $REMOTE_DIR..."
  bash "$REMOTE_DIR/scripts/kano-service.sh" install
fi

echo "  -> Waiting for health check..."
ok=0
for _ in $(seq 1 30); do
  if bash "$REMOTE_DIR/scripts/kano-health.sh" >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 2
done
bash "$REMOTE_DIR/scripts/kano-health.sh" || {
  echo "Server did not become healthy in time. Recent logs:" >&2
  bash "$REMOTE_DIR/scripts/kano-service.sh" logs 40 >&2 || true
  exit 1
}
EOF

if [ "$BUILD_MAC_APP" -eq 1 ]; then
  echo "==> Rebuilding and installing local /Applications/Kanto Bot.app..."
  bash "$REPO/scripts/install-mac-app.sh"
fi

echo "==> Deploy complete!"
