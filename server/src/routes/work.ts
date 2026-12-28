import fs from 'node:fs';
import { newsState, refreshNews, newsPreferences, saveNewsPreferences, NEWS_SOURCES, updateNews } from '../news.js';
import { discussWork } from '../work-context.js';
import path from 'node:path';
import { Hono } from 'hono';
import { getAgent, mainAgent } from '../agents.js';
import { requireOwner } from '../auth.js';
import { ensureMainChat } from '../chats.js';
import { VersionConflict, createDocument, deleteDocument, documentVersions, getDocument, listDocuments, restoreDocumentVersion, updateDocument } from '../documents.js';
import { cancelExperiment, deleteExperiment, getExperiment, listExperiments, mergeExperiment, proposeExperiment, startExperiment, updateExperiment, variantDiff } from '../experiments.js';
import { createTopic, deleteFeedItem, deleteTopic, listFeed, listTopics, markAllFeedRead, refreshTopic, updateFeedItem, updateTopic } from '../feed.js';
import { OWNER, getChange, listChanges, previewUndo, undoChanges } from '../history.js';
import { addLink, allEntities, createDecision, deleteDecision, deleteLink, deleteProject, listDecisions, listLinks, listProjects, resolveEntity, saveProject, updateLink } from '../links.js';
import { createAutomationFromDescription, listAutomations } from '../automations.js';
import { clearRoutineScript, setCodeMode } from '../routine-scripts.js';
import { createRoutine, deleteRoutine, listRoutines, routineRuns, runRoutineNow, setRoutineEnabled, updateRoutine } from '../routines.js';
import {
  EVENT_ROUTINE_TRIGGERS,
  WEBHOOK_PROVIDERS,
  WEBHOOK_PROVIDER_IDS,
  convertScheduledRoutineToEvent,
  createEventRoutine,
  deleteEventRoutine,
  fireEventRoutine,
  getEventRoutine,
  listEventRoutineRuns,
  listEventRoutines,
  setEventRoutineWebhookSecret,
  updateEventRoutine,
} from '../event-routines.js';
import { composioPollerStatus, pollComposioEvents } from '../composio-poller.js';
import { startRun } from '../runs.js';
import { createGoal, createTask, deleteGoal, deleteTask, getGoal, getTask, listGoals, listTasks, updateGoal, updateTask } from '../tasks.js';
import type { EntityType, EventRoutineTrigger, WebhookProvider } from '../types.js';
import { bad, body, fail, notFound, str, strList } from './util.js';

export const workApi = new Hono();
workApi.use('*', requireOwner);

const ENTITY_TYPES: EntityType[] = ['project', 'decision', 'chat', 'document', 'goal', 'task', 'fact', 'agent', 'experiment', 'entity', 'vault'];

// ---------- tasks ----------
workApi.get('/tasks', (c) => c.json(listTasks({ agentId: c.req.query('agentId') || undefined, goalId: c.req.query('goalId') || undefined })));
workApi.post('/tasks', async (c) => {
  const b = await body(c);
  const agent = getAgent(str(b.agentId, 40)) ?? mainAgent();
  if (!agent || !str(b.title).trim()) return bad(c, 'A task needs a title and an agent.');
  const task = createTask({ agentId: agent.id, chatId: null, goalId: b.goalId && getGoal(b.goalId) ? b.goalId : null, title: str(b.title, 200), note: str(b.note, 2000), state: 'todo' }, OWNER); // nobody is on it until it is started
  // "Start now" hands the task to the agent through the same Hermes path as any chat message.
  if (b.start) {
    const chat = ensureMainChat(agent.id);
    const run = startRun({ agentId: agent.id, chatId: chat.id, origin: 'card', taskId: task.id, input: `Please work on this task now: "${task.title}"${task.note ? `\nNotes: ${task.note}` : ''}\nKeep its status up to date with task_update (task id ${task.id}).`, display: `Start task: ${task.title}`, from: { kind: 'card', id: task.id, name: 'Tasks' } });
    updateTask(task.id, { state: 'working' }, OWNER, { runId: run.id, reason: 'Started from the Tasks tab' });
  }
  return c.json(getTask(task.id), 201);
});
workApi.patch('/tasks/:id', async (c) => {
  const b = await body(c);
  const patch: Parameters<typeof updateTask>[1] = {};
  if (typeof b.title === 'string') patch.title = b.title.slice(0, 200);
  if (typeof b.note === 'string') patch.note = b.note.slice(0, 2000);
  if (['todo', 'working', 'needs_input', 'done', 'cancelled', 'failed'].includes(b.state)) patch.state = b.state;
  if (b.goalId !== undefined) patch.goalId = b.goalId && getGoal(b.goalId) ? b.goalId : null;
  const t = updateTask(c.req.param('id'), patch, OWNER);
  return t ? c.json(t) : notFound(c);
});
workApi.delete('/tasks/:id', (c) => { deleteTask(c.req.param('id'), OWNER); return c.json({ ok: true }); });

