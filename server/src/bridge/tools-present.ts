import { z } from 'zod';
import { getAttachment, saveAttachmentBuffer } from '../attachments.js';
import { appendRow, patchRow } from '../chats.js';
import { recordArtifact } from '../apps.js';
import { db } from '../db.js';
import { extractFileContent } from '../file-extract.js';
import { newId } from '../lib/ids.js';
import { notify } from '../notifications.js';
import type { MessageBody, RichItem } from '../types.js';
import { writeVaultNote } from '../vault-notes.js';
import { synthesizeSpeech } from '../voice.js';
import { defineTool, isRoutineCtx } from './registry.js';

/**
 * How an agent presents things beyond text: rich cards (products, flights, hotels, calendar events),
 * interactive sandboxed artifacts (HTML, SVG, charts, sortable tables), emoji reactions,
 * spoken voice memos, desktop notifications, and rich attachment inspection.
 */
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const httpUrl = z.string().trim().max(2000).refine((u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:'; } catch { return false; } }, 'must be an http(s) link');
const short = (n: number) => z.string().trim().min(1).max(n);

const item = z.object({
  title: short(160).describe('Product name, flight summary (e.g. "London → Lisbon"), hotel name, or event title'),
  url: httpUrl.optional().describe('Where the owner can see or book it'),
  image: httpUrl.optional().describe('A real image URL from the source page (products and hotels)'),
  detail: z.string().trim().max(400).optional().describe('One short line of useful detail'),
  price: short(40).optional().describe('As shown by the source, with currency, e.g. "£129" or "$84/night"'),
  rating: z.number().min(0).max(5).optional(),
  reviews: z.number().int().min(0).max(100_000_000).optional(),
  store: short(80).optional().describe('product: the shop'),
  airline: short(80).optional(), flightNumber: short(20).optional(),
  from: short(80).optional().describe('flight: departure airport or city'), to: short(80).optional().describe('flight: arrival airport or city'),
  depart: short(40).optional().describe('flight: departure date/time'), arrive: short(40).optional().describe('flight: arrival date/time'),
  duration: short(30).optional(), stops: z.number().int().min(0).max(5).optional(),
  location: short(120).optional().describe('hotel or event location'), checkIn: short(40).optional(), checkOut: short(40).optional(),
  start: short(60).optional().describe('event: start date/time'), end: short(60).optional().describe('event: end date/time'),
  allDay: z.boolean().optional(), calendar: short(60).optional(),
}).strict();

defineTool({
  name: 'show_cards',
  description:
    'Show products, flights, hotels or calendar events as rich cards the owner can scan and tap (image, price, rating, times, link). '
    + 'Use only real details you found with your tools or were given; never invent prices, times, ratings, images or links. Up to 8 items; one kind per call.',
  schema: z.object({
    kind: z.enum(['product', 'flight', 'hotel', 'event']),
    title: z.string().trim().max(120).optional().describe('Optional heading, e.g. "Flights to Lisbon on 12 March"'),
    items: z.array(item).min(1).max(8),
  }).superRefine((a, ctx) => {
    a.items.forEach((it, i) => {
      if (a.kind === 'flight' && !(it.from && it.to && it.depart)) ctx.addIssue({ code: 'custom', path: ['items', i], message: 'a flight needs from, to and depart' });
      if (a.kind === 'event' && !it.start) ctx.addIssue({ code: 'custom', path: ['items', i], message: 'an event needs start' });
    });
  }),
  activity: (a) => ({ kind: 'writing', text: `Showing ${a.items.length} ${a.kind}${a.items.length === 1 ? '' : 's'}` }),
  handler(a, ctx) {
    const items = a.items.map((it) => Object.fromEntries(Object.entries(it).filter(([, v]) => v !== undefined && v !== '')) as unknown as RichItem);
    appendRow(ctx.chat.id, 'card', { type: 'card', card: 'items', kind: a.kind, ...(a.title ? { title: a.title } : {}), items }, isRoutineCtx(ctx) ? { unread: true } : undefined);
    return { result: { shown_as_cards: items.length, kind: a.kind, note: 'The owner can see these cards; refer to them briefly instead of repeating every detail.' } };
  },
});

defineTool({
  name: 'show_artifact',
  description:
    'Render an interactive visual artifact inline in this chat: a sortable data table, bar/line/pie chart, SVG diagram, formatted code viewer, or self-contained sandboxed HTML widget/calculator/dashboard. '
    + 'HTML artifacts run in an isolated sandbox with no network access (use inline CSS/JS only). The owner can pin an HTML artifact as a standing app. '
    + 'To change an existing artifact (especially a pinned app), pass revises with its artifactId and send the complete new version: a pinned app then updates in place. '
    + 'In HTML, window.kano may exist (always feature-detect it): await kano.state.get(key) and await kano.state.set(key, value) keep small JSON state that persists once pinned; '
    + 'await kano.ask(text) sends you a message and resolves with your final answer as text, but only works when the owner allows it for that app, so handle a rejected promise. kano.pinned tells you whether it is pinned.',
  schema: z.object({
    title: short(140).describe('Short clear title for the artifact'),
    kind: z.enum(['html', 'svg', 'table', 'chart', 'code']),
    summary: z.string().trim().max(300).optional().describe('Optional 1-line subtitle or takeaway'),
    revises: z.string().trim().max(60).optional().describe('artifactId of the earlier artifact this replaces (keeps a pinned app in sync)'),
    content: z.string().max(160_000).optional().describe('For html, svg, or code: the full self-contained markup/code'),
    language: z.string().trim().max(40).optional().describe('For code: language name (e.g. typescript, sql, python)'),
    table: z.object({
      columns: z.array(z.string().max(80)).min(1).max(20),
      rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).max(20)).max(500),
    }).optional().describe('For table: columns and rows'),
    chart: z.object({
      chartType: z.enum(['bar', 'line', 'pie']).default('bar'),
      labels: z.array(z.string().max(60)).min(1).max(60),
      values: z.array(z.number().finite()).min(1).max(60),
      unit: z.string().max(24).optional(),
    }).optional().describe('For chart: labels and numeric values'),
  }).superRefine((a, ctx) => {
    if ((a.kind === 'html' || a.kind === 'svg' || a.kind === 'code') && !a.content?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['content'], message: `${a.kind} artifact requires non-empty content` });
    }
    if (a.kind === 'table' && !a.table) {
      ctx.addIssue({ code: 'custom', path: ['table'], message: 'table artifact requires table.columns and table.rows' });
    }
    if (a.kind === 'chart') {
      if (!a.chart) ctx.addIssue({ code: 'custom', path: ['chart'], message: 'chart artifact requires chart.labels and chart.values' });
      else if (a.chart.labels.length !== a.chart.values.length) ctx.addIssue({ code: 'custom', path: ['chart'], message: 'chart labels and values must have the same length' });
    }
  }),
  activity: (a) => ({ kind: 'writing', text: `Building ${a.kind} artifact: ${clip(a.title, 48)}` }),
  handler(a, ctx) {
    const artifactId = newId('art');
    const revises = a.revises && /^art_[\w-]{1,56}$/.test(a.revises) ? a.revises : undefined;
    const row = appendRow(ctx.chat.id, 'card', {
      type: 'card',
      card: 'artifact',
      artifactId,
      title: a.title,
      kind: a.kind,
      content: a.content ?? '',
      ...(a.summary ? { summary: a.summary } : {}),
      ...(a.language ? { language: a.language } : {}),
      ...(a.table ? { table: a.table } : {}),
      ...(a.chart ? { chart: a.chart } : {}),
      ...(revises ? { revises } : {}),
    }, isRoutineCtx(ctx) ? { unread: true } : undefined);
    const app = recordArtifact(ctx.chat.id, row.seq, artifactId, revises);
    return { result: { shown: true, artifactId, kind: a.kind, title: a.title, ...(app ? { updatedPinnedApp: { appId: app.id, version: app.version } } : {}), note: app ? `The pinned app "${app.title}" now shows this version (${app.version}). Summarize the change briefly.` : 'The interactive artifact is now displayed in chat. Summarize it briefly without repeating raw HTML or tables.' } };
  },
});

