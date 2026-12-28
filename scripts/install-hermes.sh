#!/usr/bin/env bash
# Install the pinned Hermes Agent release that Kanto Bot runs on.
#
# Kanto Bot keeps its own Hermes checkout and its own HERMES_HOME under
# $KANO_HOME (default ~/.kanobot) so it never touches an existing ~/.hermes.
# The upstream installer is run stage by stage so that it does not edit shell
# rc files, does not publish a global `hermes` command, and does not install a
# local browser or desktop-control driver (agents use the Orgo computer, not
# this Mac's desktop).
#
# Usage: scripts/install-hermes.sh [--with-browser]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=hermes-pin.env
. "$HERE/hermes-pin.env"

KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
INSTALL_DIR="$KANO_HOME/hermes-agent"
export HERMES_HOME="$KANO_HOME/hermes"
SKIP_BROWSER=(--skip-browser)
[ "${1:-}" = "--with-browser" ] && SKIP_BROWSER=()

mkdir -p "$KANO_HOME/logs" "$HERMES_HOME"

# Opt out of PATH exposure before the products stage reads the config.
if [ ! -f "$HERMES_HOME/config.yaml" ]; then
  # Also: never adopt logins from other tools on this Mac (Claude Code, Codex and similar).
  printf 'cli:\n  expose_on_path: false\nauth:\n  adopt_external_logins: false\n' > "$HERMES_HOME/config.yaml"
fi

INSTALLER="$KANO_HOME/logs/hermes-install-$HERMES_PIN_TAG.sh"
if [ -f "$INSTALL_DIR/scripts/install.sh" ] \
   && [ "$(git -C "$INSTALL_DIR" rev-parse HEAD 2>/dev/null)" = "$HERMES_PIN_COMMIT" ]; then
  cp "$INSTALL_DIR/scripts/install.sh" "$INSTALLER"
else
  curl -fsSL "https://raw.githubusercontent.com/NousResearch/hermes-agent/$HERMES_PIN_COMMIT/scripts/install.sh" -o "$INSTALLER"
fi

run_stage() {
  echo "==> hermes install stage: $1"
  bash "$INSTALLER" --dir "$INSTALL_DIR" --hermes-home "$HERMES_HOME" \
    --branch main --commit "$HERMES_PIN_COMMIT" \
    --non-interactive "${SKIP_BROWSER[@]}" --skip-computer-use --stage "$1"
}

run_stage repository
run_stage python-deps

# Launchers, bundled skills and config migration: the same completion the
# upstream `products` stage runs, minus its shell-rc PATH edit.
BOOT_PY="$("$HERMES_HOME"/tools/uv-*/uv python find --managed-python 3.14 2>/dev/null || true)"
if [ -z "$BOOT_PY" ]; then
  BOOT_PY="$(ls "$HERMES_HOME"/tools/uv-*/uv | head -1) run --no-project python"
fi
echo "==> hermes install stage: products (no shell rc changes)"
(cd "$INSTALL_DIR" && UV_NO_CONFIG=1 $BOOT_PY -I -B -X utf8 hermes_cli/source_completion.py --source "$INSTALL_DIR")

ACTUAL="$(git -C "$INSTALL_DIR" rev-parse HEAD)"
if [ "$ACTUAL" != "$HERMES_PIN_COMMIT" ]; then
  echo "Hermes checkout is at $ACTUAL, expected $HERMES_PIN_COMMIT" >&2
  exit 1
fi
# Keyless web search and page reading (DuckDuckGo). Without a search backend Hermes has no
# web_search / web_extract at all, and agents fall back to opening a browser on their computer to
# look anything up. A keyed backend added later (Exa, Tavily, Firecrawl...) still takes precedence.
echo "==> hermes optional extra: ddgs (keyless web search)"
"$INSTALL_DIR/.hermes/bin/hermes" pm install --extra ddgs

echo "Hermes $HERMES_PIN_TAG ($ACTUAL) installed in $INSTALL_DIR"
echo "HERMES_HOME=$HERMES_HOME"
"$INSTALL_DIR/.hermes/bin/hermes" --version || true