// ---------- unified automations (goals + scheduled routines + event triggers + watchers + playbooks) ----------
workApi.get('/automations', async (c) => c.json(await listAutomations(c.req.query('agentId') || undefined)));
workApi.post('/automations/from-prompt', async (c) => {
  const b = await body(c);
  try {
    const kindHint = ['auto', 'scheduled', 'watcher', 'goal'].includes(b.kindHint) ? b.kindHint : 'auto';
    const created = await createAutomationFromDescription({
      description: str(b.description || b.prompt, 4000),
      agentId: typeof b.agentId === 'string' && b.agentId ? str(b.agentId, 40) : undefined,
      name: typeof b.name === 'string' && b.name ? str(b.name, 80) : undefined,
      kindHint,
      schedule: typeof b.schedule === 'string' && b.schedule ? str(b.schedule, 120) : undefined,
      url: typeof b.url === 'string' && b.url ? str(b.url, 1000) : undefined,
    }, OWNER);
    return c.json(created, 201);
  } catch (e) { return fail(c, e, 400); }
});

// ---------- routines (Hermes cron jobs) ----------
workApi.get('/routines', async (c) => c.json(await listRoutines(c.req.query('agentId') || undefined)));
workApi.post('/routines', async (c) => {
  const b = await body(c);
  const agent = getAgent(str(b.agentId, 40));
  if (!agent) return bad(c, 'Choose which agent runs this routine.');
  if (!str(b.name).trim() || !str(b.prompt).trim() || !str(b.schedule).trim()) return bad(c, 'A routine needs a name, a schedule and what to do.');
  try { return c.json(await createRoutine(agent, { name: str(b.name, 80), prompt: str(b.prompt, 8000), schedule: str(b.schedule, 120), paused: !!b.paused, continuity: !!b.continuity }), 201); } catch (e) { return fail(c, e, 400); }
});
const routineAgent = (c: any) => getAgent(c.req.query('agentId') ?? '');
workApi.patch('/routines/:id', async (c) => {
  const agent = routineAgent(c);
  if (!agent) return bad(c, 'agentId is required');
  const b = await body(c);
  try {
    if (typeof b.enabled === 'boolean') await setRoutineEnabled(agent, c.req.param('id'), b.enabled);
    const p = {
      ...(typeof b.name === 'string' ? { name: b.name.slice(0, 80) } : {}),
      ...(typeof b.prompt === 'string' ? { prompt: b.prompt.slice(0, 8000) } : {}),
      ...(typeof b.schedule === 'string' ? { schedule: b.schedule.slice(0, 120) } : {}),
      ...(typeof b.continuity === 'boolean' ? { continuity: b.continuity } : {}),
    };
    if (Object.keys(p).length) await updateRoutine(agent, c.req.param('id'), p);
    if (typeof b.codeMode === 'boolean') setCodeMode(agent.id, c.req.param('id'), b.codeMode);
    return c.json(await listRoutines(agent.id));
  } catch (e) { return fail(c, e, 400); }
});
workApi.post('/routines/:id/run', async (c) => {
  const agent = routineAgent(c);
  if (!agent) return bad(c, 'agentId is required');
  try { await runRoutineNow(agent, c.req.param('id')); return c.json({ ok: true }); } catch (e) { return fail(c, e, 400); }
});
workApi.get('/routines/:id/runs', (c) => { const agent = routineAgent(c); return agent ? c.json(routineRuns(agent, c.req.param('id'))) : bad(c, 'agentId is required'); });
workApi.delete('/routines/:id', async (c) => {
  const agent = routineAgent(c);
  if (!agent) return bad(c, 'agentId is required');
  try { await deleteRoutine(agent, c.req.param('id')); return c.json({ ok: true }); } catch (e) { return fail(c, e, 400); }
});
/** Drop the saved Code Mode script, so the next run writes a new one. */
workApi.delete('/routines/:id/script', (c) => {
  const agent = routineAgent(c);
  if (!agent) return bad(c, 'agentId is required');
  clearRoutineScript(agent.id, c.req.param('id'));
  return c.json({ ok: true });
});
workApi.post('/routines/:id/convert-to-event', async (c) => {
  const agent = routineAgent(c);
  if (!agent) return bad(c, 'agentId is required');
  const b = await body(c);
  const triggerType = (str(b.triggerType, 40) || 'webhook') as EventRoutineTrigger;
  if (!EVENT_ROUTINE_TRIGGERS.includes(triggerType)) return bad(c, 'Choose a valid trigger type.');
  const webhookProvider = WEBHOOK_PROVIDER_IDS.includes(b.webhookProvider) ? (b.webhookProvider as WebhookProvider) : 'generic';
  const originalAction = ['pause', 'delete', 'keep'].includes(b.originalAction) ? b.originalAction : 'pause';
  try {
    const res = await convertScheduledRoutineToEvent({
      agentId: agent.id,
      routineId: c.req.param('id'),
      triggerType,
      webhookProvider,
      webhookSecret: typeof b.webhookSecret === 'string' && b.webhookSecret.trim() ? b.webhookSecret.slice(0, 512) : undefined,
      filter: b.filter && typeof b.filter === 'object' ? b.filter : {},
      cooldownSec: typeof b.cooldownSec === 'number' ? b.cooldownSec : 60,
      name: typeof b.name === 'string' ? b.name : undefined,
      prompt: typeof b.prompt === 'string' ? b.prompt : undefined,
      originalAction,
      actor: OWNER,
    });
    return c.json(res, 201);
  } catch (e) {
    return fail(c, e, 400);
  }
});

