import { z } from 'zod';
import { clip } from '../activity.js';
import {
  getMacosNativeSettings,
  isMacosCapabilityEnabled,
  macActiveContext,
  macCalendarCreate,
  macCalendarList,
  macClipboardRead,
  macClipboardWrite,
  macContactsSearch,
  macFinderList,
  macFinderMove,
  macFinderReveal,
  macListShortcuts,
  macMailRead,
  macMailSearch,
  macNotesCreate,
  macNotesSearch,
  macRemindersComplete,
  macRemindersCreate,
  macRemindersList,
  macRunShortcut,
  macSpotlightSearch,
} from '../macos-native.js';
import { defineTool } from './registry.js';

defineTool({
  name: 'mac_calendar_list',
  description: 'List upcoming events from Apple Calendar on this Mac.',
  schema: z.object({
    days_ahead: z.number().int().min(1).max(60).optional().describe('Number of days ahead to fetch (default 7)'),
  }),
  available: () => isMacosCapabilityEnabled('calendar'),
  activity: (a) => ({ kind: 'researching', text: `Checking Apple Calendar (${a.days_ahead ?? 7}d)` }),
  async handler(a) {
    const events = await macCalendarList(a.days_ahead ?? 7);
    return { result: { count: events.length, events } };
  },
});

defineTool({
  name: 'mac_calendar_create',
  description: 'Create an event in Apple Calendar on this Mac.',
  schema: z.object({
    title: z.string().min(1),
    start_iso: z.string().min(1).describe('ISO-8601 start date/time, e.g. 2026-05-01T14:00:00Z'),
    end_iso: z.string().optional().describe('ISO-8601 end date/time (defaults to +1 hour)'),
    calendar: z.string().optional().describe('Target calendar name'),
    location: z.string().optional(),
    notes: z.string().optional(),
  }),
  available: () => isMacosCapabilityEnabled('calendar'),
  policy: (a) => ({
    risk: 'external-send',
    facets: { calendar: a.calendar ?? 'default' },
    title: `Add Apple Calendar event "${clip(a.title, 48)}"`,
    detail: `${a.start_iso}${a.end_iso ? ` → ${a.end_iso}` : ''}${a.location ? ` @ ${a.location}` : ''}`,
    payload: a,
  }),
  activity: (a) => ({ kind: 'working', text: `Creating calendar event "${clip(a.title, 36)}"` }),
  async handler(a) {
    return {
      result: await macCalendarCreate({
        title: a.title,
        startIso: a.start_iso,
        endIso: a.end_iso,
        calendar: a.calendar,
        location: a.location,
        notes: a.notes,
      }),
    };
  },
});

defineTool({
  name: 'mac_reminders_list',
  description: 'List open (or completed) reminders from Apple Reminders on this Mac.',
  schema: z.object({
    list_name: z.string().optional(),
    include_completed: z.boolean().optional(),
  }),
  available: () => isMacosCapabilityEnabled('reminders'),
  activity: () => ({ kind: 'researching', text: 'Checking Apple Reminders' }),
  async handler(a) {
    const reminders = await macRemindersList({ listName: a.list_name, includeCompleted: a.include_completed });
    return { result: { count: reminders.length, reminders } };
  },
});

defineTool({
  name: 'mac_reminders_create',
  description: 'Create a reminder in Apple Reminders on this Mac.',
  schema: z.object({
    title: z.string().min(1),
    list_name: z.string().optional(),
    due_iso: z.string().optional().describe('Optional ISO-8601 due date/time'),
    notes: z.string().optional(),
  }),
  available: () => isMacosCapabilityEnabled('reminders'),
  policy: (a) => ({
    risk: 'internal',
    facets: { list: a.list_name ?? 'default' },
    title: `Create Apple Reminder "${clip(a.title, 48)}"`,
    detail: a.due_iso ? `Due ${a.due_iso}` : 'No due date',
    payload: a,
  }),
  activity: (a) => ({ kind: 'working', text: `Creating reminder "${clip(a.title, 36)}"` }),
  async handler(a) {
    return {
      result: await macRemindersCreate({
        title: a.title,
        listName: a.list_name,
        dueIso: a.due_iso,
        notes: a.notes,
      }),
    };
  },
});

defineTool({
  name: 'mac_reminders_complete',
  description: 'Mark an open Apple Reminder as completed by title.',
  schema: z.object({
    title: z.string().min(1),
    list_name: z.string().optional(),
  }),
  available: () => isMacosCapabilityEnabled('reminders'),
  policy: (a) => ({
    risk: 'internal',
    title: `Complete Apple Reminder "${clip(a.title, 48)}"`,
    detail: a.list_name ? `List: ${a.list_name}` : 'Search all reminder lists',
    payload: a,
  }),
  activity: (a) => ({ kind: 'working', text: `Completing reminder "${clip(a.title, 36)}"` }),
  async handler(a) {
    return { result: await macRemindersComplete({ title: a.title, listName: a.list_name }) };
  },
});

