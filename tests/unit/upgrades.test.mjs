import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-upg-'));
process.env.KANO_HOME = tmp;
process.env.KANO_TEST_MODE = '1';

const { db } = await import('../../server/src/db.ts');
const { sha256 } = await import('../../server/src/lib/ids.ts');
const { inferScheduleFromText, createAutomationFromDescription, listAutomations } = await import('../../server/src/automations.ts');
const { getFallbackModel, setFallbackModel, isQuotaOrRateLimitError } = await import('../../server/src/model-providers.ts');
const { notify, listNotificationsSince, registerPushDevice, listPushDevices, unregisterPushDevice } = await import('../../server/src/notifications.ts');
const { requestInteractiveApproval, resolveApproval, expireApprovalsForRun } = await import('../../server/src/policy.ts');
const { ensureMainChat } = await import('../../server/src/chats.ts');

// Seed one agent for tests
const ts = Date.now();
db.prepare(`INSERT INTO agents(id,name,role,profile,provider,model,exec_target,bridge_token_hash,status,is_main,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('ag_main', 'Clive', 'Assistant', 'clive_upg', 'antigravity', 'gemini-4-neon-high', 'local', sha256('tok-upg'), 'ready', 1, ts, ts);

test('inferScheduleFromText parses natural-language schedules cleanly', () => {
  assert.equal(inferScheduleFromText('Every weekday at 8am check my inbox'), '0 8 * * 1-5');
  assert.equal(inferScheduleFromText('Every day at 9:30pm review my tasks'), '30 21 * * *');
  assert.equal(inferScheduleFromText('Every 30 minutes check build status'), 'every 30m');
  assert.equal(inferScheduleFromText('Every Monday morning summarize metrics'), '0 8 * * 1');
  assert.equal(inferScheduleFromText('Help me plan my summer trip'), null);
});

test('createAutomationFromDescription creates watchers for URLs and goals otherwise', async () => {
  const watch = await createAutomationFromDescription({
    description: 'Watch https://example.com/product for price drops',
    agentId: 'ag_main',
  });
  assert.equal(watch.kind, 'watcher');

  const goal = await createAutomationFromDescription({
    description: 'Research the best espresso grinders under £400',
    agentId: 'ag_main',
  });
  assert.equal(goal.kind, 'goal');

  const all = await listAutomations('ag_main');
  assert.ok(all.counts.watcher >= 1);
  assert.ok(all.counts.goal >= 1);
});

test('fallback model config and quota error detection', () => {
  assert.equal(isQuotaOrRateLimitError('Gemini HTTP 429 (RESOURCE_EXHAUSTED): quota exceeded'), true);
  assert.equal(isQuotaOrRateLimitError('Individual quota reached. Resets in 2h'), true);
  assert.equal(isQuotaOrRateLimitError('SyntaxError: unexpected token'), false);

  const def = getFallbackModel();
  assert.equal(def.enabled, true);
  assert.equal(def.provider, 'auto');

  const updated = setFallbackModel({ enabled: true, provider: 'anthropic', model: 'claude-sonnet-4-6' });
  assert.equal(updated.provider, 'anthropic');
  assert.equal(updated.model, 'claude-sonnet-4-6');
});

test('notification delta polling and APNs push token registry', () => {
  const before = Date.now() - 1;
  notify({ kind: 'agent', title: 'Heads up', text: 'Task finished', agentId: 'ag_main' });
  const delta = listNotificationsSince(before);
  assert.ok(delta.notifications.some((n) => n.text === 'Task finished'));
  assert.ok(delta.unreadCount >= 1);

  const hex = 'a'.repeat(64);
  registerPushDevice({ token: hex, platform: 'ios', bundleId: 'dev.kanobot.iphone', sandbox: true, label: 'Test iPhone' });
  assert.equal(listPushDevices().length, 1);
  unregisterPushDevice(hex);
  assert.equal(listPushDevices().length, 0);
});

test('local interactive approval cards resolve and expire without Hermes', async () => {
  const chat = ensureMainChat('ag_main');
  const agent = { id: 'ag_main', name: 'Clive', profile: 'clive_upg' };

  const pending = requestInteractiveApproval(
    { run: { id: 'run_local_1' }, chat, agent },
    'send_email',
    { risk: 'external-send', title: 'Send email to Alice', detail: 'Subject: Hello', payload: { to: 'alice@example.com' } },
    10_000,
  );
  const row = db.prepare("SELECT id FROM approvals WHERE run_id='run_local_1' AND status='pending'").get();
  assert.ok(row?.id, 'pending approval row should exist');

  const res = await resolveApproval(row.id, 'once', () => 'clive_upg', () => null);
  assert.equal(res.ok, true);
  assert.equal(await pending, 'once');

  const pending2 = requestInteractiveApproval(
    { run: { id: 'run_local_2' }, chat, agent },
    'send_email',
    { risk: 'external-send', title: 'Send email 2', detail: 'Subject: Hi', payload: { to: 'bob@example.com' } },
    10_000,
  );
  expireApprovalsForRun('run_local_2');
  assert.equal(await pending2, 'expired');
});