// ---------- event-driven routines ----------
workApi.get('/event-routines', (c) => c.json({
  routines: listEventRoutines(c.req.query('agentId') || undefined),
  triggers: EVENT_ROUTINE_TRIGGERS,
  webhookProviders: WEBHOOK_PROVIDERS,
  composioPoller: composioPollerStatus(),
}));
workApi.post('/event-routines/poll-composio', async (c) => {
  const res = await pollComposioEvents();
  return c.json(res);
});
workApi.post('/event-routines', async (c) => {
  const b = await body(c);
  const agent = getAgent(str(b.agentId, 40)) ?? mainAgent();
  if (!agent) return bad(c, 'Choose which agent runs this routine.');
  const triggerType = str(b.triggerType, 40) as EventRoutineTrigger;
  if (!EVENT_ROUTINE_TRIGGERS.includes(triggerType)) return bad(c, 'Choose a valid trigger type.');
  const webhookProvider = WEBHOOK_PROVIDER_IDS.includes(b.webhookProvider) ? (b.webhookProvider as WebhookProvider) : 'generic';
  try {
    let r = createEventRoutine({
      agentId: agent.id,
      name: str(b.name, 120),
      prompt: str(b.prompt, 8000),
      triggerType,
      webhookProvider,
      filter: b.filter && typeof b.filter === 'object' ? b.filter : {},
      cooldownSec: typeof b.cooldownSec === 'number' ? b.cooldownSec : 60,
      enabled: b.enabled !== false,
    });
    if (triggerType === 'webhook' && typeof b.webhookSecret === 'string' && b.webhookSecret.trim()) {
      try {
        r = (await setEventRoutineWebhookSecret(r.id, b.webhookSecret.slice(0, 512))) ?? r;
      } catch (e) {
        deleteEventRoutine(r.id);
        throw e;
      }
    }
    return c.json(r, 201);
  } catch (e) { return fail(c, e, 400); }
});
workApi.patch('/event-routines/:id', async (c) => {
  const b = await body(c);
  const id = c.req.param('id');
  try {
    let updated = updateEventRoutine(id, {
      name: typeof b.name === 'string' ? b.name : undefined,
      prompt: typeof b.prompt === 'string' ? b.prompt : undefined,
      triggerType: EVENT_ROUTINE_TRIGGERS.includes(b.triggerType) ? b.triggerType : undefined,
      webhookProvider: WEBHOOK_PROVIDER_IDS.includes(b.webhookProvider) ? b.webhookProvider : undefined,
      filter: b.filter && typeof b.filter === 'object' ? b.filter : undefined,
      cooldownSec: typeof b.cooldownSec === 'number' ? b.cooldownSec : undefined,
      enabled: typeof b.enabled === 'boolean' ? b.enabled : undefined,
      rotateToken: b.rotateToken === true,
    });
    if (!updated) return notFound(c);
    if (b.clearWebhookSecret === true) {
      updated = (await setEventRoutineWebhookSecret(id, null)) ?? updated;
    } else if (typeof b.webhookSecret === 'string' && b.webhookSecret.trim()) {
      updated = (await setEventRoutineWebhookSecret(id, b.webhookSecret.slice(0, 512))) ?? updated;
    }
    return c.json(updated);
  } catch (e) { return fail(c, e, 400); }
});
workApi.delete('/event-routines/:id', (c) => (deleteEventRoutine(c.req.param('id')) ? c.json({ ok: true }) : notFound(c)));
workApi.get('/event-routines/:id/runs', (c) => {
  const r = getEventRoutine(c.req.param('id'));
  return r ? c.json(listEventRoutineRuns(r.id)) : notFound(c);
});
workApi.post('/event-routines/:id/test', async (c) => {
  const r = getEventRoutine(c.req.param('id'));
  if (!r) return notFound(c);
  const b = await body(c);
  const res = fireEventRoutine(r, {
    eventSummary: str(b.summary, 200) || `Manual test trigger for "${r.name}"`,
    payload: b.payload ?? { test: true, triggerType: r.triggerType, firedAt: new Date().toISOString() },
    bypassCooldown: true,
  });
  return c.json(res, res.fired ? 202 : 409);
});

