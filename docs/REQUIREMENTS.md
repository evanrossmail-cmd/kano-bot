# Requirement completion matrix

Latest interface/authentication checks: 15–16 November 2026, Node v22.23.1 and Hermes v0.23.1.
The real-VM checks below were last run on 13 November. See [REFINEMENT.md](REFINEMENT.md)
for the new evidence and [SIGNIN-AND-APPS.md](SIGNIN-AND-APPS.md) for live setup.

## How to read this

| Status | Meaning |
|---|---|
| **Verified** | An automated check exercises it against the real pinned Hermes. The check is named |
| **Blocked** | Built, including the setup flow and error states, but the live check needs a credential that is not on this machine |
| **Built** | Built and seen working in the browser run, with no assertion of its own |
| **Partial** | Part is missing. What is missing is stated |
| **Not built** | Absent |

One caveat covers every "Verified" row: **no model provider credential was
available, so every automated run uses a scripted stand-in model.** Hermes itself
is real in every test (real profiles, sessions, tool calls, approvals, cron). What
has never been observed is a real model deciding what to do. That needs a
provider key or sign-in.

## Checks that actually ran and passed

| Check | Result |
|---|---|
| `npm run typecheck` (server and web) | Clean |
| `npm run build` | Clean |
| `npm test` | 12 of 12 |
| `npm run test:signin` (local OIDC/Composio stand-ins) | 15 of 15 |
| `npm run test:integration` (real Hermes gateway, scripted model) | 36 of 36 |
| `npm run test:browser` (Chrome, desktop, medium width and iPhone 390×844) | 27 of 27 |
| `npm run test:vm` (real local Linux VM) | 8 of 8 |
| Normal-mode start on a throwaway home: Keychain backend, health endpoint, loopback-only listeners, no test login, clean stop on SIGTERM | Passed by hand |
| Backup while running, then restore, then SQLite integrity check | Passed by hand |
| Keychain set, read, overwrite and delete with a throwaway item | Passed by hand |
| Example config validates; an invalid port is refused | Passed by hand |
| launchd service on this Mac: install, install again over a running service, restart, health check | Passed by hand. It is installed and running, loopback only, owner setup complete |

Not run: anything against a real model provider, Orgo, Composio, xAI, Honcho or
Tailscale. No usability testing with people was done.

## The validation list from the brief

| # | Demonstration | Status | Evidence |
|---|---|---|---|
| 1 | A real chat reaches Hermes and performs a tool action | Verified (scripted model) | Integration "chat: a message runs in Hermes and performs a real tool action"; browser "runtime trace" reads the tool call back from Hermes's own transcript |
| 2 | Two agents with independent model and tool scopes, shared and private memory | Verified | "agents: settings are independent per agent"; "memory: shared facts reach every agent, private facts stay with one" |
| 3 | Main chat and a specialist chat survive a restart | Verified | "chats: Main and a specialist chat are separate Hermes sessions and survive a restart" |
| 4 | Agent A delegates to agent B, inspectable and bounded | Verified | "delegation: agent A asks agent B; the exchange is inspectable and bounded" |
| 5 | Computer view and takeover | Verified on the local VM | VM suite: authenticated viewing, input ownership, queueing, persistence and the live Computer tab; screenshots 50 and 51. Orgo remains unverified |
| 6 | A voice request uses the same Hermes path | Verified for the hand-off; audio blocked (xAI key) | "voice: a spoken request runs through the same Hermes path as chat" |
| 7 | Draft card: edit, approve; changed payload invalidates; retries do not send twice | Verified against the test outbox | "cards: an email draft can be edited; a changed draft invalidates approval; retries never send twice". A real mailbox send is blocked (Composio) |
| 8 | A scheduled task survives restart and does not double-run | Verified | "routines: a scheduled task lives in Hermes cron, survives a restart and is shown once per run" |
| 9 | Secrets absent from prompts, logs and memory | Verified | "vault: secret values never reach prompts, transcripts, logs, memory or the database" |
| 10 | Usage is real or labelled estimated | Verified | "usage: totals come from Hermes token counts and unknown costs are labelled, not invented" |
| 11 | An experiment with actual evidence | Verified | "experiments: variants are built in isolated branches and compared on measured evidence; merge needs a choice" |
| 12 | Restore respects later changes | Verified | "history: agent file changes can be previewed and undone; later edits are respected" |
| 13 | Desktop and iPhone-sized screens | Verified | Browser suite, screenshots in `docs/screenshots/` |

## Feature areas

### Hermes as the runtime

