#!/usr/bin/env bash
# Install or upgrade Kanto Bot's managed local Hindsight engine into
# ~/.kanobot/hindsight-venv (pinned hindsight-api-slim with local ONNX + pg0).
set -euo pipefail

KANO_HOME="${KANO_HOME:-$HOME/.kanobot}"
VENV_DIR="${KANO_HINDSIGHT_VENV:-$KANO_HOME/hindsight-venv}"
DATA_DIR="${KANO_HINDSIGHT_DATA:-$KANO_HOME/hindsight-data}"
HINDSIGHT_PIN="${KANO_HINDSIGHT_VERSION:-1.3.1}"
PKG_SPEC="hindsight-api-slim[local-onnx,embedded-db]==${HINDSIGHT_PIN}"

pick_python() {
  local candidates=(
    "${KANO_HINDSIGHT_PYTHON:-}"
    "$HOME/.local/bin/python3.11"
    "$HOME/.local/bin/python3.12"
    "$HOME/.local/bin/python3.13"
    "/opt/homebrew/bin/python3.11"
    "/opt/homebrew/bin/python3.12"
    "/opt/homebrew/bin/python3.13"
    "/usr/local/bin/python3.11"
    "/usr/local/bin/python3.12"
    "/usr/local/bin/python3.13"
    "$(command -v python3.11 2>/dev/null || true)"
    "$(command -v python3.12 2>/dev/null || true)"
    "$(command -v python3.13 2>/dev/null || true)"
    "$(command -v python3.14 2>/dev/null || true)"
    "$(command -v python3 2>/dev/null || true)"
  )
  for py in "${candidates[@]}"; do
    [[ -n "$py" && -x "$py" ]] || continue
    if "$py" -c "import sys; raise SystemExit(0 if (3,11) <= sys.version_info[:2] <= (3,14) else 1)" 2>/dev/null; then
      echo "$py"
      return 0
    fi
  done
  return 1
}

PY="$(pick_python || true)"
if [[ -z "$PY" ]]; then
  echo "[kano-hindsight] ERROR: Python 3.11–3.14 is required to install hindsight-api-slim." >&2
  exit 1
fi

mkdir -p "$KANO_HOME" "$DATA_DIR/pg0"
chmod 700 "$DATA_DIR" "$DATA_DIR/pg0"

if [[ ! -x "$VENV_DIR/bin/python" ]]; then
  echo "[kano-hindsight] Creating venv at $VENV_DIR using $PY ($("$PY" --version))"
  "$PY" -m venv "$VENV_DIR"
fi

INSTALLED="$("$VENV_DIR/bin/python" -c "import importlib.metadata as m; print(m.version('hindsight-api-slim'))" 2>/dev/null || true)"
if [[ "$INSTALLED" == "$HINDSIGHT_PIN" && "${1:-}" != "--force" ]]; then
  echo "[kano-hindsight] hindsight-api-slim $INSTALLED already installed in $VENV_DIR"
  exit 0
fi

echo "[kano-hindsight] Installing $PKG_SPEC into $VENV_DIR ..."
"$VENV_DIR/bin/python" -m pip install --upgrade --quiet pip wheel
"$VENV_DIR/bin/python" -m pip install --upgrade "$PKG_SPEC"

INSTALLED="$("$VENV_DIR/bin/python" -c "import importlib.metadata as m; print(m.version('hindsight-api-slim'))" 2>/dev/null || true)"
echo "[kano-hindsight] Ready: hindsight-api-slim ${INSTALLED} at $VENV_DIR/bin/hindsight-api"
