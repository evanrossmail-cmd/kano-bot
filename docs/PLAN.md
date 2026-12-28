# Kanto Bot: architecture and implementation plan

Written after inspecting the three upstream repositories and probing a live Hermes
install. The finished architecture is described in `ARCHITECTURE.md`; requirement
status is tracked in `REQUIREMENTS.md`.

## What the inspection found

| Source | Pinned at | Licence | What Kanto Bot takes from it |
|---|---|---|---|
| `nickvasilescu/grokbot-clone` | `7ee6a7ed` (2026-11-09) | MIT (code). Bundled artwork and icons are *not* MIT: they are restored from xAI's Grok Bot design export. | The starting application: Hono + SQLite + SSE server, React + zustand web app, design tokens and texting layout, Orgo computer and screen leasing, the server-side VNC relay, Composio catalogue and connect flow, xAI realtime voice with its relay-to-text-agent design, typed chat cards. Its Grok Responses agent loop, memory module and artwork are removed. |
| `NousResearch/hermes-agent` | `v0.23.1` = `3b421578` (newest stable tag; canary and rc tags not used) | MIT | The runtime for every agent: profiles, sessions, tools, skills, providers, approvals, cron, delegation, memory. Installed unmodified. |
| `OrgoAI/bops` | `fa0ea183` (v0.0.53) | FSL-1.1-ALv2 (source-available; internal and non-commercial use permitted, no competing commercial use). Mascots and name are trademarks. | Computer-view presentation only: stream retry and close-code logic, hidden-window handling, waking and asleep states, and the Take control / Hand back interaction. Adapted files keep the FSL notice. No Bops branding or mascots. |

Verified on the installed Hermes (not assumed from docs):

- One gateway process serves every profile at `/p/<profile>/...`, each with its own bearer key.
- `POST /v1/runs` plus the SSE event stream delivers `tool.started`, `tool.completed`,
  `message.delta`, `approval.request` and `run.completed` with token usage.
- A destructive command pauses in `waiting_for_approval`; a denial keeps it blocked.
- Sessions, full transcripts (including tool calls and results) and per-session token and
  cost fields are readable over `/api/sessions`.
- Plugins can add tools and a `pre_tool_call` hook that can block a call or escalate it
  to Hermes's own approval gate. Timeouts fail closed.
- Honcho is no longer in the Hermes tree; it is the catalogue plugin `honcho`
  (`plastic-labs/honcho`, `hermes-plugin-honcho`).
- Composio and Orgo have no Hermes integration. xAI is a Hermes chat provider and has
  an `x_search` tool; realtime voice is not in core.
- A profile's credentials must come from that profile's own scope. Hermes's "command
  helper" secret source lets them be served from the macOS Keychain.

No architectural blocker was found, so the Grokbot clone stays the application base.

## Shape

```
Browser (Mac / iPhone)
   │  HTTPS over Tailscale, or loopback
   ▼
Kanto server (Node, Hono, SQLite)            ── presentation data, policy, vault, cards
   │  REST + SSE, bearer key per agent            ▲
   ▼                                              │ loopback, token per agent
Hermes gateway (one process, v0.23.1)        ── kano-bridge plugin (tools + pre_tool_call)
   │  one profile per agent: SOUL.md, config.yaml, state.db, cron, skills, memory
   ▼
Model providers · Honcho · web tools · Orgo (through Kanto tools) · Composio (through Kanto tools)
```

One owner per kind of state:

| State | Owner | Kanto's role |
|---|---|---|
| Conversation context, transcripts, tool calls | Hermes `state.db` per profile | Timeline rows written only from Hermes run events, linked by session and run id |
| Persona, model, effort, toolsets, skills | Hermes profile files | Edits them through the Hermes CLI and files; caches for display |
| Schedules and job runs | Hermes cron per profile | Lists and controls through the jobs API; surfaces results |
| Durable memory | Kanto fact ledger (explicit facts, scope, provenance) → rendered into Hermes memory files and synced to Honcho; Honcho owns derived context | Inspect, correct, forget, re-scope; shows sync state |
| Approvals | Hermes approval gate | Renders cards, binds Kanto-tool approvals to a payload hash, keeps standing rules |
| Secrets | macOS Keychain | Stores references only; serves provider keys to Hermes through the command helper |
| Avatars, chats list, cards, goals, feed, links, change history, usage ledger | Kanto SQLite | — |

Every way of starting work (chat, voice, routines, card actions that need an agent,
agent-to-agent requests, experiments) calls the same `startRun()`, which creates a Hermes
run. Kanto has no model loop of its own.

## Stages

1. Hermes adapter and gateway supervision, agents as profiles, chats as sessions, run
   streaming, approvals, agent-to-agent requests with limits, core UI, provider setup,
   memory ledger, scoped connections.
2. Computer and terminal, voice, cards, tasks and routines, vault, goals and feed,
   skills, usage.
3. Experiments, related knowledge, change history. Group chats last.

Then: tests, browser verification and screenshots, launchd service, operations docs.

## Decisions made without asking

- Kanto Bot's Hermes lives in `~/.kanobot` with its own `HERMES_HOME`. The existing
  `~/.hermes` (a cancelled installer bootstrap with no config or sessions) is left alone.
- Agents do not get Hermes's local terminal, file, browser or desktop-control tools by
  default. Shell and desktop work goes to the Orgo computer through Kanto tools. Local
  execution is a per-agent permission scoped to a workspace folder.
- The browser never receives the Orgo VNC password; the Grokbot relay is kept and made
  the enforcement point for Take control.
- Single owner account with a local passphrase. Composio is used for connected apps
  only, not for signing in to Kanto Bot.
- A scripted, clearly labelled test model drives Hermes in automated tests, because no
  provider credentials are available on this machine.
