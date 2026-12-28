# Upstream sources and licences

Kanto Bot is built on four upstream projects. Their licence texts and notices are
kept in `licenses/`. Reference clones used during development live in `.upstream/`
(not committed).

| Project | Commit used | Licence | Role |
|---|---|---|---|
| [nickvasilescu/grokbot-clone](https://github.com/nickvasilescu/grokbot-clone) | `7ee6a7ed8464311dbb467bb9ee7c76d9286e56be` (9 Nov 2026) | MIT for the code | The starting application |
| [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | `3b421578588243f920886e6fe79a6faa87ea026e`, tag `v0.23.1` (9 Nov 2026) | MIT | The runtime for every agent, installed unmodified |
| [danielmiessler/LifeOS](https://github.com/danielmiessler/LifeOS) | `94bd8f25a2d4375f7e98be17b3a87acee3691be5` | MIT | The TELOS planning structure behind the LifeOS review |
| [walidboulanouar/freefall](https://github.com/walidboulanouar/freefall) | `4367cb87f6538fa871664f6d35cdc65d4464c33f` (16 Dec 2026) | MIT | The design behind Your Mac: agents working on the owner's own Macs |

## Provider and connector logos

The web, Mac and iPhone clients use a [shared catalogue](../assets/Brands/marks.json) to identify services. The [artwork notes](../licenses/brands/README.md) list the icon collections, source versions, service-owned marks and licences.

## grokbot-clone (MIT)

Kept: the stack (Hono, better-sqlite3, server-sent events, `ws`, React, Vite,
zustand), the texting layout and design tokens, and these parts, adapted:

| Kanto Bot file | From |
|---|---|
| `server/src/vnc.ts`, `server/src/lib/des.ts` | The server-side VNC relay and its handshake. Changed: input is gated per message by takeover state |
| `server/src/orgo.ts`, `server/src/computer.ts`, `server/src/computers/orgo-provider.ts` | Orgo client and screen leasing. Changed: creation only by the owner, queueing at the display limit, exclusive input ownership |
| `server/src/connections.ts` | Composio catalogue and connect flow. Changed: per-agent grants, read/write classification |
| `server/src/voice.ts`, `web/src/voice/*`, `web/src/components/VoiceCallBar.tsx`, `web/public/pcm16-capture.worklet.js` | xAI realtime voice with its relay-to-text-agent design. Changed: hand-offs are Hermes runs tracked by run id; OpenAI Realtime, transcription and speech added beside xAI (`server/src/speech.ts`) |
| `web/src/styles/tokens.css`, parts of `chat.css` and `voice.css`, `web/src/components/Markdown.tsx` | Design tokens, bubble and composer styling, markdown rendering |

Removed: its Grok Responses agent loop, its memory module, its sign-in, and **all
bundled artwork and icons** (they are restored from xAI's Grok Bot design export
and are not covered by the MIT licence). Kanto Bot's name, mark, avatars and icon
set (lucide, ISC) are its own. Nothing from the upstream author's personal setup,
workspace, agents, accounts or credentials is included.

## hermes-agent (MIT)

Not vendored and not patched. `scripts/install-hermes.sh` installs the pinned
commit into `~/.kanobot/hermes-agent`. The only code Kanto Bot runs inside Hermes
is its own plugin, `hermes-plugin/kano-bridge`, through Hermes's plugin API.

The Honcho memory plugin (`plastic-labs/honcho`, commit
`894b88321872e01702a1aa638ddfdde6ad60f173`, version 1.2.0) is third-party code that
is downloaded only if you press **Install plugin** in Settings → Memory.

## LifeOS (MIT)

`server/src/bridge/lifeos.ts` adapts the TELOS planning structure from LifeOS
(`LifeOS/install/USER/TELOS/TELOS.md`) for the `lifeos_review` tool. Nothing else
is taken: the Pulse dashboard, installer and skill catalogue are not used. See
[LIFEOS.md](LIFEOS.md).

## Freefall (MIT)

Freefall is a voice and screen agent for macOS. Kanto did not vendor it: it has no Python brain, MCP
server or separate menu-bar app here. Your Mac rebuilds its ideas inside Kanto, with Kanto's agents
(through Hermes) doing the planning:

- Look first, then act one step at a time, with a fresh screenshot after each step.
- Find controls in the Accessibility tree before falling back to raw coordinates, and press them
  through Accessibility in Background mode so the owner's pointer never moves
  (`desktop/macos/YourMacEngine.swift`, after `app/Sources/FreefallClient/AX.swift` and `Executor.swift`).
- Look only, Background and Drive modes; touching the mouse or keyboard takes over in Drive.
- A companion that flies to where it is about to act. Kanto draws the agent's own character instead.
- Ask before sending, deleting, paying or anything to do with passwords (`classifyMacAction` in
  `server/src/your-mac.ts`, mapped onto Kanto's existing approval engine), never read or type into
  password fields, and Esc twice stops everything.
- Push to talk while holding a hotkey.
- A stable local signing identity so macOS permissions survive reinstalls
  (`scripts/kano-signing-identity.sh`, adapted from `app/scripts/local-identity.sh`).

The licence text is in `licenses/freefall/LICENSE`.

## Formerly: bops

Until December 2026, `web/src/components/panels/ComputerPanel.tsx` adapted
patterns from [OrgoAI/bops](https://github.com/OrgoAI/bops) (FSL-1.1-ALv2). That
file's live-screen code was rewritten from scratch, and no bops code remains in
Kanto Bot.

## Local computer

Lima runs a native-arm64 Debian 13 guest through Apple Virtualization. The VM
configuration is `deploy/kano-vm.yaml`; lifecycle commands are in
`scripts/kano-vm.sh`, and the provider is `server/src/computers/local.ts`.
Lima is installed separately with Homebrew, not vendored. Xfce, Chromium and
TigerVNC are installed from Debian packages inside the guest. The VM is shared;
each agent receives a separate unprivileged Linux user and desktop.

The interface refinement revisited grokbot-clone's sidebar, floating agent
header, right panel, settings and dialogs. Kanto's `Sidebar.tsx`, `Conversation.tsx`
and `Workspace.tsx` implement that composition with its own character graphics,
warm colour tokens, persistent browser-style tabs and mobile drawer behaviour.
The same Computer panel serves both providers.

## Other dependencies

Installed from npm at the versions in `package-lock.json`; notable ones: `hono`,
`better-sqlite3`, `ws`, `zod`, `croner`, `yaml`, `@composio/core`, `react`,
`zustand`, `react-markdown`, `@novnc/novnc` (MPL-2.0, used unmodified),
`lucide-react` (ISC). Weather data comes from Open-Meteo's free API (no key).
