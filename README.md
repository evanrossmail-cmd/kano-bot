<img src="assets/icon.svg" width="64" height="64" alt="">

# Kanto Bot

A self-hosted personal AI agent platform for macOS. You keep a small team of
persistent agents, each with its own pixel-art character, personality, model,
tools, memory and schedule, and talk to them like texting. You can use them from
the native Mac app, the [iPhone client](mobile/ios/README.md), or a browser.

[Hermes Agent](https://github.com/NousResearch/hermes-agent) is the runtime for
every agent. Kanto Bot is everything around it: chat, cards, approvals, memory,
the agents' computer, connected apps, schedules and usage.

<!-- DRAFT: uncomment once the 90-second demo is recorded.
**[Watch the 90-second demo →](VIDEO_URL)**
-->

<!-- DRAFT: uncomment once there is a new screenshot of the native Mac app with a
     real model (not test mode). docs/screenshots/ is gitignored and those images show
     the "Test mode" banner, so put fresh ones in a tracked folder such as docs/images/.
![Kanto Bot on macOS](docs/images/kano-mac.png)
-->

## What it does

- **Persistent agents.** Each agent is its own Hermes profile with its own
  personality, model, skills, memory and scheduled jobs. Agents can ask each
  other for help, and you can put several in a group chat.
- **Specialists.** Start an agent as a coder, teacher, 3D printing expert, video
  editor, electronics and drones expert, chef or one of 20 in all, or set up an
  agent you already have. One agent can be several at once. Each specialist comes
  with a handbook it reads before that kind of work, working habits, the tools it
  needs and its own character.
- **Automatic models.** Kanto picks a model for every message from the providers
  you have linked: what the job needs, what each allowance has left, and price.
  If one runs out it moves to the next. You choose Save money, Balanced or Best
  quality, and can fix a model for any agent or chat (`/auto` turns it on or
  off). Pay-per-use is off unless you allow it, with a daily limit.
- **Code Mode.** An agent can do many tool calls in one script (`run_code`), and a
  scheduled routine keeps the script that worked and reuses it. Scripts run in a
  sandbox, and every call in one needs the same permission as usual.
- **Second Brain.** A vault of notes the agents read and write, rendered like
  Obsidian. Memory refuses to store anything that looks like a credential.
- **Approvals.** A permission hook inside Hermes pauses risky actions until you
  approve them from a card in the chat.
- **The agents' computer.** A local Linux VM (or Orgo's cloud computer) with a
  live view, where you can take control and hand it back.
- **Connected apps.** Third-party apps through Composio, with read and write
  access granted per agent.
- **Routines and triggers.** Schedules that pass along the previous run's output,
  plus webhook triggers from providers with verified signatures.
- **Troubleshooting in chat.** Ask an agent “Why did my morning brief fail?
  Fix the routine and keep it paused.” It can check recent failures, edit its
  own schedule or event trigger in place and verify what changed. Repairs ask
  for approval by default. A manual run starts real work.
- **Secrets that agents never see.** Keys live in the macOS Keychain. Agents can
  call an HTTPS API with a secret attached, limited to that secret's allowed
  hosts, without ever seeing its value.
- **Your Mac.** Agents can see and work on any of your Macs that run the Kanto app,
  once you turn it on there. Their character flies to each spot before it clicks,
  risky steps wait for your approval, and Esc twice stops them. Press ⌃⌥Space for
  **Live**: talk normally while the agent watches your screen and works in your
  apps as you speak. Inspired by [Freefall](https://github.com/walidboulanouar/freefall).
- **Voice.** Live voice calls and voice memos.
- **Usage.** Token and cost tracking per agent and per task.
- **Cross-device chat.** Use the native Mac app, the web app or the SwiftUI
  iPhone client in development. The phone connects to the Mac over private HTTPS
  and shares conversations and approvals.

## Grok in Kanto

- **Voice calls** run on xAI's realtime API (`grok-voice-latest`) and transcription
  (`grok-voice-transcribe-2.0`), or on OpenAI (below). The voice agent talks with
  you and hands real work to a text agent as a tracked Hermes run.
- **Agent model.** Any agent can
  run on Grok through Hermes's xAI provider.
  <!-- DRAFT: keep this bullet only once you are actually running agents on Grok,
       and say what for, e.g. "My main agent runs on grok-X for ..." -->


## OpenAI voice and speech

- **Voices.** Give any agent an OpenAI voice (Marin, Cedar, Alloy and others) in
  its Voice settings. Its calls then run on OpenAI's Realtime API (`gpt-realtime`
  or `gpt-realtime-mini`) and its voice memos on `gpt-4o-mini-tts` (or `tts-1-hd`,
  `tts-1`).
