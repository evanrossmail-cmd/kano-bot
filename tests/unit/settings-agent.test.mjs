// Agents can read Kanto's settings and propose changes; only the owner applies them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-settings-agent-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';

const agentsMod = await import('../../server/src/agents.ts');
const chatsMod = await import('../../server/src/chats.ts');
const policy = await import('../../server/src/policy.ts');
const connections = await import('../../server/src/connections.ts');
const mcp = await import('../../server/src/mcp-client.ts');
const notifications = await import('../../server/src/notifications.ts');
const usage = await import('../../server/src/usage.ts');
const history = await import('../../server/src/history.ts');
const integrations = await import('../../server/src/integrations.ts');
const settings = await import('../../server/src/settings-agent.ts');
await import('../../server/src/bridge/tools-settings.ts');
const registry = await import('../../server/src/bridge/registry.ts');

after(() => {
  mcp.shutdownMcpClients();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ada = await agentsMod.createAgent({ name: 'Ada', role: 'Researcher', description: 'Test agent', provider: 'test', model: 'test-model', isMain: true });
const bo = await agentsMod.createAgent({ name: 'Bo', role: 'Writer', description: 'Second agent', provider: 'test', model: 'test-model' });
const chat = chatsMod.ensureMainChat(ada.id);
const ctx = { agent: ada, chat, run: null, sessionId: 's', actor: { kind: 'agent', id: ada.id, name: ada.name } };
const read = (section) => registry.getTool('kano_settings').handler({ section }, ctx).then((r) => r.result);
const propose = (change, reason = 'Because the owner asked.') => registry.getTool('propose_settings_change').handler({ change, reason }, ctx).then((r) => r.result);
const cards = () => chatsMod.listRows(chat.id, { limit: 500 }).filter((r) => r.kind === 'card' && r.body.card === 'settings_change');
const lastCard = () => cards().at(-1);

test('every settings section can be read, and key values never appear in what an agent reads', async () => {
  const secret = 'xai-unit-secret-value-1234567890abcdef';
  await integrations.setIntegrationKey('xai', secret);
  for (const section of settings.SETTINGS_SECTIONS) {
    const out = await read(section);
    assert.ok(out && typeof out === 'object', `${section} returns an object`);
    assert.ok(!JSON.stringify(out).includes(secret), `${section} never contains a key value`);
  }
  const overview = await read('overview');
  assert.equal(overview.you.name, 'Ada');
  assert.equal(overview.agents, 2);
  assert.ok(Array.isArray(overview.needsAttention));
  const platform = await read('platform');
  assert.equal(platform.keys.find((k) => k.id === 'xai').configured, true);
  const conn = await read('connections');
  assert.equal(conn.connectedApps.switchedOn, false, 'without the platform key, connected apps are reported as off, not pretended');
});

test('a permission change is only a card until the owner applies it, and is flagged when it gives more freedom', async () => {
  assert.equal(policy.effectiveAutonomy(ada.id).mode, 'ask');
  const r = await propose({ kind: 'autonomy', target: 'self', mode: 'full_auto', categories: { terminal: 'allow' } });
  assert.equal(r.proposed, true);
  const card = lastCard();
  assert.equal(card.body.status, 'pending');
  assert.equal(card.body.elevates, true);
  assert.equal(card.body.tab, 'permissions');
  assert.deepEqual(card.body.lines.map((l) => l.after), ['Full auto', 'allow']);
  assert.equal(policy.effectiveAutonomy(ada.id).mode, 'ask', 'proposing changes nothing');

  assert.equal((await settings.applySettingsProposal(chat.id, card.seq)).ok, true);
  assert.equal(policy.effectiveAutonomy(ada.id).mode, 'full_auto');
  assert.equal(policy.effectiveAutonomy(ada.id).categories.terminal, 'allow');
  assert.equal(policy.getGlobalAutonomy().mode, 'ask', 'only the named agent changed');
  assert.equal(chatsMod.getRow(chat.id, card.seq).body.status, 'applied');
  assert.equal((await settings.applySettingsProposal(chat.id, card.seq)).status, 409, 'a card applies once');
  const logged = history.listChanges({ targetType: 'setting' });
  assert.equal(logged[0].actor.kind, 'owner');
  assert.match(logged[0].reason, /Ada proposed/);

  // Reset goes back to following the global setting; dropping freedom is not flagged.
  await propose({ kind: 'autonomy', target: 'Ada', reset: true });
  assert.equal(lastCard().body.elevates, false);
  assert.equal((await settings.applySettingsProposal(chat.id, lastCard().seq)).ok, true);
  assert.equal(policy.getAgentAutonomy(ada.id), null);
});

test('a newer proposal for the same setting replaces the pending one; other settings are left alone', async () => {
  await propose({ kind: 'autonomy', target: 'global', mode: 'workspace_auto' });
  await propose({ kind: 'notifications', prefs: { quietHoursEnabled: true, quietStart: '23:00' } });
  await propose({ kind: 'autonomy', target: 'global', mode: 'full_auto' });
  const [a1, notif, a2] = cards().slice(-3);
  assert.equal(a1.body.status, 'discarded');
  assert.equal(notif.body.status, 'pending');
  assert.equal(a2.body.status, 'pending');
  assert.equal(settings.discardSettingsProposal(chat.id, a2.seq).ok, true);
  assert.equal(policy.getGlobalAutonomy().mode, 'ask');
  assert.equal((await settings.applySettingsProposal(chat.id, a2.seq)).status, 409, 'a discarded card cannot be applied');
  assert.equal((await settings.applySettingsProposal(chat.id, notif.seq)).ok, true);
  const prefs = notifications.getNotificationPreferences();
  assert.equal(prefs.quietHoursEnabled, true);
  assert.equal(prefs.quietStart, '23:00');
});

test('proposals are checked against what is set now and refuse vague or impossible changes', async () => {
  const before = cards().length;
  assert.match((await propose({ kind: 'autonomy', target: 'Nobody', mode: 'ask' })).error, /no agent called "Nobody"/);
  assert.match((await propose({ kind: 'autonomy', target: 'B', mode: 'full_auto' })).error, /no agent called/, 'no prefix matching for who gets access');
  assert.match((await propose({ kind: 'autonomy', target: 'self', mode: 'ask' })).error, /nothing would change/);
  assert.match((await propose({ kind: 'autonomy', target: 'self' })).error, /Say what to change/);
  assert.match((await propose({ kind: 'app_access', toolkit: 'gmail', access: 'grant' })).error, /agents/, 'strict check by kind');
  assert.match((await propose({ kind: 'notifications', prefs: { quietStart: '25:00' } })).error, /quietStart/);
  assert.match((await propose({ kind: 'budget', scope: 'all', period: 'month', limit_usd: -5, action: 'warn' })).error, /limit_usd/);
  assert.equal(cards().length, before, 'a refused proposal posts no card');
});

test('app and MCP access, budgets: applied exactly as the card showed', async () => {
  await propose({ kind: 'app_access', toolkit: 'Gmail', agents: ['self', 'Bo'], access: 'grant' });
  let card = lastCard();
  assert.equal(card.body.elevates, true);
  assert.equal(card.body.lines[0].after, 'Ada, Bo');
  assert.deepEqual(connections.grantsFor('gmail'), []);
  assert.equal((await settings.applySettingsProposal(chat.id, card.seq)).ok, true);
  assert.deepEqual(connections.grantsFor('gmail').sort(), [ada.id, bo.id].sort());

  await propose({ kind: 'app_access', toolkit: 'gmail', agents: ['Bo'], access: 'revoke' });
  assert.equal(lastCard().body.elevates, false);
  assert.equal((await settings.applySettingsProposal(chat.id, lastCard().seq)).ok, true);
  assert.deepEqual(connections.grantsFor('gmail'), [ada.id]);

  const srv = mcp.createMcpServer({ name: 'Docs', transport: 'http', url: 'http://127.0.0.1:9/mcp', agentIds: [] });
  assert.match((await propose({ kind: 'mcp_access', server: 'Docs', agents: ['Ada', 'Bo'], access: 'revoke' })).error, /no agent able/);
  await propose({ kind: 'mcp_access', server: 'Docs', agents: ['Bo'], access: 'revoke' });
  assert.equal(lastCard().body.lines[0].before, 'every agent');
  assert.equal((await settings.applySettingsProposal(chat.id, lastCard().seq)).ok, true);
  assert.deepEqual(mcp.getMcpServer(srv.id).agentIds, [ada.id]);

  await propose({ kind: 'budget', scope: 'agent', agent: 'Bo', period: 'month', limit_usd: 25, action: 'stop' });
  assert.equal((await settings.applySettingsProposal(chat.id, lastCard().seq)).ok, true);
  const b = usage.listBudgets().find((x) => x.agentId === bo.id);
  assert.equal(b.limitUsd, 25);
  assert.equal(b.action, 'stop');
});

test('a card for an agent that has since been removed does not apply', async (t) => {
  const cy = await agentsMod.createAgent({ name: 'Cy', role: 'Temp', description: 'Removed soon', provider: 'test', model: 'test-model' });
  await propose({ kind: 'autonomy', target: 'Cy', mode: 'full_auto' });
  const card = lastCard();
  await agentsMod.deleteAgent(cy.id).catch(() => {});
  if (agentsMod.getAgent(cy.id)) return t.skip('deleting an agent needs Hermes on this machine');
  const r = await settings.applySettingsProposal(chat.id, card.seq);
  assert.equal(r.ok, false);
  assert.match(r.error, /no longer exists/);
  assert.equal(chatsMod.getRow(chat.id, card.seq).body.status, 'pending');
});
