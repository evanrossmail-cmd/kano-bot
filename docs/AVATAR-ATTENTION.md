# Neutral surfaces and attentive avatars

16 November 2026. Existing app, data, agent identities, Hermes and Linux computers retained.

## Cause of the eyes

`web/src/avatar/state.ts` previously returned `resting` when the latest chat
activity was over 30 minutes old. `Avatar.tsx` drew curved closed eyes for that
state (also for paused/offline). This was a deterministic inactivity rule, not
shape-specific artwork or random selection. The seven named agents in the local
database all reported `ready` during investigation. Computer power was not used
in this mapping.

Available idle agents now return `idle` regardless of chat age. Paused agents
keep open eyes and their pause indicator. Only a genuine unavailable state uses
the offline face and badge. Shared runtime state still drives working, listening,
speaking and approvals. Blinks last approximately 0.2 seconds in a 9.7-second
cycle and return to open; hidden and reduced-motion portraits stop animations.

## Implementation

- Shared surfaces use neutral charcoal lightness steps in dark mode and clean
  off-whites in light mode. Agent accent fills are retained. Composer placeholder
  uses secondary text contrast, with a neutral surface, thin border, restrained
  elevation and a keyboard focus outline. Settings, menus, dialogs and cards use
  the same tokens.
- The floating chat header has a 64px character over a small name label and
  chevron. On narrow screens the character is 48px. The whole button continues
  to toggle the agent panel and remains centred over the conversation.
- `useAttention.ts` handles local pointer coordinates imperatively, batching
  pointer writes into animation frames without React/store updates. Bounded
  turns and gaze, softened highlight movement and a small ground-shadow shift
  are on separate SVG groups. Labels, badges and layout do not move.
- The central header observes the existing streaming message renderer. It reads
  the last rendered text character with a DOM Range, at most once per 100ms,
  including scroll and resize notifications. It follows visible wrapped text;
  an offscreen endpoint produces a general downward gaze. It never scrolls.
  Hover takes priority; leaving resumes streaming gaze. Completion/cancellation
  resets it. Other portraits do not track text elsewhere on the page.
- Gaze, character posture and blink transforms have separate owners. Pointer
  and response attention suppress idle reading/glance loops, while brief blinks
  remain independent. Touch pointers never drive tracking; active touches have
  a small settling response. Reduced motion disables both tracking and gestures.

No Grok Bot reference recording was available in this handoff; the movement
implements the written specification, without claiming an exact reproduction.

## Evidence

[Matched before/after comparison](screenshots/attention/review.html): 1440×900
captures of populated/empty chats in both themes. The before/after folders each
also include settings, menus, dialogs, tabs and phone layouts (42 captures).
[Pointer, blink and streaming recording](screenshots/attention/pointer-and-streaming.webm)
uses an isolated installation with real Hermes and explicitly scripted model
replies. It does not involve the owner's data or accounts.

Build and type checks pass; 15 unit tests and the 27 existing browser regression
checks pass. The dedicated `tests/browser/attention.mjs` checks all twelve
shapes, gaze bounds and return, brief blinks, stable labels and badges, sidebar
and profile clicks, short/long wrapped streaming replies, hover override/resume,
manual scroll preservation, panel opening, resizing, cancellation, reduced
motion and touch. Its result is `screenshots/attention/checks.json`.

A backup was created at
`~/.kanobot/backups/kano-backup-20261116-194606.tar.gz`. As before, it excludes
Keychain secrets and VM disks. This update changes web presentation only; no data
migration, secret replacement or VM restart is needed. Refresh the existing app
to load the new build.
