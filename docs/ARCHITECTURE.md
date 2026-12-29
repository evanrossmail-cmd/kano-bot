# Kanto Bot: architecture

Kanto Bot is the app around the agents. **Hermes Agent is the runtime for every
agent**: Kanto Bot has no model loop of its own. This note explains how a request
travels, who owns each kind of state, and where the safety checks sit.

## The four layers

```
Browser (Mac or iPhone)             web/        React, one page, no server-side rendering
   │  same-origin HTTPS or loopback; session cookie; SSE for live updates;
   │  two WebSockets (computer screen, terminal)
   ▼
Kanto server (Node, Hono, SQLite)    server/     presentation data, policy, vault, cards
   │  REST + SSE to the gateway, one bearer key per agent       ▲
   ▼                                                            │ loopback, one token per agent
Hermes gateway  (one process, pinned v0.23.1, unmodified)  ── kano-bridge plugin
   │  one Hermes profile per agent: SOUL.md, config.yaml, state.db, cron, skills, memory
   ▼
Model providers · web tools · Honcho · (through Kanto tools) the agents' computer, connected apps
```

The agents' computer is a Linux virtual machine on this Mac by default, or Orgo's
cloud computer if you choose it. Connected apps run on a connection platform
(Composio) that Kanto Bot uses behind its own screens.

Kanto Bot starts and supervises its own Hermes gateway under `~/.kanobot`. It never
reads or writes `~/.hermes`.

## One request, end to end

Typing "What is the weather in London?" to an agent:

1. **UI → backend.** `POST /api/chats/:id/messages`. The server checks the session
   cookie and the request's origin, then calls `sendMessage()` → `startRun()`
   (`server/src/runs.ts`). `startRun()` is the only way work begins: chat, voice,
   routines, cards, agent-to-agent requests, experiments and the feed all call it,
   so they share the same identity, task record, limits and permission checks.
2. **Backend → Hermes.** The run is queued (one run per Hermes session at a time,
   and a global concurrency limit), then started with `POST /p/<profile>/v1/runs`
   on the gateway, with an idempotency key and the chat's session key. The agent's
   profile, provider and model are Hermes's own; Kanto only names the session.
3. **Hermes → tools.** Hermes runs its loop. Before **every** tool call (its own
   tools included) the kano-bridge plugin's `pre_tool_call` hook asks the Kanto
   server for a decision (`POST /bridge/policy`): allow, block, or escalate to
   Hermes's human-approval gate. If the server cannot be reached the call is
   blocked. Kanto's own tools (cards, documents, tasks, memory, other agents, the
   computer, connected apps) are registered by the same plugin and executed by
   `POST /bridge/tool`, which checks the permission a second time at execution.
4. **Hermes → backend → UI.** The server reads the run's event stream
   (`/v1/runs/{id}/events`, resumable by sequence number) and turns events into
   timeline rows: tool started/finished, message deltas, approval requests, the
   final answer and token usage. Rows go to the browser over SSE. The activity
   bubble beside the avatar is produced from these tool events and nothing else.

The trace is inspectable in the app: **Chat options → Show runtime trace** reads the
session, transcript and run ids straight from Hermes.

## Who owns what

| State | Authoritative owner | Kanto Bot's role |
|---|---|---|
| Conversation context, transcripts, tool calls and results | Hermes `state.db`, per profile | Timeline rows written only from Hermes run events, linked by session and run id |
| Persona (SOUL.md), model, effort, tool groups, skills | The Hermes profile's files | Edits them through the Hermes CLI and files; shows what is read back |
| Schedules and their runs | Hermes cron, per profile | Lists and controls through the jobs API; shows each run's result once |
| Explicit facts about you | Kanto's fact ledger (scope, basis, provenance) | Renders them into each agent's Hermes memory files; sends them to Honcho when it is on |
| Derived long-term context | Honcho (when on) | Shows Honcho's conclusions read-only, with delete |
| Approvals | Hermes's approval gate holds the run | Renders the card, binds the answer to a hash of the exact payload, keeps standing rules |
| Secrets | macOS Keychain (service `kanobot`) | Stores only the item's name; serves provider keys to Hermes through its command-helper secret source |
| Agents list (with pins and order), chats list, cards, tasks, goals, feed, links, change history, usage ledger, budgets | Kanto's SQLite database | — |
| Which workspace tabs each agent has open, the selected tab, panel width, theme | Kanto's SQLite database, per install | So the layout follows you between the Mac and the iPhone |

