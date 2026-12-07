import { z } from 'zod';
import { saveAttachmentBuffer } from '../attachments.js';
import { appendRow, patchRow } from '../chats.js';
import { db } from '../db.js';
import type { MessageBody, RichItem } from '../types.js';
import { synthesizeSpeech } from '../voice.js';
import { defineTool } from './registry.js';

/**
 * How an agent presents things beyond text: rich cards (products, flights, hotels, calendar events),
 * an emoji reaction to the owner's message, and a spoken voice memo. Everything shown is validated
 * here; the apps render these as typed cards and never run model-written markup.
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
    appendRow(ctx.chat.id, 'card', { type: 'card', card: 'items', kind: a.kind, ...(a.title ? { title: a.title } : {}), items });
    return { result: { shown_as_cards: items.length, kind: a.kind, note: 'The owner can see these cards; refer to them briefly instead of repeating every detail.' } };
  },
});

const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[‍️\u{1f3fb}-\u{1f3ff}#*0-9⃣])+$/u;
defineTool({
  name: 'react_with_emoji',
  description: 'React to the owner\'s latest message with a single emoji (for example 👍 ❤️ 😂 🎉 👀 ✅), the way a person would. Good for acknowledgements that need no reply. One reaction per message; a new one replaces yours.',
  schema: z.object({ emoji: z.string().trim().min(1).max(16).refine((e) => EMOJI.test(e), 'one emoji') }),
  activity: (a) => ({ kind: 'working', text: `Reacting ${a.emoji}` }),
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
    });
    return { result: { sent: true, transcript: clip(a.text, 200) } };
  },
});
