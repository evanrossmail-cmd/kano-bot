import './lifeos.js';
import { briefingSurface, surfaceInput } from '../a2ui.js';
import { z } from 'zod';
import { clip } from '../activity.js';
import { findAgentByName, listAgents } from '../agents.js';
import { appendRow } from '../chats.js';
import { NotConfigured, agentMayUse, connectedToolkits, executeTool, isReadOnlySlug, searchTools, toolSchema, toolkitInfo, toolkitOfSlug } from '../connections.js';
import { VersionConflict, createDocument, findDocumentByTitle, getDocument, listDocuments, updateDocument } from '../documents.js';
import { createDraft } from '../drafts.js';
import { proposeExperiment } from '../experiments.js';
import { postFeedItem } from '../feed.js';
import { recordChange } from '../history.js';
import { integrationConfigured } from '../integrations.js';
import { addLink, createDecision, resolveEntity } from '../links.js';
import { forgetFact, getFact, listFacts } from '../memory.js';
import { BRAIN_ENTITY_KINDS, brainRecall, brainRetain, upsertEntity } from '../brain.js';
import {
  forgetMemory,
  getMemoryRecord,
  listChatAttributions,
  listMemoryRecords,
  recallMemories,
  reflectMemories,
  retainMemory,
  updateMemory,
} from '../memory/orchestrator.js';
import { getChatMemoryMeta, getMemoryPolicy } from '../memory/policies.js';
import { deleteVaultNote, listVaultNotes, readVaultNote, searchVaultNotes, writeVaultNote } from '../vault-notes.js';
import { askAgent } from '../requests.js';
import { createTask, getTask, listGoals, listTasks, suggestStep, updateTask } from '../tasks.js';
import { forecast } from '../weather.js';
import { defineTool, isRoutineCtx } from './registry.js';

const emails = z.union([z.array(z.string()), z.string()]).describe('Email address or list of addresses');

// ---------- cards ----------
defineTool({
  name:'show_briefing', description:'Present an A2UI briefing in this chat: a title and ordered sections with short headings and plain text. Use optional facts (label/value pairs) for actual times, quantities, totals, or other comparable details, only when known. Use for structured summaries, plans and comparisons.',
  schema:surfaceInput, activity:()=>({kind:'writing',text:'Preparing a briefing'}),
  handler(a,ctx){ const surface=briefingSurface(a); appendRow(ctx.chat.id,'card',{type:'card',card:'a2ui',messages:[{surfaceUpdate:surface.surfaceUpdate},{beginRendering:surface.beginRendering}]},isRoutineCtx(ctx)?{unread:true}:undefined); return {result:{shown:true,surfaceId:surface.beginRendering.surfaceId}}; }
});
defineTool({
  name: 'show_weather',
  description: 'Look up the current weather and 5-day forecast for a place and show it to the owner as a weather card. Returns the same data so you can comment on it briefly.',
  schema: z.object({ location: z.string().min(1).describe('City or place name, e.g. "Manchester" or "Lisbon, Portugal"') }),
  activity: (a) => ({ kind: 'researching', text: `Checking the weather in ${clip(a.location, 40)}` }),
  async handler(a, ctx) {
    const f = await forecast(a.location);
    appendRow(ctx.chat.id, 'card', { type: 'card', card: 'weather', ...f }, isRoutineCtx(ctx) ? { unread: true } : undefined);
    return { result: { shown_as_card: true, ...f, updatedAt: new Date(f.updatedAt).toISOString() } };
  },
});

defineTool({
  name: 'draft_email',
  description: 'Prepare an email for the owner to review. It appears as an editable card with Send and Discard. You cannot send email yourself: only the owner sends, after reading the exact text. Use this for every email.',
  schema: z.object({ to: emails, cc: emails.optional(), subject: z.string(), body: z.string().describe('Plain text body') }),
  activity: (a) => ({ kind: 'writing', text: `Drafting an email${a.subject ? `: ${clip(a.subject, 50)}` : ''}` }),
  handler(a, ctx) {
    const card = createDraft({ chatId: ctx.chat.id, agentId: ctx.agent.id, runId: ctx.run?.id ?? null }, a as any);
    return { result: { draft_id: card.draftId, status: 'shown to the owner for review; not sent', to: card.draft.to, subject: card.draft.subject, note: 'Tell the owner the draft is ready. Do not claim it was sent.' } };
  },
});

