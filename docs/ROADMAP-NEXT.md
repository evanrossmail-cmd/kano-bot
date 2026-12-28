# Kanto Bot — Next Feature Tracks & Roadmap

This document captures the planned UX, agent-orchestration, automation, and Settings upgrades discussed after the Second Brain v2 release.

---

## Track 1 — Quick UI & Visual Polish (Implemented First)

1. **Sculpted 3D Pixel Shading on Avatars** (`web/src/avatar/pixels.ts`, `web/src/avatar/Avatar.tsx`)
   - Preserve variable-size square pixel tiling (`1×1` through `6×6` micro-cells) and exact silhouette geometry.
   - Replace patchwork neighbor-jumping tones with a real 3D height-field / directional top-left key light + specular rim bevel + bottom-right underside shadow so every avatar reads with coherent 3D volume.
2. **Persistent Agent Header in the Right-Hand Workspace Inspector** (`desktop/macos/Workspace.swift`, `web/src/components/Workspace.tsx`)
   - Keep the agent's avatar, name, and role pinned at the top of the right-hand panel regardless of which tab (`Activity`, `Library`, `Tasks`, `Computer`, `Terminal`, documents, or extra chats) is active.
3. **Anchored Square `+` Tab Picker** (`desktop/macos/TerminalControls.swift`, `desktop/macos/Workspace.swift`, `web/src/components/Menu.tsx`, `web/src/components/Workspace.tsx`)
   - Clicking `+` in the workspace tab strip opens a flat, square, terminal-styled panel anchored directly beneath the `+` button (not centered over the whole window, and with zero native blue highlight or rounded corners).

---

## Track 2 — Slash Commands & Rising Composer Palette

Typing `/` at the start of the composer smoothly expands a square, keyboard-navigable command tray directly above the text input (filterable as you type, clickable, `↑`/`↓`/`Tab`/`Enter`/`Esc`, works in both Web and macOS SwiftUI).

### Priority Commands
| Command | Behavior |
|---|---|
| **`/goal <desired outcome>`** | **Autonomous goal-completion mode** (Antigravity `/goal`-style): the agent breaks the desired outcome into verifiable milestones/checks, executes, verifies, fixes failures, and **does not stop working until the outcome is verified complete** (or you hit Stop / it hits a safety budget or approval gate). Shows a live progress tracker card and can sync with Kanto's Goals room. |
| **`/btw <question>`** | Opens a **temporary floating / inline pop-out side chat** right over the current chat so you can ask a quick tangential question using the current context without polluting the main transcript or cluttering the saved chat list (with a one-click option to promote to a real chat or dismiss). |
| **`/grill-me [topic]`** | Reverse-interview mode: the agent asks one sharp, targeted question at a time (often with a recommended answer) to surface edge cases, constraints, and hidden assumptions before executing or planning. Chainable with `/plan` or `/goal`. |
| **`/loop [interval \| count] <task>`** | Runs a prompt or check repeatedly on a recurring interval or fixed iteration count until stopped (e.g. `/loop 5m check deploy status`). |
| **`/swarm <task>`** | Turns the active agent into a coordinator that partitions the task across multiple named parallel workers (either existing Kanto agents or ephemeral sub-workers) plus a `@verifier` sharing a live progress board, then synthesizes the result. |

### General Utility Commands
- **`/plan <task>`** — Inspect context/codebase and produce a reviewable plan before acting.
- **`/remember <fact>`** — Explicitly save a `user_explicit` memory to Second Brain (respects scope & secret guard).
- **`/recall <query>`** — Run a live Second Brain semantic recall and show/inject matching memories.
- **`/vault <title>`** — Create or open a note in the Obsidian Knowledge Vault.
- **`/private`** — Toggle private (no-retention) mode for the current chat.
- **`/model [name]`** — Quick-switch model or return the current chat to Auto (`/auto`).
- **`/summarize`** — Summarize the current conversation (optionally saving to the Vault).
- **`/clear`** — Start a fresh session / clear active scratch context cleanly.

---

## Track 3 — Two-Model Orchestrator Mode (Antigravity-Inspired)

> Superseded by automatic model selection: see "Choosing a model" in ARCHITECTURE.md. Kanto now picks the models itself, and only hard tasks get a separate plan.

- **Model-level Orchestrator mode** selectable per agent or per chat:
  - Pairs a **frontier Planner / Reviewer model** (explores dependencies, decomposes work, reviews diffs, steps back in on failures) with a **fast, low-cost Executor model** (runs routine tool calls, edits, and test checks).
  - Surfaces clear live attribution in the run timeline (e.g. `Planner → Executor → Verifier`) and tracks quota/cost savings in Usage.
- **Multi-Agent Coordination:** Works seamlessly alongside `/swarm` so the main agent (e.g. Clive) can delegate subtasks to specialist Kanto agents (Bob, Wallace, etc.) with isolated memory scopes and live status cards.

---

## Track 4 — Event-Driven Routines

Extend `server/src/routines.ts` beyond cron schedules with a unified trigger bus (`trigger_type`, `trigger_config`, cooldown/debounce, rate-limit, and dry-run test button):

1. **Webhooks** — Per-routine authenticated local/Tailscale webhook endpoint (`POST /api/routines/hooks/:token`).
2. **Knowledge Vault & File Watchers** — Fire when a Markdown note is created/edited in a specific folder or tagged (e.g. `#inbox`, `Projects/*`).
3. **Feed / RSS Matches** — Fire when incoming Feed items match keywords, topics, or sources.
4. **Agent / Task / Run Lifecycle Hooks** — Fire when another routine finishes, a task completes/fails, or a Librarian conflict proposal is raised.
5. **Connected Apps (Composio / Email / Calendar)** — Trigger on new matching emails, calendar reminders, or external app events where supported by configured integrations.

---

## Track 5 — Settings Redesign (Both Web & macOS)

### Problems Identified
- **Information bloat / misplaced data:** Settings currently dumps raw legacy `facts` and `Honcho` details even though **Second Brain** now owns all memory inspection, search, and Hindsight configuration.
- **Missing high-priority controls:** Critical everyday controls — especially **Agent Autonomy / Tool Permissions** (e.g. letting an agent run terminal/files/apps with `"Always allow"` / `"Auto-approve safe"` / `"Ask every time"` presets instead of manually typing raw JSON match rules) — are buried or missing.
- **Uneven density:** Some tabs overwhelm with raw logs/forms while others feel bare.

### Target Information Architecture (Inspired by Linear / Raycast / Cursor / Claude Desktop)
1. **General & Account** — Profile, workspace host (`This Mac` vs `Another Mac`), appearance, default model & Orchestrator defaults.
2. **Agents & Autonomy** *(Priority)* — Per-agent quick presets (`Full Auto / Always Allow`, `Workspace Auto (Ask External)`, `Ask Every Time`) + clean one-click tool toggles (`Terminal`, `Files`, `Computer`, `Web`, `Connected Apps`) + optional advanced standing rules tucked in a collapsible drawer.
3. **Models & Providers** — Clean provider cards (connected status, API key, test button, default planner/executor models).
4. **Connected Apps & Secrets** — Composio/OAuth integrations + Keychain Secrets (clearly separated from Knowledge Vault).
5. **Computer & Runtime** — Local/VM computer status, Hermes runtime, Hindsight link (deep-linking to **Brain → Settings** rather than duplicating memory UI).
6. **Usage & Activity** — Clean spend/token breakdown + link to History/Audit log.