// ---------- goals ----------
workApi.get('/goals', (c) => c.json(listGoals()));
workApi.post('/goals', async (c) => {
  const b = await body(c);
  if (!str(b.title).trim()) return bad(c, 'A goal needs a title.');
  return c.json(createGoal({ title: str(b.title, 200), detail: str(b.detail, 4000), kind: b.kind === 'work' ? 'work' : 'personal', agentId: b.agentId && getAgent(b.agentId) ? b.agentId : null }, OWNER), 201);
});
workApi.patch('/goals/:id', async (c) => {
  const b = await body(c);
  const patch: Parameters<typeof updateGoal>[1] = {};
  if (typeof b.title === 'string') patch.title = b.title.slice(0, 200);
  if (typeof b.detail === 'string') patch.detail = b.detail.slice(0, 4000);
  if (['personal', 'work'].includes(b.kind)) patch.kind = b.kind;
  if (['active', 'paused', 'done'].includes(b.status)) patch.status = b.status;
  if (b.agentId !== undefined) patch.agentId = b.agentId && getAgent(b.agentId) ? b.agentId : null;
  if (Array.isArray(b.nextSteps)) {
    const existingGoal = getGoal(c.req.param('id'));
    const doneAt = new Map((existingGoal?.nextSteps ?? []).filter((x) => x.done && x.completedAt).map((x) => [x.id, x.completedAt!]));
    patch.nextSteps = b.nextSteps.slice(0, 40).map((s: any, i: number) => ({ id: str(s?.id, 40) || `step_${Date.now()}_${i}`, text: str(s?.text, 400), done: !!s?.done, suggestedBy: str(s?.suggestedBy, 60) || 'owner', evidence: str(s?.evidence, 2000), completedAt: s?.done ? (doneAt.get(s?.id) ?? Date.now()) : null })).filter((s: any) => s.text.trim());
  }
  const g = updateGoal(c.req.param('id'), patch, OWNER);
  return g ? c.json(g) : notFound(c);
});
workApi.delete('/goals/:id', (c) => { deleteGoal(c.req.param('id'), OWNER); return c.json({ ok: true }); });
/** Ask the goal's agent for the next useful step. It answers through suggest_goal_step, in its own chat. */
workApi.post('/goals/:id/suggest', (c) => {
  const g = getGoal(c.req.param('id'));
  if (!g) return notFound(c);
  const agent = (g.agentId ? getAgent(g.agentId) : null) ?? mainAgent();
  if (!agent) return bad(c, 'There is no agent to ask.');
  const open = g.nextSteps.filter((s) => !s.done).map((s) => `- ${s.text}`).join('\n') || '(none yet)';
  const run = startRun({ agentId: agent.id, chatId: ensureMainChat(agent.id).id, origin: 'card', from: { kind: 'card', id: g.id, name: 'Goals' }, display: `Suggest a next step for the goal "${g.title}"`, input: `The owner asks for one concrete, small next step towards this goal.\nGoal: ${g.title}\n${g.detail ? `Detail: ${g.detail}\n` : ''}Steps already listed:\n${open}\nRecord your suggestion with suggest_goal_step (goal id ${g.id}), then say it in one sentence. Do not start doing it.` });
  return c.json({ runId: run.id, agentId: agent.id }, 202);
});

