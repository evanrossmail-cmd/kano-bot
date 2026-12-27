import { appendRow, ensureMainChat } from './chats.js';
import { db, now } from './db.js';
import { diagnosticText } from './lib/diagnostic-text.js';
import { addChatNote } from './notes.js';
import { notify } from './notifications.js';

// Follow Hermes' autonomous delivery contract. A marker quoted in a real
// sentence (for example, instructions explaining NO_REPLY) is ordinary content.
export function routineOutcome(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  const lines = text.split(/\r?\n/);
  const marker = /^\s*[\x60*_]*(?:\[(?:silent|no[ _-]?reply|静默|沉默)\]|silent|no[ _-]?reply|heartbeat_ok|静默|沉默)[\x60*_.!。\s]*$/i;
  if (/^\[(?:silent|no[ _-]?reply|blocked_config:silent|静默|沉默)\]/i.test(text) ||
      marker.test(lines[0]) || marker.test(lines.at(-1)!)) return '';
  if (/^[\x60*_(\[]*(?:no (?:output|outcome|response|results?|updates?|changes?|action)(?: generated| needed| detected| required| found)?|nothing (?:new|to report|to send)|finished without a written reply)[\x60*_\])!. ]*$/i.test(text)) return '';
  return text;
}

// A failure archive includes the expanded prompt and a Python traceback. Use
// only the final exception line. Headings in normal prompts or answers (e.g.
// "## Errors") say nothing about whether the job ran successfully.
export function archivedFailure(raw: string): string | null {
  const doc = raw.replace(/\r\n?/g, '\n');
  const header = doc.split(/^## Prompt\s*$/m, 1)[0];
  const status = /^\*\*Status:\*\* ((?:script failed|monitor source failed|blocked)\b.*)$/im.exec(header);
  if (status) return diagnosticText(status[1]);
  const error = /^# Cron Job: [^\n]*\n+Error: (.+)/i.exec(header);
  if (error) return diagnosticText(error[1]);
  if (!/^# Cron Job: .* \(FAILED\)\n/i.test(header) || /^\*\*Prompt Characters:/m.test(header)) return null;
  const marker = '\n## Error\n\n```\n';
  const index = doc.lastIndexOf(marker);
  if (index < 0) return 'Routine failed';
  const last = doc.slice(index + marker.length).trim().replace(/\n```$/, '').trim().split('\n').at(-1);
  return last ? diagnosticText(last) : 'Routine failed';
}

// Hermes frames current archives with Python Unicode character counts. Skip the
// declared prompt even if it quotes headings. Retry incomplete files next poll.
export function archivedOutcome(raw: string): string | null {
  const doc = raw.replace(/\r\n?/g, '\n');
  const header = doc.split(/^## Prompt\s*$/m, 1)[0];
  if (/^\*\*Status:\*\* (?:silent|no_change|script failed|monitor source failed|BLOCKED)\b/im.test(header)) return '';
  if (/^# Cron Job: .* \(FAILED\)\n/i.test(header) && !/^\*\*Prompt Characters:/m.test(header)) return '';
  if (/^\*\*Mode:\*\* no_agent/m.test(header)) {
    const separator = /^---[ \t]*\n/m.exec(doc);
    return separator ? routineOutcome(doc.slice(separator.index + separator[0].length)) : '';
  }
  const prompt = /^\*\*Prompt Characters:\*\* (\d+)\n## Prompt\n\n/m.exec(doc);
  if (prompt) {
    const body = Array.from(doc.slice(prompt.index + prompt[0].length));
    const rest = body.slice(Number(prompt[1])).join('');
    const frame = /^\n\n\*\*Response Characters:\*\* (\d+)\n## Response\n\n/.exec(rest);
    if (!frame) return null;
    const chars = Array.from(rest.slice(frame[0].length));
    if (chars.length !== Number(frame[1]) + 1 || chars.at(-1) !== '\n') return null;
    return routineOutcome(chars.slice(0, -1).join(''));
  }
  // Old writers don't frame the prompt. It can quote the heading itself.
  const heading = Array.from(doc.matchAll(/^##[ \t]+Response[ \t]*\n/gim)).at(-1);
  if (heading) return routineOutcome(doc.slice(heading.index! + heading[0].length));
  if (/^# Cron Job:|^## Prompt\s*$/im.test(doc)) return '';
  return routineOutcome(doc);
}

/** Playbook steps report as `playbook:<step>`: the playbook sends its own notifications. */
export function deliverRoutine(agentId: string, jobId: string, name: string, key: string, raw: string): boolean {
  if (!record(agentId, jobId, name, key, raw)) return false;
  const text = routineOutcome(raw);
  if (text && !jobId.startsWith('playbook:')) {
    notify({ kind: 'routine', title: name, text: text.replace(/\s+/g, ' ').slice(0, 220), agentId, chatId: ensureMainChat(agentId).id });
  }
  return true;
}

// Commit the receipt and result together. Quiet runs also need receipts.
const record = db.transaction((agentId: string, jobId: string, name: string, key: string, raw: string): boolean => {
  const seen = db.prepare('INSERT OR IGNORE INTO routine_runs_seen(agent_id,job_id,run_key,seen_at) VALUES (?,?,?,?)')
    .run(agentId, jobId, key, now());
  if (!seen.changes) return false;
  const text = routineOutcome(raw);
  if (text) {
    const main = ensureMainChat(agentId);
    appendRow(main.id, 'message', {
      type: 'message', role: 'assistant', text, from: { kind: 'routine', id: jobId, name },
    }, { unread: true });
    addChatNote(main.id, agentId, `Your routine "${name}" posted to this chat: ${text.replace(/\s+/g, ' ').slice(0, 320)}`);
  }
  return true;
});