- **Live on your Mac** uses OpenAI's realtime model when there is an OpenAI key,
  because it can see screenshots (with only xAI, it reads the screen's controls).
- **Dictation** can transcribe with `gpt-4o-transcribe`,
  `gpt-4o-mini-transcribe` or `whisper-1` (Settings → Platform → Voice & speech).
- **One key.** The OpenAI key under Settings → Platform is the same shared key
  agents use for OpenAI models. With only one provider's key, voice falls back to
  that provider's default voice, so voice works with either.

## Status

Kanto Bot is a personal project in active development by one person, started in
November 2026. It is built for a single owner on one Mac. It is not a hosted
service and has no multi-user accounts.

<!-- DRAFT: one honest line about what you use it for day to day. -->

## How it works

```
Mac app / iPhone app / browser      desktop/macos, mobile/ios, web/
   │  HTTPS or loopback · session cookie · SSE for live updates
   ▼
Kanto server (Node, Hono, SQLite)     server/      policy, vault, cards, usage
   │  REST + SSE · one bearer key per agent
   ▼
Hermes gateway (pinned, unmodified) ── kano-bridge plugin (Kanto's tools + permission hook)
   │  one Hermes profile per agent
   ▼
Model providers · web tools · the agents' computer · connected apps
```

More detail in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

Needs macOS, Node 22.12 or newer, and git.

```sh
npm ci
npm run build
scripts/install-hermes.sh        # installs the pinned Hermes into ~/.kanobot
scripts/kano-run.sh              # runs in the foreground on http://localhost:8787
```

Open http://localhost:8787, create the owner account, then open the main agent's
settings → Model to add a provider. To run it as a service that starts at login,
use `scripts/kano-service.sh install`.

### Native Mac app

Needs macOS 14 or later and the Xcode Command Line Tools. Install the service
first, then build the app:

```sh
scripts/kano-service.sh install
scripts/install-mac-app.sh
open "$HOME/Applications/Kanto Bot.app"
```

Sign in with the owner account. See [docs/MAC-APP.md](docs/MAC-APP.md).

Forgot the owner passphrase? [Set up Gmail recovery on the workspace Mac](docs/PASSPHRASE-RECOVERY.md).
You can verify an inbox even if you have forgotten the current passphrase.

### Native iPhone app

Open [the Kanto project](mobile/ios/Kanto.xcodeproj) in Xcode with iOS support or
run `npm run build:ios` for a simulator build. See the [iPhone guide](mobile/ios/README.md)
for connection, signing and test instructions.

## Documents

| | |
|---|---|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | How a request travels from the app to Hermes and its tools, who owns which state, permissions, secrets |
| [MAC-APP.md](docs/MAC-APP.md) | Installing, updating and testing the native Mac app |
| [OPERATIONS.md](docs/OPERATIONS.md) | Running the service, iPhone access over Tailscale, backup, restore, upgrades |
| [DESIGN-LANGUAGE.md](docs/DESIGN-LANGUAGE.md) | The visual system |
| [UPSTREAM.md](docs/UPSTREAM.md) | Upstream projects, exact commits, licences, and what was taken from each |

## Tests

```sh
npm run typecheck
npm test                    # unit tests
npm run test:recovery       # after build, with Chrome and a disposable Gmail stand-in
npm run test:integration    # against the real pinned Hermes, with a scripted model
npm run test:browser        # Chrome
npm run test:native         # the Mac app, in a temporary installation
npm run test:ios            # Swift phone client against a temporary HTTPS workspace
```

These suites run a throwaway Kanto Bot in a temporary folder with a scripted model.
They never touch `~/.kanobot`, the Keychain or any real account.

## Credits and licences

Kanto Bot's own code is MIT-licensed ([LICENSE](LICENSE)).

- It started from [grokbot-clone](https://github.com/nickvasilescu/grokbot-clone)
  by Nick Vasilescu (MIT). Kanto kept its stack, texting layout, and voice,
  computer and connected-app plumbing, and added everything else listed above.
- [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research
  (MIT) runs every agent, installed unmodified.
- The goals feature adapts the TELOS structure from
  [LifeOS](https://github.com/danielmiessler/LifeOS) by Daniel Miessler (MIT).
- Your Mac rebuilds the design of [Freefall](https://github.com/walidboulanouar/freefall)
  (MIT) inside Kanto.

Details and licence texts are in [docs/UPSTREAM.md](docs/UPSTREAM.md) and `licenses/`.
