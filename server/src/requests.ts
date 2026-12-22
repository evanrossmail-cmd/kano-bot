import { clip } from './activity.js';
import { getAgent } from './agents.js';
import { appendRow, patchRow, teamChat } from './chats.js';
import { db, now } from './db.js';
import { newId } from './lib/ids.js';
import { addChatNote } from './notes.js';
import { limits, onRunFinished, startRun, whenDone } from './runs.js';
import type { Agent, CardBody, Chat } from './types.js';
import { budgetStop } from './usage.js';

/**
 * Agent-to-agent requests. One persistent agent asks another for help; the
 * exchange happens in a real conversation between the two (a "team" chat) that
 * the owner can open and read. Every request is a Hermes run in the receiving
 * agent's own profile and session.
 *
 * Bounds, so work cannot bounce around indefinitely:
 *   - depth: a request chain may only go `maxDelegationDepth` agents deep
 *   - no cycles: an agent already waiting in the chain cannot be asked again
 *   - fan-out: one piece of work may make at most `maxRequestsPerRootRun` requests in total
 *   - time: the asker waits at most `requestTimeoutSec`
 *   - cost: a "stop" budget refuses new requests like any other run
 */
export interface RequestResult { ok: boolean; answer?: string; refused?: string; teamChatId?: string; requestId?: string }

