import { db, now } from '../db.js';
import { getHindsightSettings } from '../hindsight/service.js';
import { newId, sha256 } from '../lib/ids.js';
import { isChatPrivate } from '../memory/policies.js';
import { isConversationalNoise, scrubForMemory } from '../memory/scrub.js';
import type { WorkflowPattern } from './types.js';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'have',
  'will', 'your', 'please', 'could', 'would', 'should', 'can', 'you', 'just',
  'today', 'tomorrow', 'yesterday', 'morning', 'evening', 'tonight', 'now',
  'this', 'last', 'next', 'week', 'month', 'monday', 'tuesday', 'wednesday',
  'thursday', 'friday', 'saturday', 'sunday', 'some', 'any', 'all', 'give',
  'tell', 'show', 'make', 'help', 'what', 'when', 'where', 'how', 'does',
]);

function rowToPattern(r: any): WorkflowPattern {
  const parseArr = <T>(s: unknown): T[] => {
    try {
      const a = JSON.parse(String(s || '[]'));
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  };
  return {
    id: r.id,
    signature: r.signature,
    samplePrompt: r.sample_prompt,
    suggestedKind: r.suggested_kind,
    suggestedSchedule: r.suggested_schedule ?? null,
    occurrences: Number(r.occurrences ?? 1),
    chatIds: parseArr<string>(r.chat_ids_json),
    daysSeen: parseArr<string>(r.days_seen_json),
    hours: parseArr<number>(r.hours_json),
    status: r.status,
    lastSeenAt: Number(r.last_seen_at),
    createdAt: Number(r.created_at),
  };
}

/** Extract canonical intent tokens from a user prompt (strips dates, URLs, numbers, quotes). */
export function intentTokens(prompt: string): string[] {
  const cleaned = prompt
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' url ')
    .replace(/"[^"]*"|'[^']*'/g, ' ')
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d+(?:[:.,/-]\d+)*\b/g, ' ')
    .replace(/[^\p{L}\s]/gu, ' ');
  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  return [...new Set(tokens)].slice(0, 12).sort();
}

function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const setA = new Set(a);
  let inter = 0;
  for (const t of b) if (setA.has(t)) inter++;
  return inter / (setA.size + b.length - inter);
}

function inferAutomationSuggestion(prompt: string, hours: number[], daysSeen: string[]): {
  kind: 'routine' | 'playbook' | 'watcher';
  schedule: string | null;
} {
  const lower = prompt.toLowerCase();
  if (/\b(watch|monitor|track price|check if|alert me when|changes on|new release)\b/.test(lower) || /https?:\/\//.test(lower)) {
    return { kind: 'watcher', schedule: null };
  }
  // If user asks at roughly the same hour across >= 2 distinct days, propose a scheduled routine!
  if (hours.length >= 3 && daysSeen.length >= 2) {
    const sorted = [...hours].sort((a, b) => a - b);
    const medianHour = sorted[Math.floor(sorted.length / 2)];
    const withinTwoHours = hours.filter((h) => Math.abs(h - medianHour) <= 2).length;
    if (withinTwoHours / hours.length >= 0.66) {
      return { kind: 'routine', schedule: `0 ${medianHour} * * *` };
    }
  }
  if (/\b(every|daily|weekly|morning|digest|briefing|summarize|summary|triage|inbox|news|update)\b/.test(lower)) {
    const medianHour = hours.length ? [...hours].sort((a, b) => a - b)[Math.floor(hours.length / 2)] : 9;
    return { kind: 'routine', schedule: `0 ${medianHour} * * 1-5` };
  }
  return { kind: 'playbook', schedule: null };
}

/**
 * Observe a completed user prompt and cluster repeated workflows.
 * Strictly skips private chats, trivial one-liners, and sensitive text.
 */
