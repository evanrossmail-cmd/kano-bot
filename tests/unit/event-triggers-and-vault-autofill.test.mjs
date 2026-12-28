// Unit tests for Feature #1 (Richer Event Triggers + Scheduled-to-Event Conversion)
// and Feature #3 (Domain-Matched Vault Logins + Owner Contact Profile Autofill).
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-feat13-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

await import('../../server/src/db.ts');
const agentsMod = await import('../../server/src/agents.ts');
const chatsMod = await import('../../server/src/chats.ts');
const eventRoutines = await import('../../server/src/event-routines.ts');
const vault = await import('../../server/src/vault.ts');
const policy = await import('../../server/src/policy.ts');
const registry = await import('../../server/src/bridge/registry.ts');
await import('../../server/src/bridge/tools-routines.ts');
await import('../../server/src/bridge/tools-secrets.ts');

const mainAgent = await agentsMod.createAgent({
  name: 'Clive',
  role: 'Main assistant',
  description: 'Test main agent',
  provider: 'test',
  model: 'test-model',
  isMain: true,
});
const secondAgent = await agentsMod.createAgent({
  name: 'Nova',
  role: 'Specialist',
  description: 'Second test agent',
  provider: 'test',
  model: 'test-model',
  isMain: false,
});
chatsMod.ensureMainChat(mainAgent.id);
chatsMod.ensureMainChat(secondAgent.id);

const hmacHex = (secret, payload) => createHmac('sha256', secret).update(payload, 'utf8').digest('hex');

test('Feature #1: Webhook signature verification across all 6 providers', () => {
  const raw = JSON.stringify({ hello: 'world' });
  const secret = 'whsec_test_signing_secret_12345';
  const nowSec = Math.floor(Date.now() / 1000);

  // GitHub
  const ghSig = `sha256=${hmacHex(secret, raw)}`;
  assert.equal(eventRoutines.verifyWebhookSignature('github', secret, raw, new Headers({ 'x-hub-signature-256': ghSig })).ok, true);
  assert.equal(eventRoutines.verifyWebhookSignature('github', secret, raw, new Headers({ 'x-hub-signature-256': 'sha256=deadbeef' })).ok, false);

  // Slack (valid, invalid, replay > 5m)
  const slackBase = `v0:${nowSec}:${raw}`;
  const slackSig = `v0=${hmacHex(secret, slackBase)}`;
  assert.equal(
    eventRoutines.verifyWebhookSignature(
      'slack',
      secret,
      raw,
      new Headers({
        'x-slack-request-timestamp': String(nowSec),
        'x-slack-signature': slackSig,
      }),
    ).ok,
    true,
  );
  const oldTs = nowSec - 400;
  const staleSlackSig = `v0=${hmacHex(secret, `v0:${oldTs}:${raw}`)}`;
  assert.equal(
    eventRoutines.verifyWebhookSignature(
      'slack',
      secret,
      raw,
      new Headers({
        'x-slack-request-timestamp': String(oldTs),
        'x-slack-signature': staleSlackSig,
      }),
    ).ok,
    false,
  );

  // Linear
  const linearSig = hmacHex(secret, raw);
  assert.equal(eventRoutines.verifyWebhookSignature('linear', secret, raw, new Headers({ 'linear-signature': linearSig })).ok, true);
  assert.equal(eventRoutines.verifyWebhookSignature('linear', secret, raw, new Headers({ 'linear-signature': 'wrong' })).ok, false);

  // Stripe (valid, invalid, replay > 5m)
  const stripeSig = `t=${nowSec},v1=${hmacHex(secret, `${nowSec}.${raw}`)}`;
  assert.equal(eventRoutines.verifyWebhookSignature('stripe', secret, raw, new Headers({ 'stripe-signature': stripeSig })).ok, true);
  const staleStripeSig = `t=${oldTs},v1=${hmacHex(secret, `${oldTs}.${raw}`)}`;
  assert.equal(eventRoutines.verifyWebhookSignature('stripe', secret, raw, new Headers({ 'stripe-signature': staleStripeSig })).ok, false);

  // Sentry
  const sentrySig = hmacHex(secret, raw);
  assert.equal(eventRoutines.verifyWebhookSignature('sentry', secret, raw, new Headers({ 'sentry-hook-signature': sentrySig })).ok, true);
  assert.equal(eventRoutines.verifyWebhookSignature('sentry', secret, raw, new Headers({ 'sentry-hook-signature': 'bad' })).ok, false);

  // Generic (HMAC & shared secret header)
  assert.equal(eventRoutines.verifyWebhookSignature('generic', secret, raw, new Headers({ 'x-webhook-signature': `sha256=${hmacHex(secret, raw)}` })).ok, true);
  assert.equal(eventRoutines.verifyWebhookSignature('generic', secret, raw, new Headers({ 'x-webhook-secret': secret })).ok, true);
  assert.equal(eventRoutines.verifyWebhookSignature('generic', secret, raw, new Headers({ 'x-webhook-secret': 'nope' })).ok, false);
});