// Context is resolved server-side, and uses the ordinary Hermes/approval path.
workApi.post('/work-context', async c => { const b=await body(c); try { return c.json(await discussWork(str(b.kind,30),str(b.id,80),str(b.agentId,40),str(b.intent,30)),202); } catch(e) { return fail(c,e,400); } });
workApi.get('/news', c => c.json(newsState()));
workApi.post('/news/refresh', async c => c.json(await refreshNews()));
workApi.patch('/news/preferences', async c => {
  const b=await body(c), p=newsPreferences();
  if(Array.isArray(b.interests))p.interests=b.interests.slice(0,60).map((i:any)=>({name:str(i?.name,120).trim(),kind:['topic','person','organisation'].includes(i?.kind)?i.kind:'topic'})).filter((i:any)=>i.name);
  if(Array.isArray(b.sourceIds))p.sourceIds=strList(b.sourceIds,20).filter(id=>NEWS_SOURCES.some(s=>s.id===id));
  if(Array.isArray(b.hiddenSources))p.hiddenSources=strList(b.hiddenSources,30).map(x=>x.slice(0,120));
  if(Array.isArray(b.mutedTopics))p.mutedTopics=strList(b.mutedTopics,60).map(x=>x.slice(0,120));
  return c.json(saveNewsPreferences(p));
});
workApi.patch('/news/:id', async c => { const b=await body(c); const p:any={}; for(const k of ['saved','read','followed','hidden']) if(typeof b[k]==='boolean')p[k]=b[k]; if([-1,0,1].includes(b.vote))p.vote=b.vote; const a=updateNews(c.req.param('id'),p); return a?c.json(a):notFound(c); });

