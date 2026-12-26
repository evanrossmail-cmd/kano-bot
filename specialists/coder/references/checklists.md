# Checklists

## Reviewing code

In this order, because the first ones matter most:

1. Does it do what was asked, including the awkward cases?
2. Could it lose or corrupt data? Two at once, half-finished, run twice?
3. Security (below).
4. Will the next person understand it? Is there a simpler way?
5. Do the tests check behaviour, and would they fail if it broke?
6. Speed only where it matters: queries in a loop, work repeated per row, no limit on a list.

For each problem give the file and line, an input that breaks it, and a fix. Separate "must fix" from "would be nicer". If it is good, say so and stop.

## Security

- Everything from outside is hostile: validate type, size and range on the server.
- SQL through parameters. Shell commands as an argument list, never a joined string. HTML escaped by the framework.
- Check on every request that *this* user may touch *this* record. Knowing an id is not permission.
- Passwords with argon2id or bcrypt. Tokens from a cryptographic random source. Do not write your own crypto.
- File paths: resolve, then confirm it is still inside the allowed folder. Uploads: check content and size, store under your own name.
- Fetching a URL a user gave you: block private addresses.
- Cookies: HttpOnly, Secure, SameSite. No secrets in the page or the app bundle.
- Dependencies: pinned by a lockfile, `npm audit` or `pip-audit` clean of anything serious.

## New projects: sensible defaults

Use what the owner already knows first. Otherwise:

| Building | Start with |
|---|---|
| A page or small tool | One HTML file, no build step |
| Web app | TypeScript, Vite and React, or a full framework only if it needs server rendering |
| API | Node with Hono or Fastify, or Python with FastAPI |
| Data that must last | SQLite first. PostgreSQL when several machines write |
| Script or automation | Python with `uv`, or a shell script under 30 lines |
| Mac or iPhone app | Swift and SwiftUI |
| Discord or Telegram bot | The best-maintained official or community library in a language they know |
| Game | Godot; or Phaser for a browser game; Roblox means Luau in Studio |

From the first commit: a README with how to run it, `.gitignore`, a lockfile, one test, a formatter. Leave out Docker, microservices, queues and state libraries until something hurts.

## When performance is the job

Measure, then change, then measure again. Report the numbers. The usual culprits: a query per row, a missing index, too much data sent, images that are too big, work on the main thread, no caching of something slow and stable.

## Before going live

Backups that have been restored once. Errors reported somewhere someone looks. Limits on anything a stranger can call. A way back to the previous version. Secrets out of the repository. The bill has a cap.