test('Feature #1: HTTP webhook route enforces signatures, handles handshakes, and filters multi-value events', async () => {
  const secret = 'gh_secret_abc123';
  const created = eventRoutines.createEventRoutine({
    agentId: mainAgent.id,
    name: 'GitHub PR Triage',
    prompt: 'Review this GitHub event.',
    triggerType: 'webhook',
    webhookProvider: 'github',
    filter: { event: 'pull_request.opened, issues.opened' },
    cooldownSec: 0,
  });
  const armed = await eventRoutines.setEventRoutineWebhookSecret(created.id, secret);
  assert.equal(armed?.hasWebhookSecret, true);
  assert.equal(armed?.webhookProvider, 'github');

  const hookUrl = `http://localhost/${created.webhookToken}`;

  // 1. Missing/bad signature -> 401
  const badRes = await eventRoutines.routineHooksRoute.request(hookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
    body: JSON.stringify({ action: 'opened' }),
  });
  assert.equal(badRes.status, 401);

  // 2. Signed GitHub ping -> 200 pong without firing
  const pingBody = JSON.stringify({ zen: 'Keep it logically awesome.' });
  const pingRes = await eventRoutines.routineHooksRoute.request(hookUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'ping',
      'x-hub-signature-256': `sha256=${hmacHex(secret, pingBody)}`,
    },
    body: pingBody,
  });
  assert.equal(pingRes.status, 200);
  const pingJson = await pingRes.json();
  assert.equal(pingJson.pong, true);
  assert.equal(eventRoutines.getEventRoutine(created.id)?.fireCount, 0);

  // 3. Signed GitHub push (not in filter) -> 200 filtered out
  const pushBody = JSON.stringify({ ref: 'refs/heads/main', repository: { full_name: 'acme/repo' } });
  const pushRes = await eventRoutines.routineHooksRoute.request(hookUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-hub-signature-256': `sha256=${hmacHex(secret, pushBody)}`,
    },
    body: pushBody,
  });
  assert.equal(pushRes.status, 200);
  const pushJson = await pushRes.json();
  assert.equal(pushJson.fired, false);
  assert.equal(pushJson.reason, 'filtered');

  // 4. Signed GitHub issues.opened (matches second comma-separated filter value) -> 202 fired
  const issueBody = JSON.stringify({
    action: 'opened',
    repository: { full_name: 'acme/repo' },
    issue: { number: 42, title: 'Fix login redirect' },
    sender: { login: 'evan' },
  });
  const issueRes = await eventRoutines.routineHooksRoute.request(hookUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'issues',
      'x-hub-signature-256': `sha256=${hmacHex(secret, issueBody)}`,
    },
    body: issueBody,
  });
  assert.equal(issueRes.status, 202);
  const issueJson = await issueRes.json();
  assert.equal(issueJson.fired, true);

  // 5. Slack url_verification handshake & bot-echo suppression
  const slackSecret = 'slack_signing_secret_xyz';
  const slackRoutine = eventRoutines.createEventRoutine({
    agentId: mainAgent.id,
    name: 'Slack Mentions',
    prompt: 'Respond to mentions.',
    triggerType: 'webhook',
    webhookProvider: 'slack',
    filter: { event: 'app_mention, message' },
    cooldownSec: 0,
  });
  await eventRoutines.setEventRoutineWebhookSecret(slackRoutine.id, slackSecret);
  const ts = String(Math.floor(Date.now() / 1000));
  const challengeBody = JSON.stringify({ type: 'url_verification', challenge: 'chal_999' });
  const chalRes = await eventRoutines.routineHooksRoute.request(`http://localhost/${slackRoutine.webhookToken}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': ts,
      'x-slack-signature': `v0=${hmacHex(slackSecret, `v0:${ts}:${challengeBody}`)}`,
    },
    body: challengeBody,
  });
  assert.equal(chalRes.status, 200);
  assert.deepEqual(await chalRes.json(), { challenge: 'chal_999' });

  const botMsgBody = JSON.stringify({
    type: 'event_callback',
    event: { type: 'message', bot_id: 'B12345', text: 'bot echo' },
  });
  const botRes = await eventRoutines.routineHooksRoute.request(`http://localhost/${slackRoutine.webhookToken}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': ts,
      'x-slack-signature': `v0=${hmacHex(slackSecret, `v0:${ts}:${botMsgBody}`)}`,
    },
    body: botMsgBody,
  });
  assert.equal(botRes.status, 200);
  const botJson = await botRes.json();
  assert.equal(botJson.fired, false);
  assert.match(String(botJson.reason), /bot/i);

  // Clear signing secret works
  const cleared = await eventRoutines.setEventRoutineWebhookSecret(created.id, null);
  assert.equal(cleared?.hasWebhookSecret, false);
});

