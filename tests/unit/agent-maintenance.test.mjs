// The same bridge tools run under every profile, including agents with no host access.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-maintenance-test-'));
process.env.KANO_HOME = home;
process.env.KANO_HERMES_HOME = path.join(home, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(home, 'no-hermes');
process.env.KANO_TEST_MODE = '1';
delete process.env.KANO_DB_PATH;
const { db } = await import('../../server/src/db.ts');
const { getAgentCore } = await import('../../server/src/agents.ts');
const { appendRow, createChat, ensureMainChat, listRows } = await import('../../server/src/chats.ts');
const { applySettingsProposal, discardSettingsProposal } = await import('../../server/src/settings-agent.ts');
const { hermesClient, profileDir } = await import('../../server/src/hermes/client.ts');
const { createEventRoutine, getEventRoutine, updateEventRoutine } = await import('../../server/src/event-routines.ts');
const { getChange, listChanges } = await import('../../server/src/history.ts');
const { createMcpServer } = await import('../../server/src/mcp-client.ts');
const { registerRedaction } = await import('../../server/src/lib/log.ts');
const { diagnosticText } = await import('../../server/src/lib/diagnostic-text.ts');
const { decide, authorize, addRule, deleteRule } = await import('../../server/src/policy.ts');
const { getTool, toolSchemasFor } = await import('../../server/src/bridge/registry.ts');
await import('../../server/src/bridge/tools-routines.ts');
await import('../../server/src/bridge/tools-settings.ts');
await import('../../server/src/bridge/tools-diagnostics.ts');
after(() => { db.close(); fs.rmSync(home, { recursive: true, force: true }); });

function context(id) {
  db.prepare("INSERT INTO agents(id,name,profile,status,exec_target,created_at,updated_at) VALUES (?,?,?,'ready','none',1,1)").run(id, id, 'kano' + id);
  const agent = getAgentCore(id);
  const chat = ensureMainChat(id);
  return { agent, chat, actor: { kind: 'agent', id, name: id }, run: { id: 'repair-' + id }, sessionId: chat.hermesSessionId };
}
const ada = context('ada');
const ben = context('ben');
const call = async (name, args = {}, ctx = ada) => {
  const tool = getTool(name);
  return (await tool.handler(tool.schema.parse(args), ctx)).result;
};
const inspect = (ref, ctx) => call('inspect_routine', ref, ctx);
const manage = (ref, revision, action, changes, ctx) => call('manage_routine', { ...ref, revision, action, changes }, ctx);
const job = {
  id: '001122334455', name: 'Weekly check', enabled: true, state: 'scheduled', schedule: '0 7 * * 1',
  prompt: 'Read the report. ' + 'More context. '.repeat(20) + 'Summarise the changes.',
  last_status: 'delivery_failed', last_delivery_error: 'HTTP 401 token=hidden-delivery-token',
  last_run_at: '2026-12-25T09:00:00Z', next_run_at: '2026-12-28T07:00:00Z',
};
const ref = { kind: 'scheduled', routine_id: job.id };
const client = hermesClient(ada.agent.profile);
client.jobs = async () => [job];
client.job = async (id) => { assert.equal(id, job.id); return structuredClone(job); };
const otherClient = hermesClient(ben.agent.profile);
otherClient.jobs = async () => [{ ...job, prompt: 'other-agent-text', last_error: 'other-agent-error' }];

test('bridge schemas expose maintenance without host access and reject unsafe or ambiguous edits', () => {
  const names = toolSchemasFor(ada.agent).map((t) => t.name);
  for (const name of ['kano_diagnostics', 'inspect_routine', 'manage_routine']) assert.ok(names.includes(name));
  const inspection = getTool('inspect_routine').schema;
  for (const args of [{ limit: 0 }, { limit: 11 }, { routine_id: '../path' }, { agent_id: 'ben' }]) {
    assert.equal(inspection.safeParse({ ...ref, ...args }).success, false);
  }
  const schema = getTool('manage_routine').schema;
  const edit = { ...ref, revision: '1234567890abcdef', action: 'update' };
  for (const patch of [
    {}, { changes: {} }, { changes: { name: '  ' } }, { changes: { prompt: 'x'.repeat(5001) } },
    { changes: { name: 'N', schedule: '1 1 * * *', continuity: false } }, { changes: { filter: {} } },
    { changes: { cooldown_sec: 20 } }, { changes: { prompt: 'token=hidden-api-token' } },
    { changes: { prompt: 'Use [REDACTED_SECRET]' } }, { changes: { deliver: 'email' } },
    { kind: 'event', changes: { schedule: '0 7 * * *' } }, { kind: 'event', changes: { webhook_secret: 'secret' } },
    { kind: 'event', changes: { filter: { api_key: 'hidden' } } }, { kind: 'event', changes: { trigger_type: 'vault_change' } },
    { action: 'delete' }, { action: 'resume', agent_id: 'ben' }, { action: 'run_now', changes: { name: 'implied change' } },
  ]) assert.equal(schema.safeParse({ ...edit, ...patch }).success, false, JSON.stringify(patch).slice(0, 80));
});

test('inspection uses the real schedule and bounded, redacted history, with actual failure reasons', async () => {
  const dir = path.join(profileDir(ada.agent.profile), 'cron', 'output', job.id);
  fs.mkdirSync(dir, { recursive: true });
  const failure = '# Cron Job: Weekly check (FAILED)\n\n## Prompt\n\nPRIVATE EXPANDED PROMPT\n\n## Error\n\n```\nTraceback (most recent call last):\n  PRIVATE TRACE\nValueError: missing folder secret=hidden-trace\n\n```\n';
  fs.writeFileSync(path.join(dir, '2026-12-25_09-00-00.md'), failure);
  fs.writeFileSync(path.join(dir, '2026-12-24_09-00-00.md'), '# Cron Job: Error report\n## Prompt\n## Errors\n## Response\nAll done.\n');
  fs.writeFileSync(path.join(dir, '2026-12-23_09-00-00.md'), '# Cron Job: Older\n**Status:** BLOCKED (configuration)\n');
  fs.writeFileSync(path.join(dir, '2026-12-22_09-00-00.md'), '# Cron Job: Writing\n**Prompt Characters:** 5\n## Prompt\n\nhello\n');
  fs.writeFileSync(path.join(home, 'unrelated.md'), 'unrelated');
  fs.symlinkSync(path.join(home, 'unrelated.md'), path.join(dir, '2026-12-26_09-00-00.md'));
  const result = await call('inspect_routine', { ...ref, limit: 2 });
  assert.equal(result.prompt, job.prompt);
  assert.equal(result.last_status, 'delivery_failed');
  assert.match(result.last_error, /HTTP 401/);
  assert.equal(result.next_run_at, Date.parse(job.next_run_at));
  assert.deepEqual(result.runs.map((r) => r.status), ['failed', 'ok']);
  assert.match(result.runs[0].summary, /ValueError: missing folder/);
  assert.equal(result.runs[1].summary, 'All done.');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|hidden-/);
  const all = await inspect(ref);
  assert.equal(all.runs[2].status, 'failed');
  assert.equal(all.runs[3].status, 'incomplete');
  assert.doesNotMatch(JSON.stringify(all), /unrelated/);
});

