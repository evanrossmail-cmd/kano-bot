import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-proactive-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';

const dbMod = await import('../../server/src/db.ts');
const agentsMod = await import('../../server/src/agents.ts');
const chatsMod = await import('../../server/src/chats.ts');
const tasksMod = await import('../../server/src/tasks.ts');
const vaultNotesMod = await import('../../server/src/vault-notes.ts');
const policiesMod = await import('../../server/src/memory/policies.ts');
const loopsMod = await import('../../server/src/proactive/open-loops.ts');
const attentionMod = await import('../../server/src/proactive/attention.ts');
const patternsMod = await import('../../server/src/proactive/patterns.ts');
const pulseMod = await import('../../server/src/proactive/pulse.ts');
const contextMod = await import('../../server/src/proactive/context.ts');
const stagedMod = await import('../../server/src/proactive/staged.ts');
const followupsMod = await import('../../server/src/proactive/followups.ts');
const routerMod = await import('../../server/src/proactive/router.ts');
const correlateMod = await import('../../server/src/proactive/correlate.ts');
const actionsMod = await import('../../server/src/proactive/actions.ts');
const draftsMod = await import('../../server/src/drafts.ts');
const registryMod = await import('../../server/src/bridge/registry.ts');
await import('../../server/src/bridge/tools-proactive.ts');

vaultNotesMod.ensureVaultInitialized();