defineTool({
  name: 'mac_notes_search',
  description: 'Search Apple Notes on this Mac by keyword.',
  schema: z.object({
    query: z.string().optional().describe('Search keyword (omit to list recent notes)'),
    limit: z.number().int().min(1).max(40).optional(),
  }),
  available: () => isMacosCapabilityEnabled('notes'),
  activity: (a) => ({ kind: 'researching', text: `Searching Apple Notes${a.query ? `: ${clip(a.query, 32)}` : ''}` }),
  async handler(a) {
    const notes = await macNotesSearch(a.query ?? '', a.limit ?? 15);
    return { result: { count: notes.length, notes } };
  },
});

defineTool({
  name: 'mac_notes_create',
  description: 'Create a new note in Apple Notes on this Mac.',
  schema: z.object({
    title: z.string().min(1),
    body: z.string().min(1),
    folder: z.string().optional(),
  }),
  available: () => isMacosCapabilityEnabled('notes'),
  policy: (a) => ({
    risk: 'internal',
    title: `Create Apple Note "${clip(a.title, 48)}"`,
    detail: clip(a.body, 220),
    payload: { title: a.title, folder: a.folder ?? null },
  }),
  activity: (a) => ({ kind: 'writing', text: `Creating Apple Note "${clip(a.title, 36)}"` }),
  async handler(a) {
    return { result: await macNotesCreate({ title: a.title, body: a.body, folder: a.folder }) };
  },
});

defineTool({
  name: 'mac_contacts_search',
  description: 'Search Apple Contacts on this Mac by name, organization, email, or phone.',
  schema: z.object({
    query: z.string().min(1),
    limit: z.number().int().min(1).max(30).optional(),
  }),
  available: () => isMacosCapabilityEnabled('contacts'),
  activity: (a) => ({ kind: 'researching', text: `Searching Apple Contacts: ${clip(a.query, 32)}` }),
  async handler(a) {
    const contacts = await macContactsSearch(a.query, a.limit ?? 15);
    return { result: { count: contacts.length, contacts } };
  },
});

defineTool({
  name: 'mac_list_shortcuts',
  description: 'List Apple Shortcuts available on this Mac.',
  schema: z.object({}),
  available: () => isMacosCapabilityEnabled('shortcuts'),
  activity: () => ({ kind: 'researching', text: 'Listing Apple Shortcuts' }),
  async handler() {
    const shortcuts = await macListShortcuts();
    return { result: { count: shortcuts.length, shortcuts } };
  },
});

defineTool({
  name: 'mac_run_shortcut',
  description: 'Run an Apple Shortcut by exact name on this Mac.',
  schema: z.object({
    name: z.string().min(1).describe('Exact name of the Apple Shortcut'),
    input: z.string().optional().describe('Optional text input piped to the shortcut'),
  }),
  available: () => isMacosCapabilityEnabled('shortcuts'),
  policy: (a) => ({
    risk: 'access',
    facets: { shortcut: a.name },
    title: `Run Apple Shortcut "${clip(a.name, 48)}"`,
    detail: a.input ? `Input: ${clip(a.input, 200)}` : 'No text input',
    payload: a,
  }),
  activity: (a) => ({ kind: 'working', text: `Running Shortcut "${clip(a.name, 36)}"` }),
  async handler(a) {
    return { result: await macRunShortcut(a.name, a.input) };
  },
});

defineTool({
  name: 'mac_clipboard_read',
  description: 'Read the current plain-text contents of this Mac\'s clipboard.',
  schema: z.object({}),
  available: () => isMacosCapabilityEnabled('clipboard'),
  activity: () => ({ kind: 'researching', text: 'Reading Mac clipboard' }),
  async handler() {
    return { result: await macClipboardRead() };
  },
});

defineTool({
  name: 'mac_clipboard_write',
  description: 'Copy text to this Mac\'s clipboard.',
  schema: z.object({
    text: z.string().min(1),
  }),
  available: () => isMacosCapabilityEnabled('clipboard'),
  policy: (a) => ({
    risk: 'internal',
    title: 'Copy text to Mac clipboard',
    detail: clip(a.text, 220),
    payload: { length: a.text.length },
  }),
  activity: () => ({ kind: 'working', text: 'Copying to Mac clipboard' }),
  async handler(a) {
    return { result: await macClipboardWrite(a.text) };
  },
});

