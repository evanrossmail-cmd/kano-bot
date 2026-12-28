#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
if ! xcrun --sdk iphonesimulator --show-sdk-path >/dev/null 2>&1; then
    echo "The iOS Simulator SDK is missing. Install Xcode with iOS support or set DEVELOPER_DIR to its Contents/Developer directory." >&2
    exit 1
fi

derived="${KANO_IOS_BUILD_DIR:-$PWD/mobile/ios/build}"
# Xcode's local Simulator signature supplies the application identifier used by Keychain.
# Disabling code signing produces a launchable app that cannot read or save sessions.
xcodebuild -project mobile/ios/Kanto.xcodeproj -scheme Kanto \
    -configuration Debug -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$derived" build
app="$derived/Build/Products/Debug-iphonesimulator/Kanto.app"
test -x "$app/Kanto"
codesign --verify "$app"
test -s "$app/Characters/models.json"
test -s "$app/Brands/marks.json"
test -s "$app/Brands/openai.png"
test -s "$app/Assets.car"
# Xcode drops these without a word when they are only build settings, and background alerts then never run.
test "$(plutil -extract BGTaskSchedulerPermittedIdentifiers.0 raw "$app/Info.plist")" = dev.kanobot.iphone.refresh
test "$(plutil -extract UIBackgroundModes.0 raw "$app/Info.plist")" = fetch
test -s "$app/message.js"
test -s "$app/message.css"
test -s "$app/message-mermaid.js"
echo "Built $app"
