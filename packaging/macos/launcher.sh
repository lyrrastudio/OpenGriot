#!/bin/bash
# OpenGriot.app launcher (Contents/MacOS/OpenGriot).
#
# The first time it runs, it installs Griot for this user, with no terminal and
# no account: it copies the code out of the app, lets uv (bundled) download
# Python and the libraries, starts the bundled Ollama and downloads a small local
# model. Later starts take a few seconds. Then it runs the Griot desktop app
# (menu bar icon, "Griot" wake word, voice in French).
#
# Everything lives in ~/Library/Application Support/OpenGriot. Logs go to
# ~/Library/Logs/OpenGriot/launcher.log.

set -u

APP="$(cd "$(dirname "$0")/.." && pwd)"          # .../OpenGriot.app/Contents
RES="$APP/Resources"
VERSION="$(cat "$RES/app/VERSION" 2>/dev/null || echo dev)"
SUPPORT="$HOME/Library/Application Support/OpenGriot"
CODE="$SUPPORT/app"
LOGS="$HOME/Library/Logs/OpenGriot"
LOG="$LOGS/launcher.log"
UV="$RES/bin/uv"
OLLAMA="$RES/ollama/ollama"
MODEL="${GRIOT_LOCAL_MODEL:-qwen3.5:2b}"
EXTRAS=(--extra desktop --extra ultron-desktop)

mkdir -p "$SUPPORT" "$LOGS" "$HOME/.openjarvis"
exec >>"$LOG" 2>&1
echo "=== $(date) OpenGriot $VERSION ==="

notify() {  # a macOS notification; never blocks
  /usr/bin/osascript -e "display notification \"$1\" with title \"Griot\"" >/dev/null 2>&1 || true
}

fail() {
  echo "ERROR: $1"
  /usr/bin/osascript -e "display alert \"Griot n'a pas pu démarrer\" message \"$1

Le journal est dans ~/Library/Logs/OpenGriot/launcher.log\" as critical" >/dev/null 2>&1
  exit 1
}

export UV_PYTHON_INSTALL_DIR="$SUPPORT/python"
export UV_CACHE_DIR="$SUPPORT/uv-cache"
export UV_NO_SYNC=1
export GRIOT_PACKAGED=1
export GRIOT_ICON="$RES/AppIcon.icns"
# With the scheme: Python reads it as a URL (without it the local brain was never reached).
export OLLAMA_HOST="http://127.0.0.1:11434"
export OLLAMA_MODELS="$SUPPORT/models"
# Room for Griot's instructions, its tools and the conversation (4096 cut them short),
# and keep the model loaded between questions instead of reloading it each time.
export OLLAMA_CONTEXT_LENGTH=16384
export OLLAMA_KEEP_ALIVE=30m
export OMNIROUTE_LOCAL_FALLBACK="${OMNIROUTE_LOCAL_FALLBACK:-$MODEL}"
export PATH="$RES/bin:$RES/ollama:/usr/bin:/bin:/usr/sbin:/sbin"

# 1. Code: copy it out of the (read-only, signed) app when the version changes.
if [ "$(cat "$CODE/VERSION" 2>/dev/null)" != "$VERSION" ] || [ ! -x "$CODE/.venv/bin/python" ]; then
  notify "Installation de Griot. La première fois, ça prend quelques minutes."
  # An older Griot may still run (its window, its server on port 8000): stop it,
  # or the new app would keep showing the old interface.
  /usr/bin/pkill -f "$CODE/.venv/bin/python" 2>/dev/null && sleep 2
  # Its Ollama too, so the new one starts with this version's settings.
  /usr/bin/pkill -f "OpenGriot.app/Contents/Resources/ollama/ollama serve" 2>/dev/null && sleep 2
  mkdir -p "$CODE"
  /usr/bin/rsync -a --delete --exclude ".venv" "$RES/app/" "$CODE/" || fail "Copie des fichiers impossible."
  cd "$CODE" || fail "Dossier introuvable : $CODE"
  SETUPTOOLS_SCM_PRETEND_VERSION="$VERSION" \
    "$UV" sync --frozen --no-dev --python 3.12 "${EXTRAS[@]}" || fail "Installation des composants impossible. Vérifie ta connexion internet."
  notify "Griot est installé."
fi
cd "$CODE" || fail "Dossier introuvable : $CODE"

# 2. Settings for the local brain (only written once; the user can change them).
CONFIG="$HOME/.openjarvis/config.toml"
if [ ! -f "$CONFIG" ]; then
  cat >"$CONFIG" <<EOF
[engine]
default = "ollama"

[intelligence]
default_model = "$MODEL"
EOF
fi

# 3. Ollama: the bundled one, unless one is already running.
# An Ollama started by another copy of OpenGriot (an older version, or the app
# opened straight from Downloads) can still be running, even as Intel code with
# no GPU, which made every answer take a minute. Stop it: ours runs on Apple
# silicon with the GPU (Metal) and with the settings above.
STOPPED=0
for pid in $(/usr/bin/pgrep -f "OpenGriot.app/Contents/Resources/ollama/ollama serve"); do
  case "$(/bin/ps -o command= -p "$pid")" in
    "$OLLAMA serve"*) ;;
    *) echo "Stopping an Ollama from another OpenGriot copy ($pid)"; /bin/kill "$pid"; STOPPED=1 ;;
  esac
done
if [ "$STOPPED" = 1 ]; then
  for _ in $(seq 1 15); do
    /usr/bin/curl -s -m 1 "$OLLAMA_HOST/api/version" >/dev/null || break
    sleep 1
  done
fi
if ! /usr/bin/curl -s -m 2 "$OLLAMA_HOST/api/version" >/dev/null; then
  "$OLLAMA" serve >>"$LOGS/ollama.log" 2>&1 &
  for _ in $(seq 1 30); do
    /usr/bin/curl -s -m 2 "$OLLAMA_HOST/api/version" >/dev/null && break
    sleep 1
  done
fi
if ! "$OLLAMA" list 2>/dev/null | /usr/bin/grep -q "^${MODEL%%:*}"; then
  notify "Je télécharge mon cerveau hors ligne (environ 2 Go). Je te préviens quand c'est fini."
  ( "$OLLAMA" pull "$MODEL" >>"$LOGS/ollama.log" 2>&1 \
      && notify "Mon cerveau hors ligne est prêt." ) &
fi

# 4. Griot itself. It stays in the menu bar; quitting it there ends this script.
exec "$CODE/.venv/bin/python" -m ultron.ultron_desktop --open