There is deliberately no second copy of a conversation that could disagree with
Hermes, and no second scheduler or memory store competing with it.

### Agents, chats and sessions

- An **agent** is a Hermes profile (`kano<name>`), created once and never renamed.
- A **chat** is a Hermes session (`kano-<chatId>`). Every agent has a permanent
  Main chat plus any number of named chats; a new chat is not a new agent.
- In a **team chat** (one agent asked another) and a **group chat** (several
  agents, routed by @mention) each participant has its own session
  (`kano-<chatId>-<agentId>`) in its own profile, so memory and permissions never
  blend. Other participants are told what was said at the start of their next turn.
- **Temporary helpers** are Hermes's own delegation (subagents inside one run).
  **Persistent agents** talk through `ask_agent`, which starts a normal run for the
  other agent. Depth, requests per task, run time and concurrency are capped
  (Settings → Permissions → Limits) and loops are refused.

### Specialists

A specialist is a preset in `server/src/presets.ts` (role, tools, effort, habits,
character, first questions) plus, for all but Assistant, a **handbook** in
`specialists/<id>/`: a Hermes skill with its references, scripts and templates.
`server/src/specialists.ts` puts both into an agent's profile. An agent can have any
number of them; `agents.specialists` holds their ids, main one first:

- The habits are a short "As a …" section in SOUL.md, so they are in every
  conversation. The handbook is copied to `skills/specialist/kano-<id>/` and read
  only when the work calls for it.
- With several, a "Your specialisms" section tells the agent to follow only the
  one a request needs. The role, purpose and first questions are combined
  (`combinedRole` and friends in `presets.ts`; `AgentForm.swift` fills in the same
  words). The first specialist gives a new agent its look and suggested name.
- What Kanto wrote is recorded. An update replaces a habit section or handbook only
  while it is still exactly that; anything you or the agent changed or deleted
  stays that way until you set the agent up again.
- An agent that already exists keeps its name, look, chats, memory and wording. It
  gains tools and never loses any. Commands on the Mac are given only by the button
  that says so.
- An open chat would otherwise keep the instructions it started with, so Kanto asks
  Hermes to rebuild them once (`hermes sessions refresh-prompts`), on each chat's
  next message. The same goes for edits under Personality and for skills. An
  Antigravity or Claude Code chat (`cli-runtimes.ts`) has no skills, so it gets the
  persona and handbooks as text when it starts, and again when they change.

To add one, add the preset and its folder, then run `npm test`: it checks the skill's
name, that its description fits the 60 characters Hermes shows, and that every file and
tool the handbook names exists. The web, Mac and iPhone pickers need no change.

## How Hermes is used, and how little it is changed

Hermes is installed unmodified at one pinned commit (`scripts/hermes-pin.env`). The
adapter uses only supported surfaces:

| Surface | Used for |
|---|---|
| Gateway HTTP API (`/v1/runs`, run events, approval, stop, `/api/sessions`, `/api/jobs`, `/v1/capabilities`, `/v1/toolsets`, `/v1/skills`, `/api/model/options`, `/health/detailed`) | Runs, transcripts, routines, diagnostics, model lists |
| Profiles and the `hermes` CLI | Creating and configuring an agent, skills, plugin install, sign-in |
| Plugin API (tools + `pre_tool_call` + post-tool event) | `hermes-plugin/kano-bridge`, the only code that runs inside Hermes |
| Command-helper secret source | Provider keys from the Keychain (`scripts/kano-secret-helper.sh`), and the key of an agent's own model server. Hermes fetches these once per profile, so the bridge plugin fetches them again on each plugin reload |
| Gateway control socket (`rescan-profiles`, `reload-plugins`) | Making a new or changed agent usable immediately |

The control-socket verbs are the least documented of these; if a Hermes upgrade
removes them the adapter falls back to waiting for Hermes's own 30-second rescan
(`server/src/hermes/gateway.ts`). Everything Hermes-specific is in
`server/src/hermes/` and `hermes-plugin/`.

## Choosing a model