defineTool({
  name: 'task_update',
  description: 'Create or update a task card so the owner can follow longer work: what it is, its state, how far along it is. Omit task_id to create one. Use sparingly: one card per piece of work, updated as it progresses.',
  schema: z.object({
    task_id: z.string().optional(), title: z.string().optional(), note: z.string().optional().describe('One or two sentences on where things stand'),
    state: z.enum(['todo', 'working', 'needs_input', 'done', 'failed']).optional(), progress: z.number().min(0).max(1).optional().describe('0 to 1; omit if not meaningful'), goal_id: z.string().optional(),
  }),
  activity: (a) => ({ kind: 'working', text: a.state === 'done' ? 'Marking a task done' : 'Updating a task' }),
  handler(a, ctx) {
    if (a.task_id) {
      const existing = getTask(a.task_id);
      if (!existing || existing.agentId !== ctx.agent.id) return { result: { error: 'No task of yours has that id. Omit task_id to create one.' } };
      const t = updateTask(a.task_id, { title: a.title, note: a.note, state: a.state, progress: a.progress, goalId: a.goal_id }, ctx.actor, { runId: ctx.run?.id })!;
      return { result: { task_id: t.id, state: t.state, progress: t.progress } };
    }
    if (!a.title) return { result: { error: 'A new task needs a title.' } };
    const t = createTask({ agentId: ctx.agent.id, chatId: ctx.chat.id, title: a.title, note: a.note, state: a.state ?? 'working', progress: a.progress ?? null, goalId: a.goal_id ?? null, runId: ctx.run?.id ?? null }, ctx.actor);
    appendRow(ctx.chat.id, 'card', { type: 'card', card: 'task', taskId: t.id }, isRoutineCtx(ctx) ? { unread: true } : undefined);
    return { result: { task_id: t.id, state: t.state } };
  },
});

defineTool({
  name: 'list_tasks',
  description: 'List your tasks and their states.',
  schema: z.object({ open_only: z.boolean().optional() }),
  activity: () => ({ kind: 'working', text: 'Checking its tasks' }),
  handler: (a, ctx) => ({ result: listTasks({ agentId: ctx.agent.id }).filter((t) => !a.open_only || !['done', 'cancelled', 'failed'].includes(t.state)).slice(0, 50).map((t) => ({ task_id: t.id, title: t.title, state: t.state, progress: t.progress, note: t.note })) }),
});