export async function askAgent(from: Agent, to: Agent, request: string, ctx: { run: any | null; chat: Chat }): Promise<RequestResult> {
  const lim = limits();
  if (to.id === from.id) return { ok: false, refused: 'You cannot send a request to yourself.' };
  const depth = (ctx.run?.depth ?? 0) + 1;
  if (depth > lim.maxDelegationDepth) return { ok: false, refused: `Request depth limit reached (${lim.maxDelegationDepth}). Answer with what you have, or tell the owner what is still needed.` };
  const rootId = ctx.run?.root_run_id ?? ctx.run?.id ?? null;
  if (rootId) {
    // Who is already waiting further up this chain?
    const chain: string[] = [];
    for (let r = ctx.run; r; r = r.parent_run_id ? db.prepare('SELECT * FROM runs WHERE id=?').get(r.parent_run_id) : null) chain.push(r.agent_id);
    if (chain.includes(to.id)) return { ok: false, refused: `${to.name} is already waiting on this same piece of work, so asking them would go in a circle.` };
    const made = (db.prepare('SELECT COUNT(*) n FROM agent_requests WHERE root_run_id=?').get(rootId) as any).n as number;
    if (made >= lim.maxRequestsPerRootRun) return { ok: false, refused: `This piece of work has already made ${made} requests to other agents (the limit). Finish with what you have.` };
  }
  const stop = budgetStop(to.id);
  if (stop) return { ok: false, refused: stop };
  if (to.status !== 'ready') return { ok: false, refused: `${to.name} is not set up yet (${to.statusDetail ?? to.status}).` };

  const team = teamChat(from.id, to.id, { a: from.name, b: to.name });
  const id = newId('req');
  const card: CardBody = { type: 'card', card: 'request', requestId: id, fromAgentId: from.id, toAgentId: to.id, teamChatId: team.id, summary: `Asked ${to.name}: ${clip(request.replace(/\s+/g, ' '), 140)}`, status: 'running' };
  const cardRow = appendRow(ctx.chat.id, 'card', card);
  const run = startRun({
    agentId: to.id, chatId: team.id, origin: 'agent', parentRunId: ctx.run?.id ?? null,
    input: `Request from ${from.name}${from.role ? ` (${from.role})` : ''}:\n\n${request}`,
    display: request, from: { kind: 'agent', id: from.id, name: from.name },
  });
  db.prepare('INSERT INTO agent_requests(id,from_agent_id,to_agent_id,team_chat_id,from_run_id,to_run_id,root_run_id,depth,request,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, from.id, to.id, team.id, ctx.run?.id ?? null, run.id, rootId ?? run.id, depth, request, now());

  cards.set(id, { chatId: ctx.chat.id, seq: cardRow.seq });

  const done = await whenDone(run.id, lim.requestTimeoutSec * 1000);
  // settleRequest() has recorded the outcome by now, or will when the answer comes.
  if (!done || ['queued', 'running', 'waiting'].includes(done.status)) return { ok: false, teamChatId: team.id, requestId: id, refused: `${to.name} has not answered within ${lim.requestTimeoutSec} seconds. They are still working; the owner can see the conversation. Do not ask again.` };
  if (done.status !== 'completed') return { ok: false, teamChatId: team.id, requestId: id, refused: `${to.name} could not complete the request (${done.status}${done.error ? `: ${clip(done.error, 200)}` : ''}).` };
  return { ok: true, answer: clip(String(done.output ?? ''), 12_000), teamChatId: team.id, requestId: id };
}

/** Where each open request is shown. After a restart it is looked up instead. */
const cards = new Map<string, { chatId: string; seq: number }>();
function findCard(req: any): { chatId: string; seq: number } | undefined {
  const known = cards.get(req.id);
  if (known || !req.from_run_id) return known;
  return db.prepare("SELECT chat_id AS chatId, seq FROM rows WHERE chat_id=(SELECT chat_id FROM runs WHERE id=?) AND kind='card' AND json_extract(body,'$.requestId')=? ORDER BY seq DESC LIMIT 1").get(req.from_run_id, req.id) as any;
}

/** Records how a request ended whenever that is: long after the asker stopped waiting, or after a restart. */
function settleRequest(run: any) {
  if (run.origin !== 'agent') return;
  const req = db.prepare("SELECT * FROM agent_requests WHERE to_run_id=? AND status='running'").get(run.id) as any;
  if (!req) return;
  const ok = run.status === 'completed';
  const answer = ok ? String(run.output ?? '') : '';
  const status = ok ? 'answered' : 'failed';
  db.prepare('UPDATE agent_requests SET status=?, answer=?, ended_at=? WHERE id=?').run(status, answer || null, now(), req.id);
  const at = findCard(req);
  cards.delete(req.id);
  if (!at) return;
  patchRow<Extract<CardBody, { card: 'request' }>>(at.chatId, at.seq, (b) => ({ ...b, status, answer: answer ? clip(answer, 400) : undefined }));
  // The asker went on without it: tell them at the start of their next turn.
  if (answer && now() - req.created_at > limits().requestTimeoutSec * 1000) {
    addChatNote(at.chatId, req.from_agent_id, `${getAgent(run.agent_id)?.name ?? 'The other agent'} has now answered your earlier request "${clip(req.request.replace(/\s+/g, ' '), 80)}": ${clip(answer.replace(/\s+/g, ' '), 260)}`);
  }
}
onRunFinished.push(settleRequest);

export const listRequests = (agentId?: string) => {
  const rows = db.prepare(`SELECT * FROM agent_requests ${agentId ? 'WHERE from_agent_id=? OR to_agent_id=?' : ''} ORDER BY created_at DESC LIMIT 100`).all(...(agentId ? [agentId, agentId] : [])) as any[];
  if (!rows.length) return [];
  const names = new Map((db.prepare('SELECT id, name FROM agents').all() as { id: string; name: string }[]).map((a) => [a.id, a.name]));
  return rows.map((r) => ({
    id: r.id, fromAgentId: r.from_agent_id, toAgentId: r.to_agent_id, teamChatId: r.team_chat_id, fromRunId: r.from_run_id, toRunId: r.to_run_id, depth: r.depth,
    request: r.request, status: r.status, answer: r.answer, createdAt: r.created_at, endedAt: r.ended_at,
    fromName: names.get(r.from_agent_id) ?? 'Deleted agent',
    toName: names.get(r.to_agent_id) ?? 'Deleted agent',
  }));
};
