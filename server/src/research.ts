import { saveAttachmentBuffer } from './attachments.js';
import { appendRow } from './chats.js';
import { db, now } from './db.js';
import { createPdfBuffer } from './file-create.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import { notify } from './notifications.js';
import { runEphemeralHermesTurn, turnModel } from './orchestrator.js';
import type { Agent, Attachment, Chat, ResearchRun } from './types.js';
import { budgetStop } from './usage.js';
import { writeVaultNote } from './vault-notes.js';

/** Research still working: one signal ends all of its turns. */
const activeResearch = new Map<string, AbortController>();

const toResearchRun = (r: any): ResearchRun => ({
  id: r.id,
  chatId: r.chat_id,
  agentId: r.agent_id,
  topic: r.topic,
  status: r.status,
  phase: r.phase ?? 'planning',
  subQuestions: (() => { try { return JSON.parse(r.sub_questions_json || '[]'); } catch { return []; } })(),
  sources: (() => { try { return JSON.parse(r.sources_json || '[]'); } catch { return []; } })(),
  vaultPath: r.vault_path ?? null,
  pdfAttachmentId: r.pdf_attachment_id ?? null,
  summary: r.summary ?? '',
  error: r.error ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const emitResearch = (chatId: string, agentId?: string) => hub.emit({ type: 'changed', what: 'slash', chatId, agentId });

export function listResearchRuns(chatId?: string, limit = 10): ResearchRun[] {
  const lim = Math.max(1, Math.min(50, limit));
  const rows = chatId
    ? db.prepare('SELECT * FROM research_runs WHERE chat_id=? ORDER BY updated_at DESC LIMIT ?').all(chatId, lim)
    : db.prepare('SELECT * FROM research_runs ORDER BY updated_at DESC LIMIT ?').all(lim);
  return (rows as any[]).map(toResearchRun);
}

export function getResearchRun(id: string): ResearchRun | null {
  const row = db.prepare('SELECT * FROM research_runs WHERE id=?').get(id);
  return row ? toResearchRun(row) : null;
}

export function stopResearchRun(id: string): ResearchRun | null {
  const cur = getResearchRun(id);
  if (!cur || cur.status !== 'running') return cur;
  db.prepare("UPDATE research_runs SET status='stopped', phase='stopped', updated_at=? WHERE id=? AND status='running'").run(now(), id);
  appendRow(cur.chatId, 'event', { type: 'event', event: 'run', text: `Stopped /research: "${cur.topic.slice(0, 100)}"` });
  activeResearch.get(id)?.abort();
  emitResearch(cur.chatId, cur.agentId);
  return getResearchRun(id);
}

export function shutdownResearchRunners() {
  db.prepare("UPDATE research_runs SET status='stopped', phase='stopped', updated_at=? WHERE status='running'").run(now());
}

function slugifyTopic(topic: string): string {
  const slug = topic
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const stamp = new Date().toISOString().slice(0, 10);
  return `${stamp}-${slug || 'brief'}`;
}

function extractSourcesFromMarkdown(text: string): { title: string; url: string }[] {
  const seen = new Set<string>();
  const out: { title: string; url: string }[] = [];
  const mdLinks = text.matchAll(/\[([^\]]{2,120})\]\((https?:\/\/[^\s)]+)\)/g);
  for (const m of mdLinks) {
    const url = m[2]!.replace(/[.,;:]+$/, '');
    if (!seen.has(url)) {
      seen.add(url);
      out.push({ title: m[1]!.trim(), url });
    }
  }
  const bareLinks = text.matchAll(/(?<!\()https?:\/\/[^\s)>"'\]`]+/g);
  for (const m of bareLinks) {
    const url = m[0]!.replace(/[.,;:]+$/, '');
    if (!seen.has(url)) {
      seen.add(url);
      let title = url;
      try { title = new URL(url).hostname; } catch { /* ignore */ }
      out.push({ title, url });
    }
  }
  return out.slice(0, 30);
}

function parseSubQuestions(raw: string, topic: string, count: number): string[] {
  const jsonMatch = raw.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (Array.isArray(parsed)) {
        const clean = parsed.map((x) => String(x ?? '').trim()).filter((x) => x.length > 8).slice(0, count);
        if (clean.length >= 2) return clean;
      }
    } catch { /* fall back */ }
  }
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim())
    .filter((l) => l.length > 10 && !l.startsWith('{') && !l.startsWith('['));
  if (lines.length >= 2) return lines.slice(0, count);
  return [
    `What is the current state and landscape of ${topic}?`,
    `What are the key options, benchmarks, or tradeoffs for ${topic}?`,
    `What are the most important risks, gotchas, or recent developments in ${topic}?`,
  ];
}