// ---------- documents ----------
defineTool({
  name: 'save_document',
  description: 'Save a page or document the owner can open, edit and see the history of (plans, notes, briefs, reports, in Markdown). To change an existing document pass document_id and the version you read (base_version); if someone edited it since, the save is refused so nothing is overwritten.',
  schema: z.object({ title: z.string().min(1), content: z.string().describe('Full Markdown content'), document_id: z.string().optional(), base_version: z.number().int().optional(), reason: z.string().optional().describe('Short note on what changed') }),
  activity: (a) => ({ kind: 'writing', text: `${a.document_id ? 'Editing' : 'Writing'} "${clip(a.title, 44)}"` }),
  handler(a, ctx) {
    try {
      if (a.document_id) {
        const existing = getDocument(a.document_id);
        if (!existing || (existing.agentId && existing.agentId !== ctx.agent.id)) return { result:{error:'No such document.'} };
      }
      const meta = a.document_id
        ? updateDocument(a.document_id, { title: a.title, content: a.content, baseVersion: a.base_version ?? null, actor: ctx.actor, runId: ctx.run?.id, chatId: ctx.chat.id, reason: a.reason })
        : createDocument({ title: a.title, content: a.content, kind: 'page', agentId: ctx.agent.id, actor: ctx.actor, runId: ctx.run?.id, chatId: ctx.chat.id, reason: a.reason });
      appendRow(ctx.chat.id, 'card', { type: 'card', card: 'document', documentId: meta.id, title: meta.title, excerpt: clip(a.content.replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim(), 220), version: meta.version, docKind: meta.kind }, isRoutineCtx(ctx) ? { unread: true } : undefined);
      return { result: { document_id: meta.id, version: meta.version, title: meta.title } };
    } catch (e: any) {
      if (e instanceof VersionConflict) return { result: { error: e.message, current_version: e.current } };
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});
defineTool({
  name: 'read_document',
  description: 'Read a saved document by id or exact title. Returns its content and current version.',
  schema: z.object({ document_id: z.string().optional(), title: z.string().optional() }),
  activity: () => ({ kind: 'working', text: 'Reading a document' }),
  handler(a, ctx) {
    const id = a.document_id ?? (a.title ? findDocumentByTitle(a.title, ctx.agent.id)?.id : undefined);
    const d = id ? getDocument(id) : null;
    if (!d || (d.agentId && d.agentId !== ctx.agent.id)) return { result: { error: 'No such document. Use list_documents.' } };
    return { result: { document_id: d.id, title: d.title, version: d.version, content: d.content } };
  },
});
defineTool({
  name: 'list_documents',
  description: 'List the saved documents you can read.',
  schema: z.object({}),
  activity: () => ({ kind: 'working', text: 'Looking through documents' }),
  handler: (_a, ctx) => ({ result: listDocuments(ctx.agent.id).slice(0, 60).map((d) => ({ document_id: d.id, title: d.title, version: d.version, updated: new Date(d.updatedAt).toISOString() })) }),
});

// ---------- other agents ----------
defineTool({
  name: 'list_agents',
  description: "List the other Kanto agents on the owner's team, with their roles and whether each is ready. Use ask_agent to message one.",
  schema: z.object({}),
  activity: () => ({ kind: 'messaging', text: 'Checking who is on the team' }),
  handler: (_a, ctx) => ({ result: listAgents().filter((x) => x.id !== ctx.agent.id).map((x) => ({ name: x.name, role: x.role, description: x.description, ready: x.status === 'ready' })) }),
});
defineTool({
  name: 'ask_agent',
  description: "Message another of the owner's Kanto agents (the team list_agents shows) and wait for their reply: ask a question, hand over a task, or pass on information or a new rule. This is the only way to reach the other Kanto agents; your own subagents and messaging tools cannot. Give a complete, self-contained message: they cannot see this conversation. The exchange is visible to the owner. There are limits on how deep and how many requests one piece of work may make; if a request is refused or fails, tell the owner the reason it gives.",
  schema: z.object({ agent: z.string().describe('Name of the agent to ask'), request: z.string().min(1).describe('What you need, with all necessary context') }),
  activity: (a) => ({ kind: 'messaging', text: `Asking ${clip(a.agent, 24)}` }),
  async handler(a, ctx) {
    const to = findAgentByName(a.agent);
    if (!to) return { result: { error: `No agent called "${a.agent}". Use list_agents.` } };
    const r = await askAgent(ctx.agent, to, a.request, { run: ctx.run, chat: ctx.chat });
    return { result: r.ok ? { from: to.name, answer: r.answer } : { refused: true, reason: r.refused } };
  },
});

// ---------- memory & second brain ----------
defineTool({
  name: 'remember_fact',
  description: "Save a durable memory into Kanto's Hindsight Second Brain. scope 'shared'/'global' = all authorized agents; 'private'/'agent' = only you; 'project' = shared with agents on that project. basis 'stated' when explicitly told by the owner, else 'inferred'. Never save passwords, API keys, or secrets.",
  schema: z.object({
    text: z.string().min(3).max(2000),
    scope: z.enum(['shared', 'private', 'global', 'agent', 'project']).default('agent'),
    basis: z.enum(['stated', 'inferred']).default('stated'),
    quote: z.string().max(300).optional(),
    project: z.string().optional(),
    entities: z.array(z.string()).max(10).optional(),
    tags: z.array(z.string()).max(12).optional(),
    pin_core: z.boolean().optional(),
  }),
  activity: () => ({ kind: 'remembering', text: 'Saving to Second Brain' }),
  async handler(a, ctx) {
    const chatMeta = getChatMemoryMeta(ctx.chat.id);
    const project = a.project ? resolveEntity('project', a.project) : null;
    const projectId = project?.id ?? (a.scope === 'project' ? chatMeta.projectId : null);
    const scope = a.scope === 'shared' || a.scope === 'global'
      ? 'global'
      : a.scope === 'project' || projectId
        ? 'project'
        : 'agent';
    try {
      const rec = await retainMemory({
        content: a.text,
        scope,
        agentId: ctx.agent.id,
        projectId,
        chatId: ctx.chat.id,
        runId: ctx.run?.id ?? null,
        epistemicType: a.basis === 'stated' ? 'user_explicit' : 'agent_observed',
        entities: a.entities ?? [],
        tags: a.tags ?? [],
        pinnedCore: Boolean(a.pin_core),
        source: { kind: 'chat', chatId: ctx.chat.id, runId: ctx.run?.id, agentId: ctx.agent.id, quote: a.quote },
      }, { kind: 'agent', agentId: ctx.agent.id, label: ctx.agent.name });
      // Also mirror into legacy facts table while legacy tests/views coexist
      try {
        brainRetain({
          text: a.text,
          scope: scope === 'global' ? 'shared' : scope === 'project' ? 'project' : 'agent',
          agentId: ctx.agent.id,
          projectId,
          entities: a.entities ?? [],
          basis: a.basis,
          source: { kind: 'chat', chatId: ctx.chat.id, runId: ctx.run?.id, agentId: ctx.agent.id, quote: a.quote },
        }, ctx.actor, ctx.run?.id);
      } catch { /* non-fatal legacy mirror */ }
      return { result: { memory_id: rec.id, fact_id: rec.id, scope: rec.scope, bank: rec.bankId, saved: true } };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'memory_update',
  description: 'Correct or supersede an existing memory with updated information while preserving history. Use when the owner says "Update what you know about..." or corrects a remembered detail.',
  schema: z.object({
    memory_id: z.string().min(1),
    text: z.string().min(3).max(2000),
    supersede: z.boolean().default(true),
  }),
  activity: () => ({ kind: 'remembering', text: 'Updating a remembered fact' }),
  async handler(a, ctx) {
    try {
      const updated = await updateMemory(a.memory_id, { content: a.text, supersedeOld: a.supersede }, { kind: 'agent', agentId: ctx.agent.id, label: ctx.agent.name });
      if (!updated) return { result: { error: `No memory found with id "${a.memory_id}".` } };
      return { result: { updated: true, memory_id: updated.id, scope: updated.scope, text: updated.content } };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'recall_facts',
  description: 'Search memories you are authorized to access across global, your private agent bank, and authorized project banks using Hindsight hybrid retrieval.',
  schema: z.object({
    query: z.string().optional().describe('Natural-language query; omit to list the most recent authorized memories'),
    project: z.string().optional().describe('Optional project name or id to focus recall'),
    limit: z.number().int().min(1).max(30).default(15),
  }),
  activity: () => ({ kind: 'remembering', text: 'Recalling from Second Brain' }),
  async handler(a, ctx) {
    const project = a.project ? resolveEntity('project', a.project) : null;
    const chatMeta = getChatMemoryMeta(ctx.chat.id);
    const projectId = project?.id ?? chatMeta.projectId;
    if (!a.query?.trim()) {
      const recs = listMemoryRecords({ actor: { kind: 'agent', agentId: ctx.agent.id }, projectId: projectId ?? undefined, limit: a.limit });
      if (recs.length) {
        return { result: recs.map((r) => ({ memory_id: r.id, fact_id: r.id, text: r.content, scope: r.scope, epistemic: r.epistemicType, source: r.sourceVaultPath ?? r.chatId ?? 'memory' })) };
      }
      return { result: listFacts({ visibleTo: ctx.agent.id }).slice(0, a.limit).map((f) => ({ fact_id: f.id, text: f.text, scope: f.scope === 'shared' ? 'shared' : 'private', basis: f.basis })) };
    }
    const res = await recallMemories({
      query: a.query,
      actor: { kind: 'agent', agentId: ctx.agent.id },
      agentId: ctx.agent.id,
      projectId,
      limit: a.limit,
    });
    return {
      result: {
        provider: res.provider,
        degraded: res.degraded,
        memories: res.items.map((h) => ({
          memory_id: h.id,
          fact_id: h.id,
          text: h.content,
          scope: h.scope,
          epistemic: h.epistemicType,
          source: h.sourceLabel,
          vault_path: h.vaultPath,
          score: h.score,
        })),
      },
    };
  },
});

defineTool({
  name: 'forget_fact',
  description: 'Delete a memory you are authorized to remove (private agent memory, or project/global if permitted). Use when the owner explicitly asks to forget something.',
  schema: z.object({ fact_id: z.string().min(1) }),
  activity: () => ({ kind: 'remembering', text: 'Forgetting memory' }),
  async handler(a, ctx) {
    const rec = getMemoryRecord(a.fact_id);
    if (rec) {
      try {
        const res = await forgetMemory(rec.id, { kind: 'agent', agentId: ctx.agent.id, label: ctx.agent.name });
        return { result: { forgotten: res.deleted, disclosure: res.disclosure } };
      } catch (e: any) {
        return { result: { error: String(e?.message ?? e) } };
      }
    }
    const f = getFact(a.fact_id);
    if (!f) return { result: { error: 'No such memory or fact.' } };
    if (f.scope === 'shared' || f.agentId !== ctx.agent.id) return { result: { error: 'Permission denied: only the owner can remove that shared fact.' } };
    forgetFact(f.id, ctx.actor, ctx.run?.id);
    return { result: { forgotten: true } };
  },
});

defineTool({
  name: 'memory_explain',
  description: 'Inspect the exact memories and knowledge vault documents that were retrieved in this conversation. Use when the owner asks "Where did you get that information?".',
  schema: z.object({ limit: z.number().int().min(1).max(20).default(10) }),
  activity: () => ({ kind: 'remembering', text: 'Checking memory provenance' }),
  handler(a, ctx) {
    const attrs = listChatAttributions(ctx.chat.id).slice(0, a.limit);
    return {
      result: {
        attributions: attrs.map((x) => ({
          id: x.id,
          memory_id: x.memoryId,
          scope: x.scope,
          source: x.sourceLabel,
          vault_path: x.vaultPath,
          epistemic: x.epistemicType,
          snippet: x.snippet,
          score: x.score,
        })),
      },
    };
  },
});

defineTool({
  name: 'brain_recall',
  description: 'Semantic + keyword + graph search across Kanto Second Brain (Hindsight memories, entities, projects, decisions, and Obsidian Markdown vault).',
  schema: z.object({ query: z.string().default(''), project: z.string().optional(), limit: z.number().int().min(1).max(30).default(12) }),
  activity: () => ({ kind: 'remembering', text: 'Searching Second Brain' }),
  async handler(a, ctx) {
    const project = a.project ? resolveEntity('project', a.project) : null;
    const chatMeta = getChatMemoryMeta(ctx.chat.id);
    const res = await recallMemories({
      query: a.query,
      actor: { kind: 'agent', agentId: ctx.agent.id },
      agentId: ctx.agent.id,
      projectId: project?.id ?? chatMeta.projectId,
      limit: a.limit,
    });
    const vaultRead = getMemoryPolicy('agent', ctx.agent.id).vaultRead;
    const legacy = a.query ? brainRecall(a.query, { visibleTo: ctx.agent.id, limit: vaultRead ? 6 : 12, includeGraph: true }).filter((h) => vaultRead || h.type !== 'vault').slice(0, 6) : [];
    return { result: { provider: res.provider, degraded: res.degraded, hits: res.items, graphHits: legacy } };
  },
});

defineTool({
  name: 'brain_reflect',
  description: 'Reason and synthesize across accumulated Hindsight memories, decisions, projects, and Obsidian vault notes for a topic or question.',
  schema: z.object({ topic: z.string().min(1).max(300), project: z.string().optional() }),
  activity: (a) => ({ kind: 'remembering', text: `Reflecting on ${clip(a.topic, 32)}` }),
  async handler(a, ctx) {
    const project = a.project ? resolveEntity('project', a.project) : null;
    const chatMeta = getChatMemoryMeta(ctx.chat.id);
    try {
      return {
        result: await reflectMemories({
          query: a.topic,
          actor: { kind: 'agent', agentId: ctx.agent.id },
          agentId: ctx.agent.id,
          projectId: project?.id ?? chatMeta.projectId,
        }),
      };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'brain_upsert_entity',
  description: 'Add or update an entity on the knowledge map (person, place, topic, device, preference, or standing mental model).',
  schema: z.object({
    kind: z.enum(BRAIN_ENTITY_KINDS as [string, ...string[]]),
    name: z.string().min(1).max(120),
    summary: z.string().max(1200).optional(),
    tags: z.array(z.string()).max(20).optional(),
    aliases: z.array(z.string()).max(20).optional(),
    vault_path: z.string().max(240).optional(),
  }),
  activity: (a) => ({ kind: 'remembering', text: `Updating ${clip(a.name, 32)} on the knowledge map` }),
  handler(a, ctx) {
    const entity = upsertEntity({ kind: a.kind as any, name: a.name, summary: a.summary, tags: a.tags, aliases: a.aliases, vaultPath: a.vault_path ?? undefined }, ctx.actor, ctx.run?.id);
    return { result: { saved: true, entity } };
  },
});

defineTool({
  name: 'vault_list',
  description: 'List Markdown documents in the Obsidian-compatible Knowledge Vault.',
  schema: z.object({ folder: z.string().optional(), tag: z.string().optional() }),
  activity: () => ({ kind: 'researching', text: 'Browsing Knowledge Vault' }),
  handler(a, ctx) {
    if (!getMemoryPolicy('agent', ctx.agent.id).vaultRead) return { result: { error: 'Permission denied: vault read access is disabled for this agent.' } };
    return { result: { notes: listVaultNotes({ folder: a.folder, tag: a.tag }) } };
  },
});

defineTool({
  name: 'vault_read',
  description: 'Read a Markdown document from the Obsidian-compatible Knowledge Vault, including YAML frontmatter, wikilinks, and backlinks.',
  schema: z.object({ path: z.string().min(1).max(240) }),
  activity: (a) => ({ kind: 'researching', text: `Reading vault doc ${clip(a.path, 32)}` }),
  handler(a, ctx) {
    if (!getMemoryPolicy('agent', ctx.agent.id).vaultRead) return { result: { error: 'Permission denied: vault read access is disabled for this agent.' } };
    const note = readVaultNote(a.path);
    return { result: note ?? { error: `Vault note not found: ${a.path}` } };
  },
});

defineTool({
  name: 'vault_write',
  description: 'Create or update a Markdown document in the Obsidian-compatible Knowledge Vault. Use YAML frontmatter and [[WikiLinks]] to organize durable knowledge.',
  schema: z.object({ path: z.string().min(1).max(240), content: z.string().max(900_000), reason: z.string().max(160).optional() }),
  activity: (a) => ({ kind: 'writing', text: `Updating vault doc ${clip(a.path, 32)}` }),
  handler(a, ctx) {
    if (!getMemoryPolicy('agent', ctx.agent.id).vaultWrite) return { result: { error: 'Permission denied: vault write access is disabled for this agent.' } };
    try {
      const note = writeVaultNote(a.path, a.content, ctx.actor, { reason: a.reason, runId: ctx.run?.id, chatId: ctx.chat.id });
      return { result: { saved: true, path: note.path, title: note.title, wikilinks: note.wikilinks } };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'vault_delete',
  description: 'Delete a Markdown document from the Knowledge Vault (keeps a version snapshot).',
  schema: z.object({ path: z.string().min(1).max(240) }),
  activity: (a) => ({ kind: 'writing', text: `Deleting vault doc ${clip(a.path, 32)}` }),
  handler(a, ctx) {
    if (!getMemoryPolicy('agent', ctx.agent.id).vaultWrite) return { result: { error: 'Permission denied: vault write access is disabled for this agent.' } };
    try {
      const ok = deleteVaultNote(a.path, ctx.actor, { runId: ctx.run?.id, chatId: ctx.chat.id });
      return { result: { deleted: ok } };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'vault_search',
  description: 'Full-text search across all Markdown documents in the Obsidian-compatible Knowledge Vault.',
  schema: z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(25).default(10) }),
  activity: () => ({ kind: 'researching', text: 'Searching Knowledge Vault' }),
  handler(a, ctx) {
    if (!getMemoryPolicy('agent', ctx.agent.id).vaultRead) return { result: { error: 'Permission denied: vault read access is disabled for this agent.' } };
    return { result: { results: searchVaultNotes(a.query, a.limit) } };
  },
});

// ---------- connected apps ----------
defineTool({
  name: 'request_connection',
  description: "Ask the owner to connect an app (for example gmail, googlecalendar, notion, github) that you need and do not have. Shows a connect card. Use the app's short name.",
  schema: z.object({ app: z.string().min(1), reason: z.string().describe('Why you need it, in one sentence') }),
  activity: (a) => ({ kind: 'apps', text: `Asking to connect ${clip(a.app, 30)}` }),
  async handler(a, ctx) {
    const slug = a.app.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!(await integrationConfigured('composio'))) {
      appendRow(ctx.chat.id, 'card', { type: 'card', card: 'setup', need: 'composio', title: 'Connected apps are not set up', detail: 'Connected apps have not been switched on for this installation yet. That is done once under Settings → Platform; after that, apps such as Gmail or Calendar are connected under Settings → Connected apps.' }, { unread: true });
      return { result: { error: 'Connected apps are not set up on this install. The owner has been shown how to add them. Continue without the app.' } };
    }
    const info = await toolkitInfo(slug).catch(() => undefined);
    if (!info) {
      appendRow(ctx.chat.id, 'card', { type: 'card', card: 'connect', toolkit: slug, toolkitName: a.app, reason: a.reason, status: 'unavailable' });
      return { result: { error: `"${a.app}" is not an app that can be connected here. Do not try to reach it another way without asking the owner.` } };
    }
    if ((await connectedToolkits()).has(slug) && agentMayUse(ctx.agent.id, slug)) return { result: { already_connected: true } };
    if (info.needsOwnApp) {
      appendRow(ctx.chat.id, 'card', { type: 'card', card: 'connect', toolkit: slug, toolkitName: info.name, logo: info.logo, reason: a.reason, status: 'unavailable' });
      return { result: { error: `${info.name} cannot be connected on this install yet. Do not try to reach it another way without asking the owner.` } };
    }
    appendRow(ctx.chat.id, 'card', { type: 'card', card: 'connect', toolkit: slug, toolkitName: info.name, logo: info.logo, reason: a.reason, status: 'pending', agentId: ctx.agent.id }, { unread: true });
    return { result: { requested: true, note: 'The owner has been shown a card to connect it. Stop here and say you are waiting for that. When they connect it you will be told, and you can then carry on with this task. Do not retry.' } };
  },
});
defineTool({
  name: 'apps_list',
  description: 'List the connected apps you are allowed to use.',
  schema: z.object({}),
  activity: () => ({ kind: 'apps', text: 'Checking connected apps' }),
  async handler(_a, ctx) {
    try {
      const connected = [...(await connectedToolkits())];
      return { result: { usable: connected.filter((t) => agentMayUse(ctx.agent.id, t)), connected_but_not_granted_to_you: connected.filter((t) => !agentMayUse(ctx.agent.id, t)) } };
    } catch (e) { return { result: { error: e instanceof NotConfigured ? 'Connected apps are not set up on this install.' : String((e as Error).message) } }; }
  },
});
defineTool({
  name: 'apps_find_tools',
  description: 'Find the actions available in a connected app, e.g. app "gmail", query "search messages". Returns tool names to use with apps_run, and their input schema when you pass an exact tool name.',
  schema: z.object({ app: z.string(), query: z.string().optional(), tool: z.string().optional().describe('Exact tool name to get its input schema') }),
  activity: (a) => ({ kind: 'apps', text: `Looking at what ${clip(a.app, 24)} can do` }),
  async handler(a, ctx) {
    const slug = a.app.toLowerCase();
    if (!agentMayUse(ctx.agent.id, slug)) return { result: { error: `You have not been given access to ${a.app}. Use request_connection.` } };
    try {
      if (a.tool) return { result: { tool: a.tool, input_schema: await toolSchema(a.tool) } };
      return { result: await searchTools(slug, a.query ?? '') };
    } catch (e) { return { result: { error: String((e as Error).message) } }; }
  },
});
defineTool({
  name: 'apps_run',
  description: 'Run one action in a connected app. Reading runs straight away. Anything that creates, changes, sends or deletes is shown to the owner for approval first, with these exact arguments.',
  schema: z.object({ tool: z.string().regex(/^[A-Z0-9_]+$/, 'Tool names are upper case, e.g. GMAIL_FETCH_EMAILS'), arguments: z.record(z.string(), z.unknown()).default({}) }),
  activity: (a) => ({ kind: 'apps', text: `${isReadOnlySlug(a.tool) ? 'Reading from' : 'Working in'} ${toolkitOfSlug(a.tool)}` }),
  policy: (a) => {
    const toolkit = toolkitOfSlug(a.tool);
    const read = isReadOnlySlug(a.tool);
    const destructive = /_(DELETE|REMOVE|TRASH|PURGE|ARCHIVE)(_|$)/.test(a.tool);
    const money = /_(PAY|PURCHASE|CHARGE|REFUND|CHECKOUT|ORDER)(_|$)/.test(a.tool);
    return {
      risk: read ? 'read' : money ? 'purchase' : destructive ? 'destructive' : 'external-send',
      facets: { toolkit, action: a.tool },
      title: `${read ? 'Read from' : 'Change something in'} ${toolkit}: ${a.tool.replace(/_/g, ' ').toLowerCase()}`,
      detail: clip(JSON.stringify(a.arguments, null, 2), 700),
      payload: { tool: a.tool, arguments: a.arguments },
    };
  },
  async handler(a, ctx) {
    const toolkit = toolkitOfSlug(a.tool);
    if (a.tool.startsWith('COMPOSIO_')) return { result: { error: 'Meta tools are not available. Use apps_find_tools and a specific tool name.' } };
    if (!agentMayUse(ctx.agent.id, toolkit)) return { result: { error: `You have not been given access to ${toolkit}. Use request_connection.` } };
    try {
      const r = await executeTool(a.tool, a.arguments);
      if (!isReadOnlySlug(a.tool)) recordChange({ actor: ctx.actor, targetType: 'external', targetId: a.tool, targetLabel: `${toolkit}: ${a.tool.replace(/_/g, ' ').toLowerCase()}`, action: 'run', reason: 'Action in a connected app, approved by you or allowed by a standing rule', runId: ctx.run?.id, chatId: ctx.chat.id, after: clip(JSON.stringify(a.arguments), 4000), restorable: false, restoreNote: 'Actions in connected apps cannot be reversed from Kanto Bot. Undo it in the app itself if the app allows.' });
      if (r.error) return { result: { error: r.error } };
      const serialized = JSON.stringify(r.data ?? null);
      if (serialized.length > 24_000 && !ctx.inScript) return { result: { data_truncated: true, total_chars: serialized.length, preview: serialized.slice(0, 24_000) } };
      return { result: { data: r.data ?? null } };
    } catch (e) {
      const text = clip(String((e as Error).message), 600);
      return { result: { error: text } };
    }
  },
});

// ---------- goals, feed, knowledge ----------
defineTool({
  name: 'list_goals',
  description: "List the owner's goals with their next steps and linked tasks.",
  schema: z.object({}),
  activity: () => ({ kind: 'working', text: 'Looking at your goals' }),
  handler: () => ({ result: listGoals().filter((g) => g.status !== 'done').map((g) => ({ goal_id: g.id, title: g.title, detail: g.detail, kind: g.kind, next_steps: g.nextSteps.map((s) => ({ text: s.text, done: s.done })) })) }),
});
defineTool({
  name: 'suggest_goal_step',
  description: "Suggest one concrete next step for one of the owner's goals. It appears as a suggestion the owner can accept or remove; it does not change the goal.",
  schema: z.object({ goal_id: z.string(), step: z.string().min(3).max(240) }),
  activity: () => ({ kind: 'working', text: 'Suggesting a next step' }),
  handler(a, ctx) {
    const g = suggestStep(a.goal_id, a.step, ctx.agent.id, ctx.actor, ctx.run?.id);
    return { result: g ? { suggested: true } : { error: 'No such goal. Use list_goals.' } };
  },
});
defineTool({
  name: 'feed_post',
  description: "Add an item to the owner's feed: a research finding, an update or a short summary worth seeing later. Always include the source link when it came from the web, and when it was published if known.",
  schema: z.object({
    title: z.string().min(3).max(160),
    summary: z.string().max(800),
    url: z.string().url().refine((u) => /^https?:\/\//i.test(u), 'URL must use http or https').optional(),
    source: z.string().optional().describe('Publication or site name'),
    published: z.string().optional().describe('ISO date if known'),
    topic: z.string().optional(),
    kind: z.enum(['finding', 'update', 'announcement', 'summary']).optional(),
  }),
  activity: () => ({ kind: 'writing', text: 'Adding to your feed' }),
  handler(a, ctx) {
    const r = postFeedItem({ agentId: ctx.agent.id, title: a.title, summary: a.summary, url: a.url ?? null, source: a.source ?? null, publishedAt: a.published ? Date.parse(a.published) || null : null, topic: a.topic ?? null, kind: a.kind ?? 'finding' });
    return { result: r.muted ? { skipped: 'The owner has muted that topic.' } : r.duplicate ? { skipped: 'Already in the feed.' } : { posted: true } };
  },
});
defineTool({
  name: 'link_related',
  description: 'Suggest that two things are related (projects, decisions, documents, goals, tasks, chats, entities, facts, vault notes), with the reason. The owner sees it as a suggestion to confirm or remove; it changes nothing else. Refer to each thing by "type:title or id", e.g. "project:Website relaunch", "entity:Mac Studio", "vault:Devices/Home Router.md".',
  schema: z.object({ from: z.string(), to: z.string(), relation: z.string().max(40).default('related to'), reason: z.string().min(3).max(300) }),
  activity: () => ({ kind: 'working', text: 'Noting a connection' }),
  handler(a, ctx) {
    const parse = (s: string) => { const i = s.indexOf(':'); return i > 0 ? resolveEntity(s.slice(0, i).trim() as any, s.slice(i + 1).trim()) : null; };
    const from = parse(a.from), to = parse(a.to);
    if (!from || !to) return { result: { error: `Could not find ${!from ? a.from : a.to}. Use "type:title" with type one of project, decision, document, goal, task, chat, entity, fact, vault.` } };
    addLink({ from, to, relation: a.relation, reason: a.reason, source: { kind: 'agent', agentId: ctx.agent.id, runId: ctx.run?.id, chatId: ctx.chat.id }, status: 'suggested' });
    return { result: { suggested: true } };
  },
});
defineTool({
  name: 'record_decision',
  description: 'Record a decision the owner has made, so later work can refer to it. Only for decisions the owner actually made in this conversation.',
  schema: z.object({ title: z.string().min(3).max(160), detail: z.string().max(1200).default(''), project: z.string().optional() }),
  activity: () => ({ kind: 'writing', text: 'Recording a decision' }),
  handler(a, ctx) {
    const project = a.project ? resolveEntity('project', a.project) : null;
    const d = createDecision({ title: a.title, detail: a.detail, projectId: project?.id ?? null, chatId: ctx.chat.id }, ctx.actor, ctx.run?.id);
    return { result: { decision_id: d.id } };
  },
});
defineTool({
  name: 'propose_experiment',
  description: 'Propose trying two or three different approaches to a code or UI change in isolated copies of a project, so they can be compared on real measurements before anything is merged. This only creates the proposal: the owner decides whether to run it, and later which result (if any) to merge.',
  schema: z.object({
    project: z.string().describe('Project name'), title: z.string().min(3).max(120), goal: z.string().min(10).max(1000),
    approaches: z.array(z.object({ label: z.string().max(40), approach: z.string().min(10).max(1500) })).min(2).max(4),
    check_command: z.string().max(300).optional().describe('A command run in each copy to measure it, e.g. "npm test" or "npm run build"'),
  }),
  activity: () => ({ kind: 'working', text: 'Proposing an experiment' }),
  handler(a, ctx) {
    const r = proposeExperiment({ projectName: a.project, agentId: ctx.agent.id, title: a.title, goal: a.goal, approaches: a.approaches, checkCommand: a.check_command ?? null });
    if (!r.ok) return { result: { error: r.error } };
    appendRow(ctx.chat.id, 'card', { type: 'card', card: 'experiment', experimentId: r.experiment.id, title: r.experiment.title }, { unread: true });
    return { result: { experiment_id: r.experiment.id, status: 'proposed; waiting for the owner to start it' } };
  },
});