Auto is on for every agent unless the owner turns it off (Settings → Model
providers, the agent's Model tab, or `/auto` in one chat). Picking a model by
hand fixes it for that agent or chat. `server/src/auto-model.ts` decides:

- **What the message needs.** Rules sort it into quick, normal or hard. Only an
  unclear message goes to a fast model for a one-word verdict; if that is slow
  or fails, the message counts as normal.
- **What can be used.** Providers must be linked, inside their allowance and not
  resting after a failure. Keys that charge per use are left out unless the
  owner allows them, or no subscription is linked at all. They stop at a daily
  limit.
- **Which to use.** The cheapest model strong enough for the job, subscriptions
  first, keeping a nearly spent allowance for hard work. Save money, Balanced
  and Best quality move the strength asked for. A chat stays on its model while
  that model is still suitable. The server's record of recent failures counts
  against a model.
- **When one fails.** The run moves to the next best model, up to four per
  message, and an exhausted provider rests until its allowance resets. Hermes is
  also given a backup chain, so its scheduled jobs have one too.
- **Hard tasks** get a separate plan first, and a stronger model looks at a
  failure before the retry.

Each reply stores the model that served it and the reason. A local or custom
model stays fixed unless Auto is turned on for that agent by name.

## Troubleshooting from chat

Kanto offers the same tools through the Hermes plugin and the local MCP bridge.
An agent can use them even when it has no terminal or file access on the Mac.

- `kano_diagnostics` reports scheduler and watcher problems, failures on MCP
  servers the agent can use, and recent run, tool and playbook failures. It
  defaults to seven days and five results per section. Private chats are
  excluded. Errors are scrubbed and clipped. The tool does not expose raw logs,
  request bodies, credentials or tool arguments.
- `list_routines` shows the latest status and timing. Other agents' routines
  have a read-only overview. `inspect_routine` reads the caller's own routine,
  its revision and recent outcomes. For events it checks the actual run, since
  a trigger can fire successfully and its run still fail.
- `manage_routine` edits, pauses, resumes or requests a run of that same
  routine. It checks the owning profile and revision again before execution.
  A changed prompt or schedule requires a fresh inspection. It uses Kanto's
  normal approval rules and records the agent, run and change in History.
  Background jobs cannot call it to start or change routines. Webhook signing
  secrets, provider changes and deletion stay outside this tool.
- A manual run uses the real schedule or a synthetic event with real effects.
  A paused routine must be resumed first. Check the next run record before
  reporting success. For a failed connection, `mcp_search_tools` can retry
  the exact permitted server id with `refresh=true`. For settings, read
  `kano_settings` and use `propose_settings_change` for the owner to review.
- A schedule that fails for lack of a model can be repaired with a
  `routine_model` proposal. It pins one of the agent's own schedules to that
  agent's current model, or removes the pin. Only the owner can apply the card.
  Kanto checks the routine's revision again at that point, and applying it does
  not start a run.

## Permissions

- **Default.** Reading and internal work run freely. New external sends, changes
  or deletions in connected apps, purchases, credential use and wider access ask
  first. Hermes's own dangerous-command detection also asks.
- **Bound to the payload.** An approval covers one exact action: the server hashes
  the tool and its arguments, the card shows them, and the approval is single use.
  If the agent changes the arguments it must ask again. Email is stricter still:
  only you can send, from the card, and the send carries the hash of the text you
  reviewed; a draft edited after that is refused, and a repeated send returns the
  first result instead of sending twice.
- **Standing rules** (always allow / always ask / never) are scoped to a tool and
  optionally an agent and argument values. They apply to Hermes's built-in tools too.
- **Global pause** blocks new tool calls and holds queued work.
- **Untrusted content.** Web pages, documents, emails and tool results are data.
  Nothing in them can grant a permission: permissions change only through owner
  actions on authenticated routes.
- **Cards.** The server chooses the card type and validates every action. The UI
  renders fixed components; model-written markup never runs in the app's own page.
  Saved pages are shown in a sandboxed frame with scripts disabled.
- **HTML artifacts and pinned apps.** An HTML or SVG artifact runs in a frame Kanto
  serves from its own URL (`/api/frames/…`, `server/src/artifact-frame.ts`) with its
  own policy: its scripts run, but it has no network, cannot navigate or submit forms,
  and has an opaque origin (`sandbox allow-scripts`), so it never holds the owner's
  session. (It is not inlined with `srcdoc`: that would inherit the app's policy, which
  forbids inline scripts.) Its only way out is `window.kano` over `postMessage`: saved
  state, once the owner pins it as an app, and a message to its agent, only when the
  owner switches that on for the app. Such a message is an ordinary turn in the app's
  own chat with the agent's usual permissions. The Mac app runs the same documents in
  WebKit with the same policy and a native bridge.
- **MCP servers asking back.** While a tool runs, a connected MCP server may ask the
  owner for input (elicitation). It appears as a form card in the chat the call came
  from; the answer goes only to that server and the card keeps no copy. A slow tool
  can run as a background task (MCP Tasks): its card tracks progress, the agent's turn
  goes on, and the result starts a new turn in the same chat. Skills and prompts a
  server ships are third-party instructions, so agents see them only once the owner
  allows that server's skills; they load one by name when a request matches
  (`load_mcp_skill`), and they never grant permissions.
- **Connected apps and the computer** go through the same gate: see their sections
  below.

## The interface

Three columns, after the Grokbot clone (see `UPSTREAM.md`), with Kanto Bot's own
colours and characters:

- **Sidebar.** Agents as avatar tiles: the main agent and pinned agents first, in
  the order you set, then the rest. Below them, shared conversations (group chats
  and agent-to-agent threads). Feed, Goals, Routines and Experiments sit in a
  small block at the bottom, above your account.
- **Conversation.** For an agent, always its permanent Main chat, with the
  composer at the bottom. A pill floating at the top shows who you are talking to
  and what they are doing right now; clicking it opens or closes the workspace.
- **Workspace panel.** Belongs to one agent and holds browser-style tabs: a fixed
  Main tab (the agent's home: other chats, schedule, computer, voice), any of the
  agent's other chats, Computer, Terminal, Documents, Tasks, and single documents.
  A chat in a tab is a different Hermes session from Main, so the two can be used
  side by side without sharing messages. Closing a chat's tab keeps the chat.

Below about 1180px the panel slides over the conversation as a drawer; on a phone
it takes the whole screen. Related and History are pages inside Settings.

### Depth

Every surface belongs to one of a few levels, defined once in
`web/src/styles/tokens.css` and used by every component. One rule holds in both
themes: the nearer a surface is to you, the lighter it is, and light comes from
above.

| Level | Token | What sits there |
|---|---|---|
| Base | `--surface-base` | The conversation canvas: deepest and quietest |
| Side | `--surface-side` | The sidebar |
| Panel | `--surface-panel`, `--surface-panel-body` | The workspace's frame, and its content (which the selected tab joins) |
| Raised | `--surface-raised` | Cards, agent messages, buttons, the selected agent tile |
| Float | `--surface-float` | The pill, the composer, menus, dialogs |
| Well | `--surface-well` | Fields and code: a tint cut into whatever they sit on |

Each level has one shadow recipe, which is its whole edge treatment (a hairline,
a faint highlight along the top, and the shadow it casts): `--shadow-resting` for
passive information, `--shadow-raised` for things you can act on,
`--shadow-float`, `--shadow-overlay` for menus and dialogs, `--shadow-well`, and
`--shadow-pressed`. The sidebar and the workspace panel also cast a soft shadow
towards the conversation between them (`--cast-side`, `--cast-panel`). In the dark
theme a shadow alone barely shows, so depth is carried mainly by the surface
getting lighter and warmer as it comes forward. Components choose a level and its
recipe; they do not define shadows of their own. Hover brightens a surface or
deepens its shadow, a press settles it by half a pixel without changing its size,
and all motion is switched off under the system's reduced-motion setting.

## Connected apps

Connecting Gmail, Calendar and similar apps needs something to run each app's
official sign-in, keep the resulting tokens and carry out actions. Kanto Bot uses
**Composio** for that, as built-in infrastructure: one developer key for the whole
installation, entered once under Settings → Platform and kept in the Keychain (a
`COMPOSIO_API_KEY` environment variable is also honoured when the server is run by
hand). Composio is never presented as an app to connect.

What you see is Kanto Bot's own **Connected apps** screen: the list of supported
apps (read live from the platform; there is no built-in fake list), a Connect
button that opens the app's own sign-in page, each connection's health and
granted permissions, and which agents may use it. In chat, app results and
requests arrive as Kanto Bot cards.

What Kanto Bot adds on top, on its own server:

- **Per-agent access.** A connection can be used only by agents you selected for
  it. The check is made when the tool runs, not just when it is listed.
- **Approval.** Tools that only read run freely. Anything else (send, create,
  change, delete) goes through the same approval gate as every other action, bound
  to the exact arguments. Email is stricter: only you send, from the card.

Three sign-ins stay separate and none unlocks another: your passphrase for Kanto
Bot, each agent's model provider (held by Hermes), and each connected app account
(held by the platform).

## Where agents can act

| Target | What it is | Notes |
|---|---|---|
| The agents' computer (default) | One machine shared by your agents; each active agent has its own desktop, folder and browser profile on it | Set up only by you, never silently; a limit on desktops queues work instead of starting another machine |
| A folder on this Mac | Hermes's terminal and file tools, working directory set to the agent's workspace | Off by default; needs an explicit confirmation per agent |
| Your Mac | The screen and apps of any Mac running the Kanto app, through `your_mac_*` tools | Off until you turn it on in Kanto on that Mac; see below |
| Nowhere | Chat, web and connected apps only | |

### Two backends, one interface

`server/src/computers/provider.ts` defines what a computer backend must do: report
whether it can be used, create, start and stop one machine, hand out desktops, take
a screenshot, move the pointer, type, press keys, run a command, open a page, and
give the server a byte stream to a desktop's VNC server. Everything else is shared
and identical for both backends: leasing a desktop to an agent, input ownership,
the queue, Take control, the screen relay, the Computer tab and the agent tools
(`computer_screenshot`, `computer_click`, `computer_type`, `computer_key`,
`computer_scroll`, `computer_drag`, `computer_open_url`, `computer_shell`,
`computer_fill_secret`), which reach agents through Hermes like every other tool.

| | Linux computer on this Mac (default) | Orgo cloud computer (optional) |
|---|---|---|
| What it is | A Debian 13 virtual machine run by Lima on Apple's Virtualization framework, native arm64 | A VM hosted by Orgo |
| Cost | None | Billed by Orgo while awake |
| Needs | Lima (`brew install lima`) | An Orgo key under Settings → Platform |
| Desktops | Xfce on a TigerVNC X display per agent, 2 by default (up to 4) | Orgo screens, up to 4 |
| How the server reaches it | `limactl shell` for commands; VNC on a loopback port | Orgo's HTTPS API and websocket |
| "Sleep" | Shuts down; files kept, open windows closed; restarts in seconds | Suspends |

Chat, voice, connected apps and everything else work with neither set up.

### The local computer: what is kept apart, and what is not

- **From your Mac.** It is a separate machine. No Mac folder is mounted into it,
  your SSH keys and agent are not shared with it, and the only ports forwarded are
  the desktops' VNC ports, to `127.0.0.1` on the Mac (15901 to 15908). Kanto Bot
  runs it with a private Lima home (`~/.kanobot/vm`), apart from any other Lima
  machines.
- **Between agents.** Each agent has its own Linux user (uid 3000 to 3999) with a
  private home, its own browser profile and its own desktop. One agent's user
  cannot read another's files or connect to another's desktop. These are separate
  accounts on **one** machine, not separate machines: a kernel or privilege flaw
  inside the VM would cross them.
- **Privilege and network.** Agent users have no sudo. A firewall inside the
  machine (nftables, by user id) blocks them from private address ranges, which
  covers this Mac (reachable from the VM's own administrator account at
  192.168.5.2) and the rest of your home network. They do have the internet.
- **The desktop password.** Each desktop gets a fresh VNC password when it starts.
  The readable copy is root-only inside the VM; the server reads it at connect
  time and never stores it or sends it to the browser.

With Orgo, by contrast, desktops are screens under one root account: tidy, not a
security boundary.

Local execution (the second row of the table above) runs as your macOS user; file
tools are kept to the workspace folder and outside paths are refused, but a shell
command is not a sandbox. Agents are never given control of the Kanto host's own desktop, except
through Your Mac when you turn it on there.

**Take control.** Input ownership of a desktop is exclusive and decided on the
server: the screen relay drops keyboard, pointer and clipboard messages unless you
hold control, and an agent's computer actions wait until you hand back. Two runs
of the same agent cannot drive its desktop at once either; the second waits. The
browser never receives the VNC password.

### Your Mac

Agents can look at, and work on, the owner's own Macs: any Mac running the Kanto app. It is off until
it is turned on in Kanto on that Mac (Settings → Your Mac). The switch, the mode and the macOS
permissions stay on that Mac; the server only hears what the Mac reports (`POST /api/your-mac/status`
every minute), so neither the server nor an agent can turn it on. Agents are not offered the tools
until some Mac has been switched on.

- **Path.** A `your_mac_*` tool call reaches the server like any Kanto tool. `server/src/your-mac.ts`
  picks the Mac (the one named, else the one the message came from, else the only one ready) and sends
  the request over the live event stream that Mac's app already holds. The app does it and posts the
  answer to `POST /api/your-mac/result`. A Mac that is closed, asleep or switched off is reported as
  such instead of waited on.
- **On the Mac** (`desktop/macos/YourMac*.swift`). Screenshots of the main display with
  ScreenCaptureKit, scaled to at most 1440 pixels wide; controls from the Accessibility tree with
  short-lived ids; input through Accessibility first and posted events second. Look only refuses every
  action. Background presses and types through Accessibility and sends events to the target app only, so
  the pointer stays put. Drive uses the real mouse and keyboard and refuses to act for a moment after
  the owner touches either.
- **Approvals.** Before a click, typed text or key, the server asks the Mac what is there (the
  control's name, its app, whether it is a password field) and rates the step: sending, deleting,
  paying and anything to do with passwords are risky, everything else is ordinary computer work. Kanto's
  usual permission engine then decides, so standing rules and autonomy presets apply (facets: `mac`,
  `app`, `action`). The approval is bound to the exact step.
- **What the Mac refuses.** Typing into a password field or a password manager, under any approval.
- **Stopping.** Esc twice on the Mac answers everything waiting, refuses new requests for 15 seconds
  and stops the runs that worked on that Mac (`POST /api/your-mac/stop`).
- **Companion.** The agent's own character flies to the spot before each action, in a click-through
  window that is left out of every screenshot.
- **Live.** ⌃⌥Space starts a realtime voice session (`POST /api/voice/live` mints a short-lived key;
  the API key stays on the server). The Mac streams the microphone straight to the model, and before
  each reply it adds the current screen (front app, its controls with ids, and a screenshot when the
  model is OpenAI's) and deletes the previous one. The model's `mac_act`, `mac_point` and `mac_find`
  calls run on the Mac itself, with the same approval rules as agents (the owner says yes, heard from
  their own microphone, or presses ⌃⌥Return). `send_task` hands bigger work to the agent as a normal
  run. On OpenAI the Mac starts each reply itself (`create_response: false`) so the screen is always
  current. The session ends on ⌃⌥Space, Esc twice, "I'm done", or two quiet minutes.
  `POST /api/your-mac/talk` (one spoken request as an agent run) remains for older Mac apps.

## Secrets

Values live only in the macOS Keychain. They are injected at the point of use:
provider keys into Hermes's environment for the profile that may use them, a site
password into the computer's fill-in tool. They are not placed in prompts,
transcripts, memory, links or logs (logs also scrub registered values and
key-shaped strings). Known exposures, stated plainly:

- A password typed into a web page on the agents' computer is on that page, and
  can appear in a screenshot if the page shows it.
- A site you sign in to keeps its session in that computer's browser profile.
- Each agent's loopback bridge token and gateway key are in its Hermes profile's
  `.env` (mode 600). They only open the loopback bridge for that one profile.
- Model providers see whatever is sent to them and keep it under their own terms.

Hermes's default of adopting logins from other tools on the same Mac (Claude
Code, Codex and others) is switched off in the root config and in every profile
(`auth.adopt_external_logins: false`). An agent uses only a credential added for
Kanto Bot; without one it shows the setup flow.

## Access

One owner, one passphrase (scrypt). First-run setup is accepted only from the Mac
itself. The server listens on 127.0.0.1; remote access is by Tailscale Serve,
which adds HTTPS and limits reach to your own devices (see `OPERATIONS.md`).
State-changing requests must be same-origin, the session cookie is HttpOnly and
SameSite, and the terminal and screen WebSockets check both. There is no
development login outside test mode.

## Test mode

`KANO_TEST_MODE=1` (used only by the automated tests) swaps three things and labels
the app on every screen: a scripted stand-in model instead of a provider, a plain
file instead of the Keychain, and a local outbox instead of a mailbox. Hermes
itself is the real pinned install in every test.

## Upgrading Hermes

See `OPERATIONS.md`. In short: change both lines of `scripts/hermes-pin.env`, run
`scripts/install-hermes.sh`, run all three test suites, restart. Settings → Runtime
shows the installed version and whether it matches the pin.
