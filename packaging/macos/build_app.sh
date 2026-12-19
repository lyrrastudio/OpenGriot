#!/bin/bash
# Build OpenGriot.app and OpenGriot.dmg (run on a Mac with Apple silicon).
#
# OpenGriot addition. Usage: packaging/macos/build_app.sh VERSION [OUT_DIR]
# The HUD must already be built into src/ultron/server/static (npm run build).
# The app is signed ad hoc ("-"): without an Apple Developer ID, macOS asks the
# user to allow it once in System Settings > Privacy & Security.

set -euo pipefail

VERSION="${1:?usage: build_app.sh VERSION [OUT_DIR]}"
OUT="${2:-dist-mac}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/packaging/macos"
APP="$OUT/OpenGriot.app"
C="$APP/Contents"

rm -rf "$OUT" && mkdir -p "$C/MacOS" "$C/Resources/bin" "$C/Resources/ollama" "$C/Resources/app"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "== Code"
for item in src configs scripts deploy pyproject.toml uv.lock README.md LICENSE NOTICE; do
  cp -R "$ROOT/$item" "$C/Resources/app/"
done
find "$C/Resources/app" -name "__pycache__" -type d -prune -exec rm -rf {} +
test -f "$C/Resources/app/src/ultron/server/static/index.html" || {
  echo "The HUD is not built: run 'npm ci && npm run build' in frontend/ first"; exit 1; }
echo "$VERSION" > "$C/Resources/app/VERSION"

echo "== Launcher and Info.plist"
cp "$HERE/launcher.sh" "$C/MacOS/OpenGriot"
chmod +x "$C/MacOS/OpenGriot"
sed "s/__VERSION__/$VERSION/g" "$HERE/Info.plist" > "$C/Info.plist"

echo "== uv"
curl -fsSL "https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-apple-darwin.tar.gz" -o "$TMP/uv.tgz"
tar xzf "$TMP/uv.tgz" -C "$TMP"
cp "$TMP"/uv-aarch64-apple-darwin/uv "$C/Resources/bin/uv"
chmod +x "$C/Resources/bin/uv"

echo "== Ollama"
mkdir -p "$TMP/ollama"
curl -fsSL "https://github.com/ollama/ollama/releases/latest/download/ollama-darwin.tgz" -o "$TMP/ollama.tgz"
tar xzf "$TMP/ollama.tgz" -C "$TMP/ollama"
BIN="$(find "$TMP/ollama" -type f -name ollama -perm -u+x | head -1)"
test -n "$BIN" || { echo "No ollama binary in the archive"; find "$TMP/ollama" | head; exit 1; }
cp -R "$(dirname "$BIN")/." "$C/Resources/ollama/"
# Libraries Ollama loads at run time sit next to it or in ../lib.
if [ -d "$(dirname "$BIN")/../lib" ] && [ "$(dirname "$BIN")" != "$TMP/ollama" ]; then
  cp -R "$(dirname "$BIN")/../lib" "$C/Resources/"
fi
# Ollama's archive serves Intel Macs too. Keep only Apple silicon code: macOS
# warns "end of support for Intel-based apps" about any Intel-only file in an app.
while IFS= read -r -d '' f; do
  archs="$(lipo -archs "$f" 2>/dev/null || true)"
  [ -z "$archs" ] && continue                      # not Mach-O
  if [[ " $archs " != *" arm64 "* ]]; then
    echo "  remove Intel-only $(basename "$f")"; rm -f "$f"
  elif [ "$archs" != "arm64" ]; then
    lipo -thin arm64 "$f" -output "$f.arm64" && mv "$f.arm64" "$f"
  fi
done < <(find "$C/Resources" -type f -print0)
find "$C/Resources" -name "._*" -delete
# Links to the Intel-only libraries just removed now point nowhere; codesign refuses them.
find "$C/Resources" -type l ! -exec test -e {} \; -print -delete
"$C/Resources/ollama/ollama" --version  # must still run after thinning

echo "== Icon"
python3 -m venv "$TMP/venv"
"$TMP/venv/bin/pip" install --quiet pillow
"$TMP/venv/bin/python" "$HERE/make_icon.py" "$TMP/AppIcon.iconset"
iconutil -c icns "$TMP/AppIcon.iconset" -o "$C/Resources/AppIcon.icns"

echo "== Check: Apple silicon only"
bad=0
while IFS= read -r -d '' f; do
  archs="$(lipo -archs "$f" 2>/dev/null || true)"
  if [ -n "$archs" ] && [ "$archs" != "arm64" ]; then echo "  not arm64-only: $f ($archs)"; bad=1; fi
done < <(find "$APP" -type f -print0)
[ "$bad" = 0 ] || { echo "Intel code left in the app"; exit 1; }

echo "== Sign (ad hoc)"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"

echo "== DMG"
STAGE="$TMP/dmg"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
# hdiutil sometimes fails with "Resource busy" on CI runners: try again.
for try in 1 2 3 4; do
  hdiutil create -volname "OpenGriot" -srcfolder "$STAGE" -ov -format UDZO "$OUT/OpenGriot.dmg" && break
  [ "$try" = 4 ] && exit 1
  echo "hdiutil failed, retrying in 10 s"; sleep 10
done
ls -lh "$OUT/OpenGriot.dmg"