| Requirement | Status | Notes |
|---|---|---|
| Hermes is the harness for every agent; Grokbot's loop removed | Verified | No model loop in `server/`. One `startRun()` entry |
| Narrow adapter over supported interfaces; Hermes unmodified and pinned | Verified | `server/src/hermes/`, `hermes-plugin/kano-bridge`; pin in `scripts/hermes-pin.env` |
| One owner for sessions, memory and task execution | Verified | See the ownership table in `ARCHITECTURE.md` |
| Chat, voice, routines, cards, connections and delegation share one path | Verified | Each has an integration check that ends in a Hermes run |
| Truthful runtime diagnostics | Verified | "runtime: diagnostics report the pinned Hermes and a reachable profile"; Settings → Runtime |
| Recovery after a restart mid-run | Verified | "recovery: a run in progress when Kanto restarts is picked up again, not duplicated" |
| Existing Hermes found: inspect, back up, offer import | Built | `~/.hermes` here is an empty cancelled install, so the import was not exercised with real content |

### Agents and chats

| Requirement | Status | Notes |
|---|---|---|
| Persistent agents with name, avatar, colour, role, personality, instructions, model, skills, tools | Verified | Browser "agent settings"; integration "agents: a new agent works on its first message" |
| One main agent; add and pin easily; no fixed limit | Verified | |
| Permanent Main chat plus named chats; a new chat is not a new agent | Verified | |
| Per-agent open chat, tabs and panel restored, including on another device | Verified | Browser "state" and the iPhone checks |
| Simultaneous sessions with running, queued, waiting, paused, completed, failed | Verified | "runs: simultaneous sessions, queueing, waiting and stop are tracked truthfully" |
| Agent-to-agent requests with an inspectable conversation | Verified | |
| Delegation depth, fan-out, concurrency and cost limits | Verified for depth, fan-out and loops; cost is enforced through "stop" budgets | Settings → Permissions → Limits |
| Temporary subagents distinct from persistent agents | Partial | Hermes's own delegation is enabled and labelled in the activity line. The scripted model never spawns a helper, so it is unobserved, and helpers have no dedicated view |
| Group chats with @mentions | Verified | "group chat: @mentions route to the named agents" |

### Memory

| Requirement | Status | Notes |
|---|---|---|
| Shared and per-agent facts; inspect, correct, forget, re-scope | Verified | Integration and browser "memory" checks |
| Provenance; stated versus inferred | Verified | Each fact carries basis and source |
| Soul and memory files editable and never silently out of step | Verified | Files are rendered from the ledger and reconciled; personality is edited in agent settings |
| Explains the authoritative store, deletion and retention limits | Built | Settings → Memory |
| Honcho integrated with Hermes | Blocked (Honcho key) | Plugin install, per-agent config, sync, conclusions list and delete are written. None has run against Honcho |
| Usable during a Honcho outage; pending sync shown | Built | The ledger and Hermes memory files work without Honcho. The outage path is not tested |

### Interface

| Requirement | Status | Notes |
|---|---|---|
| Texting look with original Kanto Bot branding | Verified | No upstream artwork is used; see `UPSTREAM.md` |
| Sidebar, focused conversation, optional workspace panel | Verified | |
| Avatar colour sets the bubble accent | Verified | |
| Avatar activity states and the activity bubble, from real run events | Verified for thinking, tools, writing, messaging, waiting, queued | The computer path runs against the real VM; live speaking still needs xAI |
| Reactions, attachments, search, expandable long replies | Verified | Browser "chat tools" |
| Workspace tabs: Main, specialist chats, Computer, Terminal, Documents, Tasks | Verified | Browser suite checks opening, closing, reordering, singleton tabs and per-agent restoration; specialist chats have independent Hermes sessions |
| Desktop side by side; phone one panel at a time | Verified | |
| Empty, loading, needs-connection, approval, reconnecting and error states | Built | Empty, needs-connection and approval states are asserted. Reconnecting and error states are not |
| Light and dark themes | Verified | |

### Interface refinement checks

The browser suite also verifies the centred floating pill and close control,
agent pin/unpin and ordering across reloads, Related and History inside Settings,
and Feed, Goals, Routines and Experiments at the bottom of the sidebar. At medium
width the workspace is a drawer; on an iPhone it fills the screen. Screenshots in
`docs/screenshots/` cover chat, settings, dialogs, dark theme and the real desktop.

### Cards and approvals

| Requirement | Status | Notes |
|---|---|---|
| Typed cards with server-validated actions; no model-written UI code | Verified | Approval, email, weather, task, document, connect, request, experiment, setup |
| Approval previews the exact action and is bound to it; single use | Verified | "approvals: bound to the exact payload, single use, and denial blocks the action" |
| Standing rules: always allow, always ask, never | Verified | Browser "approvals" |
| Hermes's own dangerous-command gate surfaced | Verified | |
| Global pause | Verified | |

### Computers and terminal

