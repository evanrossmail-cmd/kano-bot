#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
destination="$HOME/Applications/Kano Bot.app"
mkdir -p "$HOME/Applications"
stage=$(mktemp -d "$HOME/Applications/.kano-install.XXXXXX")
tmp=$(mktemp -d)
cleanup() {
  if [[ -d "$stage/previous.app" && ! -e "$destination" ]]; then mv "$stage/previous.app" "$destination"; fi
  rm -rf "$stage" "$tmp"
}
trap cleanup EXIT
app="$stage/Kano Bot.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
swiftc -parse-as-library -target "$(uname -m)-apple-macos14.0" desktop/macos/*.swift -o "$app/Contents/MacOS/KanoBot"
node_modules/.bin/tsx --tsconfig web/tsconfig.json desktop/macos/artwork.tsx "$app/Contents/Resources/Characters"
node_modules/.bin/esbuild desktop/macos/rich-message.tsx --bundle --minify --jsx=automatic --loader:.woff2=dataurl --loader:.woff=dataurl --loader:.ttf=dataurl --outfile="$app/Contents/Resources/message.js"
cp desktop/macos/Info.plist "$app/Contents/"
mkdir "$tmp/Kano.iconset"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    suffix=""
    if [[ $scale == 2 ]]; then suffix="@2x"; fi
    sips -s format png -z "$((size*scale))" "$((size*scale))" assets/icon.svg --out "$tmp/Kano.iconset/icon_${size}x${size}${suffix}.png" >/dev/null
  done
done
iconutil -c icns "$tmp/Kano.iconset" -o "$app/Contents/Resources/Kano.icns"
sips -s format png -z 512 512 assets/icon.svg --out "$app/Contents/Resources/Kano-light.png" >/dev/null
sips -s format png -z 512 512 assets/icon-dark.svg --out "$app/Contents/Resources/Kano-dark.png" >/dev/null
codesign --force --sign - "$app"
codesign --verify --strict "$app"
if [[ -e "$destination" ]]; then mv "$destination" "$stage/previous.app"; fi
mv "$app" "$destination"
printf 'Installed %s\n' "$destination"