const mainChat = chatsMod.ensureMainChat(mainAgent.id);
const secondChat = chatsMod.ensureMainChat(secondAgent.id);
const ctxFor = (agent, chat) => ({
  agent,
  chat,
  run: null,
  sessionId: `sess_${agent.id}`,
  actor: { kind: 'agent', id: agent.id, name: agent.name },
});

test('Feature #1: Polling routine hint detection and bridge tools (list_routines, create_event_routine)', async () => {
  const hintGithub = eventRoutines.suggestPollingRoutineHint({
    name: 'Check GitHub PRs',
    prompt: 'Check for new pull requests on GitHub every 5 minutes',
    schedule: 'every 5m',
    scheduleDisplay: 'Every 5 minutes',
  });
  assert.equal(hintGithub.isPollingCandidate, true);
  assert.equal(hintGithub.suggestedTrigger, 'webhook');
  assert.equal(hintGithub.suggestedProvider, 'github');

  const hintGmail = eventRoutines.suggestPollingRoutineHint({
    name: 'Inbox watcher',
    prompt: 'Poll Gmail for new unread urgent emails',
    schedule: '*/5 * * * *',
    scheduleDisplay: 'Every 5 minutes',
  });
  assert.equal(hintGmail.isPollingCandidate, true);
  assert.equal(hintGmail.suggestedTrigger, 'composio_event');

  // Bridge tool: create_event_routine & list_routines
  const createTool = registry.getTool('create_event_routine');
  const listTool = registry.getTool('list_routines');
  assert.ok(createTool);
  assert.ok(listTool);

  const createdOut = await createTool.handler(
    createTool.schema.parse({
      name: 'Linear Issue Created',
      prompt: 'Triage new Linear issues.',
      trigger_type: 'webhook',
      webhook_provider: 'linear',
      filter: { event: 'Issue.create' },
      cooldown_sec: 30,
    }),
    ctxFor(mainAgent, mainChat),
  );
  assert.equal(createdOut.result.created, true);
  assert.equal(createdOut.result.webhook_provider, 'linear');
  assert.ok(String(createdOut.result.webhook_url).includes('/api/routines/hooks/'));

  const listedOut = await listTool.handler(listTool.schema.parse({}), ctxFor(mainAgent, mainChat));
  assert.ok(listedOut.result.event_triggers.some((r) => r.name === 'Linear Issue Created'));
  assert.ok(Array.isArray(listedOut.result.webhook_providers));
  assert.equal(listedOut.result.webhook_providers.length, 6);
});

