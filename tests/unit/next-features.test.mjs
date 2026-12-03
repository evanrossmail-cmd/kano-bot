// Unit tests for Kano Bot's Next Features (Tracks 2, 3, 4, 5):
// - Autonomy presets, category overrides, standing-rule precedence & Hermes terminal auto-approval
// - Two-Model Orchestrator config normalization, inheritance & per-chat override resolution
// - Slash Command Engine parsing, loop argument parsing & direct command execution
// - Event-Driven Routines creation, webhook token rotation, filter matching & cooldown enforcement
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-next-unit-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
after(() => {
  try {
    slash?.shutdownSlashRunners?.();
  } catch {}
  fs.rmSync(home, { recursive: true, force: true });
});

await import('../../server/src/db.ts');
const agentsMod = await import('../../server/src/agents.ts');
const chatsMod = await import('../../server/src/chats.ts');
const policy = await import('../../server/src/policy.ts');
const orchestrator = await import('../../server/src/orchestrator.ts');
const slash = await import('../../server/src/slash.ts');
const eventRoutines = await import('../../server/src/event-routines.ts');
const vault = await import('../../server/src/vault-notes.ts');
const memory = await import('../../server/src/memory.ts');

// Ensure a main agent + chat exist in the isolated DB
const mainAgent = await agentsMod.createAgent({
  name: 'Clive',
  role: 'Main assistant',
  description: 'Test main agent',
  provider: 'test',
  model: 'test-model',
  isMain: true,
});
const mainChat = chatsMod.ensureMainChat(mainAgent.id);

test('Track 5: Autonomy presets, category overrides, standing rules, and Hermes terminal auto-approval', async () => {
  const hermesCtx = { agent: mainAgent, sessionId: 'sess_test_1' };

  // Default mode is ask
  assert.equal(policy.getGlobalAutonomy().mode, 'ask');
  assert.equal(policy.toolCategory('terminal'), 'terminal');
  assert.equal(policy.toolCategory('write_file'), 'files');
  assert.equal(policy.toolCategory('computer_click'), 'computer');
  assert.equal(policy.toolCategory('web_search'), 'web');
  assert.equal(policy.toolCategory('vault_write'), 'vault');
  assert.equal(policy.toolCategory('apps_run'), 'apps');

  // In 'ask' mode: dangerous terminal prompts ask (autoDecision returns null)
  assert.equal(policy.evaluatePolicy(mainAgent.id, 'terminal', 'destructive').action, 'ask');
  assert.equal(policy.autoDecisionForHermesApproval(hermesCtx, { command: 'rm -rf ./tmp' }), null);

  // Switch global autonomy to workspace_auto: terminal/files/computer/web/vault auto-allow, external sends still ask
  policy.setGlobalAutonomy({ mode: 'workspace_auto', categories: {} });
  assert.equal(policy.evaluatePolicy(mainAgent.id, 'terminal', 'destructive').action, 'allow');
  assert.equal(policy.evaluatePolicy(mainAgent.id, 'write_file', 'destructive').action, 'allow');
  assert.equal(policy.evaluatePolicy(mainAgent.id, 'apps_run', 'external-send').action, 'ask');
  assert.equal(policy.autoDecisionForHermesApproval(hermesCtx, { command: 'npm test' })?.action, 'allow');

  // Switch global autonomy to full_auto: everything including external apps auto-allows
  policy.setGlobalAutonomy({ mode: 'full_auto', categories: {} });
  assert.equal(policy.evaluatePolicy(mainAgent.id, 'apps_run', 'external-send').action, 'allow');
  assert.equal(policy.autoDecisionForHermesApproval(hermesCtx, { command: 'git status' })?.action, 'allow');

  // Category override beats global preset
  policy.setGlobalAutonomy({ mode: 'full_auto', categories: { terminal: 'deny' } });
  assert.equal(policy.evaluatePolicy(mainAgent.id, 'terminal', 'destructive').action, 'deny');
  assert.equal(policy.autoDecisionForHermesApproval(hermesCtx, { command: 'ls' })?.action, 'deny');

  // Per-agent override beats global preset
  policy.setGlobalAutonomy({ mode: 'ask', categories: {} });
  policy.setAgentAutonomy(mainAgent.id, { mode: 'full_auto', categories: {} });
  assert.equal(policy.effectiveAutonomy(mainAgent.id).mode, 'full_auto');
  assert.equal(policy.evaluatePolicy(mainAgent.id, 'terminal', 'destructive').action, 'allow');

  // Standing deny rule STILL beats full_auto!
  const denyRule = policy.addRule({
    agentId: mainAgent.id,
    tool: 'terminal',
    match: null,
    effect: 'deny',
    note: 'Never allow terminal for safety test',
  });
  assert.equal(policy.evaluatePolicy(mainAgent.id, 'terminal', 'destructive').action, 'deny');
  assert.equal(policy.autoDecisionForHermesApproval(hermesCtx, { command: 'echo hi' })?.action, 'deny');
  policy.deleteRule(denyRule.id);

  // Global pause beats full_auto in decide() and autoDecisionForHermesApproval()!
  await policy.setPaused(true, 'Maintenance');
  assert.equal(policy.decide(mainAgent, 'sess_test_1', 'terminal', null).action, 'block');
  assert.equal(policy.autoDecisionForHermesApproval(hermesCtx, { command: 'echo hi' })?.action, 'deny');
  await policy.setPaused(false, null);

  // Reset per-agent override back to inherit
  policy.setAgentAutonomy(mainAgent.id, null);
  assert.equal(policy.getAgentAutonomy(mainAgent.id), null);
  assert.equal(policy.effectiveAutonomy(mainAgent.id).mode, 'ask');
});

