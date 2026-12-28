import { z } from 'zod';
import { getSetting, setSetting, db } from '../db.js';
import { createDocument, getDocument, updateDocument } from '../documents.js';
import { appendRow } from '../chats.js';
import { listGoals } from '../tasks.js';
import { defineTool, type ToolCtx } from './registry.js';

// Adapted from LifeOS USER/TELOS/TELOS.md. See licenses/lifeos/LICENSE.
const sections = ['Current State', 'Ideal State', 'Mission', 'Problems', 'Goals', 'Challenges', 'Risks', 'Strategies', 'Projects', 'Narratives', 'Wisdom'];
const title = 'LifeOS · My plan';
const key = (ctx:ToolCtx) => 'lifeos.document.' + ctx.agent.id;
const personalChat = (ctx:ToolCtx) => ['main','chat'].includes(ctx.chat.kind) && ctx.chat.agentId === ctx.agent.id;
function plan(ctx:ToolCtx) {
  const id = getSetting<string | null>(key(ctx),null);
  const doc = id ? getDocument(id) : null;
  return doc?.agentId === ctx.agent.id ? doc : null;
}

defineTool({
  name:'lifeos_review',
  description:'Use when the owner asks for LifeOS, TELOS, a LifeOS interview or a weekly LifeOS review. Read the current plan and this agent’s active Kanto goals. Interview one question at a time.',
  schema:z.object({}),
  activity:() => ({kind:'working',text:'Reviewing your LifeOS plan'}),
  handler(_,ctx) {
    if (!personalChat(ctx)) return {result:{error:'Open a direct conversation with this agent for personal planning.'}};
    const doc = plan(ctx);
    return {result:{
      plan:doc ? {title:doc.title, document_id:doc.id, content:doc.content, version:doc.version} : null,
      sections,
      goals:listGoals().filter(g => g.agentId === ctx.agent.id && g.status === 'active').map(g => ({id:g.id,title:g.title,next_step:g.nextSteps.find(s => !s.done)?.text})),
      guidance:doc ? 'Ask what changed since the last review. Compare current and desired state, identify evidence of progress and agree on one next step. Offer suggest_goal_step for a matching Kanto goal.' :
        'Start with one area the owner chooses. Ask where things stand, what a better outcome looks like and how they would recognise it. Skip irrelevant sections. Use only what they share. Offer to save their Markdown plan when ready.',
    }};
  },
});

defineTool({
  name:'lifeos_save',
  description:'Save the LifeOS plan discussed with the owner to this agent’s Library when requested. Use the full Markdown and the version from lifeos_review (zero for a new plan). Keep unrelated sections intact.',
  schema:z.object({content:z.string().trim().min(1).max(80000),base_version:z.number().int().nonnegative()}),
  activity:() => ({kind:'writing',text:'Saving your LifeOS plan'}),
  handler(a,ctx) {
    if (!personalChat(ctx)) return {result:{error:'Open a direct conversation with this agent for personal planning.'}};
    const saved = db.transaction(() => {
      const doc = plan(ctx);
      if ((doc?.version ?? 0) !== a.base_version) return null;
      const change = {content:a.content,actor:ctx.actor,chatId:ctx.chat.id,runId:ctx.run?.id,reason:'LifeOS planning review'};
      if (doc) return updateDocument(doc.id,{...change,baseVersion:a.base_version});
      const created = createDocument({...change,title,kind:'page',agentId:ctx.agent.id});
      setSetting(key(ctx),created.id);
      return created;
    })();
    if (!saved) return {result:{error:'The plan changed. Use lifeos_review before saving your edits.'}};
    appendRow(ctx.chat.id,'card',{type:'card',card:'document',documentId:saved.id,title:saved.title,version:saved.version,docKind:saved.kind,excerpt:a.content.slice(0,180)});
    return {result:{document_id:saved.id,version:saved.version,title:saved.title}};
  },
});
