# Feed, Goals, Routines and Experiments

## Data and execution

This update is additive. `news_articles` stores the local news cache and reading flags. `settings['feed.news.preferences']` stores follows (topic/person/organisation), selected feeds, muted topics and hidden publishers; these are not personality instructions. Story feedback adjusts the topic balance; saved/read/followed flags survive refresh. Existing `feed_items` and topic research schedules remain intact. Existing goals retain `next_steps`; optional evidence and completion timestamp fields are added to each JSON step, with the normal change history. No Keychain data, chats, computer disks or agent identities are reset.

`work_conversations` maps each originating item and responsible agent to a conversation. Its persisted timeline event links back to the room. Context is resolved server-side from stored records. Explain/research/briefing actions use the ordinary Hermes run and approval path. Untrusted publisher text is explicitly reference material, not authorisation. Opening a view or reviewing an experiment does not execute a run or merge.

Routines remain Hermes cron jobs, including timezone/DST arithmetic, durable scheduling and permissions. The jobs query includes disabled entries, fixing paused routines disappearing. `live_execution` supplies genuine queued/running state and updates the shared avatar state. No click or elapsed timer implies progress. Five-second polling is limited to the visible routine view; the backend watcher still works when the browser closes. If Hermes cannot be reached, the view reports the failure instead of fabricating a status. The last result and output history come from Hermes's output files. Pending approvals are identified as agent-wide requests, not falsely attributed to a particular routine.

Experiments still run the existing isolated branch/worktree implementation and keep its cancellation, token/time limits and merge checks. The review shows the real diff and check result, then requires the existing owner confirmation. A failed check is visible and never converted into success.

## News retrieval and limits

The built-in personal RSS reader requires **no API key or new credentials**. In Feed → Personalise:

1. Choose topics, people or organisations by name. Existing goal/project names are optional, inspectable suggestions; nothing is silently followed.
2. Inspect Sources & hidden topics. Six feeds are provided: BBC World, Technology and Business; Guardian World, Science and Environment.
3. Press Refresh briefing. It retrieves only the selected public RSS feeds. The status records when it last checked and reports individual source failures. Requests are coalesced and rate-limited to one refresh per 30 seconds.
4. Save or follow individual stories. Tune this provides more/less topic feedback, topic mute, publisher hide and story hide. Hidden publishers/topics can be restored in Personalise.

Retrieval uses fixed HTTPS feed endpoints, a 12-second timeout, a 2MB response bound and no redirects. DTD/entity declarations are rejected. Only title, syndicated description (up to 420 characters), publisher, URL and publication time are stored; no publisher HTML, article scraping, image hotlinks or paywall bypass. Text-only layouts are deliberate. Sources: [BBC metadata/RSS terms](https://downloads.bbc.co.uk/usingthebbc/bbc_terms_of_use_19September2022english.pdf), [Guardian feed documentation](https://www.theguardian.com/help/feeds). These sources support personal reading; a commercial redistribution would require revisiting licensing.

Personalisation matches explicit words in titles, excerpts and feed sections, then combines freshness, read state, followed stories and explicit feedback. It is transparent keyword ranking, not semantic understanding or an exhaustive news search. Story grouping uses conservative headline overlap within three days; the reading view labels related coverage as a possible match and retains every publisher link. URL tracking parameters are removed for deduplication. Matching keywords can suggest a connection to a goal/project, explicitly labelled as a suggestion. One optional discovery is interleaved beyond main interests. Different sources remain available, but there is no claim that two publishers represent all perspectives.

Publication timestamps are not event timestamps. RSS normally does not provide event time; this is stated in the reading view. Explicit live/developing headlines, opinion URLs and older background coverage receive labels. Briefings are finite (12 stories, explicit next batch), with separate agent updates.

For broader or very specific topics, Personalise → Agent research schedules retains the existing Hermes topic research mechanism. The selected agent must have a working model and its usual supported search tools or authorised app connection. Missing access is handled by normal Hermes/setup/connection cards, with no made-up news. Built-in Composio app consent and per-agent grants are unchanged; the reader does not require Composio to be connected as an ordinary app. No additional API key is needed for RSS.

## Verification

See `docs/screenshots/rooms/checks.json` for the isolated browser run and `tests/unit/news.test.mjs` for parsing, attribution, entity rejection, duplicate preservation, grouping and preference tests. The room recording is explicitly marked as development verification: live publisher RSS, the real pinned Hermes scheduler and actual isolated git changes, with a scripted model. It is not evidence of a real-account agent task completing.

Pre-update backup: `~/.kanobot/backups/kano-backup-20261117-142025.tar.gz` (20 databases). API keys remain in macOS Keychain, outside application updates and this archive.

Verified 17 November 2026: build and TypeScript checks passed; 19 unit tests and 27 main browser regression checks passed. The dedicated room check passed with 157 grouped live-news items from BBC News and The Guardian, saved/read/followed persistence, contextual chat return links, persisted milestone evidence, a real running Hermes job and its output history, and actual passing/failing experiment alternatives followed by explicit approved adoption. Both themes and 390px layouts were captured; reduced motion was exercised; no page errors occurred. Guardian Environment was temporarily unreachable (`fetch failed`), correctly reported without replacing cached content. All test tasks and code changes were confined to a throwaway development account/repository. The original-speed demonstration is 76 seconds.