test('Track 3: Two-Model Orchestrator config, inheritance, and per-chat resolution', () => {
  // Default is off
  const def = orchestrator.getDefaultOrchestrator();
  assert.equal(def.enabled, false);

  // Enable global defaults
  const updated = orchestrator.setDefaultOrchestrator({
    enabled: true,
    plannerProvider: 'anthropic',
    plannerModel: 'claude-opus-4-6',
    plannerEffort: 'high',
    executorProvider: 'anthropic',
    executorModel: 'claude-sonnet-4-6',
    executorEffort: 'low',
    escalateOnError: true,
  });
  assert.equal(updated.enabled, true);
  assert.equal(updated.plannerModel, 'claude-opus-4-6');
  assert.equal(updated.executorModel, 'claude-sonnet-4-6');

  // Resolution on normal chat run uses Planner + Executor
  const resolved = orchestrator.resolveRunOrchestrator(mainAgent, mainChat, 'chat');
  assert.equal(resolved.active, true);
  assert.equal(resolved.planner.model, 'claude-opus-4-6');
  assert.equal(resolved.executor.model, 'claude-sonnet-4-6');

  // Voice/system origins never recurse into Orchestrator
  assert.equal(orchestrator.resolveRunOrchestrator(mainAgent, mainChat, 'voice').active, false);

  // Per-agent disable overrides global default
  orchestrator.setAgentOrchestrator(mainAgent.id, { enabled: false });
  assert.equal(orchestrator.resolveRunOrchestrator(mainAgent, mainChat, 'chat').active, false);

  // Chat-level override mode='orchestrator' enables it even when agent default is off
  const orchChat = { ...mainChat, modelOverride: { mode: 'orchestrator' } };
  const resolvedChat = orchestrator.resolveRunOrchestrator(mainAgent, orchChat, 'chat');
  assert.equal(resolvedChat.active, true);
  assert.equal(resolvedChat.planner.model, 'claude-opus-4-6');

  // Chat-level override mode='default' disables it even when global is on
  orchestrator.setAgentOrchestrator(mainAgent.id, null);
  const stdChat = { ...mainChat, modelOverride: { mode: 'default' } };
  assert.equal(orchestrator.resolveRunOrchestrator(mainAgent, stdChat, 'chat').active, false);

  // Reset global default back to off
  orchestrator.setDefaultOrchestrator({ enabled: false });
});