test('schedule edits, manual runs and pause respect approvals, history, live executions and stale revisions', async () => {
  const { revision } = await inspect(ref);
  const patch = { ...ref, revision, action: 'update', changes: { schedule: '30 8 * * 1' } };
  const tool = getTool('manage_routine');
  const policy = await tool.policy(tool.schema.parse(patch), ada);
  assert.match(policy.title, /Weekly check/);
  assert.match(policy.detail, /Schedule: 30 8/);
  assert.deepEqual(policy.payload, patch);
  assert.equal(decide(ada.agent, ada.sessionId, tool.name, policy).action, 'approve');
  assert.equal(authorize(ada.agent, tool.name, policy).ok, false, 'direct tool call cannot bypass approval');
  const rule = addRule({ agentId: ada.agent.id, tool: tool.name, effect: 'deny', match: { routine: job.id } });
  assert.equal(decide(ada.agent, ada.sessionId, tool.name, policy).action, 'block');
  deleteRule(rule.id);
  let writes = 0;
  client.updateJob = async (id, partial) => {
    assert.equal(id, job.id);
    assert.deepEqual(JSON.parse(JSON.stringify(partial)), patch.changes);
    writes++;
    return Object.assign(job, JSON.parse(JSON.stringify(partial)));
  };
  assert.match((await call(tool.name, patch, { ...ada, isRoutine: true })).error, /Background/);
  assert.equal(writes, 0);
  const edited = await call(tool.name, patch);
  assert.equal(edited.changed, true);
  assert.equal(edited.schedule, patch.changes.schedule);
  assert.equal((await call(tool.name, { ...patch, revision: edited.revision })).changed, false, 'an identical edit never resets scheduling');
  assert.equal(job.prompt, (await inspect(ref)).prompt);
  assert.match((await call(tool.name, patch)).error, /changed/);
  assert.equal(writes, 1);
  let runs = 0;
  client.runJob = async () => { runs++; };
  job.live_execution = { id: 'active', status: 'running' };
  assert.match((await manage(ref, edited.revision, 'run_now')).error, /active execution/);
  delete job.live_execution;
  job.manual_run_at = job.next_run_at;
  assert.match((await manage(ref, edited.revision, 'run_now')).error, /pending manual run/);
  delete job.manual_run_at;
  assert.equal((await manage(ref, edited.revision, 'run_now')).queued, true);
  client.pauseJob = async () => { job.enabled = false; job.state = 'paused'; };
  client.resumeJob = async () => { job.enabled = true; job.state = 'scheduled'; };
  const paused = await manage(ref, edited.revision, 'pause');
  assert.equal(paused.enabled, false);
  assert.match((await manage(ref, paused.revision, 'run_now')).error, /paused/);
  assert.equal(runs, 1);
  assert.equal((await manage(ref, paused.revision, 'resume')).enabled, true);
  const changes = listChanges({ targetId: job.id });
  assert.deepEqual(changes.map((c) => c.action), ['update', 'update', 'run', 'update']);
  assert.ok(changes.every((c) => c.actor.id === ada.agent.id && c.chatId === ada.chat.id && c.runId === ada.run.id));
});