defineTool({
  name: 'send_notification',
  description:
    'Send a real desktop / macOS notification to the owner (and add it to their attention tray). '
    + 'Use for time-sensitive alerts, finished background tasks, routine findings, or reminders the owner asked to be notified about.',
  schema: z.object({
    title: z.string().trim().min(1).max(100).describe('Short notification headline'),
    body: z.string().trim().min(1).max(360).describe('Concise notification message'),
    priority: z.enum(['low', 'normal', 'high']).default('normal').describe('Use high only for urgent alerts that should bypass quiet hours'),
  }),
  activity: (a) => ({ kind: 'messaging', text: `Notifying owner: ${clip(a.title, 48)}` }),
  handler(a, ctx) {
    const item = notify({
      kind: 'agent',
      title: `${ctx.agent.name}: ${a.title}`,
      text: a.body,
      priority: a.priority,
      agentId: ctx.agent.id,
      chatId: ctx.chat.id,
    });
    return { result: { sent: true, id: item.id, priority: item.priority } };
  },
});

defineTool({
  name: 'inspect_attachment',
  description:
    'Read and extract structured text from a chat attachment (PDF, DOCX, XLSX, CSV/TSV, RTF, JSON, or text) by its attachment ID (e.g. "att_..."), '
    + 'optionally saving the extracted text directly into the Second Brain Knowledge Vault.',
  schema: z.object({
    attachment_id: z.string().trim().min(1).max(120).describe('Attachment id such as att_xxx (with or without leading "attachment:")'),
    offset: z.number().int().min(0).default(0).describe('Optional character offset for reading large files in chunks'),
    max_chars: z.number().int().min(500).max(120_000).default(40_000),
    save_to_vault_path: z.string().trim().max(200).optional().describe('Optional Knowledge Vault path (e.g. "Inbox/report.md") to save extracted content'),
  }),
  activity: (a) => ({ kind: 'researching', text: `Inspecting attachment ${a.attachment_id}` }),
  handler(a, ctx) {
    const cleanId = a.attachment_id.replace(/^attachment:/, '');
    const att = getAttachment(cleanId);
    if (!att) return { result: { error: `Attachment "${cleanId}" not found.` } };
    const extracted = extractFileContent(att.path, att.name, att.mime, a.offset + a.max_chars);
    const slice = extracted.text.slice(a.offset, a.offset + a.max_chars);
    let savedPath: string | null = null;
    if (a.save_to_vault_path && extracted.ok) {
      const target = a.save_to_vault_path.endsWith('.md') ? a.save_to_vault_path : `${a.save_to_vault_path}.md`;
      const md = `# ${att.name}\n\n> Extracted from attachment \`${att.id}\` (${extracted.summary})\n\n${slice}`;
      const note = writeVaultNote(target, md, ctx.actor, { reason: `Imported from attachment ${att.name}`, runId: ctx.run?.id, chatId: ctx.chat.id });
      savedPath = note.path;
    }
    return {
      result: {
        id: att.id,
        name: att.name,
        mime: att.mime,
        size: att.size,
        format: extracted.format,
        summary: extracted.summary,
        ok: extracted.ok,
        offset: a.offset,
        returnedChars: slice.length,
        truncated: extracted.truncated || a.offset + a.max_chars < extracted.text.length,
        savedToVault: savedPath,
        text: slice,
      },
    };
  },
});