test('Track 2: Slash Command parsing, loop args, and direct command execution', async () => {
  // parseSlashInput
  assert.equal(slash.parseSlashInput('hello world'), null);
  assert.deepEqual(slash.parseSlashInput('/goal ship release with green tests'), {
    command: 'goal',
    args: 'ship release with green tests',
    raw: '/goal ship release with green tests',
  });
  assert.deepEqual(slash.parseSlashInput('/BTW   what is the port?'), {
    command: 'btw',
    args: 'what is the port?',
    raw: '/BTW   what is the port?',
  });

  // parseLoopArgs
  assert.deepEqual(slash.parseLoopArgs('5m check CI status'), {
    intervalSec: 300,
    maxIterations: 0,
    prompt: 'check CI status',
  });
  assert.deepEqual(slash.parseLoopArgs('30s 4x poll deploy'), {
    intervalSec: 30,
    maxIterations: 4,
    prompt: 'poll deploy',
  });
  assert.deepEqual(slash.parseLoopArgs('2h summarize inbox'), {
    intervalSec: 7200,
    maxIterations: 0,
    prompt: 'summarize inbox',
  });
  assert.deepEqual(slash.parseLoopArgs('check health'), {
    intervalSec: 300,
    maxIterations: 0,
    prompt: 'check health',
  });

  // Unknown slash command falls through (returns null so normal chat handles it)
  const unknown = await slash.executeSlashCommand(mainChat, '/nonexistent foo');
  assert.equal(unknown, null);

  // /remember saves directly into Hindsight v2 Second Brain memory
  const hindsight = await import('../../server/src/memory/orchestrator.ts');
  const memPolicies = await import('../../server/src/memory/policies.ts');
  const rem = await slash.executeSlashCommand(mainChat, '/remember Evan prefers monochrome flat square UI');
  assert.ok(rem && rem.handled);
  const recalled = await hindsight.recallMemories({ query: 'monochrome flat square UI', actor: { kind: 'owner' }, agentId: mainAgent.id, limit: 5 });
  assert.ok(recalled.items.some((m) => m.content.includes('monochrome flat square UI')));

  // /recall searches inline without throwing
  const rec = await slash.executeSlashCommand(mainChat, '/recall monochrome');
  assert.ok(rec && rec.handled);

  // /vault new creates a vault note
  vault.ensureVaultInitialized();
  const vNew = await slash.executeSlashCommand(mainChat, '/vault new Slash Test Note | Created via /vault command');
  assert.ok(vNew && vNew.handled);
  const notes = vault.listVaultNotes();
  assert.ok(notes.some((n) => n.title.includes('Slash Test Note') || n.path.includes('Slash')));

  // /private on & off toggles private chat mode
  const privOn = await slash.executeSlashCommand(mainChat, '/private on');
  assert.ok(privOn && privOn.handled);
  assert.equal(memPolicies.isChatPrivate(mainChat.id), true);
  const privOff = await slash.executeSlashCommand(mainChat, '/private off');
  assert.ok(privOff && privOff.handled);
  assert.equal(memPolicies.isChatPrivate(mainChat.id), false);

  // /orchestrator slash command toggles, sets on/off, reports status, and resets
  assert.ok(slash.SLASH_COMMANDS.some((c) => c.name === 'orchestrator'), 'SLASH_COMMANDS includes orchestrator');
  const orchToggleOn = await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/orchestrator');
  assert.ok(orchToggleOn && orchToggleOn.handled && orchToggleOn.command === 'orchestrator');
  assert.equal(chatsMod.getChat(mainChat.id)?.modelOverride?.mode, 'orchestrator');
  const orchStatus = await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/orchestrator status');
  assert.ok(orchStatus && orchStatus.handled && /ON/.test(orchStatus.notice ?? ''));
  const orchToggleOff = await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/orchestrator');
  assert.ok(orchToggleOff && orchToggleOff.handled);
  assert.equal(chatsMod.getChat(mainChat.id)?.modelOverride?.mode, 'default');
  const orchOn = await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/orchestrator on');
  assert.ok(orchOn && orchOn.handled);
  assert.equal(chatsMod.getChat(mainChat.id)?.modelOverride?.mode, 'orchestrator');
  const orchReset = await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/orchestrator reset');
  assert.ok(orchReset && orchReset.handled);
  assert.equal(chatsMod.getChat(mainChat.id)?.modelOverride, null);

  // /orchestrator toggles OFF cleanly when inherited from agent/global default
  orchestrator.setDefaultOrchestrator({ enabled: true });
  const orchInheritedOff = await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/orchestrator');
  assert.ok(orchInheritedOff && orchInheritedOff.handled);
  assert.equal(chatsMod.getChat(mainChat.id)?.modelOverride?.mode, 'default');
  await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/orchestrator reset');
  orchestrator.setDefaultOrchestrator({ enabled: false });

  // /model orchestrator & /model reset updates chat modelOverride
  const modOrch = await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/model orchestrator');
  assert.ok(modOrch && modOrch.handled);
  assert.equal(chatsMod.getChat(mainChat.id)?.modelOverride?.mode, 'orchestrator');
  const modReset = await slash.executeSlashCommand(chatsMod.getChat(mainChat.id), '/model reset');
  assert.ok(modReset && modReset.handled);
  assert.equal(chatsMod.getChat(mainChat.id)?.modelOverride, null);

  // /clear succeeds cleanly
  const cleared = await slash.executeSlashCommand(mainChat, '/clear');
  assert.ok(cleared && cleared.handled);

  // Promote /btw answer adds a row to chat transcript
  const beforeRows = chatsMod.listRows(mainChat.id).length;
  slash.promoteBtwToChat(mainChat, 'Quick port check?', 'The server runs on port 8787.');
  const afterRows = chatsMod.listRows(mainChat.id).length;
  assert.ok(afterRows > beforeRows);
});

