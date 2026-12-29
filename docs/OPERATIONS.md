# Running Kanto Bot on the Mac mini

Everything Kanto Bot keeps is under `~/.kanobot`. The code stays wherever you
cloned it (called `<repo>` below). Commands are run in Terminal on the Mac mini.

## 1. Set up

Needs: macOS, Node 22.12 or newer (`node --version`), git, and about 2 GB free
for Hermes and its Python toolchain. For the agents' computer (optional, section
4): Homebrew, and about 6 GB free to start with.

```sh
cd <repo>
npm ci                      # install dependencies
npm run build               # build the web app and the server
scripts/install-hermes.sh   # install the pinned Hermes (v0.23.1) into ~/.kanobot
brew install lima           # only if you want the agents' computer on this Mac
```

`install-hermes.sh` downloads Hermes from GitHub at one fixed commit. It does not
touch `~/.hermes`, does not edit your shell files, and does not put a `hermes`
command on your PATH.

Optional settings: copy `config/kano.env.example` to `~/.kanobot/kano.env` and
edit it. It holds no secrets. Check it with `scripts/kano-service.sh check`.

## 2. Start it as a service

```sh
scripts/kano-service.sh install
```

This installs two per-user launchd agents and starts them:

- `com.kanobot.server` runs Kanto Bot (which starts and watches the Hermes
  gateway). It starts at login and is restarted if it crashes.
- `com.kanobot.health` checks `http://127.0.0.1:8787/api/health` every five
  minutes and restarts the server after two failed checks in a row.

Then open **http://localhost:8787** on the Mac mini and create the owner. First-run
setup is only accepted from the Mac itself.

It is a per-user service because it uses your login Keychain: **the Mac must be
logged in to your account** for Kanto Bot to run. On a Mac mini that restarts
unattended, turn on automatic login for your user (System Settings → Users &
Groups), or log in once after each restart. To stop the Mac sleeping, set
System Settings → Energy → "Prevent automatic sleeping when the display is off".

| Do this | Command |
|---|---|
| See whether it is running and healthy | `scripts/kano-service.sh status` |
| Restart | `scripts/kano-service.sh restart` |
| Stop (stays stopped until `start`) | `scripts/kano-service.sh stop` |
| Start | `scripts/kano-service.sh start` |
| Recent log lines | `scripts/kano-service.sh logs` |
| Remove the service (data untouched) | `scripts/kano-service.sh uninstall` |
| Run in the foreground instead | `scripts/kano-run.sh` |

The first start takes up to a minute while Hermes builds its environment.

### Logs

All in `~/.kanobot/logs`, all size-limited:

| File | What | Limit |
|---|---|---|
| `kano-server.log` | Kanto Bot | rotated at `KANO_LOG_MAX_MB` (10 MB), one older copy kept |
| `hermes-gateway.log` | Hermes gateway output | same |
| `launchd.log` | Only start-up errors before logging begins | trimmed above 2 MB at each start |
| `health.log` | Health-check failures and restarts | last 300 lines |

Secret values are scrubbed from log lines. The same logs can be read in
Settings → Runtime.

## 3. Use it from your iPhone (Tailscale, HTTPS)

Kanto Bot listens only on 127.0.0.1. Do not forward a router port to it or put it
on the public internet. Use Tailscale, which gives the Mac a private HTTPS
address that only devices signed in to your tailnet can open:

1. Install Tailscale on the Mac mini and the iPhone and sign in to the same account.
2. In the Tailscale admin console, turn on **MagicDNS** and **HTTPS certificates**.
3. On the Mac mini: `tailscale serve --bg 8787`
   (it prints the address, like `https://mac-mini.your-tailnet.ts.net`; check
   `tailscale serve --help` if your version's syntax differs).
4. Put that address in `~/.kanobot/kano.env` as `KANO_PUBLIC_URL=https://…` and run
   `scripts/kano-service.sh restart`. Connected-app sign-ins return to this address.
5. On the iPhone open the address in Safari, sign in with your passphrase, and use
   Share → Add to Home Screen.
6. For alerts when it is closed, open Kanto from that Home Screen icon, sign in, and choose
   Settings → Account → **Turn on alerts on this device**. Apple relays each alert encrypted
   and cannot read it. Signing out, or changing your passphrase elsewhere, ends the alerts.

Do **not** use `tailscale funnel`: that publishes to the whole internet. Anyone who
can reach the address still needs your passphrase; wrong attempts are rate-limited.
Voice calls need HTTPS (the browser will not open the microphone otherwise), so
they work on the Tailscale address and on `localhost`, not on a plain LAN address.

## 4. The agents' computer

Agents browse, use files and run commands on a separate Linux computer, never on
this Mac's own desktop. By default it is a virtual machine on this Mac (free);
Orgo's cloud computer is the optional alternative (Settings → Computer). Chat,
voice and connected apps work without either.

**This Mac** (checked when this was set up): Apple M5, 10 cores, 24 GB memory,
macOS 26.5, about 83 GB free disk. The machine is given 4 cores, 6 GB of memory
and a 30 GB disk that grows only as it fills (about 2 GB to begin with), and two
desktops. That leaves the Mac comfortable; raise the number of desktops to 3 or 4
under Settings → Computer only if memory allows (each desktop with a browser
needs about 1.5 to 2 GB inside the machine).

**Set up.** Either open any agent's Computer tab and press **Set up the
computer**, or run `scripts/kano-vm.sh create`. It downloads Debian 13 and
installs a desktop (Xfce) and browser (Chromium); a few minutes. Kanto Bot never
does this by itself. A machine made with the script is found by Kanto Bot
automatically.

| Do this | In the app | In Terminal |
|---|---|---|
| See whether it is running, and which desktops are up | Settings → Computer | `scripts/kano-vm.sh status` |
| Start | Computer tab → Start the computer (or it starts when an agent needs it) | `scripts/kano-vm.sh start` |
| Shut down (files kept, open windows closed) | Computer tab → Shut down now | `scripts/kano-vm.sh stop` |
| Look inside as its administrator | | `scripts/kano-vm.sh shell` |
| Delete it and everything in it | Settings → Computer → Delete this computer | `scripts/kano-vm.sh delete` |

**After the Mac restarts** the machine is shut down. It starts again by itself
the first time an agent needs it or you press Start (about ten seconds), and each
agent's desktop is started again on first use. Files are as they were.

**If something is wrong.**

- "Problem" in the Computer tab: press **Try starting it**, then
  `scripts/kano-vm.sh logs` for the machine's own start-up log.
- A desktop will not open: `scripts/kano-vm.sh status` lists running desktops;
  shutting down and starting again clears all of them.
- Beyond repair: delete it and set it up again. Agents' files inside it are lost,
  which is why anything worth keeping should be saved as a Kanto Bot document.
- Lima itself was upgraded (`brew upgrade lima`): shut the machine down first,
  upgrade, then start it. If it will not start, recreate it.

**Limits to know.** The machine lives in `~/.kanobot/vm` and is not part of a
backup. Its desktops are reachable only from this Mac, on `127.0.0.1` ports 15901
to 15908, and only through Kanto Bot's signed-in screen relay; do not forward those
ports anywhere. What separates agents inside it, and what does not, is in
`ARCHITECTURE.md`. Each agent's own Linux user has no administrator rights, so
extra software is installed by you: `scripts/kano-vm.sh shell`, then
`sudo apt-get install <package>`.

## 5. Credentials and sign-ins you still need to add

For Google sign-in, deliberate linking of your existing owner, and managed app
connections, follow [SIGNIN-AND-APPS.md](SIGNIN-AND-APPS.md). It lists the exact
client credentials, callback URLs and local settings fields.

None of these exist yet on this Mac, so every live check that depends on one is
marked "blocked" in `REQUIREMENTS.md`. Add each in the app; values go to the
Keychain. Platform keys (Settings → Platform) are developer keys for services Kanto
Bot is built on; they are not the same thing as the apps you connect.

| What | Where to add it | Needed for | Manual step |
|---|---|---|---|
| A model provider | An agent's settings → Model | Any agent to answer at all | Either paste an API key (billed per use by that provider), or sign in with the provider's own flow: `scripts/kano-hermes -p <profile> auth add <provider>` in Terminal. A chat subscription does not by itself include API access; only what that sign-in grants is used |
| Composio developer key | Settings → Platform, "Connected apps" | Connected apps such as Gmail and Calendar | Then open Settings → Connected apps, press **Connect** on each app you want (its own sign-in page opens), and choose which agents may use it |
| xAI API key | Settings → Platform, "Voice (Grok)" | Voice calls, dictation, voice memos with Grok voices; optional X search | Allow the microphone when the browser asks. X search is the optional `x_search` tool group per agent |
| OpenAI API key | Settings → Platform, "Voice (OpenAI)", or Settings → Models | Voice calls, dictation, voice memos with OpenAI voices; OpenAI models for agents | One shared key (`env/shared/OPENAI_API_KEY`). Models for calls, transcription and speech are chosen under Platform → Voice & speech |
| Honcho API key | Settings → Platform, then Settings → Memory | Honcho long-term memory (optional) | Press **Install plugin** (downloads the Honcho plugin for Hermes at a pinned version), then switch **Use Honcho** on |
| Orgo API key | Settings → Platform, "Cloud computer" | Only if you choose Orgo instead of the computer on this Mac | Then choose Orgo under Settings → Computer and press **Create computer** (starts Orgo billing) |
| AgentMail API key | Settings → Platform | Nothing in Kanto Bot yet (stored for Hermes skills that use it) | — |

Per-agent profile names for `kano-hermes` are listed in Settings → Runtime.

**Claude Code (your Claude plan).** Install Claude Code on the Mac that runs Kanto and
run `claude auth login` in Terminal there. Then press **Link** on Claude Code under
Settings → Models & AI → Model Providers, and choose it for an agent or chat. Kanto runs
the installed `claude` program unmodified; it never handles the sign-in, because
[Anthropic's rules](https://code.claude.com/docs/en/legal-and-compliance) do not let
other apps offer it. Its limits are shared with your own use of Claude, so Auto never
picks it, and routines (which Hermes runs) do not use it. **Disconnect** only stops
Kanto using it; `claude auth logout` signs the Mac out.

**Logins from other tools are not borrowed.** Left to its defaults, Hermes uses
sign-ins it finds from other tools on the same Mac (Claude Code, Codex, GitHub
CLI, Qwen). Kanto Bot turns that off (`auth.adopt_external_logins: false` in the
Hermes root config and in every agent's profile), so an agent only ever uses a
key or sign-in you added for Kanto Bot. A test fails if any provider shows as
signed in without one.

## 6. What costs money, and what keeps running

| Service | When it costs | Kept running by |
|---|---|---|
| Model providers | Per token for API keys; your plan for subscription sign-ins | Every message, routine and feed check |
| The computer on this Mac | Nothing. Uses up to 6 GB of this Mac's memory while running | Stays on until you shut it down (Settings → Computer can shut it down when idle) |
| Orgo (only if chosen) | While the cloud computer is awake | It sleeps after 20 idle minutes by default (Settings → Computer) |
| xAI | Per minute of voice and per token | Calls and dictation only |
| OpenAI (speech) | Per audio token / minute | Calls, dictation and voice memos when an OpenAI voice or OpenAI dictation is used |
| Composio | Its plan (free tier exists) | Connected-app use |
| Honcho | Its plan, or free if self-hosted | Each conversation, when on |
| Tailscale | Free for personal use | Always on |

Background work that can spend without you watching: **routines** and **feed
topics** (both are Hermes cron jobs). Budgets in Settings → Usage can warn or stop
new work at a limit; pausing everything is in the sidebar. Kanto Bot never sets up
a computer, or a second one, by itself.

Local recurring processes: the Kanto server, the Hermes gateway it starts, the
five-minute health check, and, while it is running, the agents' virtual machine
(a `limactl` host process).

## 7. Back up and restore

```sh
scripts/kano-backup.sh                 # writes ~/.kanobot/backups/kano-backup-<time>.tar.gz
scripts/kano-backup.sh /Volumes/Disk   # or to another folder
scripts/kano-restore.sh <file>         # stops the service, restores, starts it again
```

A backup holds Kanto Bot's database, uploaded files, agent workspaces, and each
agent's Hermes profile (conversations, personality, schedules, skills, memory
files). It is safe to take while Kanto Bot is running. The 5 newest
are kept in `~/.kanobot/backups`: once a new one is written and read back, older
ones are removed. `KANO_BACKUPS_KEEP=10` in front of the command keeps ten, `0`
keeps all. Backups in a folder you name yourself are never removed.

Not in a backup:

- **Secrets.** They are in the macOS Keychain under the service name `kanobot`.
  Time Machine covers the Keychain; otherwise re-enter keys after restoring on a
  new Mac. Provider sign-ins done with `kano-hermes auth` are kept by Hermes in its
  own files; if a provider asks you to sign in again after a restore, repeat that step.
- **The agents' computer** (`~/.kanobot/vm`): a virtual machine's disk. Documents
  agents saved in Kanto Bot are in the backup; files left only inside the machine
  are not. On a new Mac, set the computer up again (section 4).
- **The Hermes program and its Python toolchain.** These live in
  `~/.kanobot/hermes-agent` and in `tools`, `installs` and `cache` inside
  `~/.kanobot/hermes` (the Hermes home, which is why that folder is large). They
  are rebuilt by `scripts/install-hermes.sh` and on Hermes's first start.

A restore never deletes: what was there is moved to
`~/.kanobot/pre-restore-<time>/`. To move to a new Mac: set up as in section 1,
copy a backup across, run `kano-restore.sh`, then add keys again.

## 8. Upgrade

**Kanto Bot:**

```sh
scripts/kano-backup.sh
cd <repo> && git pull
npm ci && npm run build
scripts/kano-service.sh restart
```

**Hermes** (deliberate, not automatic: Kanto Bot is tested against one release):

1. `scripts/kano-backup.sh`
2. Edit `scripts/hermes-pin.env`: set `HERMES_PIN_TAG` to the new stable tag
   (plain `vX.Y.Z`, not a canary or rc) and `HERMES_PIN_COMMIT` to its commit.
3. `scripts/kano-service.sh stop`, then `scripts/install-hermes.sh`
4. `npm test && npm run test:integration && npm run test:browser`
   (and `npm run test:vm` if you use the computer on this Mac)
   The integration suite drives the real new Hermes; fix anything it reports
   before going on. The places that depend on Hermes are `server/src/hermes/`
   and `hermes-plugin/kano-bridge/`.
5. `scripts/kano-service.sh start`, then check Settings → Runtime shows the new
   version and "matches pinned".

To go back, restore the two pin lines, run `install-hermes.sh` again, and if needed
`kano-restore.sh` the backup from step 1.

## 9. If another Hermes is already on the Mac

Kanto Bot does not use or change `~/.hermes`. Settings → Runtime → "Another Hermes
on this Mac" reports what is there. If it holds memory notes you can import them:
Kanto Bot first makes a backup archive of that folder in `~/.kanobot/backups`,
then copies the notes in as facts for you to review. Sessions, settings and
credentials are not copied, and whether that installation works is not checked.

## 10. Tests

| Command | What it does |
|---|---|
| `npm test` | 9 unit tests of the pure pieces (approval hashing, redaction, routing, dates, key names for the computer) |
| `npm run test:integration` | 36 checks against the real pinned Hermes, with a scripted stand-in model |
| `npm run test:browser` | 27 checks in Chrome at desktop, in-between and iPhone sizes; also writes `docs/screenshots/` |
| `npm run test:vm` | 8 checks that drive the real local computer through Kanto Bot: tools, isolation, the screen relay, Take control, queueing, shut down and restart |

The integration and browser suites start their own throwaway Kanto Bot in a
temporary folder on other ports. They do not touch `~/.kanobot` data, the
Keychain, the agents' computer or any outside account. `test:vm` is the exception:
it uses the real virtual machine (it does not create or delete it), so stop the
service first (`scripts/kano-service.sh stop`) and start it again afterwards.

## 11. Troubleshooting

| Symptom | Look at |
|---|---|
| "Kanto Bot is not answering" in the browser | `scripts/kano-service.sh status`, then `logs` |
| Agents do not reply | Settings → Runtime: is the gateway running, is the agent reachable, does it have a model that is signed in |
| An agent seems out of step with its settings | Its settings → Tools → Rewrite Hermes profile |
| Gateway keeps restarting | `~/.kanobot/logs/hermes-gateway.log` |
| Voice will not start | Needs HTTPS or localhost, the microphone permission, and an xAI or OpenAI key (Settings → Platform). The agent's voice decides which provider is used |
| The Computer tab says "Problem" | Section 4, "If something is wrong" |
| Connected apps says it is not switched on | Add the Composio developer key under Settings → Platform |
| Health check keeps restarting it | `~/.kanobot/logs/health.log` |