// ---------- feed ----------
workApi.get('/feed', (c) => c.json({ topics: listTopics(), items: listFeed({ topicId: c.req.query('topicId') || undefined, unread: c.req.query('unread') === '1', saved: c.req.query('saved') === '1', limit: Number(c.req.query('limit')) || 100 }) }));
workApi.post('/feed/topics', async (c) => {
  const b = await body(c);
  const agent = getAgent(str(b.agentId, 40)) ?? mainAgent();
  if (!agent || !str(b.topic).trim()) return bad(c, 'A topic needs a subject.');
  try { return c.json(await createTopic({ topic: str(b.topic, 200), agentId: agent.id, frequency: ['hourly', 'daily', 'weekly', 'manual'].includes(b.frequency) ? b.frequency : 'daily' }), 201); } catch (e) { return fail(c, e, 400); }
});
workApi.patch('/feed/topics/:id', async (c) => {
  const b = await body(c);
  try {
    const t = await updateTopic(c.req.param('id'), { muted: typeof b.muted === 'boolean' ? b.muted : undefined, frequency: ['hourly', 'daily', 'weekly', 'manual'].includes(b.frequency) ? b.frequency : undefined });
    return t ? c.json(t) : notFound(c);
  } catch (e) { return fail(c, e, 400); }
});
workApi.delete('/feed/topics/:id', async (c) => { try { await deleteTopic(c.req.param('id')); return c.json({ ok: true }); } catch (e) { return fail(c, e, 400); } });
workApi.post('/feed/topics/:id/refresh', (c) => { try { refreshTopic(c.req.param('id')); return c.json({ ok: true }, 202); } catch (e) { return fail(c, e, 400); } });
workApi.patch('/feed/items/:id', async (c) => { const b = await body(c); updateFeedItem(c.req.param('id'), { read: typeof b.read === 'boolean' ? b.read : undefined, saved: typeof b.saved === 'boolean' ? b.saved : undefined }); return c.json({ ok: true }); });
workApi.delete('/feed/items/:id', (c) => { deleteFeedItem(c.req.param('id')); return c.json({ ok: true }); });
workApi.post('/feed/read-all', (c) => { markAllFeedRead(); return c.json({ ok: true }); });

// ---------- documents and pages ----------
const parseVersionParam = (raw: string | undefined): number | undefined | null => {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : null;
};
workApi.get('/documents', (c) => c.json(listDocuments(c.req.query('agentId') || undefined)));
workApi.post('/documents', async (c) => {
  const b = await body(c);
  if (!str(b.title).trim()) return bad(c, 'A document needs a title.');
  return c.json(createDocument({ title: str(b.title, 200), content: str(b.content, 2_000_000), kind: ['page', 'note', 'file'].includes(b.kind) ? b.kind : 'note', agentId: b.agentId && getAgent(b.agentId) ? b.agentId : null, actor: OWNER, reason: 'Created by you' }), 201);
});
workApi.get('/documents/:id', (c) => {
  const ver = parseVersionParam(c.req.query('version'));
  if (ver === null) return bad(c, 'Invalid version.');
  const d = getDocument(c.req.param('id'), ver);
  return d ? c.json({ ...d, versions: documentVersions(d.id) }) : notFound(c);
});
workApi.put('/documents/:id', async (c) => {
  const b = await body(c);
  if (typeof b.content !== 'string') return bad(c, 'content is required');
  try {
    return c.json(updateDocument(c.req.param('id'), { content: b.content.slice(0, 2_000_000), title: typeof b.title === 'string' ? b.title.slice(0, 200) : undefined, actor: OWNER, reason: str(b.reason, 200) || 'Edited by you', baseVersion: typeof b.baseVersion === 'number' ? b.baseVersion : null }));
  } catch (e: any) {
    if (e instanceof VersionConflict) return c.json({ error: e.message, conflict: true, current: getDocument(c.req.param('id')) }, 409);
    return fail(c, e, 400);
  }
});
workApi.post('/documents/:id/restore', async (c) => {
  const b = await body(c);
  const ver = Number(b.version);
  if (!Number.isInteger(ver) || ver < 1) return bad(c, 'Invalid version.');
  try { return c.json(restoreDocumentVersion(c.req.param('id'), ver, typeof b.expectedCurrent === 'number' ? b.expectedCurrent : null, OWNER)); }
  catch (e: any) {
    if (e instanceof VersionConflict) return c.json({ error: e.message, conflict: true }, 409);
    return fail(c, e, 400);
  }
});
workApi.delete('/documents/:id', (c) => { deleteDocument(c.req.param('id'), OWNER); return c.json({ ok: true }); });
/** A page is shown in a sandboxed frame with scripts disabled: stored HTML is displayed, never executed. */
workApi.get('/documents/:id/render', (c) => {
  const ver = parseVersionParam(c.req.query('version'));
  if (ver === null) return bad(c, 'Invalid version.');
  const d = getDocument(c.req.param('id'), ver);
  if (!d) return notFound(c);
  // Agents write pages in Markdown; only real HTML documents are served as HTML (still sandboxed, scripts off).
  const isHtml = d.mime === 'text/html' || /^\s*(<!doctype html|<html[\s>])/i.test(d.content);
  return new Response(d.content, {
    headers: {
      'content-type': isHtml ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'content-security-policy': "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:; sandbox",
      'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
    },
  });
});