test('a missing model can be diagnosed and proposed for one schedule without changing the agent or running anything', async () => {
  const owner = context('modelcheck');
  const profile = hermesClient(owner.agent.profile);
  const pinJob = { ...job, id: '987654321abc', last_status: 'error', last_error: 'RuntimeError: Cron job has no model configured' };
  const pinRef = { kind: 'scheduled', routine_id: pinJob.id };
  profile.jobs = async () => [pinJob];
  const diagnostics = await call('kano_diagnostics', {}, owner);
  assert.match(diagnostics.scheduled[0].next_step, /routine_model.*pin_current/);
  const initial = await inspect(pinRef, owner);
  assert.equal(initial.model_override, null);
  assert.equal(initial.provider_override, null);
  const change = { kind: 'routine_model', routine_id: pinJob.id, revision: initial.revision, binding: 'pin_current' };
  const ask = (patch = {}, ctx = owner) => call('propose_settings_change', { change: { ...change, ...patch }, reason: 'Check the model.' }, ctx);
  const card = () => listRows(owner.chat.id, { limit: 50 }).filter((r) => r.body.card === 'settings_change').at(-1);
  const select = (provider, model) => db.prepare('UPDATE agents SET provider=?,model=? WHERE id=?').run(provider, model, owner.agent.id);
  assert.match((await ask()).error, /linked Hermes provider/);
  select('antigravity', 'external');
  assert.match((await ask()).error, /linked Hermes provider/);
  select('custom', 'current-model');
  assert.equal((await ask({ model: 'arbitrary-model' })).proposed, false);
  assert.equal((await ask({ agent: 'ben' })).proposed, false);
  assert.equal((await ask({ binding: 'inherit' })).proposed, false);
  assert.match((await ask({}, ben)).error, /not found/);
  assert.match((await ask({}, { ...owner, isRoutine: true })).error, /Open a chat/);
  assert.equal(card(), undefined);
  pinJob.live_execution = { id: 'live', status: 'running' };
  assert.match((await ask()).error, /active/);
  delete pinJob.live_execution;
  assert.equal((await ask()).proposed, true);
  const proposed = card();
  assert.equal(proposed.body.status, 'pending');
  assert.match(proposed.body.lines[0].after, /custom\/current-model/);
  assert.equal(pinJob.model, undefined);
  select('custom', 'changed-model');
  assert.match((await applySettingsProposal(owner.chat.id, proposed.seq)).error, /agent model changed/);
  select('custom', 'current-model');
  pinJob.model = 'owner-choice';
  pinJob.provider = 'different';
  const inspected = await inspect(pinRef, owner);
  assert.notEqual(inspected.revision, initial.revision);
  assert.equal(inspected.model_override, 'owner-choice');
  assert.match((await applySettingsProposal(owner.chat.id, proposed.seq)).error, /routine changed/);
  assert.equal(pinJob.model, 'owner-choice');
  assert.equal(discardSettingsProposal(owner.chat.id, proposed.seq).ok, true);
  assert.equal((await ask({ binding: 'inherit', revision: inspected.revision })).proposed, true);
  assert.match(card().body.lines[0].after, /scheduler defaults/);
  assert.equal(discardSettingsProposal(owner.chat.id, card().seq).ok, true);
  pinJob.no_agent = true;
  assert.match((await ask({ revision: (await inspect(pinRef, owner)).revision })).error, /script-only/);
});

