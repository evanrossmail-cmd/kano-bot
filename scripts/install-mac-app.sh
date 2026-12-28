#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
destination="$HOME/Applications/Kanto Bot.app"
mkdir -p "$HOME/Applications"
stage=$(mktemp -d "$HOME/Applications/.kano-install.XXXXXX")
tmp=$(mktemp -d)
cleanup() {
  if [[ -d "$stage/previous.app" && ! -e "$destination" ]]; then mv "$stage/previous.app" "$destination"; fi
  rm -rf "$stage" "$tmp"
}
trap cleanup EXIT
app="$stage/Kanto Bot.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
swiftc -O -whole-module-optimization -parse-as-library -target "$(uname -m)-apple-macos14.0" desktop/macos/*.swift -o "$app/Contents/MacOS/KantoBot" &
pid_swift=$!
node_modules/.bin/tsx --tsconfig web/tsconfig.json desktop/macos/artwork.tsx "$app/Contents/Resources/Characters" &
pid_art=$!
# Message views load message.js into every rich reply, so it stays small: Mermaid (about 5 MB) is a separate
# script injected only into a reply that has a diagram, and KaTeX keeps only the woff2 fonts WebKit uses.
(
  node_modules/.bin/esbuild desktop/macos/rich-message.tsx --bundle --minify --jsx=automatic --alias:mermaid=./desktop/macos/mermaid-shim.ts --loader:.woff2=dataurl --loader:.woff=empty --loader:.ttf=empty --outfile="$app/Contents/Resources/message.js"
  sed -i '' -E 's/,url\(\) format\("(woff|truetype)"\)//g' "$app/Contents/Resources/message.css"
) &
pid_msg=$!
node_modules/.bin/esbuild desktop/macos/mermaid-entry.ts --bundle --minify --outfile="$app/Contents/Resources/message-mermaid.js" &
pid_mermaid=$!
(
  mkdir "$tmp/Kanto.iconset"
  for size in 16 32 128 256 512; do
    for scale in 1 2; do
      suffix=""
      if [[ $scale == 2 ]]; then suffix="@2x"; fi
      sips -s format png -z "$((size*scale))" "$((size*scale))" assets/icon.svg --out "$tmp/Kanto.iconset/icon_${size}x${size}${suffix}.png" >/dev/null
    done
  done
  iconutil -c icns "$tmp/Kanto.iconset" -o "$app/Contents/Resources/Kanto.icns"
  sips -s format png -z 512 512 assets/icon.svg --out "$app/Contents/Resources/Kanto-light.png" >/dev/null
  sips -s format png -z 512 512 assets/icon-dark.svg --out "$app/Contents/Resources/Kanto-dark.png" >/dev/null
) &
pid_icons=$!
cp desktop/macos/Info.plist "$app/Contents/"
cp -R assets/Brands "$app/Contents/Resources/"
# One at a time: `wait` with several ids reports only the last, and a failed compile would replace a working app.
for pid in "$pid_swift" "$pid_art" "$pid_msg" "$pid_mermaid" "$pid_icons"; do wait "$pid"; done
test -x "$app/Contents/MacOS/KantoBot"
# A stable local identity keeps macOS permissions (Screen Recording, Accessibility for Your Mac) across
# reinstalls; an ad-hoc signature changes every build and macOS quietly drops them. KANO_ADHOC_SIGN=1 skips it.
signed=""
if [[ "${KANO_ADHOC_SIGN:-}" != "1" ]] && identity=$(scripts/kano-signing-identity.sh); then
  if codesign --force --sign "$identity" --keychain "$HOME/Library/Keychains/kano-signing.keychain-db" "$app" 2>/dev/null; then signed="$identity"; fi
fi
if [[ -z "$signed" ]]; then codesign --force --sign - "$app"; fi
codesign --verify --strict "$app"
if [[ -e "$destination" ]]; then mv "$destination" "$stage/previous.app"; fi
mv "$app" "$destination"
printf 'Installed %s\n' "$destination"
# The app was called Kano Bot. Two copies with one bundle ID confuse macOS, so the old one goes to the Trash.
old="$HOME/Applications/Kano Bot.app"
if [[ -d "$old" ]]; then
  mv "$old" "$HOME/.Trash/Kano Bot $(date +%Y%m%d-%H%M%S).app"
  printf 'Moved the old Kano Bot.app to the Trash\n'
fi
