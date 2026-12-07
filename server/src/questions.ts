import { appendRow, getRow, patchRow } from './chats.js';
import { db } from './db.js';
import { HermesError, hermesClient } from './hermes/client.js';
import { notify } from './notifications.js';
import type { Agent, CardBody, Chat } from './types.js';

/**
 * Question cards: an agent asks the owner something with Hermes's built-in `clarify` tool, the run
 * waits, and the owner answers on the card (tap a choice, pick several, or type an answer). The
 * card row itself holds the state; Hermes holds the waiting turn.
 */
type QuestionCard = Extract<CardBody, { card: 'question' }>;
const RECOMMENDED = /\s*\(recommended\)\s*$/i;
const SKIP_HINT = /^reply\s+["“]?skip["”]?\s+to\s+skip\b/i;

function findQuestion(chatId: string, promptId: string): { seq: number; body: QuestionCard } | null {
  const r = db.prepare("SELECT seq, body FROM rows WHERE chat_id=? AND kind='card' AND json_extract(body,'$.card')='question' AND json_extract(body,'$.promptId')=? ORDER BY seq DESC LIMIT 1").get(chatId, promptId) as { seq: number; body: string } | undefined;
  return r ? { seq: r.seq, body: JSON.parse(r.body) as QuestionCard } : null;
}

/** Hermes asked a question: show the card once per prompt (a reconnect may report it again). */
export function openQuestion(ctx: { run: { id: string }; chat: Chat; agent: Agent }, ev: { prompt_id: string; execution_generation: number; question?: string; choices?: string[]; multi_select?: boolean }): number {
  const existing = findQuestion(ctx.chat.id, ev.prompt_id);
  if (existing) return existing.seq;
  // Hermes writes for text chats too: it tags its recommended choice and adds a "reply skip" line. The card shows
  // clean choices with the recommendation marked and a Skip button, and answers with Hermes's exact labels.
  const rawChoices = (ev.choices ?? []).map((c) => String(c).slice(0, 200)).filter(Boolean).slice(0, 4);
  const recommended = rawChoices.findIndex((c) => RECOMMENDED.test(c));
  const lines = String(ev.question ?? '').split('\n');
  const skippable = lines.some((l) => SKIP_HINT.test(l.trim()));
  const question = lines.filter((l) => !SKIP_HINT.test(l.trim())).join('\n').trim().slice(0, 2000) || 'Question';
  const card: QuestionCard = {
    type: 'card', card: 'question', promptId: ev.prompt_id, generation: ev.execution_generation, runId: ctx.run.id,
    question, choices: rawChoices.map((c) => c.replace(RECOMMENDED, '').trim()), rawChoices, ...(recommended >= 0 ? { recommended } : {}), ...(skippable ? { skippable } : {}),
    multiSelect: !!ev.multi_select && rawChoices.length > 0, status: 'pending',
  };
  const row = appendRow(ctx.chat.id, 'card', card, { unread: true });
  notify({ kind: 'approval', text: `${ctx.agent.name} has a question: ${card.question.slice(0, 120)}`, agentId: ctx.agent.id, chatId: ctx.chat.id });
  return row.seq;
}

/** Hermes says the question is no longer waiting (answered elsewhere, timed out, or the turn moved on). */
export function settleQuestion(chatId: string, promptId: string) {
  const q = findQuestion(chatId, promptId);
  if (q && q.body.status === 'pending') patchRow<QuestionCard>(chatId, q.seq, (b) => ({ ...b, status: 'expired' }));
}

/** A run ended: any question it was still waiting on can no longer be answered. */
export function expireQuestionsForRun(chatId: string, runId: string) {
  for (const r of db.prepare("SELECT seq FROM rows WHERE chat_id=? AND kind='card' AND json_extract(body,'$.card')='question' AND json_extract(body,'$.runId')=? AND json_extract(body,'$.status')='pending'").all(chatId, runId) as { seq: number }[]) {
    patchRow<QuestionCard>(chatId, r.seq, (b) => ({ ...b, status: 'expired' }));
  }
}

/** The owner answered on the card. Multi-select answers go to Hermes as a JSON list of the chosen labels. */
export async function answerQuestion(chatId: string, seq: number, raw: string | string[], deps: { profileOf: (agentId: string) => string | null; runOf: (runId: string) => { hermes_run_id: string | null; agent_id: string; status: string } | null }): Promise<{ ok: true } | { ok: false; error: string; status: 400 | 404 | 409 | 502 }> {
  const row = getRow(chatId, seq);
  const card = row?.body as QuestionCard | undefined;
  if (!card || card.type !== 'card' || card.card !== 'question') return { ok: false, error: 'not a question', status: 404 };
  if (card.status !== 'pending') return { ok: false, error: `already ${card.status}`, status: 409 };
  const picked = Array.isArray(raw) ? raw.map((x) => String(x).trim()).filter(Boolean) : [];
  const text = Array.isArray(raw) ? '' : String(raw ?? '').trim();
  if (card.multiSelect && picked.length) {
    if (picked.some((p) => !card.choices.includes(p))) return { ok: false, error: 'pick from the choices offered', status: 400 };
  } else if (!text) return { ok: false, error: 'an answer is required', status: 400 };
  // A picked choice goes back as Hermes's exact label; anything else is the owner's own words.
  const exact = (label: string) => card.rawChoices?.[card.choices.indexOf(label)] ?? label;
  const answer = card.multiSelect && picked.length ? JSON.stringify(picked.map(exact)) : (card.choices.includes(text) ? exact(text) : text.slice(0, 4000));
  const run = deps.runOf(card.runId);
  const profile = run ? deps.profileOf(run.agent_id) : null;
  if (!run?.hermes_run_id || !profile || !['running', 'waiting'].includes(run.status)) {
    patchRow<QuestionCard>(chatId, seq, (b) => ({ ...b, status: 'expired' }));
    return { ok: false, error: 'This question is no longer waiting (the run ended).', status: 409 };
  }
  // Claim it first so a double tap cannot answer twice.
  const shown = card.multiSelect && picked.length ? picked.join(', ') : text.slice(0, 4000);
  patchRow<QuestionCard>(chatId, seq, (b) => ({ ...b, status: 'answered', answer: shown }));
  try {
    await hermesClient(profile).clarify(run.hermes_run_id, { request_id: card.promptId, execution_generation: card.generation, answer });
    return { ok: true };
  } catch (e: any) {
    if (e instanceof HermesError && (e.status === 404 || e.status === 409)) {
      patchRow<QuestionCard>(chatId, seq, (b) => ({ ...b, status: 'expired', answer: undefined }));
      return { ok: false, error: 'This question is no longer waiting (it timed out or the run ended).', status: 409 };
    }
    patchRow<QuestionCard>(chatId, seq, (b) => ({ ...b, status: 'pending', answer: undefined }));
    return { ok: false, error: String(e?.message ?? e).slice(0, 300), status: 502 };
  }
}