test('event repair preserves signing setup, cannot cross agents and hides hook tokens and raw event payloads', async () => {
  const trigger = createEventRoutine({
    agentId: ada.agent.id, name: 'Events', prompt: 'Handle {{event}}', triggerType: 'webhook',
    webhookProvider: 'github', filter: { event: 'pull_request', token: 'hidden-value' },
  });
  db.prepare('UPDATE event_routines SET has_webhook_secret=1 WHERE id=?').run(trigger.id);
  const event = { kind: 'event', routine_id: trigger.id };
  const original = await inspect(event);
  assert.equal(original.has_webhook_secret, true);
  assert.equal(original.filter.token, '[redacted]');
  const others = await call('list_routines', { include_other_agents: true }, ben);
  assert.ok(others.event_triggers.some((r) => r.id === trigger.id));
  assert.equal(original.prompt, trigger.prompt);
  assert.doesNotMatch(JSON.stringify([original, others]), /hidden-value|hook_[a-zA-Z0-9_-]{20}/);
  assert.doesNotMatch(JSON.stringify(others), /Handle \{\{/);
  for (const tool of ['list_routines', 'list_automations']) {
    assert.doesNotMatch(JSON.stringify(await call(tool, { include_other_agents: true })), /other-agent-(?:text|error)/);
  }
  assert.match((await inspect(event, ben)).error, /not found/);
  assert.match((await manage(event, original.revision, 'pause', undefined, ben)).error, /not found/);
  assert.equal(getEventRoutine(trigger.id).enabled, true);
  updateEventRoutine(trigger.id, { name: 'Owner edit' });
  assert.match((await manage(event, original.revision, 'update', { name: 'Stale' })).error, /changed/);
  const { revision } = await inspect(event);
  const update = await manage(event, revision, 'update', { filter: { event: 'push' }, cooldown_sec: 0, prompt: 'Review {{event}}' });
  assert.equal(update.changed, true);
  const live = getEventRoutine(trigger.id);
  assert.equal(live.name, 'Owner edit');
  assert.equal(live.prompt, 'Review {{event}}');
  assert.equal(live.webhookToken, trigger.webhookToken);
  assert.equal(live.hasWebhookSecret, true);
  assert.equal(live.webhookProvider, 'github');
  assert.equal(live.cooldownSec, 0);
  assert.deepEqual(live.filter, { event: 'push' });
  const [change] = listChanges({ targetId: trigger.id });
  assert.doesNotMatch(JSON.stringify(getChange(change.id)), /hidden-value|hook_[a-zA-Z0-9_-]{20}/);
  const paused = await manage(event, update.revision, 'pause');
  assert.match((await manage(event, paused.revision, 'run_now')).error, /paused/);
  assert.equal((await manage(event, paused.revision, 'resume')).enabled, true);
});

test('diagnostic text scrubs registered secrets, headers, URL credentials, JSON and webhook bearer paths', () => {
  registerRedaction('hidden-registered');
  const sample = [
    'HTTP 401 hidden-registered', 'Authorization: Basic hidden-authorization',
    'Cookie: foo=hidden-cookie', 'https://name:hidden-password@host/path?key=hidden-query',
    '{"refresh_token":"hidden-json", "client_secret":"hidden secret"}',
    'https://host/api/routines/hooks/hook_hidden-webhook-token-abc',
    'sk-proj-hidden-project-key-01234567890',
  ].join('\n');
  assert.doesNotMatch(diagnosticText(sample), /hidden/);
  assert.match(diagnosticText(sample), /HTTP 401/);
});

test('diagnostics link a fired event to its failed run and isolate old, private and unrelated errors', async () => {
  const now = Date.now();
  const privateChat = createChat(ada.agent.id, 'chat', 'Private');
  db.prepare('UPDATE chats SET is_private=1 WHERE id=?').run(privateChat.id);
  const insertRun = db.prepare(`INSERT INTO runs(id,agent_id,chat_id,session_id,origin,status,input,output,root_run_id,queued_at,ended_at,error)
    VALUES (?,?,?,?,'routine','failed','hidden-input','hidden-output',?,?,?,?)`);
  function failed(id, ctx, error, when, toolProblem) {
    insertRun.run(id, ctx.agent.id, ctx.chat.id, ctx.sessionId, id, when - 1, when, error);
    if (toolProblem) appendRow(ctx.chat.id, 'tool', {
      type: 'tool', name: 'mcp_call_tool', callId: 'call-' + id, runId: id, preview: 'hidden-arguments',
      status: 'error', label: 'hidden-activity', summary: toolProblem,
    });
  }
  failed('run-visible', ada, 'HTTP 429 quota exceeded token=hidden-token', now - 10, 'Connection lost Bearer hidden-not-a-real-key');
  failed('run-other', ben, 'hidden-other-error', now, 'hidden-other-tool');
  failed('run-private', { ...ada, chat: privateChat }, 'hidden-private-error', now, 'hidden-private-tool');
  failed('run-old', ada, 'hidden-old-error', now - 10 * 86400_000);
  const trigger = createEventRoutine({ agentId: ada.agent.id, name: 'Report', triggerType: 'webhook', prompt: 'Review report' });
  db.prepare(`INSERT INTO event_routine_runs(id,routine_id,agent_id,run_id,trigger_type,event_summary,status,created_at)
    VALUES ('evt',?,?,'run-visible','webhook','hidden-event-data','triggered',?)`).run(trigger.id, ada.agent.id, now - 12);
  db.prepare(`INSERT INTO event_routine_runs(id,routine_id,agent_id,trigger_type,event_summary,status,created_at)
    VALUES ('evt-no-run',?,?,'webhook','hidden-event-data','failed',?)`).run(trigger.id, ada.agent.id, now - 100);
  db.prepare(`INSERT INTO watchers(id,name,target,agent_id,last_error,created_at,updated_at)
    VALUES ('watch','Broken watcher','hidden-watcher-target',?,'File missing password=hidden-password',1,1)`).run(ada.agent.id);
  db.prepare("INSERT INTO playbooks(id,name,agent_id,created_at,updated_at) VALUES ('book','Test playbook',?,1,1)").run(ada.agent.id);
  db.prepare(`INSERT INTO playbook_runs(id,playbook_id,playbook_name,agent_id,status,error,started_at,ended_at)
    VALUES ('bookrun','book','Test playbook',?,'failed','Step timed out',?,?)`).run(ada.agent.id, now - 20, now);
  for (const ctx of [ada, ben]) {
    const id = ctx.agent.id;
    const s = createMcpServer({ name: 'Server ' + id, transport: 'http', url: 'https://example.com/hidden-url', headers: { Authorization: 'hidden-header' }, agentIds: [id] });
    db.prepare("UPDATE mcp_servers SET last_status='error',last_error=? WHERE id=?").run(id === 'ada' ? 'Disconnected' : 'hidden-other-mcp', s.id);
  }
  const diagnostics = await call('kano_diagnostics');
  assert.equal(diagnostics.scheduled[0].routine_id, job.id);
  assert.deepEqual(diagnostics.recent_failures.runs.map((r) => r.id), ['run-visible']);
  assert.equal(diagnostics.recent_failures.runs[0].routine_id, trigger.id);
  assert.equal(diagnostics.recent_failures.event_start_failures[0].routine_id, trigger.id);
  assert.match(diagnostics.recent_failures.runs[0].next_step, /auto_model/);
  assert.deepEqual(diagnostics.recent_failures.tools.map((t) => t.tool), ['mcp_call_tool']);
  assert.match(diagnostics.recent_failures.tools[0].error, /Connection lost/);
  assert.equal(diagnostics.recent_failures.playbooks[0].error, 'Step timed out');
  assert.equal(diagnostics.mcp.length, 1);
  assert.equal(diagnostics.mcp[0].error, 'Disconnected');
  assert.match(diagnostics.watchers[0].error, /File missing/);
  const event = await inspect({ kind: 'event', routine_id: trigger.id });
  assert.equal(event.runs[0].status, 'failed', 'triggered did not mean the run succeeded');
  assert.match(event.runs[0].error, /HTTP 429/);
  assert.equal(event.last_status, 'failed');
  db.prepare("UPDATE runs SET status='waiting' WHERE id='run-visible'").run();
  assert.match((await manage({ kind: 'event', routine_id: trigger.id }, event.revision, 'run_now')).error, /active run/);
  db.prepare("UPDATE runs SET status='failed' WHERE id='run-visible'").run();
  const overview = await call('kano_settings', { section: 'overview' });
  const listed = await call('list_routines');
  assert.equal(listed.event_triggers.find((e) => e.id === trigger.id).last_status, 'failed');
  assert.doesNotMatch(JSON.stringify([diagnostics, event, listed, overview]), /hidden-|hook_[a-zA-Z0-9_-]{20}/);
  const limited = await call('kano_diagnostics', { days: 30, limit: 1 });
  assert.deepEqual(limited.recent_failures.runs.map((r) => r.id), ['run-visible']);
  assert.equal((await call('kano_diagnostics', { days: 30 })).recent_failures.runs.length, 2);
  client.jobs = async () => [{ id: 'quota-job', name: 'Quota', prompt: 'x', schedule: '0 7 * * *', enabled: true, last_status: 'error', last_error: 'Gemini HTTP 429 (RESOURCE_EXHAUSTED): You exceeded your current quota' }];
  const quota = (await call('kano_diagnostics')).scheduled.find((r) => r.routine_id === 'quota-job');
  assert.match(quota.next_step, /auto_model/);
  assert.match(quota.next_step, /own model .* never moves/, 'Auto does not repair a schedule that has a model of its own');
  client.jobs = async () => { throw new Error('Gateway unavailable token=hidden-credential'); };
  const unavailable = await call('kano_diagnostics');
  assert.match(unavailable.scheduler_errors[0], /Gateway unavailable/);
  assert.doesNotMatch(JSON.stringify(unavailable), /hidden-/);
  assert.equal(unavailable.recent_failures.runs[0].id, 'run-visible', 'local diagnostics work if Hermes is unavailable');
});