function patchPhase(id: string, chatId: string, agentId: string, phase: string, extra: Record<string, unknown> = {}) {
  const sets = ['phase=?', 'updated_at=?'];
  const vals: unknown[] = [phase, now()];
  for (const [k, v] of Object.entries(extra)) {
    sets.push(`${k}=?`);
    vals.push(v);
  }
  vals.push(id);
  db.prepare(`UPDATE research_runs SET ${sets.join(', ')} WHERE id=?`).run(...vals);
  emitResearch(chatId, agentId);
}

export function startDeepResearch(
  chat: Chat,
  agent: Agent,
  rawTopic: string,
  opts: { exportPdf?: boolean; depth?: 'standard' | 'deep' } = {},
): ResearchRun {
  let topic = rawTopic.trim();
  let exportPdf = Boolean(opts.exportPdf);
  let depth: 'standard' | 'deep' = opts.depth ?? 'standard';

  if (/(?:^|\s)--pdf(?=\s|$)/i.test(topic)) {
    exportPdf = true;
    topic = topic.replace(/(?:^|\s)--pdf(?=\s|$)/gi, ' ').trim();
  }
  if (/(?:^|\s)--deep(?=\s|$)/i.test(topic)) {
    depth = 'deep';
    topic = topic.replace(/(?:^|\s)--deep(?=\s|$)/gi, ' ').trim();
  }
  if (!topic) throw new Error('Usage: /research <topic> (optional: --pdf, --deep)');
  const held = budgetStop(agent.id);
  if (held) throw new Error(held);

  const id = newId('res');
  const ts = now();
  db.prepare(
    `INSERT INTO research_runs(id,chat_id,agent_id,topic,status,phase,summary,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(id, chat.id, agent.id, topic.slice(0, 400), 'running', 'planning', 'Planning research angles…', ts, ts);

  appendRow(chat.id, 'event', {
    type: 'event',
    event: 'run',
    text: `Started /research${exportPdf ? ' (with PDF export)' : ''}: ${topic}`,
  });
  emitResearch(chat.id, agent.id);

  void executeDeepResearch(id, chat, agent, topic, { exportPdf, depth });
  return getResearchRun(id)!;
}

async function executeDeepResearch(
  id: string,
  chat: Chat,
  agent: Agent,
  topic: string,
  opts: { exportPdf: boolean; depth: 'standard' | 'deep' },
) {
  const abort = new AbortController();
  activeResearch.set(id, abort);
  const isStopped = () => abort.signal.aborted;
  const turn = { ...(await turnModel(agent, chat)), usage: { label: 'Research', agentId: agent.id, chatId: chat.id } };
  const subCount = opts.depth === 'deep' ? 5 : 3;

  try {
    // 1. Plan sub-questions. A slow or failed plan falls back to the standard angles.
    const planTurn = await runEphemeralHermesTurn({
      profile: agent.profile,
      ...turn,
      sessionPrefix: 'res_plan',
      timeoutMs: 45_000,
      signal: abort.signal,
      instructions:
        'You are a research planner. Break the user\'s topic into distinct, non-overlapping sub-questions that together provide comprehensive coverage. Respond ONLY with a JSON array of question strings.',
      input: `Create ${subCount} focused research sub-questions for:\n${topic}`,
    }).catch((e: any) => { log.warn('research', `planning ${id}: ${e?.message ?? e}`); return { output: '' }; });
    if (isStopped()) return;
    const subQuestions = parseSubQuestions(planTurn.output, topic, subCount);
    patchPhase(id, chat.id, agent.id, `researching 0/${subQuestions.length}`, {
      sub_questions_json: JSON.stringify(subQuestions),
      summary: `Exploring ${subQuestions.length} angles in parallel…`,
    });

    // 2. Parallel worker gathering
    let completedCount = 0, failed = 0, lastError = '';
    const findings = await Promise.all(
      subQuestions.map(async (q, idx) => {
        if (isStopped()) return { q, output: '' };
        try {
          const res = await runEphemeralHermesTurn({
            profile: agent.profile,
            ...turn,
            sessionPrefix: `res_w${idx + 1}`,
            timeoutMs: 120_000,
            signal: abort.signal,
            instructions:
              'You are a thorough research analyst. Use web search / browser tools when available to gather accurate, up-to-date facts, numbers, and source URLs. Cite sources inline as Markdown links [Source Title](https://...). Be concise, factual, and flag uncertainty rather than guessing.',
            input: `Overall topic: ${topic}\n\nYour assigned sub-question:\n${q}\n\nReturn concise bulleted findings with source URLs.`,
          });
          completedCount++;
          if (!isStopped()) {
            patchPhase(id, chat.id, agent.id, `researching ${completedCount}/${subQuestions.length}`, {
              summary: `Completed ${completedCount}/${subQuestions.length} research threads…`,
            });
          }
          return { q, output: res.output.trim() };
        } catch (e: any) {
          completedCount++; failed++;
          lastError = String(e?.message ?? e);
          return { q, output: `(Sub-query failed: ${lastError.slice(0, 160)})` };
        }
      }),
    );
    if (isStopped()) return;
    if (failed === subQuestions.length) throw new Error(lastError); // nothing to write a brief from

    // 3. Cross-check & synthesize
    patchPhase(id, chat.id, agent.id, 'synthesizing', {
      summary: 'Cross-checking findings and writing cited brief…',
    });

    const dossier = findings
      .map((f, i) => `### Thread ${i + 1}: ${f.q}\n${f.output || '(no output)'}`)
      .join('\n\n');

    const synthTurn = await runEphemeralHermesTurn({
      profile: agent.profile,
      ...turn,
      sessionPrefix: 'res_synth',
      timeoutMs: 120_000,
      signal: abort.signal,
      instructions:
        'You are a senior research editor. Synthesize the parallel research threads into a crisp, well-structured Markdown brief with:\n1. **Executive Summary** (3-5 bullets)\n2. **Key Findings** (organized by theme, with inline Markdown citations [Title](URL))\n3. **Tradeoffs, Gaps & Recommendations**\n4. **Sources** (deduplicated bullet list of URLs)\nCross-check claims across threads and call out any contradictions explicitly.',
      input: `Topic: ${topic}\n\nResearch threads:\n\n${dossier}`,
    });
    if (isStopped()) return;

    const briefMarkdown = synthTurn.output.trim() || dossier;
    const sources = extractSourcesFromMarkdown(briefMarkdown + '\n' + dossier);

    // 4. Save into Second Brain Knowledge Vault
    patchPhase(id, chat.id, agent.id, 'saving', {
      sources_json: JSON.stringify(sources),
      summary: 'Saving cited brief to Knowledge Vault…',
    });

    const vaultPath = `Research/${slugifyTopic(topic)}.md`;
    const frontmatter = [
      '---',
      `title: ${JSON.stringify(topic)}`,
      `date: ${new Date().toISOString().slice(0, 10)}`,
      `tags: [research, brief]`,
      `agent: ${agent.name}`,
      `sources_count: ${sources.length}`,
      '---',
      '',
    ].join('\n');

    let savedPath: string | null = null;
    try {
      writeVaultNote(vaultPath, `${frontmatter}# ${topic}\n\n${briefMarkdown}\n`, { kind: 'agent', id: agent.id, name: agent.name }, {
        reason: `Deep Research brief: ${topic}`,
        chatId: chat.id,
      });
      savedPath = vaultPath;
    } catch (e: any) {
      log.warn('research', `failed writing vault note ${vaultPath}: ${e?.message ?? e}`);
    }

    // Optional PDF export
    const attachments: Attachment[] = [];
    let pdfAttachmentId: string | null = null;
    if (opts.exportPdf) {
      try {
        const pdfBuf = await createPdfBuffer(topic, briefMarkdown);
        const att = saveAttachmentBuffer(chat.id, `${slugifyTopic(topic)}.pdf`, pdfBuf, 'application/pdf');
        attachments.push(att);
        pdfAttachmentId = att.id;
      } catch (e: any) {
        log.warn('research', `PDF export failed for ${topic}: ${e?.message ?? e}`);
      }
    }

    const cited = `${sources.length} cited source${sources.length === 1 ? '' : 's'}`;
    const where = savedPath ? `Saved to ${savedPath}` : 'Could not be saved to the Knowledge Vault';
    db.prepare(
      `UPDATE research_runs SET status='completed', phase='done', sources_json=?, vault_path=?, pdf_attachment_id=?, summary=?, updated_at=? WHERE id=?`,
    ).run(
      JSON.stringify(sources),
      savedPath,
      pdfAttachmentId,
      `${where} (${cited})`,
      now(),
      id,
    );

    const footer = `\n\n---\n*${savedPath ? `Saved to Knowledge Vault: \`${savedPath}\`` : where} · ${cited}${pdfAttachmentId ? ' · PDF attached' : ''}*`;
    appendRow(chat.id, 'message', {
      type: 'message',
      role: 'assistant',
      from: { kind: 'agent', id: agent.id, name: agent.name },
      text: briefMarkdown + footer,
      ...(attachments.length ? { attachments } : {}),
    }, { unread: true });

    notify({
      kind: 'done',
      title: `Research complete: ${topic.slice(0, 60)}`,
      text: `${where} (${cited}).`,
      priority: 'normal',
      agentId: agent.id,
      chatId: chat.id,
    });
    emitResearch(chat.id, agent.id);
  } catch (e: any) {
    if (isStopped()) return;
    const msg = String(e?.message ?? e).slice(0, 400);
    db.prepare("UPDATE research_runs SET status='failed', phase='failed', error=?, updated_at=? WHERE id=?")
      .run(msg, now(), id);
    appendRow(chat.id, 'notice', { type: 'notice', tone: 'error', text: `/research failed: ${msg}` });
    emitResearch(chat.id, agent.id);
  } finally {
    activeResearch.delete(id);
  }
}