// ---------- change history ----------
workApi.get('/history', (c) => c.json(listChanges({ targetType: c.req.query('targetType') || undefined, targetId: c.req.query('targetId') || undefined, runId: c.req.query('runId') || undefined, agentId: c.req.query('agentId') || undefined, before: Number(c.req.query('before')) || undefined, limit: Number(c.req.query('limit')) || 100 })));
workApi.get('/history/:id', (c) => { const ch = getChange(c.req.param('id')); return ch ? c.json(ch) : notFound(c); });
workApi.post('/history/preview-undo', async (c) => c.json(previewUndo(strList((await body(c)).ids, 200))));
workApi.post('/history/undo', async (c) => {
  const b = await body(c);
  return c.json(undoChanges(strList(b.ids, 200), { exclude: strList(b.exclude, 200), overwriteLater: strList(b.overwriteLater, 200), actor: OWNER }));
});

// ---------- related knowledge ----------
workApi.get('/related', (c) => {
  const type = c.req.query('type') as EntityType | undefined;
  return c.json({ projects: listProjects(), decisions: listDecisions(), links: listLinks({ type: type && ENTITY_TYPES.includes(type) ? type : undefined, id: c.req.query('id') || undefined, status: c.req.query('status') || undefined }), entities: allEntities() });
});
workApi.post('/projects', async (c) => {
  const b = await body(c);
  if (!str(b.name).trim()) return bad(c, 'A project needs a name.');
  let repoPath: string | null = null;
  if (b.repoPath) {
    repoPath = path.resolve(str(b.repoPath, 500).replace(/^~(?=\/|$)/, process.env.HOME ?? ''));
    if (!fs.existsSync(path.join(repoPath, '.git'))) return bad(c, `${repoPath} is not a git repository (no .git folder there).`);
  }
  return c.json(saveProject({ id: b.id ? str(b.id, 40) : undefined, name: str(b.name, 80), description: str(b.description, 1000), repoPath }), 201);
});
workApi.delete('/projects/:id', (c) => { deleteProject(c.req.param('id')); return c.json({ ok: true }); });
workApi.post('/decisions', async (c) => {
  const b = await body(c);
  if (!str(b.title).trim()) return bad(c, 'A decision needs a title.');
  return c.json(createDecision({ title: str(b.title, 200), detail: str(b.detail, 4000), projectId: b.projectId ? str(b.projectId, 40) : null }, OWNER), 201);
});
workApi.delete('/decisions/:id', (c) => { deleteDecision(c.req.param('id')); return c.json({ ok: true }); });
workApi.post('/links', async (c) => {
  const b = await body(c);
  const ref = (v: any) => (v && ENTITY_TYPES.includes(v.type) ? resolveEntity(v.type, str(v.id, 200)) : null);
  const from = ref(b.from);
  const to = ref(b.to);
  if (!from || !to) return bad(c, 'Both ends of a link must be things that exist.');
  const link = addLink({ from, to, relation: str(b.relation, 60) || 'related to', reason: str(b.reason, 400), source: { kind: 'owner' }, status: 'confirmed' });
  return link ? c.json(link, 201) : bad(c, 'Those two are already linked.', 409);
});
workApi.patch('/links/:id', async (c) => {
  const b = await body(c);
  updateLink(c.req.param('id'), { status: ['suggested', 'confirmed'].includes(b.status) ? b.status : undefined, relation: typeof b.relation === 'string' ? b.relation.slice(0, 60) : undefined, reason: typeof b.reason === 'string' ? b.reason.slice(0, 400) : undefined });
  return c.json({ ok: true });
});
workApi.delete('/links/:id', (c) => { deleteLink(c.req.param('id')); return c.json({ ok: true }); });