test('Track 4: Event-Driven Routines CRUD, webhook token rotation, filter matching, and cooldowns', () => {
  // Webhook trigger gets unique token + webhookPath
  const hook = eventRoutines.createEventRoutine({
    agentId: mainAgent.id,
    name: 'GitHub Hook',
    prompt: 'Summarize this webhook payload.',
    triggerType: 'webhook',
    filter: { source: 'github' },
    cooldownSec: 120,
  });
  assert.ok(hook.webhookToken && hook.webhookToken.length >= 20);
  assert.equal(hook.webhookPath, `/api/routines/hooks/${hook.webhookToken}`);

  // Rotate token changes token and path
  const oldToken = hook.webhookToken;
  const rotated = eventRoutines.updateEventRoutine(hook.id, { rotateToken: true });
  assert.ok(rotated && rotated.webhookToken && rotated.webhookToken !== oldToken);

  // Internal trigger (vault_change) does NOT create a webhook token
  const vaultTrig = eventRoutines.createEventRoutine({
    agentId: mainAgent.id,
    name: 'Projects Watcher',
    prompt: 'Review changes to Projects notes.',
    triggerType: 'vault_change',
    filter: { pathPrefix: 'Projects/' },
    cooldownSec: 60,
  });
  assert.equal(vaultTrig.webhookToken, null);
  assert.equal(vaultTrig.webhookPath, null);

  // Non-matching filter does not fire
  const nonMatchCount = eventRoutines.emitRoutineEvent('vault_change', {
    summary: 'Updated Daily/2026-12-02.md',
    fields: { path: 'Daily/2026-12-02.md' },
    payload: { path: 'Daily/2026-12-02.md' },
  });
  assert.equal(nonMatchCount, 0);

  // Matching filter fires once, and immediate second event is skipped by cooldown
  const firstFireCount = eventRoutines.emitRoutineEvent('vault_change', {
    summary: 'Updated Projects/Kano.md',
    fields: { path: 'Projects/Kano.md' },
    payload: { path: 'Projects/Kano.md' },
  });
  assert.equal(firstFireCount, 1);

  const secondFireCount = eventRoutines.emitRoutineEvent('vault_change', {
    summary: 'Updated Projects/Kano.md again',
    fields: { path: 'Projects/Kano.md' },
    payload: { path: 'Projects/Kano.md' },
  });
  assert.equal(secondFireCount, 0);

  // Run history recorded triggered entry
  const history = eventRoutines.listEventRoutineRuns(vaultTrig.id);
  assert.ok(history.length >= 1);
  assert.ok(history.some((r) => r.status === 'triggered' || r.status === 'failed'));

  // Cleanup
  assert.equal(eventRoutines.deleteEventRoutine(hook.id), true);
  assert.equal(eventRoutines.deleteEventRoutine(vaultTrig.id), true);
  assert.equal(eventRoutines.getEventRoutine(vaultTrig.id), null);
});

