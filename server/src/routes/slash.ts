import { Hono } from 'hono';
import { requireOwner } from '../auth.js';
import { markRead } from '../chats.js';
import {
  SLASH_COMMANDS,
  executeSlashCommand,
  listChatAutomations,
  promoteBtwToChat,
  runBtwQuery,
  stopGoalRun,
  stopLoopRun,
  stopResearchRun,
  stopSwarmRun,
} from '../slash.js';
import { bad, body, chatOf, fail, notFound, str } from './util.js';

export const slashApi = new Hono();
slashApi.use('*', requireOwner);

slashApi.get('/slash/commands', (c) => c.json({ commands: SLASH_COMMANDS }));

slashApi.get('/chats/:id/automations', (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  return c.json(listChatAutomations(chat.id));
});

slashApi.post('/chats/:id/slash', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const text = str(b.text, 60_000).trim();
  if (!text.startsWith('/')) return bad(c, 'Slash command must start with /.');
  markRead(chat.id);
  try {
    const res = await executeSlashCommand(chat, text, { agentId: str(b.agentId, 40) || undefined });
    if (!res) return bad(c, 'Unknown slash command.');
    return c.json(res, 202);
  } catch (e) {
    return fail(c, e, 400);
  }
});

slashApi.post('/chats/:id/btw', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const question = str(b.question, 16_000).trim();
  if (!question) return bad(c, 'Ask a question for /btw.');
  const history = Array.isArray(b.history)
    ? b.history
        .filter((h: any) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string')
        .slice(-12)
        .map((h: any) => ({ role: h.role as 'user' | 'assistant', text: String(h.text).slice(0, 4000) }))
    : [];
  try {
    return c.json(await runBtwQuery(chat, question, history));
  } catch (e) {
    return fail(c, e, 400);
  }
});

slashApi.post('/chats/:id/btw/promote', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const question = str(b.question, 16_000).trim();
  const answer = str(b.answer, 40_000).trim();
  if (!question || !answer) return bad(c, 'Question and answer are required.');
  promoteBtwToChat(chat, question, answer);
  return c.json({ ok: true });
});

slashApi.post('/slash/goals/:id/stop', async (c) => {
  const r = await stopGoalRun(c.req.param('id'));
  return r ? c.json(r) : notFound(c);
});

slashApi.post('/slash/loops/:id/stop', async (c) => {
  const r = await stopLoopRun(c.req.param('id'));
  return r ? c.json(r) : notFound(c);
});

slashApi.post('/slash/swarms/:id/stop', async (c) => {
  const r = await stopSwarmRun(c.req.param('id'));
  return r ? c.json(r) : notFound(c);
});

slashApi.post('/slash/research/:id/stop', (c) => {
  const r = stopResearchRun(c.req.param('id'));
  return r ? c.json(r) : notFound(c);
});
