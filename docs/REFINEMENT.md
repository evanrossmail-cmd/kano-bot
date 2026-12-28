# Interface and connection refinement

Implemented 15–16 November 2026 in the existing Kanto Bot application.

## What changed

- Shared matte elevation tokens now distinguish the recessed conversation,
  supporting sidebar/panel, raised cards and active tabs, and floating composer
  and agent pill. Both themes use the same upper-left light direction, fine
  highlights and directional shadows. The right panel has a visible leading
  edge and casts gently into the conversation.
- One animated avatar component preserves all twelve shapes and their colours.
  Real run, tool, approval, connection and voice state determines its expression.
  Laptop/typing props appear during computer use; writing and reading gestures
  are distinct. Audio-level movement uses actual microphone/output activity.
  Preparing TTS audio is not treated as speaking. Offline is distinct from idle.
  Success is a brief event; errors remain visible with an error control.
- The larger portrait animates more richly; small portraits show the same state
  quietly. Idle motion is occasional. Hidden portraits and reduced-motion users
  do not receive gesture loops. Hover/press responses preserve the panel action.
- Panels ease in and out, raised controls respond to pointer presses, pinning
  confirms after saving, and only newly appended conversation rows enter once.
  Streaming updates and loaded history do not replay entrance animations.
- Feed, Goals, Routines and Experiments are four accessible icon buttons, with
  hover/focus tooltips and at least 44px targets. The top-left logo and wordmark
  are removed; search and add controls occupy that space.
- Google OIDC sign-in, deliberate local-owner linking and a persistent session
  are separate from native app connections. Composio manages app consent and
  tool access behind Kanto Bot. The callback verifies ownership server-side;
  connecting from a chat card can resume the requesting agent through Hermes.
  Per-agent permissions and mutating-action approvals remain in force.

## Visual evidence

[Interactive before/after comparison](screenshots/refinement/review.html)
contains matched populated and empty chats in both themes. The directories
[before](screenshots/refinement/before/) and [after](screenshots/refinement/after/)
contain 42 captures each, covering chat, cards, tabs, panels, menus, settings,
dialogs, medium-width drawers and phone layouts. Fixtures are isolated test data.
The comparison captures precede the final wording change to the test-mode banner
and the Account tab; the depth and layouts are the finished design.

- [Avatar and interaction tour](screenshots/refinement/avatar-states.webm): a
  clearly labelled development preview cycles all activity states, including
  laptop, writing, audio-level response, approval, success, error and offline.
  It demonstrates rendering, not a real service or task completing.
- [Browser sign-in and connection recording](screenshots/refinement/signin-and-connect-test.webm):
  real Kanto Bot UI with local, labelled OIDC/Composio stand-ins. No real account
  is connected. The recording includes onboarding, linking, sign-out/sign-in
  and returning from app consent.
- [Sign-in](screenshots/refinement/sign-in.png),
  [connected apps](screenshots/refinement/connected-apps-test.png), and
  [phone Account screen](screenshots/refinement/account-phone.png).

The development avatar page is `/__dev/avatars` under Vite development mode
only. Its module and simulated-event text are absent from the production build.

## Verification

| Check | Result | Scope |
|---|---|---|
| Build and server/web type checks | Passed | Production build |
| Unit tests | 12/12 | Includes activity priority, no false speaking, one-shot success and persistent errors |
| Main integration suite | 36/36 | Real pinned Hermes, isolated profiles and scripted model |
| Main browser suite | 27/27 | Chats, tabs/reorder, pinning, tooltips, keyboard, panel opening/closing, themes and mobile |
| Sign-in/connection integration suite | 15/15 | Local provider stand-ins; replay, ownership, grants, continuation, migration and secret hygiene |
| Sign-in/connection browser journey | Passed, no page errors | Link, sign in, reload session, consent popup, verified return, zero implicit grants, focus trap and phone layout |
| Reduced motion and hidden portraits | Passed in development preview | Gestures stop; no simulation in normal app |
| Local Linux computer | Running; existing desktop present | Read-only status check, no VM recreation |

Machine-readable results: `tests/integration/last-results.json`,
`tests/integration/last-results-signin.json`, `tests/browser/last-results.json`,
`tests/browser/last-results-signin.json`. The original eight real-VM tests passed
on 13 November; they were not rerun for these UI/auth changes.

Live Google, Composio and voice could not be verified without this installation's
credentials. The exact remaining values, where to obtain them, callback URLs,
where to enter them locally, and the deliberate migration/linking steps are in
[SIGNIN-AND-APPS.md](SIGNIN-AND-APPS.md). The ordinary app reports missing setup;
it never uses the test providers or development animation events.

## Applied to this Mac

The launchd service was stopped cleanly and started with the verified build on
16 November. `/api/health` reports Kanto and Hermes up in normal mode. Existing
passphrase sessions remain valid. The migration backup is
`~/.kanobot/backups/kano-db-before-signin-20261116-072549.db`.
SQLite's integrity check passed. Comparing to that snapshot showed unchanged
chats, messages, runs and connection grants; every agent field was unchanged
except its routine runtime `updated_at` timestamp. There was no active run when
the service restarted. The Linux VM and its existing desktop were left running.
