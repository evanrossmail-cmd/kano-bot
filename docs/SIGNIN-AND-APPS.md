# Sign-in and connected apps

Kanto Bot has one local owner. Existing passphrase access, chats, settings, agents,
Hermes profiles and local Linux computers remain available. Google sign-in is an
additional way to prove you are that owner; it never grants access to Gmail or
any other app. Composio supplies app authentication and tools behind Kanto Bot's
Connected apps screen, not Kanto Bot's identity.

For a forgotten passphrase, follow the [Gmail recovery guide](PASSPHRASE-RECOVERY.md).
The workspace Mac can verify an inbox independently of Google sign-in and connected apps.

## Complete this installation

As checked on 16 November 2026, neither the Google sign-in client nor the Composio
project key is configured on this Mac. Enter secrets in the local app, not in a
coding prompt. Open **http://localhost:8787** and use your existing passphrase.
The welcome guide may be skipped and reopened under **Settings → Account**.

### 1. Enable Google sign-in (optional; passphrase continues to work)

1. At [Google Auth Platform](https://console.cloud.google.com/auth/clients),
   select or create a Google Cloud project. Complete Branding and Audience for
   the consent screen. If Google requires test users for the chosen audience,
   add the Google account you will link.
2. Create an OAuth client of type **Web application**. Register these exact
   **Authorised redirect URIs** for the default local installation:
   - `http://localhost:8787/api/auth/google/callback`
   - `http://127.0.0.1:8787/api/auth/google/callback`
3. In Kanto Bot, **Settings → Account → Ways to sign in**, enter the client's
   **Client ID** and **Client secret**. Click **Save** and confirm your existing
   Kanto Bot passphrase. The client secret goes into the macOS login Keychain
   (service `kanobot`, account `signin/GOOGLE_CLIENT_SECRET`); the nonsecret
   client ID is stored in Kanto Bot settings. No Google environment variables
   are required.
4. Click **Link my Google account**, confirm the passphrase and select your
   Google account. This deliberately links it to your existing local owner.
   Only `openid email profile` are requested. No Gmail API, Gmail-reading
   permission or Composio account connection is needed to establish identity.
5. Sign out, select **Continue with Google**, and confirm the same chats and
   agents return. The session is held in an HttpOnly, SameSite cookie, renewed
   for 30 days while used; HTTPS sessions use a Secure cookie. An unlinked
   Google account cannot sign in. The passphrase remains a recovery method.

For iPhone access, use the existing Tailscale HTTPS setup in
[OPERATIONS.md](OPERATIONS.md). Set the supported `KANO_PUBLIC_URL` in
`~/.kanobot/kano.env` to that private HTTPS origin and restart. Add its exact
`/api/auth/google/callback` URI in Google as well. Settings → Account lists the
actual callback URIs for this installation; its **Allow this address** action
can register an additional HTTPS origin locally. This does not register it at
Google: add the displayed URI there too. No browser JavaScript OAuth client or
Authorised JavaScript origin is used by this server-side code flow.

### 2. Enable connected apps

1. Open [Composio's dashboard](https://dashboard.composio.dev), select your
   project in **Platform**, and obtain its project API key (`ak_…`) from
   **Settings → API Keys**. The **For You / Connect → Sessions & API Key**
   page provides a consumer key (`ck_…`) for MCP clients; that key cannot
   authenticate Kanto Bot's developer API calls.
2. In Kanto Bot, open **Settings → Platform → Connected apps**, enter that key
   and save it. The welcome guide's **Your apps** step offers the same setup.
   It is the server's `COMPOSIO_API_KEY`, stored through the existing Keychain
   mechanism as `integration/COMPOSIO_API_KEY`. Do not add it to Vite variables
   or web source. The UI returns only configuration status, never the key.
3. Open **Settings → Connected apps**. Names, icons and supported authentication
   methods come from the service catalogue. Click **Connect** on an app you
   want. A Composio-hosted flow handles that app's additional consent. Its
   provider/Composio branding may appear on the external consent page.
4. Return to Kanto Bot. The server verifies the exact connected account against
   the authenticated owner's stable user ID before marking it connected.
   Select which agents may use it. Connecting from Settings grants none by
   default; signing into Kanto Bot itself connects no apps.
5. Ask an authorised agent to use the app. Hermes remains the execution harness;
   per-agent grants and action approvals are enforced before tool execution.
   If an agent asks for a missing app with a chat card, connecting from that
   card grants that agent access and queues the interrupted task to continue.
   A failed continuation offers an explicit retry; it does not report success.

**Required auth configuration IDs:** none for the supported managed-auth flow.
Kanto Bot uses `composio.create(ownerUid, { manageConnections: false })` and
`session.authorize(toolkit, { callbackUrl })`. The session uses Composio-managed
credentials where supported. There is no ID to invent or paste into Kanto Bot.

**Required app OAuth client credentials:** none for those managed integrations.
The Google client in step 1 is solely for Kanto Bot identity, not Gmail or
Calendar. Apps that require your own developer OAuth application are marked
**Developer app required**; this version does not provide a custom auth-config
mapping UI for them. Use a supported managed integration for the finished flow.

**Composio callback:** Kanto Bot sends the chosen app origin followed by
`/api/connections/callback?attempt=<server-generated-id>`. For localhost the
origin is `http://localhost:8787`. Do not copy a sample attempt ID into a provider
console. Composio owns the provider OAuth callback for its managed credentials;
this URL is the return to Kanto Bot after that flow. Keep the browser able to
reach the selected local/Tailscale origin. The callback needs an authenticated
Kanto Bot session; if it expired, sign back in and use **Check now**.

### 3. Add a model if needed

In the agent's settings → **Model**, configure its provider through the existing
Hermes flow. Google app sign-in and Composio do not supply model access. Live
voice additionally requires an xAI or OpenAI key under **Settings → Platform**.

## Migration and backup

Before adding the owner ID and identity tables, the server snapshots an existing
SQLite database into `~/.kanobot/backups/kano-db-before-signin-<timestamp>.db`
using SQLite's consistent-copy mechanism. The upgrade guide is shown once.
A full app backup was also made before the refinements were applied:
`~/.kanobot/backups/kano-backup-20261115-211631.tar.gz`. It includes app data and
Hermes profiles, but excludes Keychain secrets, the Hermes installation and the
VM disk; those exclusions are unchanged and documented in OPERATIONS.md.

The owner ID is stable across email/name changes. Existing installations that
have a saved Composio session retain the legacy `kano-owner` mapping so their
connections remain reachable. Linking Google changes the sign-in method, not
ownership or any chat, agent or computer record. No automatic Google account
creation or email-based ownership match is allowed.

## Why this differs from the reference clone

The inspected [clone's routes](https://github.com/nickvasilescu/grokbot-clone/blob/7ee6a7ed8464311dbb467bb9ee7c76d9286e56be/server/src/routes.ts)
start a Gmail connection as a Google-login shortcut and read the Gmail profile
email to establish identity. The README's smooth sign-in description does not
make that a general identity-provider integration. The clone's own
[implementation notes](https://github.com/nickvasilescu/grokbot-clone/blob/7ee6a7ed8464311dbb467bb9ee7c76d9286e56be/docs/xai-and-composio.md)
recommend separating OIDC identity from app access. Kanto Bot follows that
recommendation with `openid-client`, PKCE, nonce, state, a browser-bound flow and
validated provider subject IDs.

The implementation follows Composio's current
[session-based authentication guidance](https://docs.composio.dev/docs/authentication/manually-authenticating),
including application-owned connection UI and server verification of callbacks.
Its [direct-tools authentication guidance](https://docs.composio.dev/docs/tools-direct/authenticating-tools)
also describes custom auth configs; those legacy/direct configuration steps
are not prerequisites for Kanto Bot's supported managed session flow.
[Google's OIDC documentation](https://developers.google.com/identity/openid-connect/openid-connect)
defines the separate identity scopes, redirect registration and subject checks.

## Verification and limits

The 15 sign-in/connection integration checks use the real Kanto Bot and Hermes
with local, explicitly labelled Google OIDC and Composio stand-ins. They exercise
identity-only scopes, browser binding, callback replay refusal, wrong-account
refusal, persistent sessions, owner-scoped connection checks, per-agent access,
chat continuation, secret redaction and preservation of old data during upgrade.
They do not constitute a live Google or Composio verification. Complete the local
setup above to perform that check with your actual accounts.

Browser evidence and the animation tour are indexed in
[REFINEMENT.md](REFINEMENT.md). Development simulations are isolated from normal
operation; no configured/connected/speaking success is invented in the live app.

### Wrong key type (401)

A key from **For You / Connect → Settings → Sessions & API Key** starts
with `ck_` and authenticates MCP consumer sessions. Kanto Bot needs a **Platform
project API key**, normally starting `ak_`. Switch to **Platform**, choose the
project, then **Settings → API Keys**. Replace the stored key in **Kanto Bot →
Settings → Platform → Connected apps → Replace key**, then use **Check now**.
Do not regenerate the consumer key for this issue; it is a different credential.
See Composio’s [consumer/project boundary guide](https://docs.composio.dev/kb/guide/consumer-project-boundaries-and-auth-selection)
and [Platform navigation guide](https://docs.composio.dev/kb/guide/dashboard-project-settings-navigation).