export function observeWorkflowPrompt(params: {
  chatId: string;
  userText: string;
  nowMs?: number;
}): WorkflowPattern | null {
  if (!params.userText?.trim()) return null;
  if (isChatPrivate(params.chatId)) return null;
  if (isConversationalNoise(params.userText, '')) return null;

  const settings = getHindsightSettings();
  const scrubbed = scrubForMemory(params.userText, settings.exclusions);
  if (scrubbed.blocked) return null;
  const text = scrubbed.text.trim();
  if (text.length < 18 || text.length > 800) return null;

  const tokens = intentTokens(text);
  if (tokens.length < 3) return null;

  const ts = params.nowMs ?? now();
  const d = new Date(ts);
  const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hour = d.getHours();

  // Compare against recent patterns (last 45 days) for fuzzy intent clustering
  const recent = (db.prepare('SELECT * FROM workflow_patterns WHERE last_seen_at >= ? ORDER BY last_seen_at DESC LIMIT 120')
    .all(ts - 45 * 24 * 3600_000) as any[]).map(rowToPattern);

  let matched: WorkflowPattern | null = null;
  let bestSim = 0;
  for (const p of recent) {
    const pTokens = intentTokens(p.samplePrompt);
    const sim = jaccard(tokens, pTokens);
    if (sim >= 0.62 && sim > bestSim) {
      bestSim = sim;
      matched = p;
    }
  }

  if (matched) {
    if (matched.status === 'dismissed' || matched.status === 'accepted') return matched;
    const chatIds = [...new Set([...matched.chatIds, params.chatId])].slice(-20);
    const daysSeen = [...new Set([...matched.daysSeen, dayKey])].slice(-30);
    const hours = [...matched.hours, hour].slice(-30);
    const occurrences = matched.occurrences + 1;
    const suggestion = inferAutomationSuggestion(matched.samplePrompt, hours, daysSeen);
    // Promote to 'ready' once seen >= 3 times across >= 2 days, or >= 4 times total
    const nextStatus = matched.status === 'observing' && ((occurrences >= 3 && daysSeen.length >= 2) || occurrences >= 4)
      ? 'ready'
      : matched.status;

    db.prepare(`
      UPDATE workflow_patterns
      SET occurrences=?, chat_ids_json=?, days_seen_json=?, hours_json=?,
          suggested_kind=?, suggested_schedule=?, status=?, last_seen_at=?
      WHERE id=?
    `).run(
      occurrences,
      JSON.stringify(chatIds),
      JSON.stringify(daysSeen),
      JSON.stringify(hours),
      suggestion.kind,
      suggestion.schedule,
      nextStatus,
      ts,
      matched.id,
    );
    const updated = db.prepare('SELECT * FROM workflow_patterns WHERE id=?').get(matched.id);
    return updated ? rowToPattern(updated) : null;
  }

  const signature = sha256(tokens.join(' ')).slice(0, 24);
  const id = newId('pat');
  const suggestion = inferAutomationSuggestion(text, [hour], [dayKey]);
  db.prepare(`
    INSERT OR IGNORE INTO workflow_patterns(
      id, signature, sample_prompt, suggested_kind, suggested_schedule,
      occurrences, chat_ids_json, days_seen_json, hours_json, status, last_seen_at, created_at
    ) VALUES (?,?,?,?,?,1,?,?,?,'observing',?,?)
  `).run(
    id,
    signature,
    text.slice(0, 260),
    suggestion.kind,
    suggestion.schedule,
    JSON.stringify([params.chatId]),
    JSON.stringify([dayKey]),
    JSON.stringify([hour]),
    ts,
    ts,
  );
  // Keep table bounded
  db.prepare("DELETE FROM workflow_patterns WHERE status='observing' AND last_seen_at < ?").run(ts - 60 * 24 * 3600_000);
  const row = db.prepare('SELECT * FROM workflow_patterns WHERE id=?').get(id);
  return row ? rowToPattern(row) : null;
}

export function listWorkflowPatterns(opts: { status?: WorkflowPattern['status'] | 'actionable'; limit?: number } = {}): WorkflowPattern[] {
  const limit = Math.max(1, Math.min(100, opts.limit ?? 20));
  if (opts.status === 'actionable') {
    return (db.prepare("SELECT * FROM workflow_patterns WHERE status IN ('ready','proposed') ORDER BY occurrences DESC, last_seen_at DESC LIMIT ?").all(limit) as any[]).map(rowToPattern);
  }
  if (opts.status) {
    return (db.prepare('SELECT * FROM workflow_patterns WHERE status=? ORDER BY occurrences DESC, last_seen_at DESC LIMIT ?').all(opts.status, limit) as any[]).map(rowToPattern);
  }
  return (db.prepare('SELECT * FROM workflow_patterns ORDER BY occurrences DESC, last_seen_at DESC LIMIT ?').all(limit) as any[]).map(rowToPattern);
}

export function setWorkflowPatternStatus(id: string, status: WorkflowPattern['status']): WorkflowPattern | null {
  db.prepare('UPDATE workflow_patterns SET status=?, last_seen_at=? WHERE id=?').run(status, now(), id);
  const row = db.prepare('SELECT * FROM workflow_patterns WHERE id=?').get(id);
  return row ? rowToPattern(row) : null;
}
