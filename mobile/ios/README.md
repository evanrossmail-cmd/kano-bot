# Kanto for iPhone

The iPhone client connects to your existing Kanto server. Keep your Mac awake and connected while using it. The server runs Hermes, stores history and enforces approval decisions.

## Run on iPhone

Forgot your passphrase? [Verify a Gmail inbox on your workspace Mac](../../docs/PASSPHRASE-RECOVERY.md) once, then choose **Forgot passphrase?** on the iPhone sign-in screen.

1. If your Mac app already connects to a remote workspace, use the same private HTTPS address from its workspace settings. Sign into the same Tailscale network on the iPhone. For a new workspace, start Kanto on the host Mac, create the owner account and at least one agent, and follow steps 1–4 of the [private HTTPS guide](../../docs/OPERATIONS.md#3-use-it-from-your-iphone-tailscale-https).
2. Install the repository's Node dependencies with `npm ci` at the repository root. Open [Kanto.xcodeproj](Kanto.xcodeproj) in Xcode with the iOS SDK installed. Select the **Kanto** scheme and an iPhone with iOS 17 or later. For a physical device, select your team under **Signing & Capabilities**. If your team needs a unique bundle identifier, update it there.
3. Run the app. Enter the Mac’s private address, such as `https://mac-mini.example.ts.net`, and sign in with your Kanto owner passphrase.
4. Tap the sidebar button at the top left or swipe in from the left edge to open the Mac-style sidebar. Swipe left or tap outside the sidebar to close it. Choose an agent or conversation, or hold a tile to pin it. The top **+** creates an agent. The **+** beside **Agents and conversations** starts a group chat. Tap the agent name or **Workspace** for the workspace tabs. Use the **…** menu for another chat, agent or conversation settings, the runtime trace, and chat tools.
5. Tap the Kanto mark to review approvals and notices. Feed, Goals, Routines, Experiments and Brain open in the same pane as a conversation. Reopen the sidebar to switch back to a chat. Tap your name for settings, the grid for connected apps or the pause control to pause or resume all agents.
6. Tap the microphone to dictate, then choose **×** to cancel, the arrow to send straight away, or the pencil to edit the words first. You can also hold the microphone and slide onto a choice; letting go anywhere else keeps recording. With an empty draft, tap the waveform to call the agent. With a draft, tap the dotted square to queue it. Tap the queue above the composer to review, edit, run or remove queued prompts.

The app remembers the server address. **Stay signed in** saves the server session in this device’s Keychain while unlocked. The app never stores the passphrase. Sign out from Settings → General to clear drafts and the local session and request revocation on the Mac. If the Mac is unavailable at startup, **Forget this Mac** removes the stored login locally.

## Build and test

From the repository root, run `npm run build:ios` to compile for a generic iOS Simulator without device signing. The build checks the executable, asset catalog, avatar models and bundled workspace controls under `mobile/ios/build/Build/Products/Debug-iphonesimulator/Kanto.app`. If Xcode is installed outside Applications, set `DEVELOPER_DIR` to its Contents/Developer directory.

On macOS with the Swift toolchain, npm dependencies and the pinned Hermes installation, run `npm run test:ios`. The test first type-checks the Swift sources listed in the Xcode phone target using the macOS SDK. It then uses a temporary workspace, a scripted model and a loopback HTTPS certificate trusted only by the test client. It exercises the client logic with real Kanto routes, including session restoration, agent and group creation, sidebar filtering, pinning, workspace views, pause and resume, pagination, streamed message grouping, rapid chat switches, draft recovery, attachments, approval outcomes, questions and reconnects. It runs without a simulator.

With Xcode and an iOS Simulator runtime installed, run `npm run test:ios:simulator`. XCUITest launches Kanto, enters the test address and passphrase, scrolls a long conversation, checks keyboard clearance, swipes the drawer open and closed, checks tile placement, opens the agent form, switches agents, sends a message, verifies that Keychain sign-in and the last chat survive a relaunch, and exercises the five rooms, settings, connected apps and agent workspace. Only a disposable simulator trusts the temporary certificate. The script deletes that simulator on exit. Xcode saves test screenshots in the result bundle under `mobile/ios/build/ui-*/Kanto.xcresult`. Choose a model with `KANO_SIMULATOR_MODEL="iPhone 17"`. Running the tests directly in Xcode checks the connection form and skips the test that needs the temporary server.

To run just the workspace test, including the sidebar gestures and reopening the drawer after Settings, use `npm run test:ios:simulator -- --workspace-only`. The runner uses one Xcode build job. Starting a disposable simulator can still briefly use multiple CPU cores.

On a physical phone, check keyboard and picker behaviour, access to your workspace, and animation pacing. Drag the drawer partway and reverse direction, scroll up during a long reply, then tap the down arrow to return to the latest message. With Reduce Motion enabled, the drawer should fade and the working portrait should stay still.

To regenerate character data after changing the web models, run `node_modules/.bin/tsx --tsconfig web/tsconfig.json desktop/macos/artwork.tsx mobile/ios/Kanto/Characters`.

## Shared interface

Both app targets compile the same [interface components](../../desktop/macos/KantoInterface.swift), [detail styling](../../desktop/macos/DetailStyle.swift), [agent form](../../desktop/macos/AgentForm.swift), [portraits](../../desktop/macos/Avatar3D.swift) and [Kanto mark](../../desktop/macos/KantoPixelMark.swift). The iPhone follows the workspace theme and uses the Mac’s compact sidebar layout and native right-side agent workspace panel. It restores the last conversation available on this device.

## Behaviour

- The active app receives server-sent events. Returning to the foreground reopens the stream and fetches current workspace and chat snapshots. Earlier messages load in pages of 120.
- Drafts stay in memory per conversation. You can start the next draft while a message sends. If sending fails, the unsent text returns above the new draft and its attachments are restored. Selecting a file or photo uploads it to your Mac. Sending the message passes its attachment IDs to the agent. Each message supports eight files up to 20 MB each. The photo picker exports a resized JPEG.
- The sidebar lists agents, personal conversations and user-created groups. Internal agent exchanges, routine work and experiment transcripts stay out of search results and pinned tiles. Their histories remain available to the appropriate workspace tools.
- Tapping **Workspace** or the agent heading slides open a native right-side workspace panel (with Activity, Library, Tasks, Context, Pinned Apps, Computer and Terminal tabs, matching the Mac app); swipe from the left edge or tap **Back** to return to the chat. Conversations, rich Markdown, interactive HTML/SVG/table/chart artifacts, reactions, memory citations, voice calls, prompt queues, slash commands, `/btw`, and conversation settings/trace all run natively in the main app, sharing the same SwiftUI views as the Mac. The iOS build uses [the phone entry point](../../web/src/Phone.tsx) only for Kanto’s rooms and settings, hosted via [WorkspacePages.swift](Kanto/WorkspacePages.swift) with an HTTP-only temporary WebKit session.
- The updated server posts each substantive scheduled or event-triggered outcome in the responsible agent’s Main chat. It records quiet runs in history without a message or unread increment. Past threads are left in place. Approval requests and failures can still require attention.
- Live updates require the app to be active. This build has no background iPhone push delivery. Mac-specific system controls, including global keyboard shortcuts, stay on the Mac.