test('Track 3+: Orchestrator usage attribution and estimated savings breakdown', async () => {
  const usage = await import('../../server/src/usage.ts');

  // Record a Planner turn: 1,000 tokens at $0.01 ($0.00001/token)
  usage.recordOrchestratorTurnUsage({
    role: 'planner',
    agentId: mainAgent.id,
    chatId: mainChat.id,
    runId: 'run_orch_test_1',
    provider: 'anthropic',
    model: 'claude-opus-4-6',
    session: {
      session_id: 's_plan',
      model: 'claude-opus-4-6',
      input_tokens: 700,
      output_tokens: 300,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      actual_cost_usd: 0.01,
    },
  });

  // Record a paired Executor run: 9,000 tokens at $0.009 ($0.000001/token)
  usage.recordModelUsage({
    run: { id: 'run_orch_test_1', chat_id: mainChat.id, origin: 'chat', task_id: null },
    agent: mainAgent,
    before: { session_id: 's_exec', input_tokens: 0, output_tokens: 0, actual_cost_usd: 0 },
    after: { session_id: 's_exec', model: 'gpt-4o-mini', input_tokens: 6000, output_tokens: 3000, actual_cost_usd: 0.009 },
    runtime: { provider: 'openai', model: 'gpt-4o-mini' },
    orchestrator: { role: 'executor', plannerProvider: 'anthropic', plannerModel: 'claude-opus-4-6' },
  });

  const rep = usage.usageReport(7, new Map([[mainAgent.id, mainAgent.name]]));
  assert.equal(rep.orchestrator.runs, 1);
  assert.equal(rep.orchestrator.planner.turns, 1);
  assert.equal(rep.orchestrator.executor.turns, 1);
  assert.equal(rep.orchestrator.offloadPercent, 90);
  assert.ok(rep.orchestrator.estimatedBaselineUsd !== null);
  assert.ok(Math.abs(rep.orchestrator.estimatedBaselineUsd - 0.09) < 0.0001);
  assert.ok(rep.orchestrator.estimatedSavingsUsd !== null);
  assert.ok(Math.abs(rep.orchestrator.estimatedSavingsUsd - 0.071) < 0.0001);
  assert.equal(rep.orchestrator.estimatedSavingsPercent, 79);
});

test('Track 4+: Connected Apps (Composio) background poller seeds inbox, fires new events, and guards read-only tools', async () => {
  const poller = await import('../../server/src/composio-poller.ts');

  const gmailRoutine = eventRoutines.createEventRoutine({
    agentId: mainAgent.id,
    name: 'VIP Gmail Watch',
    prompt: 'Summarize incoming VIP email.',
    triggerType: 'composio_event',
    filter: { toolkit: 'gmail', keyword: 'invoice' },
    cooldownSec: 0,
  });
  const calRoutine = eventRoutines.createEventRoutine({
    agentId: mainAgent.id,
    name: 'Upcoming Meeting Prep',
    prompt: 'Brief me for this upcoming meeting.',
    triggerType: 'composio_event',
    filter: { toolkit: 'googlecalendar' },
    cooldownSec: 0,
  });
  const unsafeCustom = eventRoutines.createEventRoutine({
    agentId: mainAgent.id,
    name: 'Unsafe Write Poll Guard',
    prompt: 'Should never execute write slug.',
    triggerType: 'composio_event',
    filter: { toolkit: 'gmail', pollTool: 'GMAIL_SEND_EMAIL' },
    cooldownSec: 0,
  });

  const emails = [
    { messageId: 'm_old_1', subject: 'Old invoice', sender: 'billing@acme.com', snippet: 'historical' },
    { messageId: 'm_old_2', subject: 'Newsletter', sender: 'news@example.com', snippet: 'weekly' },
  ];
  const calEvents = [
    { id: 'ev_1', summary: 'Design Review', start: { dateTime: new Date(Date.now() + 10 * 60_000).toISOString() } },
  ];

  const deps = {
    hasKey: async () => true,
    listToolkits: async () => new Set(['gmail', 'googlecalendar']),
    runTool: async (slug) => {
      if (slug === 'GMAIL_FETCH_EMAILS') return { data: { messages: emails } };
      if (slug === 'GOOGLECALENDAR_EVENTS_LIST') return { data: { items: calEvents } };
      throw new Error(`unexpected tool ${slug}`);
    },
  };

  // First poll: seeds existing Gmail items (no historical spam), fires upcoming Calendar event, rejects non-read-only pollTool
  const p1 = await poller.pollComposioEvents(deps);
  assert.ok(p1.checkedToolkits.includes('gmail'));
  assert.ok(p1.checkedToolkits.includes('googlecalendar'));
  assert.equal(p1.seeded, 2);
  assert.equal(p1.emitted, 1); // Calendar upcoming event fired
  assert.ok(p1.errors.some((e) => e.includes('Refused non-read-only')));

  // Second poll with one new matching Gmail message: fires Gmail routine, deduplicates old messages & calendar event
  emails.unshift({ messageId: 'm_new_3', subject: 'Urgent Invoice #42', sender: 'cfo@acme.com', snippet: 'Please review' });
  const p2 = await poller.pollComposioEvents(deps);
  assert.equal(p2.seeded, 0);
  assert.equal(p2.emitted, 1); // Only new matching Gmail message fired

  // Third poll with no changes: 0 fired
  const p3 = await poller.pollComposioEvents(deps);
  assert.equal(p3.emitted, 0);

  // Cleanup
  eventRoutines.deleteEventRoutine(gmailRoutine.id);
  eventRoutines.deleteEventRoutine(calRoutine.id);
  eventRoutines.deleteEventRoutine(unsafeCustom.id);
});