// ---------- experiments ----------
workApi.get('/experiments', (c) => c.json(listExperiments()));
workApi.get('/experiments/:id', (c) => { const e = getExperiment(c.req.param('id')); return e ? c.json(e) : notFound(c); });
workApi.post('/experiments', async (c) => {
  const b = await body(c);
  const agent = getAgent(str(b.agentId, 40)) ?? mainAgent();
  const approaches = (Array.isArray(b.approaches) ? b.approaches : []).map((a: any) => ({ label: str(a?.label, 40), approach: str(a?.approach, 2000) })).filter((a: any) => a.approach.trim());
  if (!agent || !str(b.title).trim() || approaches.length < 2) return bad(c, 'An experiment needs a title and at least two approaches to compare.');
  const r = proposeExperiment({ projectName: str(b.projectId, 80), agentId: agent.id, title: str(b.title, 120), goal: str(b.goal, 1000), approaches, checkCommand: str(b.checkCommand, 400) || null });
  return r.ok ? c.json(r.experiment, 201) : bad(c, r.error);
});
workApi.patch('/experiments/:id', async (c) => {
  const b = await body(c);
  const lim = b.limits && typeof b.limits === 'object' ? { ...(Number(b.limits.maxMinutes) ? { maxMinutes: Math.min(120, Math.max(1, Number(b.limits.maxMinutes))) } : {}), ...(Number(b.limits.maxTokens) ? { maxTokens: Math.min(5_000_000, Math.max(1000, Number(b.limits.maxTokens))) } : {}) } : undefined;
  const e = updateExperiment(c.req.param('id'), { checkCommand: b.checkCommand === undefined ? undefined : str(b.checkCommand, 400) || null, limits: lim });
  return e ? c.json(e) : notFound(c);
});
workApi.post('/experiments/:id/start', async (c) => { const r = await startExperiment(c.req.param('id')); return r.ok ? c.json(r.experiment, 202) : bad(c, r.error, 409); });
workApi.post('/experiments/:id/cancel', async (c) => { const e = await cancelExperiment(c.req.param('id')); return e ? c.json(e) : notFound(c); });
workApi.get('/experiments/:id/variants/:vid/diff', async (c) => { const d = await variantDiff(c.req.param('id'), c.req.param('vid')); return d == null ? notFound(c) : c.json({ diff: d.slice(0, 400_000), truncated: d.length > 400_000 }); });
/** Merging is only ever done here, on the owner's explicit choice of one variant. */
workApi.post('/experiments/:id/merge', async (c) => {
  const b = await body(c);
  const r = await mergeExperiment(c.req.param('id'), str(b.variantId, 40));
  return r.ok ? c.json(r.experiment) : bad(c, r.error, 409);
});
workApi.delete('/experiments/:id', async (c) => { await deleteExperiment(c.req.param('id')); return c.json({ ok: true }); });