after(() => {
  pulseMod.stopProactiveEngine();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const mainAgent = await agentsMod.createAgent({
  name: 'Clive',
  role: 'Main assistant',
  description: 'Proactive test agent',
  provider: 'test',
  model: 'test-model',
  isMain: true,
});
const mainChat = chatsMod.ensureMainChat(mainAgent.id);

test('open loops: extracts commitments, waiting-on items, and deadlines with temporal parsing', () => {
  const baseMs = Date.parse('2026-12-09T09:00:00Z');
  const res = loopsMod.extractOpenLoopsFromTurn({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    runId: 'run_1',
    userText: "I'm waiting on Alex for the Q4 budget deck by Friday.\nAlso remind me to send the invoice to Sarah tomorrow at 3pm.",
    nowMs: baseMs,
  });

  assert.equal(res.created.length, 2);
  const waiting = res.created.find((l) => l.kind === 'waiting_on');
  const followUp = res.created.find((l) => l.kind === 'follow_up');
  assert.ok(waiting, 'expected waiting_on loop');
  assert.ok(followUp, 'expected follow_up loop');
  assert.equal(waiting.counterparty, 'Alex');
  assert.ok(waiting.dueAt && waiting.dueAt > baseMs, 'Friday deadline parsed');
  assert.equal(followUp.counterparty, 'Sarah');
  assert.ok(followUp.dueAt && followUp.dueAt > baseMs, 'tomorrow 3pm deadline parsed');
});

test('open loops: respects private chats and auto-resolves from chat or sent email', () => {
  const privChat = chatsMod.createChat(mainAgent.id, 'chat', 'Private notes');
  policiesMod.setChatPrivacy(privChat.id, true);

  const privRes = loopsMod.extractOpenLoopsFromTurn({
    agentId: mainAgent.id,
    chatId: privChat.id,
    runId: 'run_priv',
    userText: "I'll wire the secret bonus to Marcus tomorrow.",
  });
  assert.equal(privRes.created.length, 0, 'private chat must never extract open loops');

  // Auto-resolve from subsequent chat turn
  const resolvedChat = loopsMod.extractOpenLoopsFromTurn({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    runId: 'run_2',
    userText: 'Alex replied with the Q4 budget deck!',
  });
  assert.ok(resolvedChat.resolved.length >= 1, 'expected Alex waiting-on loop to auto-resolve');
  assert.equal(resolvedChat.resolved[0].status, 'done');

  // Auto-resolve from sent email draft
  const resolvedMail = loopsMod.resolveMatchingLoopsForSentEmail({
    to: ['sarah@example.com'],
    subject: 'Invoice attached',
    body: 'Hi Sarah, here is the invoice.',
  });
  assert.ok(resolvedMail.length >= 1, 'expected Sarah invoice loop to auto-resolve on email send');
  assert.equal(resolvedMail[0].status, 'done');
});

test('workflow pattern mining: clusters repeated prompts and promotes to ready with schedule inference', () => {
  const day1 = new Date(2026, 11, 7, 9, 5).getTime();
  const day2 = new Date(2026, 11, 8, 9, 12).getTime();
  const day3 = new Date(2026, 11, 9, 8, 55).getTime();

  const p1 = patternsMod.observeWorkflowPrompt({
    chatId: mainChat.id,
    userText: 'Summarize my unread inbox emails and highlight urgent client replies from today',
    nowMs: day1,
  });
  assert.ok(p1);
  assert.equal(p1.status, 'observing');

  const p2 = patternsMod.observeWorkflowPrompt({
    chatId: mainChat.id,
    userText: 'Can you summarize my unread inbox emails and highlight urgent client replies?',
    nowMs: day2,
  });
  assert.ok(p2);
  assert.equal(p2.id, p1.id, 'should cluster with first pattern');
  assert.equal(p2.occurrences, 2);

  const p3 = patternsMod.observeWorkflowPrompt({
    chatId: mainChat.id,
    userText: 'Please summarize unread inbox emails and highlight any urgent client replies',
    nowMs: day3,
  });
  assert.ok(p3);
  assert.equal(p3.id, p1.id);
  assert.equal(p3.occurrences, 3);
  assert.equal(p3.status, 'ready', '3 occurrences across 3 days should promote pattern to ready');
  assert.equal(p3.suggestedKind, 'routine');
  assert.ok(p3.suggestedSchedule && p3.suggestedSchedule.includes('9'), `expected ~9am cron, got ${p3.suggestedSchedule}`);
});

test('attention budget & adaptive taste: gates delivery by focus/meeting/budget and learns from dismissals', () => {
  const baseAttention = {
    interruptible: true,
    reasons: [],
    quietHours: false,
    focusActive: false,
    inMeeting: false,
    currentMeetingTitle: null,
    idleSeconds: 5,
    online: true,
    dailyInterruptsUsed: 0,
    dailyInterruptsMax: 6,
  };

  // Normal interruptible -> desktop notification
  assert.equal(attentionMod.decideDelivery('open_loop', 'normal', baseAttention).delivery, 'notification');

  // Mid-meeting -> meeting_prep stays quiet chat; general nudges go silent
  const meetingAttention = { ...baseAttention, interruptible: false, inMeeting: true, currentMeetingTitle: 'Design Sync' };
  assert.equal(attentionMod.decideDelivery('meeting_prep', 'normal', meetingAttention).delivery, 'chat');
  assert.equal(attentionMod.decideDelivery('open_loop', 'normal', meetingAttention).delivery, 'silent');

  // Exhausted daily budget -> silent for normal urgency, allowed for high
  const budgetExhausted = { ...baseAttention, interruptible: false, dailyInterruptsUsed: 6 };
  assert.equal(attentionMod.decideDelivery('open_loop', 'normal', budgetExhausted).delivery, 'silent');
  assert.equal(attentionMod.decideDelivery('open_loop', 'high', budgetExhausted).delivery, 'notification');

  // Repeated dismissals suppress category automatically
  for (let i = 0; i < 5; i++) {
    attentionMod.recordProactiveFeedback('goal_nudge', 'dismissed');
  }
  const prefsAfter = attentionMod.getProactivePreferences();
  assert.ok(prefsAfter.categoryWeights.goal_nudge < 0.35);
  assert.equal(attentionMod.decideDelivery('goal_nudge', 'normal', baseAttention).delivery, 'silent');

  // Reset preferences for subsequent tests
  attentionMod.setProactivePreferences({
    enabled: true,
    maxDailyInterrupts: 6,
    categoryWeights: {
      meeting_prep: 1.0,
      open_loop: 1.0,
      morning_brief: 1.0,
      workflow_pattern: 0.85,
      goal_nudge: 0.75,
      mail_triage: 0.9,
      ready_digest: 0.95,
    },
    mutedCategories: [],
  });
});

test('pulse engine: prepares pre-flight meeting brief, syncs reminders, sends morning brief once, and injects <proactive_context>', async () => {
  // Morning timestamp: 09:00 local time
  const morningMs = new Date(2026, 11, 9, 9, 0, 0).getTime();
  const meetingStart = new Date(morningMs + 20 * 60_000).toISOString();
  const meetingEnd = new Date(morningMs + 50 * 60_000).toISOString();
  const endedStart = new Date(morningMs - 75 * 60_000).toISOString();
  const endedEnd = new Date(morningMs - 15 * 60_000).toISOString();

  // Seed an open loop related to the upcoming meeting
  loopsMod.upsertOpenLoop({
    kind: 'follow_up',
    title: 'Share Apollo launch metrics with Priya',
    counterparty: 'Priya',
    dueAt: morningMs - 3600_000, // 1h overdue
    sourceKind: 'manual',
  });

  const rowsBefore = chatsMod.listRows(mainChat.id).length;

  const summary = await pulseMod.runProactivePulse('manual', {
    nowMs: morningMs,
    probeSystem: false,
    skipLlmPolish: true,
    calendarEvents: [
      { calendar: 'Work', title: 'Apollo Launch Review', start: meetingStart, end: meetingEnd, location: 'Zoom', allDay: false },
      { calendar: 'Work', title: 'Weekly Standup', start: endedStart, end: endedEnd, location: '', allDay: false },
    ],
    reminders: [
      { list: 'Work', title: 'Renew TLS certificate', completed: false, due: new Date(morningMs + 4 * 3600_000).toISOString(), notes: 'prod gateway' },
    ],
    unreadMail: [
      { id: 'm1', subject: 'Urgent: Apollo launch checklist?', sender: 'priya@acme.com', date: new Date(morningMs - 1800_000).toISOString(), read: false },
    ],
  });

  assert.equal(summary.calendarEvents, 2);
  assert.equal(summary.remindersSynced, 1);
  assert.equal(summary.mailChecked, 1);
  assert.equal(summary.meetingBriefsPrepared, 1);
  assert.equal(summary.morningBriefSent, true);
  assert.ok(summary.loopsNudged >= 1);

  // Vault note created for Pre-Flight Brief
  const briefNote = vaultNotesMod.readVaultNote('Briefs/2026-12-09 - Apollo Launch Review.md');
  assert.ok(briefNote, 'pre-flight brief should be saved in Vault');
  assert.ok(briefNote.content.includes('Apollo Launch Review'));
  assert.ok(briefNote.content.includes('Share Apollo launch metrics with Priya'));

  // Main chat received A2UI briefing cards (no new UI window/buttons needed)
  const rowsAfter = chatsMod.listRows(mainChat.id);
  assert.ok(rowsAfter.length > rowsBefore, 'Main chat should receive briefing cards');
  assert.ok(rowsAfter.some((r) => r.body.type === 'card' && r.body.card === 'a2ui'));

  // Running Pulse again immediately must NOT duplicate briefs, morning brief, or overdue nudges
  const second = await pulseMod.runProactivePulse('manual', {
    nowMs: morningMs + 60_000,
    probeSystem: false,
    skipLlmPolish: true,
    calendarEvents: [
      { calendar: 'Work', title: 'Apollo Launch Review', start: meetingStart, end: meetingEnd, location: 'Zoom', allDay: false },
      { calendar: 'Work', title: 'Weekly Standup', start: endedStart, end: endedEnd, location: '', allDay: false },
    ],
    reminders: [
      { list: 'Work', title: 'Renew TLS certificate', completed: false, due: new Date(morningMs + 4 * 3600_000).toISOString(), notes: 'prod gateway' },
    ],
    unreadMail: [],
  });
  assert.equal(second.meetingBriefsPrepared, 0, 'pre-flight brief must deduplicate');
  assert.equal(second.morningBriefSent, false, 'morning brief must fire at most once per day');
  assert.equal(second.loopsNudged, 0, 'nudged loops must respect cooldown');

  // Pre-turn <proactive_context> includes upcoming meeting, just-ended meeting, open loops, and spotted workflow pattern
  const ctxBlock = contextMod.buildPreTurnProactiveContext(mainAgent.id, mainChat.id, morningMs);
  assert.ok(ctxBlock.startsWith('<proactive_context>'));
  assert.ok(ctxBlock.includes('Apollo Launch Review'), 'should include upcoming meeting');
  assert.ok(ctxBlock.includes('Weekly Standup'), 'should include just-ended meeting for post-meeting capture');
  assert.ok(ctxBlock.includes('Renew TLS certificate'), 'should include synced reminder loop');
  assert.ok(ctxBlock.includes('Repeated workflow spotted'), 'should include promoted workflow pattern');
  assert.ok(ctxBlock.length <= 1500, 'proactive context must stay compact');
});

test('silent overnight goal prep: writes Vault prep note without posting to chat', async () => {
  const goal = tasksMod.createGoal(
    { title: 'Ship Kanto v2 Docs', detail: 'Complete migration guide', kind: 'work', agentId: mainAgent.id },
    { kind: 'owner', id: null, name: 'Owner' },
  );
  tasksMod.suggestStep(goal.id, 'Draft architecture overview section', mainAgent.name, { kind: 'agent', id: mainAgent.id, name: mainAgent.name });
  // Backdate updated_at to 48h before the simulated night, so it qualifies as untouched
  // whatever today's real date is.
  const nightMs = new Date(2026, 11, 10, 2, 0, 0).getTime();
  const oldTs = nightMs - 48 * 3600_000;
  dbMod.db.prepare('UPDATE goals SET updated_at=? WHERE id=?').run(oldTs, goal.id);

  const rowsBefore = chatsMod.listRows(mainChat.id).length;
  const res = await pulseMod.runProactivePulse('overnight', {
    nowMs: nightMs,
    probeSystem: false,
    skipLlmPolish: true,
    calendarEvents: [],
    reminders: [],
    unreadMail: [],
  });
  assert.equal(res.goalPrepsSaved, 1);
  assert.equal(chatsMod.listRows(mainChat.id).length, rowsBefore, 'overnight prep must be silent (Vault only, zero chat spam)');
  const prepNote = vaultNotesMod.readVaultNote('Goals/Ship Kanto v2 Docs - Prep.md');
  assert.ok(prepNote, 'Goal prep note should exist in Vault');
  assert.ok(prepNote.content.includes('Draft architecture overview section'));
});

test('natural-language bridge tools are registered and tune preferences cleanly', async () => {
  const names = registryMod.allTools().map((t) => t.name);
  for (const expected of [
    'open_loops_list',
    'open_loop_upsert',
    'open_loop_resolve',
    'proactive_status',
    'proactive_tune',
    'schedule_followup',
    'followups_list',
    'followup_resolve',
    'stage_action',
    'local_watch_manage',
  ]) {
    assert.ok(names.includes(expected), `missing bridge tool ${expected}`);
  }

  const tuneTool = registryMod.getTool('proactive_tune');
  const ctx = {
    agent: mainAgent,
    chat: mainChat,
    run: null,
    sessionId: mainChat.hermesSessionId,
    actor: { kind: 'agent', id: mainAgent.id, name: mainAgent.name },
  };
  const out = await tuneTool.handler({ max_daily_interrupts: 3, mute_category: 'goal_nudge' }, ctx);
  assert.equal(out.result.updated, true);
  assert.equal(out.result.preferences.maxDailyInterrupts, 3);
  assert.ok(out.result.preferences.mutedCategories.includes('goal_nudge'));
});

test('staged actions: creates inline card, applies atomically (vault_note & calendar_event), and discards cleanly', async () => {
  const noteAction = stagedMod.createStagedAction({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    kind: 'vault_note',
    title: 'Save Q4 Board Takeaways',
    summary: 'Write summary note to Board/Q4.md',
    payload: {
      path: 'Board/Q4.md',
      title: 'Q4 Board Takeaways',
      content: 'Revenue up 24% YoY. Hiring 2 engineers.',
    },
  });

  assert.equal(noteAction.status, 'pending');
  assert.ok(noteAction.rowSeq != null, 'should emit inline staged_action card');

  const rows = chatsMod.listRows(mainChat.id);
  const cardRow = rows.find((r) => r.seq === noteAction.rowSeq);
  assert.ok(cardRow && cardRow.body.type === 'card' && cardRow.body.card === 'staged_action');
  assert.equal(cardRow.body.status, 'pending');

  // Apply atomically
  const applied = await stagedMod.applyStagedAction(noteAction.id);
  assert.equal(applied.ok, true);
  assert.equal(applied.action.status, 'applied');
  assert.ok(applied.action.resultText && applied.action.resultText.includes('Board/Q4.md'));
  const saved = vaultNotesMod.readVaultNote('Board/Q4.md');
  assert.ok(saved && saved.content.includes('Revenue up 24% YoY'));

  // Card row should be patched in-place to applied
  const patchedRow = chatsMod.listRows(mainChat.id).find((r) => r.seq === noteAction.rowSeq);
  assert.equal(patchedRow.body.status, 'applied');

  // Calendar event staged action (testMode safe) + discard test
  const calAction = stagedMod.createStagedAction({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    kind: 'calendar_event',
    title: 'Book Apollo Retro',
    summary: 'Thu 2:00 PM – 2:30 PM',
    payload: {
      title: 'Apollo Retro',
      startIso: '2026-12-10T14:00:00Z',
      endIso: '2026-12-10T14:30:00Z',
    },
  });
  const appliedCal = await stagedMod.applyStagedAction(calAction.id);
  assert.equal(appliedCal.ok, true);
  assert.equal(appliedCal.action.status, 'applied');

  const toDiscard = stagedMod.createStagedAction({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    kind: 'reminder_create',
    title: 'Unneeded reminder',
    summary: 'Should be discarded',
    payload: { title: 'Unneeded' },
  });
  const discarded = stagedMod.discardStagedAction(toDiscard.id);
  assert.equal(discarded.status, 'discarded');
});

test('conditional follow-ups: auto-cancels when reply arrives and prepares draft when no reply', async () => {
  const baseMs = Date.now() + 120_000;

  // 1. Follow-up that should auto-resolve because reply arrived after creation
  const f1 = followupsMod.createFollowup({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    kind: 'mail_no_reply',
    title: 'Check if Maya sent the contract',
    conditionText: 'No reply from maya@vendor.io about contract',
    actionText: 'Draft polite follow-up email to Maya',
    target: { email: 'maya@vendor.io', subject: 'contract' },
    checkAt: baseMs - 60_000,
    expiresAt: baseMs + 24 * 3600_000,
  });
  assert.equal(f1.status, 'watching');

  const eval1 = await followupsMod.evaluateDueFollowups({
    nowMs: baseMs,
    recentMail: [
      { id: 'm_maya', sender: 'maya@vendor.io', subject: 'Re: Signed contract attached', date: new Date(baseMs - 10_000).toISOString(), read: false },
    ],
    skipNetwork: true,
  });
  assert.equal(eval1.resolved, 1);
  assert.equal(followupsMod.getFollowup(f1.id).status, 'auto_resolved');

  // 2. Follow-up that triggers when no reply has arrived -> prepares draft automatically
  const f2 = followupsMod.createFollowup({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    kind: 'mail_no_reply',
    title: 'Ping Jordan on Q4 deck',
    conditionText: 'No reply from jordan@acme.com about Q4 deck',
    actionText: 'Draft follow-up to Jordan',
    target: { email: 'jordan@acme.com', subject: 'Q4 deck', draftBody: 'Hey Jordan, checking in on the Q4 deck.' },
    checkAt: baseMs - 60_000,
    expiresAt: baseMs + 24 * 3600_000,
  });

  const draftsBefore = dbMod.db.prepare('SELECT COUNT(*) AS n FROM email_drafts').get().n;
  const eval2 = await followupsMod.evaluateDueFollowups({
    nowMs: baseMs,
    recentMail: [],
    skipNetwork: true,
  });
  assert.equal(eval2.triggered, 1);
  assert.equal(followupsMod.getFollowup(f2.id).status, 'triggered');
  const draftsAfter = dbMod.db.prepare('SELECT COUNT(*) AS n FROM email_drafts').get().n;
  assert.equal(draftsAfter, draftsBefore + 1, 'triggered email follow-up should prepare a draft');

  // 3. Cancel & snooze APIs
  const f3 = followupsMod.createFollowup({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    kind: 'custom_check',
    title: 'Check server metrics',
    conditionText: 'Check server load after deploy',
    actionText: 'Notify owner if high',
    checkAt: baseMs + 3600_000,
    expiresAt: baseMs + 48 * 3600_000,
  });
  const snoozed = followupsMod.snoozeFollowup(f3.id, 1800_000);
  assert.ok(snoozed.checkAt >= Date.now() + 1700_000);
  const cancelled = followupsMod.cancelFollowup(f3.id);
  assert.equal(cancelled.status, 'cancelled');
});

test('cross-source entity correlation links meetings, mail, loops, and auto-resolves waiting-on loops', () => {
  const nowMs = Date.now() + 120_000;
  const waitingLoop = loopsMod.upsertOpenLoop({
    kind: 'waiting_on',
    title: 'Waiting on Elena for security audit report',
    counterparty: 'Elena',
    dueAt: nowMs + 3600_000,
    sourceKind: 'manual',
  });

  const incomingMail = [
    { id: 'm_elena', sender: 'elena@sec.io', subject: 'Security audit report ready', date: new Date(nowMs - 10_000).toISOString(), read: false },
  ];

  const correlations = correlateMod.correlateSignals({
    events: [
      {
        eventKey: 'ev_elena',
        calendar: 'Work',
        title: 'Security Audit Signoff with Elena',
        startMs: nowMs + 1800_000,
        endMs: nowMs + 3600_000,
        location: 'Meet',
        allDay: false,
      },
    ],
    mail: incomingMail,
    loops: [waitingLoop],
    nowMs,
  });

  assert.ok(correlations.length >= 1, 'should correlate meeting + mail + loop around Elena/security');
  assert.ok(correlations[0].entity && correlations[0].headline);

  const resolved = correlateMod.autoResolveLoopsFromMail(incomingMail, [waitingLoop]);
  assert.ok(resolved.some((l) => l.id === waitingLoop.id), 'incoming mail from Elena should auto-resolve waiting_on loop');
});

test('specialist multi-agent routing selects the domain specialist over main agent', async () => {
  const financeAgent = await agentsMod.createAgent({
    name: 'Ledger',
    role: 'Finance & Tax Specialist',
    description: 'Handles invoices, budgets, expenses, tax filings, and financial forecasts.',
    provider: 'test',
    model: 'test-model',
  });
  // Simulate a healthy provisioned specialist in test mode
  dbMod.db.prepare("UPDATE agents SET status='ready' WHERE id=?").run(financeAgent.id);

  const routed = routerMod.selectSpecialistAgent({
    category: 'mail_triage',
    text: 'Urgent invoice Q4 budget approval and tax filing question from accounting',
  });
  assert.equal(routed.agent.id, financeAgent.id, 'finance signal should route to Finance specialist');
  assert.equal(routed.routedToSpecialist, true);

  const fallback = routerMod.selectSpecialistAgent({
    category: 'morning_brief',
    text: 'General daily overview',
  });
  assert.equal(fallback.agent.id, mainAgent.id, 'morning brief should stay on main agent');
});

test('worth-interrupting gate and actionable notification responses work end-to-end', async () => {
  // High-value urgent item with prepared work clears the notification bar
  const highScore = attentionMod.scoreInterruptWorthiness({
    category: 'mail_triage',
    urgency: 'high',
    novelty: 0.95,
    actionability: 0.95,
    crossSource: true,
  });
  assert.ok(highScore.score >= 0.72, `expected high score, got ${highScore.score}`);
  assert.equal(highScore.recommendedDelivery, 'notification');

  // Low-value un-prepared chatter gets downgraded
  const lowScore = attentionMod.scoreInterruptWorthiness({
    category: 'goal_nudge',
    urgency: 'low',
    novelty: 0.3,
    actionability: 0.3,
    crossSource: false,
  });
  assert.ok(lowScore.score < highScore.score);
  assert.notEqual(lowScore.recommendedDelivery, 'notification');

  // Actionable notification: capture_note writes to Vault and extracts open loops
  const captureRes = await actionsMod.handleNotificationAction({
    action: 'capture_note',
    proactiveCategory: 'meeting_debrief',
    noteText: 'Send revised roadmap to Devon by tomorrow at 4pm',
    meetingTitle: 'Roadmap Sync',
  });
  assert.equal(captureRes.ok, true);
  assert.ok(captureRes.vaultPath && captureRes.vaultPath.includes('Roadmap Sync'));
  const debriefNote = vaultNotesMod.readVaultNote(captureRes.vaultPath);
  assert.ok(debriefNote && debriefNote.content.includes('revised roadmap'));

  // Actionable notification: approve staged action directly from banner
  const staged = stagedMod.createStagedAction({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    kind: 'vault_note',
    title: 'Banner Apply Test',
    summary: 'Save Note from Banner',
    payload: { path: 'Inbox/BannerTest.md', content: 'Applied directly from notification banner.' },
  });
  const approveRes = await actionsMod.handleNotificationAction({
    action: 'approve',
    proactiveCategory: 'staged_action',
    stagedActionId: staged.id,
  });
  assert.equal(approveRes.ok, true);
  assert.equal(stagedMod.getStagedAction(staged.id).status, 'applied');

  // Ready summary reflects pending prepared work cleanly
  const ready = pulseMod.getReadySummary();
  assert.equal(typeof ready.total, 'number');
  assert.ok(Array.isArray(ready.items));
});

test('regression: SSRF blocking, token filtering, specialist whole-word routing, staged recovery, feedback idempotency, and debrief append', async () => {
  // 1. SSRF blocked in url_change follow-up
  assert.throws(() => {
    followupsMod.createFollowup({
      agentId: mainAgent.id,
      chatId: mainChat.id,
      title: 'Blocked localhost',
      kind: 'url_change',
      target: { url: 'http://127.0.0.1:8787/api/bootstrap' },
      conditionText: 'Check local server',
      actionText: 'Notify',
      checkAt: Date.now() + 60_000,
    });
  }, /Blocked|Local|private|Invalid/i);

  assert.throws(() => {
    followupsMod.createFollowup({
      agentId: mainAgent.id,
      chatId: mainChat.id,
      title: 'Blocked metadata IP',
      kind: 'url_change',
      target: { url: 'http://169.254.169.254/latest/meta-data/' },
      conditionText: 'Check metadata',
      actionText: 'Notify',
      checkAt: Date.now() + 60_000,
    });
  }, /Blocked|Local|private|Invalid/i);

  assert.throws(() => {
    followupsMod.createFollowup({
      agentId: mainAgent.id,
      chatId: mainChat.id,
      title: 'Blocked file scheme',
      kind: 'url_change',
      target: { url: 'file:///etc/passwd' },
      conditionText: 'Read file',
      actionText: 'Notify',
      checkAt: Date.now() + 60_000,
    });
  }, /http/i);

  // 2. Entity tokens strip URLs/emails/TLDs so .com does not collide
  const tokens = correlateMod.extractEntityTokens('Email from alice@acme.com about https://example.org/pricing and the report');
  assert.ok(!tokens.has('com'), 'TLD com must be filtered');
  assert.ok(!tokens.has('org'), 'TLD org must be filtered');
  assert.ok(!tokens.has('https'), 'protocol must be filtered');
  assert.ok(!tokens.has('the'), 'stopword must be filtered');

  // 3. Whole-token specialist routing (devices/laptops should not falsely match dev/ops)
  const hardwareAgent = await agentsMod.createAgent({
    name: 'Hardware',
    role: 'Devices & Laptops Support',
    description: 'Helps compare consumer devices and laptops.',
    provider: 'test',
    model: 'test-model',
  });
  dbMod.db.prepare("UPDATE agents SET status='ready' WHERE id=?").run(hardwareAgent.id);
  const engRoute = routerMod.selectSpecialistAgent({
    category: 'local_watch',
    text: 'Git repo build failed on commit with deploy error in test pipeline',
  });
  assert.notEqual(engRoute.agent.id, hardwareAgent.id, 'devices/laptops must not match dev/ops engineering keywords');

  // 4. Staged action crash recovery & discard clears error
  const stuck = stagedMod.createStagedAction({
    agentId: mainAgent.id,
    chatId: mainChat.id,
    kind: 'vault_note',
    title: 'Crash Recovery Test',
    summary: 'Simulated mid-apply crash',
    payload: { path: 'Inbox/CrashRecovery.md', content: 'test' },
  });
  dbMod.db.prepare("UPDATE proactive_staged_actions SET status='applying', error='stale' WHERE id=?").run(stuck.id);
  const recoveredCount = stagedMod.recoverStagedActions();
  assert.ok(recoveredCount >= 1);
  const afterRecover = stagedMod.getStagedAction(stuck.id);
  assert.equal(afterRecover.status, 'failed');
  const afterDiscard = stagedMod.discardStagedAction(stuck.id);
  assert.equal(afterDiscard.status, 'discarded');
  assert.equal(afterDiscard.error, null, 'discard should clear stale error');

  // 5. Feedback idempotency on same signalId
  const sig = attentionMod.recordProactiveSignal({
    category: 'open_loop',
    dedupeKey: `idempotency_test_${Date.now()}`,
    title: 'Idempotency check',
    chatId: mainChat.id,
    deliveredVia: 'notification',
  });
  assert.ok(sig && sig.id);
  const beforeWeight = attentionMod.getProactivePreferences().categoryWeights.open_loop;
  attentionMod.recordProactiveFeedback('open_loop', 'dismissed', sig.id);
  const afterFirst = attentionMod.getProactivePreferences().categoryWeights.open_loop;
  attentionMod.recordProactiveFeedback('open_loop', 'dismissed', sig.id);
  const afterSecond = attentionMod.getProactivePreferences().categoryWeights.open_loop;
  assert.ok(afterFirst < beforeWeight, 'first dismissal should lower weight');
  assert.equal(afterSecond, afterFirst, 'second dismissal on same signalId must be a no-op');

  // 6. capture_note appends instead of overwriting, and dismiss discards linked draft
  const firstNote = await actionsMod.handleNotificationAction({
    action: 'capture_note',
    proactiveCategory: 'meeting_debrief',
    noteText: 'First decision: ship v2 on Monday',
    meetingTitle: 'Append Check',
  });
  const secondNote = await actionsMod.handleNotificationAction({
    action: 'capture_note',
    proactiveCategory: 'meeting_debrief',
    noteText: 'Second decision: notify QA team',
    meetingTitle: 'Append Check',
  });
  assert.equal(firstNote.vaultPath, secondNote.vaultPath);
  const combined = vaultNotesMod.readVaultNote(secondNote.vaultPath);
  assert.ok(combined && combined.content.includes('First decision') && combined.content.includes('Second decision'), 'second capture_note should append rather than overwrite');

  const draft = draftsMod.createDraft(
    { chatId: mainChat.id, agentId: mainAgent.id, runId: null },
    { to: ['test@example.com'], cc: [], subject: 'Draft dismiss test', body: 'Hello' },
  );
  const dismissDraftRes = await actionsMod.handleNotificationAction({
    action: 'dismiss',
    proactiveCategory: 'mail_triage',
    draftId: draft.draftId,
  });
  assert.equal(dismissDraftRes.ok, true);
  const draftRow = dbMod.db.prepare('SELECT status FROM email_drafts WHERE id=?').get(draft.draftId);
  assert.equal(draftRow?.status, 'discarded');
});



test('reminders: ticking one off, moving it or repeating it in Apple Reminders carries over', () => {
  const at = Date.now();
  const iso = (hours) => new Date(at + hours * 3600_000).toISOString();
  const loop = (title) => loopsMod.listOpenLoops({ status: 'all', limit: 200 }).find((l) => l.title === title);
  const sync = (reminders, whole = true) => loopsMod.syncReminderLoops(reminders, { whole, nowMs: at });
  const bins = { list: 'Home', title: 'Put the bins out', due: iso(-1) };
  const rent = { list: 'Home', title: 'Pay the rent', due: iso(5) };

  assert.equal(sync([bins, rent, { list: 'Home', title: 'Some day', due: null }]), 2);
  assert.equal(loop('Some day'), undefined);

  assert.equal(sync([{ ...rent, due: iso(24 * 9) }], false), 0);
  assert.equal(loop('Put the bins out').status, 'open', 'a listing that may be cut short proves nothing');
  assert.equal(loop('Pay the rent').dueAt, Date.parse(iso(24 * 9)), 'a moved deadline moves');

  sync([{ ...rent, due: iso(24 * 9) }]);
  assert.equal(loop('Put the bins out').status, 'done');
  sync([bins]);
  assert.equal(loop('Put the bins out').status, 'open', 'ticked off by mistake');

  loopsMod.resolveOpenLoop(loop('Put the bins out').id, 'done');
  sync([bins]);
  assert.equal(loop('Put the bins out').status, 'done', 'finished in Kanto stays finished');
  sync([{ ...bins, due: iso(24) }]);
  assert.equal(loop('Put the bins out').status, 'open', 'until it comes round again');
  sync([]);
});

test('open loops: one word in common does not finish something else', () => {
  const say = (userText) => loopsMod.extractOpenLoopsFromTurn({ agentId: mainAgent.id, chatId: mainChat.id, runId: 'r', userText });
  const contract = loopsMod.upsertOpenLoop({ kind: 'waiting_on', title: 'Waiting on the contract from Priya', counterparty: 'Priya' });
  const offsite = loopsMod.upsertOpenLoop({ title: 'Book the team offsite', sourceKind: 'manual' });
  assert.deepEqual(say('I finished lunch with the team.').resolved, []);
  assert.deepEqual(say('I sent Priya the new logo.').resolved, []);
  assert.ok(say('Priya sent over the signed contract.').resolved.some((l) => l.id === contract.id));
  assert.deepEqual(say('I booked the team offsite.').resolved.map((l) => l.id), [offsite.id]);
});

test('natural deadlines: 24-hour times and the end of this week', () => {
  const friday = new Date(2026, 11, 11, 9, 0).getTime();
  assert.equal(loopsMod.parseDueHint('call Tom at 14:30', friday), new Date(2026, 11, 11, 14, 30).getTime());
  assert.equal(loopsMod.parseDueHint('done by end of week', friday), new Date(2026, 11, 11, 17, 0).getTime());
  assert.equal(loopsMod.parseDueHint('done by end of week', friday + 9 * 3600_000), new Date(2026, 11, 18, 17, 0).getTime());
});
