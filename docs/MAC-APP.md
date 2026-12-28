# Kanto Bot on macOS

Open **Kanto Bot** in your home Applications folder (`~/Applications/Kanto Bot.app`). The interface is SwiftUI and AppKit. It connects to the same local Kanto service that serves the website. Chat, settings and the four work sections do not load a website. The exception is the preview of a user's HTML document: a separate, script-disabled, nonpersistent WebKit view renders that document. Sign-in and app consent may open an authentication window.

## Installing an update

Run `scripts/install-mac-app.sh` from the project, then reopen Kanto Bot. The script builds and verifies the replacement bundle before swapping it into `~/Applications`. It does not delete the service database, Keychain items, Hermes workspaces, computer disks or app preferences. An existing signed-in owner can use the same account. Installing the client does not install updates to the service; see [Operations](OPERATIONS.md) when the service itself changes.

## Your Mac

Settings → Your Mac lets agents see this Mac's screen and work in its apps. Turn it on, pick a mode and
allow Screen Recording and Accessibility (and the microphone for Live). macOS applies Screen
Recording only after Kanto is reopened. The install script signs the app with a local identity
(`scripts/kano-signing-identity.sh`, created on first install in its own keychain) so these permissions
survive reinstalls; with `KANO_ADHOC_SIGN=1` it signs ad hoc as before, and macOS then drops the
permissions at every install. Press ⌃⌥Space for Live (talk while the agent works on screen); press it again, or Esc twice, to stop. Each Mac is turned on
separately, in Kanto on that Mac.

## Reproducing the checks

On the configured Mac, run `npm run test:native`. It launches a separate test app with a separate bundle ID, starts a temporary local Kanto instance, and uses the installed Hermes harness with a scripted model. Its account, messages and documents are test data. A small RFB server supplies known pixel values and records input to check native desktop control and read-only mode. It never uses an owner's desktop or sends mail from their accounts.

The checks operate native accessibility controls and inspect persisted results: opening an existing conversation or document, restoring a document version, navigation, pin order, batch undo, and watching the endpoint of a genuinely streamed Hermes reply. They also render compact and wide windows. For screenshots and recordings:

```sh
capture_dir=$(mktemp -d)
KANO_NATIVE_SCREENSHOTS="$capture_dir" KANO_NATIVE_FRAMES=1 npm run test:native
swift tests/native/record.swift "$capture_dir/frames" "$capture_dir/Navigation.mp4"
swift tests/native/record.swift "$capture_dir/streaming" "$capture_dir/Streaming.mp4"
```

These recordings replay the rendered native test-window frames at three frames per second. With screenshots enabled the suite also uses Chrome to capture the website in the same test installation. The [visual comparison](screenshots/native/Comparison.jpg) places the native app on the left and the website on the right at the same viewport. Native menu presentation and font metrics differ. The tests do not certify every pixel or live provider: Google/Composio consent tests use controlled providers; microphone capture, a real voice call and a personal connected-app action need a live account/device to verify end to end.

## One Mac mini host, multiple clients

Run the Kanto service and Hermes on the always-on mini. Follow the private HTTPS steps in [Operations](OPERATIONS.md) with Tailscale on both Macs. Copy the built Kanto Bot.app to the MacBook. It does not need its own Hermes installation. In the MacBook app choose **Kanto Bot → Settings… (⌘,) → Another Mac**, enter the HTTPS origin printed by Tailscale Serve, save and reopen the app. Sign in with the mini’s owner account. Choose **This Mac** on the mini itself.

This selects a workspace, not a migration or a merge. If your current owner data is on another Mac, keep it intact until the service data and credentials are migrated and verified on the mini. Keep the mini awake and its service running. The location you send a request from does not change the agent’s execution target. There is no MacBook worker in this setup. An iPhone on the same tailnet can use Safari today; a native iOS client can use the same HTTPS API in future.