defineTool({
  name: 'mac_spotlight_search',
  description: 'Search files on this Mac using Spotlight (mdfind), scoped inside the owner\'s home directory.',
  schema: z.object({
    query: z.string().min(1).describe('Spotlight query or filename keyword'),
    folder: z.string().optional().describe('Optional folder inside ~ to restrict search (e.g. ~/Documents, ~/Downloads)'),
    name_only: z.boolean().optional().describe('Match file names only (default false)'),
    limit: z.number().int().min(1).max(40).optional(),
  }),
  available: () => isMacosCapabilityEnabled('finder'),
  activity: (a) => ({ kind: 'researching', text: `Spotlight search: ${clip(a.query, 32)}` }),
  async handler(a) {
    const files = await macSpotlightSearch({
      query: a.query,
      folder: a.folder,
      nameOnly: a.name_only,
      limit: a.limit,
    });
    return { result: { count: files.length, files } };
  },
});

defineTool({
  name: 'mac_finder_list',
  description: 'List files in a folder inside the owner\'s home directory on this Mac (newest first).',
  schema: z.object({
    folder: z.string().optional().describe('Folder path inside ~ (default ~/Downloads)'),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  available: () => isMacosCapabilityEnabled('finder'),
  activity: (a) => ({ kind: 'researching', text: `Listing ${clip(a.folder ?? '~/Downloads', 36)}` }),
  async handler(a) {
    return { result: await macFinderList(a.folder ?? '~/Downloads', a.limit ?? 40) };
  },
});

defineTool({
  name: 'mac_finder_reveal',
  description: 'Reveal a file or folder in Finder on this Mac.',
  schema: z.object({
    path: z.string().min(1).describe('Path inside ~ to reveal in Finder'),
  }),
  available: () => isMacosCapabilityEnabled('finder'),
  activity: (a) => ({ kind: 'working', text: `Revealing ${clip(a.path, 36)} in Finder` }),
  async handler(a) {
    return { result: await macFinderReveal(a.path) };
  },
});

defineTool({
  name: 'mac_finder_move',
  description: 'Move or rename a file or folder inside the owner\'s home directory on this Mac.',
  schema: z.object({
    source: z.string().min(1).describe('Source path inside ~'),
    destination: z.string().min(1).describe('Destination path or directory inside ~'),
  }),
  available: () => isMacosCapabilityEnabled('finder'),
  policy: (a) => ({
    risk: 'internal',
    facets: { op: 'move' },
    title: `Move file in Finder`,
    detail: `${a.source} → ${a.destination}`,
    payload: a,
  }),
  activity: (a) => ({ kind: 'working', text: `Moving ${clip(a.source, 30)}` }),
  async handler(a) {
    return { result: await macFinderMove(a.source, a.destination) };
  },
});

defineTool({
  name: 'mac_mail_search',
  description: 'Search recent messages in Apple Mail on this Mac (read-only).',
  schema: z.object({
    query: z.string().optional().describe('Optional subject or sender filter'),
    mailbox: z.string().optional().describe('Optional mailbox name filter (defaults to Inbox)'),
    unread_only: z.boolean().optional(),
    limit: z.number().int().min(1).max(30).optional(),
  }),
  available: () => isMacosCapabilityEnabled('mail'),
  activity: (a) => ({ kind: 'researching', text: a.query ? `Searching Apple Mail: ${clip(a.query, 28)}` : 'Checking Apple Mail' }),
  async handler(a) {
    const messages = await macMailSearch({
      query: a.query,
      mailbox: a.mailbox,
      unreadOnly: a.unread_only,
      limit: a.limit,
    });
    return { result: { count: messages.length, messages } };
  },
});

defineTool({
  name: 'mac_mail_read',
  description: 'Read the full body of an Apple Mail message by its id (from mac_mail_search).',
  schema: z.object({
    message_id: z.string().min(1),
  }),
  available: () => isMacosCapabilityEnabled('mail'),
  activity: () => ({ kind: 'researching', text: 'Reading Apple Mail message' }),
  async handler(a) {
    return { result: await macMailRead(a.message_id) };
  },
});

defineTool({
  name: 'mac_active_context',
  description: 'Inspect what the owner currently has open on this Mac: frontmost app, active Safari/Chrome/Arc/Brave tab URL & title (and optional page text), plus clipboard preview.',
  schema: z.object({
    include_page_text: z.boolean().optional().describe('Also extract visible text from the active browser tab (default false)'),
  }),
  available: () => {
    const s = getMacosNativeSettings();
    return s.supported && s.enabled;
  },
  activity: () => ({ kind: 'researching', text: 'Reading active Mac context' }),
  async handler(a) {
    return { result: await macActiveContext(Boolean(a.include_page_text)) };
  },
});

