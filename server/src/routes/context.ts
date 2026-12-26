import { Hono } from 'hono';
import { agentContext, applyDraft, discardDraft, saveInstructions, startInstructionsDraft } from '../agent-context.js';
import { askFromApp, askResult, deleteApp, getApp, getAppState, listApps, pinArtifact, setAppState, updateApp } from '../apps.js';
import { buildArtifactDocument, FRAME_CSP } from '../artifact-frame.js';
import { requireOwner } from '../auth.js';
import { applySettingsProposal, discardSettingsProposal } from '../settings-agent.js';
import { getRow } from '../chats.js';
import type { CardBody } from '../types.js';
import type { Context } from 'hono';
import { agentOf, bad, body, chatOf, fail, notFound, str } from './util.js';

/** The instructions & memory drawer, and pinned artifact apps. */
export const contextApi = new Hono();
contextApi.use('*', requireOwner);

// ---------- what an agent is given ----------
contextApi.get('/agents/:id/context', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  return c.json(await agentContext(a));
});

contextApi.put('/agents/:id/context/instructions', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  const draft = b.draft && typeof b.draft === 'object' && typeof b.draft.chatId === 'string' && Number.isInteger(b.draft.seq) ? { chatId: str(b.draft.chatId, 60), seq: Number(b.draft.seq) } : undefined;
  const r = draft ? await applyDraft(draft.chatId, draft.seq, str(b.text, 40_000)) : await saveInstructions(a, str(b.text, 40_000), { baseHash: str(b.baseHash, 80) || undefined });
  return r.ok ? c.json(await agentContext(a)) : c.json({ error: r.error }, r.status);
});

contextApi.post('/agents/:id/context/draft', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  try {
    return c.json(await startInstructionsDraft(a, { source: b.source === 'folder' ? 'folder' : 'chats', folder: str(b.folder, 1000), note: str(b.note, 1000) }), 201);
  } catch (e) { return fail(c, e, 400); }
});

/** Apply or discard a drafted proposal from its card in chat. */
contextApi.post('/chats/:id/rows/:seq/instructions', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const seq = Number(c.req.param('seq'));
  const r = b.action === 'apply' ? await applyDraft(chat.id, seq, str(b.text, 40_000) || undefined) : b.action === 'discard' ? discardDraft(chat.id, seq) : { ok: false as const, error: 'unknown action', status: 400 as const };
  return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
});

/** Apply or discard a settings change an agent proposed. The change is read from the stored card, never from this request. */
contextApi.post('/chats/:id/rows/:seq/settings-change', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const seq = Number(c.req.param('seq'));
  const r = b.action === 'apply' ? await applySettingsProposal(chat.id, seq) : b.action === 'discard' ? discardSettingsProposal(chat.id, seq) : { ok: false as const, error: 'unknown action', status: 400 as const };
  return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
});

// ---------- pinned apps ----------
contextApi.get('/pinned-apps', (c) => c.json(listApps(c.req.query('agentId') || undefined)));
contextApi.get('/pinned-apps/:id', (c) => { const app = getApp(c.req.param('id')); return app ? c.json(app) : notFound(c); });

contextApi.post('/chats/:id/rows/:seq/pin', (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const r = pinArtifact(chat.id, Number(c.req.param('seq')));
  return r.ok ? c.json(r.app, 201) : c.json({ error: r.error }, r.status);
});

contextApi.patch('/pinned-apps/:id', async (c) => {
  const b = await body(c);
  const app = updateApp(c.req.param('id'), { ...(typeof b.title === 'string' ? { title: str(b.title, 140) } : {}), ...(typeof b.allowAsk === 'boolean' ? { allowAsk: b.allowAsk } : {}) });
  return app ? c.json(app) : notFound(c);
});

contextApi.delete('/pinned-apps/:id', (c) => (deleteApp(c.req.param('id')) ? c.json({ ok: true }) : notFound(c)));

contextApi.get('/pinned-apps/:id/state', (c) => {
  const r = getAppState(c.req.param('id'), c.req.query('key'));
  return r.ok ? c.json({ value: r.value }) : c.json({ error: r.error }, r.status);
});

contextApi.put('/pinned-apps/:id/state', async (c) => {
  const b = await body(c);
  if (typeof b.key !== 'string') return bad(c, 'A key is required.');
  const r = setAppState(c.req.param('id'), b.key, b.value);
  return r.ok ? c.json({ ok: true, bytes: r.bytes }) : c.json({ error: r.error }, r.status);
});

contextApi.post('/pinned-apps/:id/ask', async (c) => {
  const b = await body(c);
  const r = askFromApp(c.req.param('id'), str(b.text, 4_000));
  return r.ok ? c.json({ runId: r.runId, chatId: r.chatId }, 201) : c.json({ error: r.error }, r.status);
});

contextApi.get('/pinned-apps/:id/ask/:runId', (c) => {
  const r = askResult(c.req.param('id'), c.req.param('runId'));
  return r.ok ? c.json(r) : c.json({ error: r.error }, r.status);
});

// ---------- the documents artifacts run in (see artifact-frame.ts) ----------
const frame = (c: Context, html: string) => c.body(html, 200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': FRAME_CSP, 'cache-control': 'no-store' });

contextApi.get('/frames/artifact/:chatId/:seq', (c) => {
  const chat = chatOf(c, 'chatId');
  const card = chat ? (getRow(chat.id, Number(c.req.param('seq')))?.body as CardBody | undefined) : undefined;
  if (!card || card.type !== 'card' || card.card !== 'artifact' || (card.kind !== 'html' && card.kind !== 'svg')) return notFound(c);
  return frame(c, buildArtifactDocument(card.kind, card.content, false));
});

contextApi.get('/frames/app/:id', (c) => {
  const app = getApp(c.req.param('id'));
  return app ? frame(c, buildArtifactDocument(app.kind, app.content, true)) : notFound(c);
});