| Requirement | Status | Notes |
|---|---|---|
| Orgo cloud computer, one desktop per active agent | Blocked (Orgo key) | |
| Local Linux backend with separate agent users and desktops | Verified | VM suite exercises tools, unprivileged users, private files, no Mac mounts and blocked access to the host; one shared kernel, not VM isolation between agents |
| Take control and Hand back, enforced on the server | Verified on local Linux | VM suite verifies viewer input is dropped without ownership and agents wait until hand-back |
| Queue at the display limit; never provision silently | Verified | VM queueing test; integration test requires owner confirmation to create |
| Wake and idle settings with likely cost | Built | Cost shows only if you enter an hourly rate; otherwise it says it is unknown |
| Local execution needs an explicit, scoped grant | Verified | "permissions: local execution needs an explicit grant and stays inside the workspace" |
| Terminal tab | Partial | Runs one command at a time on the agent's computer (or its explicitly enabled Mac workspace). It is not a full interactive terminal |
| Tool-mediated credential filling | Built; not exercised live | `computer_fill_secret` supports both backends; general secret redaction is tested |

### Voice

| Requirement | Status | Notes |
|---|---|---|
| xAI realtime voice | Blocked (xAI key) | Without a key the call says what is missing (browser "voice") |
| Voice work goes through the agent's Hermes path | Verified | |
| Voice does not force the text model to Grok | Verified by design | The voice model only relays; the agent's own model answers |
| Dictation | Blocked (xAI key) | |

### Models and connections

| Requirement | Status | Notes |
|---|---|---|
| Provider, model and effort per agent, read from Hermes | Verified | Provider list is read live from Hermes (49 in the latest test) |
| Per-chat override | Built | Chat options. No assertion of its own |
| Missing credentials lead to a setup flow, never a fake reply | Verified | "models: logins from other tools on this Mac are never adopted" |
| API-key setup stored in the Keychain | Built; blocked live | |
| Subscription or OAuth sign-in | Partial | Done with Hermes's own flow in Terminal (`scripts/kano-hermes -p <profile> auth add <provider>`). There is no in-app button |
| Composio connected apps: health, scopes, per-agent access | Blocked (Composio key) | |
| Composio is platform infrastructure, separate from connected apps | Verified for missing-key state | Settings → Platform holds the developer key; Connected apps explains setup and does not invent a catalogue |
| X research | Blocked (xAI key) | Hermes's optional `x_search` tool group, per agent |
| AgentMail | Not built | The key can be stored for Hermes skills. Kanto Bot has no AgentMail feature |
| iMessage and other messaging channels | Not built, by your decision | |

### Tasks, goals, feed, skills

| Requirement | Status | Notes |
|---|---|---|
| Tasks and work sessions | Verified | |
| Routines on Hermes cron, Europe/London | Verified | |
| Goals | Built | A goal can be added and an agent can suggest a step |
| Feed topics | Built | Created and removed in the browser run. A refresh against a real model is unobserved |
| Skills: list, read, switch on or off, search and install from the hub | Verified for list and read (44 skills); search and install not exercised | |

### Vault, permissions, usage

| Requirement | Status | Notes |
|---|---|---|
| Secrets in the macOS Keychain; app records hold references | Verified | Keychain checked by hand; leak check automated |
| Per-agent grants and revocation; redaction in diagnostics | Verified | |
| Approval for external sends, destructive changes, purchases, wider access | Verified for sends and tool calls | No purchase flow exists to test |
| External content cannot widen permissions | Verified by design | Permissions change only through owner routes |
| Usage: tokens, cost basis, budgets, rates | Verified | Costs are "unavailable" where no price is known |

### Experiments, related knowledge, change history

| Requirement | Status | Notes |
|---|---|---|
| Experiments compared on measured evidence; merge needs your choice | Verified | |
| Related knowledge: explicit, sourced, editable links | Verified | |
| Change history with preview, undo, and honest "not reversible" labels | Verified | |

### Delivery

| Requirement | Status | Notes |
|---|---|---|
| Upstream provenance, licences, exact commits | Done | `UPSTREAM.md`, `licenses/` |
| Architecture note | Done | `ARCHITECTURE.md` |
| Setup, start, restart, backup, restore, upgrade | Done | `OPERATIONS.md` |
| launchd service, health checks, bounded logs | Done; installed and running on this Mac | `scripts/kano-service.sh install`. Starting again at login has not been observed yet |
| Example config without secrets | Done and validated | `config/kano.env.example` |
| Private local access; authenticated remote HTTPS | Local verified; Tailscale documented, not set up | |
| Credentials and manual steps still needed | Done | `OPERATIONS.md` section 4 |
| Screenshots | Done | `docs/screenshots/`, 28 images |
