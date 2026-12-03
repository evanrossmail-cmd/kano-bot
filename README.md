<img src="assets/icon.svg" width="64" height="64" alt="">

# Kano Bot

A personal AI agent platform that runs on your own Mac and is used from a browser
on the Mac or an iPhone. You keep a small team of persistent agents, each with its
own look, personality, model, tools and memory, and talk to them like texting.

[Hermes Agent](https://github.com/NousResearch/hermes-agent) is the runtime for
every agent. Kano Bot is the app around it: chats, cards, approvals, memory,
the vault, usage, and the workspace panels.

![Chat with a weather card](docs/screenshots/02-chat-weather.png)

## Status

The redesigned app is running on this Mac at http://localhost:8787. It has a
floating agent header, persistent workspace tabs, pinned agents and layouts for
desktop and iPhone. Hermes remains the runtime.

The local Linux computer is installed and tested: desktop viewing, browser and
input tools, Take control / Hand back, bounded desktop concurrency, and files
surviving shutdown. Orgo remains optional. Connected apps use Composio behind
Kano Bot's own screen; its developer key belongs in Settings → Platform.

Checks passed: 15 unit, 36 integration, 27 browser and 15 authentication/connection
checks, plus build and type checks. The 8 real-VM checks passed on 13 November;
the existing VM remains running. Model-driven tests use a scripted model with real Hermes.
Real model responses and external Composio, Orgo, voice and Honcho services have
not been verified. Add a model in the agent's settings → Model to start chatting.
See [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) for evidence and limitations.

## Quick start

Needs macOS, Node 22.12 or newer, and git.

```sh
npm ci
npm run build
scripts/install-hermes.sh        # installs the pinned Hermes into ~/.kanobot
scripts/kano-run.sh              # runs in the foreground on http://localhost:8787
```

Open http://localhost:8787 on the Mac, create the owner, then open the main
agent's settings → Model to add a provider. To run it as a service that starts at
login, use `scripts/kano-service.sh install`.

### Native Mac app

On macOS 14 or later with the Xcode Command Line Tools installed, build the SwiftUI and AppKit client after completing the setup above. The app connects to the same local service and uses the same chats, agent workspaces, Keychain credentials, schedules and computers.

```sh
scripts/kano-service.sh install
scripts/install-mac-app.sh
open "$HOME/Applications/Kano Bot.app"
```

The application draws its sidebar, conversations, settings, workspaces and activity views with native controls. HTML documents open in an isolated, script-disabled document preview. Running the app installer again replaces the application bundle. Sign in with the existing owner account on first open. Native integration checks run with `npm run test:native` in a temporary installation. See [Mac app installation, updates and verification](docs/MAC-APP.md) for details.

## Documents

| | |
|---|---|
| [docs/AVATAR-ATTENTION.md](docs/AVATAR-ATTENTION.md) | Neutral palette, pointer tracking, stacked header, streaming gaze and eye-state fix |
| [docs/REFINEMENT.md](docs/REFINEMENT.md) | Latest visual/activity changes and verification evidence |
| [docs/SIGNIN-AND-APPS.md](docs/SIGNIN-AND-APPS.md) | Exact Google sign-in and built-in Composio setup checklist |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Set up, service, iPhone access over Tailscale, credentials still needed, costs, backup, restore, upgrade |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How a request travels from the UI to Hermes and its tools, who owns which state, permissions, secrets |
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Requirement completion matrix and which checks passed |
| [docs/UPSTREAM.md](docs/UPSTREAM.md) | Upstream projects, exact commits, licences, what was taken from each |
| [docs/screenshots/](docs/screenshots/) | Desktop and iPhone screenshots written by the browser tests |

## Layout

| Folder | What |
|---|---|
| `server/` | Node server (Hono, SQLite): API, policy, vault, cards, the Hermes adapter in `server/src/hermes/` |
| `web/` | React app |
| `hermes-plugin/kano-bridge/` | The only code that runs inside Hermes: Kano's tools and the permission hook |
| `scripts/`, `deploy/`, `config/` | Install, service, health check, backup and restore; launchd plists; example config |
| `tests/` | Unit, integration (real Hermes, scripted model) and browser suites |

## Tests

```sh
npm run typecheck
npm test                    # 15 unit tests
npm run test:integration    # 36 checks against the real pinned Hermes
npm run test:signin         # 15 checks with local OAuth/Composio stand-ins
node tests/browser/signin.mjs # browser sign-in/connection flow and recording
npm run test:browser        # 27 checks in Chrome; rewrites docs/screenshots/
npm run test:vm             # 8 checks using the real VM; stop the service first
```

The integration and browser suites start a throwaway Kano Bot in a temporary
folder. They do not touch `~/.kanobot`, the Keychain or any outside account. The VM suite uses the real local computer;
see [OPERATIONS.md](docs/OPERATIONS.md) before running it.

## Licences

Kano Bot builds on grokbot-clone (MIT), hermes-agent (MIT, installed unmodified)
and patterns from bops (FSL-1.1-ALv2, personal use). Details and notices are in
[docs/UPSTREAM.md](docs/UPSTREAM.md) and `licenses/`.