test('headless encrypted secret store encrypts at rest with 0600 perms and recovers safely', async () => {
  const { createEncryptedSecretStore } = await import('../../server/src/lib/keychain.ts');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-sec-test-'));
  try {
    const store = createEncryptedSecretStore(tmpDir);
    assert.equal(store.get('api_key:anthropic'), null);
    assert.equal(store.has('api_key:anthropic'), false);

    const secretVal = 'sk-ant-super-secret-value-987654321';
    store.set('api_key:anthropic', secretVal);
    store.set('composio_api_key', 'cmp_live_abc123');

    assert.equal(store.get('api_key:anthropic'), secretVal);
    assert.equal(store.get('composio_api_key'), 'cmp_live_abc123');
    assert.equal(store.has('api_key:anthropic'), true);

    // Verify ciphertext on disk never contains the plaintext secret and has 0600 mode
    const rawEnc = fs.readFileSync(store.filePath, 'utf8');
    assert.ok(!rawEnc.includes(secretVal), 'plaintext secret must not appear in secrets.enc');
    assert.ok(!rawEnc.includes('cmp_live_abc123'), 'plaintext composio key must not appear in secrets.enc');
    assert.equal(fs.statSync(store.filePath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(store.keyPath).mode & 0o777, 0o600);

    // Fresh store instance pointing at same directory reads seamlessly
    const store2 = createEncryptedSecretStore(tmpDir);
    assert.equal(store2.get('api_key:anthropic'), secretVal);
    assert.equal(store2.delete('composio_api_key'), true);
    assert.equal(store2.get('composio_api_key'), null);
    assert.equal(store2.delete('composio_api_key'), false);

    // Corrupted secrets.enc does not throw and degrades gracefully
    fs.writeFileSync(store.filePath, '{"v":1,"iv":"bad","tag":"bad","data":"bad"}\n');
    assert.deepEqual(store2.readAll(), {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('updater sanitizes remote URLs and reads git repository status', async () => {
  const { execFileSync } = await import('node:child_process');
  const { sanitizeRemoteUrl, getUpdateStatus } = await import('../../server/src/updater.ts');

  assert.equal(sanitizeRemoteUrl('https://user:ghp_secret123@github.com/evan/kanobot.git'), 'https://github.com/evan/kanobot.git');
  assert.equal(sanitizeRemoteUrl('https://ghp_tokenonly@github.com/evan/kanobot.git/'), 'https://github.com/evan/kanobot.git');
  assert.equal(sanitizeRemoteUrl('git@github.com:evan/kanobot.git'), 'git@github.com:evan/kanobot.git');
  assert.equal(sanitizeRemoteUrl('   '), null);

  // Non-git directory reports isGitRepo: false cleanly
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-nongit-'));
  try {
    const st = await getUpdateStatus({ repoDir: nonGitDir });
    assert.equal(st.isGitRepo, false);
    assert.equal(st.updateAvailable, false);
  } finally {
    fs.rmSync(nonGitDir, { recursive: true, force: true });
  }

  // Real temporary git repo reports branch, commit, and clean/dirty state
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-git-'));
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'Initial test commit'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', 'https://token:secret@github.com/evan/kanobot.git'], { cwd: repoDir, stdio: 'ignore' });

    const clean = await getUpdateStatus({ repoDir });
    assert.equal(clean.isGitRepo, true);
    assert.equal(clean.branch, 'main');
    assert.equal(clean.commitMessage, 'Initial test commit');
    assert.equal(clean.remoteUrl, 'https://github.com/evan/kanobot.git');
    assert.equal(clean.dirty, false);
    assert.ok(clean.commit && clean.commit.length >= 7);

    fs.writeFileSync(path.join(repoDir, 'README.md'), 'modified\n');
    const dirty = await getUpdateStatus({ repoDir });
    assert.equal(dirty.dirty, true);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});