const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[‍️\u{1f3fb}-\u{1f3ff}#*0-9⃣])+$/u;
defineTool({
  name: 'react_with_emoji',
  description: 'React to the owner\'s latest message with a single emoji (for example 👍 ❤️ 😂 🎉 👀 ✅), the way a person would. Good for acknowledgements that need no reply. One reaction per message; a new one replaces yours.',
  schema: z.object({ emoji: z.string().trim().min(1).max(16).refine((e) => EMOJI.test(e), 'one emoji') }),
  activity: (a) => ({ kind: 'working', text: a?.emoji ? `Reacting ${a.emoji}` : 'Reacting' }),
  handler(a, ctx) {
    const pick = (sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as { seq: number } | undefined;
    const target = (ctx.run ? pick("SELECT seq FROM rows WHERE chat_id=? AND kind='message' AND json_extract(body,'$.role')='user' AND json_extract(body,'$.runId')=? ORDER BY seq DESC LIMIT 1", ctx.chat.id, ctx.run.id) : undefined)
      ?? pick("SELECT seq FROM rows WHERE chat_id=? AND kind='message' AND json_extract(body,'$.role')='user' ORDER BY seq DESC LIMIT 1", ctx.chat.id);
    if (!target) return { result: { error: 'There is no message from the owner here to react to.' } };
    patchRow<MessageBody>(ctx.chat.id, target.seq, (m) => (m.type !== 'message' ? m : { ...m, reactions: [...(m.reactions ?? []).filter((r) => r.by !== ctx.agent.id), { emoji: a.emoji, by: ctx.agent.id }] }));
    return { result: { reacted: a.emoji } };
  },
});

defineTool({
  name: 'send_voice_memo',
  description: 'Send the owner a short spoken voice memo in your own voice, with its transcript. Use when the owner asks to hear something or for audio. Keep it under about a minute of speech; afterwards reply briefly rather than repeating the memo.',
  schema: z.object({ text: z.string().trim().min(1).max(1500).describe('Exactly what to say, written to be spoken (no markdown)') }),
  activity: () => ({ kind: 'speaking', text: 'Recording a voice memo' }),
  async handler(a, ctx) {
    let audio: Buffer;
    try { audio = await synthesizeSpeech(ctx.agent, a.text); }
    catch (e: any) { return { result: { error: String(e?.message ?? e), ...(e?.need ? { need: e.need } : {}) } }; }
    const att = saveAttachmentBuffer(ctx.chat.id, `Voice memo from ${ctx.agent.name}.mp3`, audio, 'audio/mpeg');
    const shared = ctx.chat.kind === 'team' || ctx.chat.kind === 'group';
    appendRow(ctx.chat.id, 'message', {
      type: 'message', role: 'assistant', text: a.text, voice: true, attachments: [att],
      ...(ctx.run ? { runId: ctx.run.id } : {}), ...(shared ? { from: { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name } } : {}),
    }, isRoutineCtx(ctx) ? { unread: true } : undefined);
    return { result: { sent: true, transcript: clip(a.text, 200) } };
  },
});
