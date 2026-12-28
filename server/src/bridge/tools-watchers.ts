import { z } from 'zod';
import { clip } from '../activity.js';
import {
  checkWatcherNow,
  createWatcher,
  deleteWatcher,
  listWatcherEvents,
  listWatchers,
} from '../watchers.js';
import { defineTool } from './registry.js';

defineTool({
  name: 'list_watchers',
  description: 'List active Web and Local Folder Watchers configured in Kanto, along with recent change events.',
  schema: z.object({
    include_events: z.boolean().optional(),
  }),
  activity: () => ({ kind: 'researching', text: 'Listing watchers' }),
  handler(a) {
    const watchers = listWatchers();
    return {
      result: {
        count: watchers.length,
        watchers: watchers.map(({ lastSnapshot: _snap, ...rest }) => rest),
        ...(a.include_events ? { recentEvents: listWatcherEvents(undefined, 15) } : {}),
      },
    };
  },
});

defineTool({
  name: 'create_watcher',
  description:
    'Create a stateful Web or Local Folder Watcher that monitors a URL (diffing changes or watching prices/keywords) or a local Mac folder (e.g. ~/Downloads) and only alerts or triggers an agent/playbook when something actually changes.',
  schema: z.object({
    name: z.string().min(1).max(120),
    kind: z.enum(['web', 'folder']),
    target: z.string().min(1).describe('URL for web watcher, or folder path inside ~ (e.g. ~/Downloads) for folder watcher'),
    selector: z.string().optional().describe('CSS selector for web watcher, or comma-separated extensions/patterns (e.g. *.pdf,*.csv) for folder watcher'),
    condition_type: z.enum(['any_change', 'contains', 'not_contains', 'regex', 'price_below']).optional(),
    condition_value: z.string().optional().describe('Keyword, regex, or numeric price threshold (for price_below)'),
    interval_minutes: z.number().int().min(1).max(1440).optional().describe('Check interval in minutes for web watchers (default 15)'),
    prompt: z.string().optional().describe('Optional follow-up instructions to run when triggered'),
    playbook_id: z.string().optional().describe('Optional Playbook ID to trigger instead of a prompt'),
  }),
  policy: (a) => ({
    risk: 'internal',
    facets: { kind: a.kind },
    title: `Create ${a.kind} watcher "${clip(a.name, 40)}"`,
    detail: `Watch ${a.target}${a.condition_type && a.condition_type !== 'any_change' ? ` (${a.condition_type}: ${a.condition_value ?? ''})` : ''}`,
    payload: a,
  }),
  activity: (a) => ({ kind: 'working', text: `Creating ${a.kind} watcher "${clip(a.name, 32)}"` }),
  async handler(a, ctx) {
    const created = createWatcher({
      name: a.name,
      kind: a.kind,
      target: a.target,
      selector: a.selector,
      conditionType: a.condition_type,
      conditionValue: a.condition_value,
      intervalSec: (a.interval_minutes ?? 15) * 60,
      agentId: ctx.agent.id,
      playbookId: a.playbook_id ?? null,
      prompt: a.prompt,
    });
    // Seed initial baseline right away for web watchers so future checks diff cleanly
    let baseline: string | undefined;
    if (created.kind === 'web') {
      const check = await checkWatcherNow(created.id);
      baseline = check.summary;
    }
    return { result: { created: true, watcher: { ...created, lastSnapshot: undefined }, baseline } };
  },
});

defineTool({
  name: 'check_watcher_now',
  description: 'Immediately run a check on an existing watcher by ID and report whether anything changed.',
  schema: z.object({
    watcher_id: z.string().min(1),
  }),
  activity: () => ({ kind: 'researching', text: 'Checking watcher' }),
  async handler(a) {
    const res = await checkWatcherNow(a.watcher_id);
    return {
      result: {
        ok: res.ok,
        changed: res.changed,
        seeded: res.seeded ?? false,
        summary: res.summary,
        diff: res.diff,
      },
    };
  },
});

defineTool({
  name: 'delete_watcher',
  description: 'Delete a watcher by ID.',
  schema: z.object({
    watcher_id: z.string().min(1),
  }),
  policy: (a) => ({
    risk: 'internal',
    title: 'Delete watcher',
    detail: `Remove watcher ${a.watcher_id}`,
    payload: a,
  }),
  activity: () => ({ kind: 'working', text: 'Deleting watcher' }),
  handler(a) {
    deleteWatcher(a.watcher_id);
    return { result: { deleted: true, watcherId: a.watcher_id } };
  },
});
