# Upstream sources and licences

Kano Bot is built on three upstream projects. Their licence texts and notices are
kept in `licenses/`. Reference clones used during development live in `.upstream/`
(not committed).

| Project | Commit used | Licence | Role |
|---|---|---|---|
| [nickvasilescu/grokbot-clone](https://github.com/nickvasilescu/grokbot-clone) | `7ee6a7ed8464311dbb467bb9ee7c76d9286e56be` (9 Nov 2026) | MIT for the code | The starting application |
| [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | `3b421578588243f920886e6fe79a6faa87ea026e`, tag `v0.23.1` (9 Nov 2026) | MIT | The runtime for every agent, installed unmodified |
| [OrgoAI/bops](https://github.com/OrgoAI/bops) | `fa0ea1835e498d19e61599bbe606021c0db41b6b`, v0.0.53 (12 Nov 2026) | FSL-1.1-ALv2 | Computer-view patterns, used selectively |

## grokbot-clone (MIT)

Kept: the stack (Hono, better-sqlite3, server-sent events, `ws`, React, Vite,
zustand), the texting layout and design tokens, and these parts, adapted:

| Kano Bot file | From |
|---|---|
| `server/src/vnc.ts`, `server/src/lib/des.ts` | The server-side VNC relay and its handshake. Changed: input is gated per message by takeover state |
| `server/src/orgo.ts`, `server/src/computer.ts`, `server/src/computers/orgo-provider.ts` | Orgo client and screen leasing. Changed: creation only by the owner, queueing at the display limit, exclusive input ownership |
| `server/src/connections.ts` | Composio catalogue and connect flow. Changed: per-agent grants, read/write classification |
| `server/src/voice.ts`, `web/src/voice/*`, `web/src/components/VoiceCallBar.tsx`, `web/public/pcm16-capture.worklet.js` | xAI realtime voice with its relay-to-text-agent design. Changed: hand-offs are Hermes runs tracked by run id |
| `web/src/styles/tokens.css`, parts of `chat.css` and `voice.css`, `web/src/components/Markdown.tsx` | Design tokens, bubble and composer styling, markdown rendering |

Removed: its Grok Responses agent loop, its memory module, its sign-in, and **all
bundled artwork and icons** (they are restored from xAI's Grok Bot design export
and are not covered by the MIT licence). Kano Bot's name, mark, avatars and icon
set (lucide, ISC) are its own. Nothing from the upstream author's personal setup,
workspace, agents, accounts or credentials is included.

## hermes-agent (MIT)

Not vendored and not patched. `scripts/install-hermes.sh` installs the pinned
commit into `~/.kanobot/hermes-agent`. The only code Kano Bot runs inside Hermes
is its own plugin, `hermes-plugin/kano-bridge`, through Hermes's plugin API.

The Honcho memory plugin (`plastic-labs/honcho`, commit
`894b88321872e01702a1aa638ddfdde6ad60f173`, version 1.2.0) is third-party code that
is downloaded only if you press **Install plugin** in Settings → Memory.

## bops (FSL-1.1-ALv2)

The Functional Source License allows internal and non-commercial use and forbids
a competing commercial use; it converts to Apache 2.0 two years after each
release. Kano Bot is a personal installation, which is a permitted purpose. If
that ever changes, this file is the list of what would need replacing.

Adapted, with the notice kept in the file header:

| Kano Bot file | From | What |
|---|---|---|
| `web/src/components/panels/ComputerPanel.tsx` | `components/app/live-desktop.tsx`, `components/app/computer.tsx` | Connection stages, retry with backoff, resting while the window is hidden, quieting noVNC's connection noise, the Take control / Hand back interaction |

No Bops code is used on the server, and none of its name, mascots or artwork
(which are trademarks) is used anywhere.

## Local computer

Lima runs a native-arm64 Debian 13 guest through Apple Virtualization. The VM
configuration is `deploy/kano-vm.yaml`; lifecycle commands are in
`scripts/kano-vm.sh`, and the provider is `server/src/computers/local.ts`.
Lima is installed separately with Homebrew, not vendored. Xfce, Chromium and
TigerVNC are installed from Debian packages inside the guest. The VM is shared;
each agent receives a separate unprivileged Linux user and desktop.

The interface refinement revisited grokbot-clone's sidebar, floating agent
header, right panel, settings and dialogs. Kano's `Sidebar.tsx`, `Conversation.tsx`
and `Workspace.tsx` implement that composition with its own character graphics,
warm colour tokens, persistent browser-style tabs and mobile drawer behaviour.
The Bops-derived desktop interaction above remains in use for both providers.

## Other dependencies

Installed from npm at the versions in `package-lock.json`; notable ones: `hono`,
`better-sqlite3`, `ws`, `zod`, `croner`, `yaml`, `@composio/core`, `react`,
`zustand`, `react-markdown`, `@novnc/novnc` (MPL-2.0, used unmodified),
`lucide-react` (ISC). Weather data comes from Open-Meteo's free API (no key).