test('Feature #3: Domain-matched vault logins keep loginHosts separate from allowedHosts and enforce grants & domains', async () => {
  const secA = await vault.createSecret({
    name: 'GitHub Web Login',
    service: 'GitHub',
    kind: 'password',
    username: 'evan@example.com',
    loginHosts: ['https://github.com/login', '*.github.com'],
    allowedHosts: [],
    value: 'SuperSecretWebPassword!99',
    agentIds: [mainAgent.id],
  });
  assert.deepEqual(secA.loginHosts, ['github.com', '*.github.com']);
  assert.deepEqual(secA.allowedHosts, []); // Never expands API exfiltration scope

  // www equivalence & subdomain matching
  assert.equal(vault.extractSiteHostname('https://www.github.com/login'), 'www.github.com');
  assert.equal(vault.isLoginHostAllowed('www.github.com', secA.loginHosts), true);
  assert.equal(vault.isLoginHostAllowed('gist.github.com', secA.loginHosts), true);
  assert.equal(vault.isLoginHostAllowed('evil-github.com', secA.loginHosts), false);

  // Domain match finds secret for mainAgent, NOT for ungranted secondAgent
  const matchesA = vault.matchSecretsForSite(mainAgent.id, 'https://github.com/session');
  assert.equal(matchesA.hostname, 'github.com');
  assert.equal(matchesA.matches.length, 1);
  assert.equal(matchesA.matches[0].name, 'GitHub Web Login');
  assert.equal(matchesA.matches[0].matchKind, 'login_host');
  assert.equal(vault.matchSecretsForSite(secondAgent.id, 'https://github.com/session').matches.length, 0);

  // Domain-enforced fill lookup works for matching site & blocks mismatched site
  const pwOk = await vault.useSecretForLoginSite(mainAgent, 'GitHub Web Login', 'https://github.com/login');
  assert.equal(pwOk.ok, true);
  assert.equal(pwOk.value, 'SuperSecretWebPassword!99');
  assert.equal(pwOk.username, 'evan@example.com');

  const wwwOk = await vault.useSecretForLoginSite(mainAgent, 'GitHub Web Login', 'https://www.github.com/login');
  assert.equal(wwwOk.ok, true);

  const phishRes = await vault.useSecretForLoginSite(mainAgent, 'GitHub Web Login', 'https://phishing-github.evil.com/login');
  assert.equal(phishRes.ok, false);
  assert.match(phishRes.error, /login sites/i);

  // Bridge tool find_vault_login returns metadata without secret value
  const findTool = registry.getTool('find_vault_login');
  assert.ok(findTool);
  const foundOut = await findTool.handler(
    findTool.schema.parse({ url: 'https://github.com/login' }),
    ctxFor(mainAgent, mainChat),
  );
  assert.equal(foundOut.result.hostname, 'github.com');
  assert.equal(foundOut.result.matches.length, 1);
  assert.equal(foundOut.result.matches[0].username, 'evan@example.com');
  assert.equal(foundOut.result.matches[0].match_kind, 'login_host');
  assert.equal(JSON.stringify(foundOut).includes('SuperSecretWebPassword!99'), false);
});

test('Feature #3: Owner Contact Profile CRUD, secret-scrubbing guard, per-agent sharing, and get_owner_profile tool', async () => {
  // Rejects credential-like strings
  assert.throws(
    () => vault.saveOwnerProfile({ notes: 'My Anthropic key is sk-ant-api03-1234567890abcdef1234567890abcdef' }),
    /looks like a password, API key, or card number/,
  );

  const saved = vault.saveOwnerProfile({
    fullName: 'Evan Wilson',
    preferredName: 'Evan',
    email: 'evan@example.com',
    phone: '+44 7700 900123',
    company: 'Kanto Labs',
    city: 'London',
    country: 'United Kingdom',
    shareWithAllAgents: false,
    agentIds: [mainAgent.id],
  });
  assert.equal(saved.fullName, 'Evan Wilson');
  assert.equal(saved.shareWithAllAgents, false);
  assert.deepEqual(saved.agentIds, [mainAgent.id]);

  // mainAgent can read profile; secondAgent cannot
  const forMain = vault.ownerProfileForAgent(mainAgent.id);
  assert.equal(forMain.allowed, true);
  assert.equal(forMain.fields.email, 'evan@example.com');
  assert.equal(forMain.fields.city, 'London');

  const forSecond = vault.ownerProfileForAgent(secondAgent.id);
  assert.equal(forSecond.allowed, false);

  // Bridge tool get_owner_profile respects per-agent access
  const profileTool = registry.getTool('get_owner_profile');
  assert.ok(profileTool);
  const mainOut = await profileTool.handler(profileTool.schema.parse({}), ctxFor(mainAgent, mainChat));
  assert.equal(mainOut.result.allowed, true);
  assert.equal(mainOut.result.fields.fullName, 'Evan Wilson');

  const secondOut = await profileTool.handler(profileTool.schema.parse({}), ctxFor(secondAgent, secondChat));
  assert.equal(secondOut.result.allowed, false);
  assert.match(secondOut.result.note, /not enabled/);

  // Policy toolCategory maps new read-only vault tools to 'vault' and keeps secret_http_request under 'apps'
  assert.equal(policy.toolCategory('find_vault_login'), 'vault');
  assert.equal(policy.toolCategory('get_owner_profile'), 'vault');
  assert.equal(policy.toolCategory('list_secrets'), 'vault');
  assert.equal(policy.toolCategory('secret_http_request'), 'apps');
});
