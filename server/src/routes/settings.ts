import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { agentToolsets, getAgent, listAgents, provisionAll } from '../agents.js';
import { currentSessionHash, requireOwner } from '../auth.js';
import { patchRow } from '../chats.js';
import { computerState, createComputer, ensureComputer, handBack, provider, providerId, refreshComputer, removeComputer, setIdleMinutes, setProvider, suspendComputer, takeControl } from '../computer.js';
import { hostCapacity, localProvider } from '../computers/local.js';
import { orgoProvider } from '../computers/orgo-provider.js';
import { config, paths } from '../config.js';
import { beginConnect, resumeConnectedCard, featuredApps, recheckToolkit, settleAttempt } from '../connect.js';
import { activeToolkits, catalog, disconnect, emailRoute, grantsFor, listConnections, readTestOutbox, setGrants, NotConfigured } from '../connections.js';
import { requestOrigin } from '../identity.js';
import { db, getSetting, setSetting } from '../db.js';
import { hermes, hermesInstalled, hermesPin, hermesVersion } from '../hermes/cli.js';
import { hermesClient } from '../hermes/client.js';
import { gateway, gatewayHealth } from '../hermes/gateway.js';
import { memoryDir, readProfileConfig } from '../hermes/profiles.js';
import { OWNER } from '../history.js';
import { OWNER_PEER, honcho, honchoSettings } from '../honcho.js';
import { checkIntegration, integrationConfigured, integrationStatuses, setIntegrationKey, type IntegrationId } from '../integrations.js';
import { hub } from '../lib/hub.js';
import { keychain } from '../lib/keychain.js';
import { log } from '../lib/log.js';
import { addFact, forgetFact, getFact, honchoHealth, listFacts, memoryStatus, reconcileAgentFiles, renderAllFiles, setHonchoEnabled, syncHoncho, updateFact, writeHonchoConfig } from '../memory.js';
import { retainMemory } from '../memory/orchestrator.js';
import { containsSecret } from '../memory/scrub.js';
import {
  assignProviderModel,
  cancelProviderOAuth,
  disconnectProviderOAuth,
  getFallbackModel,
  getProviderOAuthStatus,
  listModelProviders,
  removeProviderKey,
  saveProviderKey,
  setFallbackModel,
  startProviderOAuth,
  submitProviderOAuthCode,
} from '../model-providers.js';
import { addChatNote } from '../notes.js';
import { orchestratorState, setAgentOrchestrator, setDefaultOrchestrator } from '../orchestrator.js';
import {
  adoptAllUnmanagedSkills,
  backupAgentSkills,
  getAgentCuratorSnapshot,
  getCuratorOverview,
  isValidBackupId,
  isValidLedgerEntryId,
  isValidSkillName,
  rollbackAgentCurator,
  runAgentCurator,
  runAgentSkillAction,
  setAgentCuratorPaused,
  updateAgentCuratorConfig,
  updateAllCuratorConfig,
  VALID_SKILL_ACTIONS,
} from '../curator.js';
import { autonomyState, pauseState, setAgentAutonomy, setGlobalAutonomy } from '../policy.js';
import { activeRuns, limits } from '../runs.js';
import type { CardBody, CuratorSkillAction, RuntimeStatus } from '../types.js';
import { deleteBudget, listBudgets, saveBudget, usageReport } from '../usage.js';
import { applyServerUpdate, getUpdateStatus } from '../updater.js';
import { createSecret, deleteEnvKey, deleteSecret, getOwnerProfile, listEnvKeys, listSecrets, saveOwnerProfile, setEnvKey, setSecretGrants, updateSecret } from '../vault.js';
import { agentOf, bad, body, fail, notFound, str, strList } from './util.js';

/**
 * Where an app's sign-in sends the browser back to. It is reached by a redirect
 * from outside, so it checks for itself whether this browser is signed in. What
 * the address says (status, account id) is treated as a claim and checked against
 * the recorded attempt and the platform (connect.ts). The page that then opens
 * shows the real outcome.
 */
export const connectReturnApi = new Hono();
connectReturnApi.get('/callback', async (c) => {
  const id = (c.req.query('attempt') ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (id && currentSessionHash(c)) {
    try { await settleAttempt(id, { accountId: c.req.query('connected_account_id') ?? null, failed: c.req.query('status') === 'failed' }); }
    catch (e: any) { log.warn('connect', `Connect callback: ${String(e?.message ?? e).slice(0, 200)}`); }
  }
  return c.redirect(`/?connect=${encodeURIComponent(id)}`);
});

export const settingsApi = new Hono();
settingsApi.use('*', requireOwner);

const startedAt = Date.now();
const INTEGRATIONS: IntegrationId[] = ['orgo', 'composio', 'xai', 'openai', 'honcho', 'agentmail'];
/** The Honcho plugin for Hermes, pinned to an exact upstream commit. */
const HONCHO_PLUGIN = { name: 'honcho', ref: '894b88321872e01702a1aa638ddfdde6ad60f173', version: '1.2.0' };

// ---------- memory ----------
settingsApi.get('/memory', async (c) => {
  const scope = c.req.query('scope');
  const facts = listFacts({ agentId: c.req.query('agentId') || undefined, visibleTo: c.req.query('visibleTo') || undefined, scope: scope === 'shared' || scope === 'agent' || scope === 'project' ? scope : undefined, q: c.req.query('q') || undefined });
  return c.json({ facts, status: memoryStatus(await integrationConfigured('honcho')) });
});
settingsApi.post('/memory', async (c) => {
  const b = await body(c);
  const text = str(b.text, 600).trim();
  if (!text) return bad(c, 'Write the fact to remember.');
  if (containsSecret(text)) return bad(c, 'This looks like a secret or credential. Save credentials in Settings → Secrets, not Memory.', 400);
  const scope = b.scope === 'agent' || b.scope === 'project' ? b.scope : 'shared';
  if (scope !== 'shared' && !getAgent(str(b.agentId, 40))) return bad(c, 'A private fact needs the agent it belongs to.');
  const fact = addFact({ text, scope, agentId: scope === 'shared' ? null : b.agentId, projectId: b.projectId ? str(b.projectId, 40) : null, basis: 'stated', source: { kind: 'owner' } }, OWNER);
  // Also in the Second Brain, where recall and the memory list look.
  await retainMemory({
    content: fact.text, scope: scope === 'shared' ? 'global' : scope === 'project' && fact.projectId ? 'project' : 'agent',
    agentId: fact.agentId, projectId: fact.projectId, epistemicType: 'user_explicit', source: { kind: 'owner' },
  }, { kind: 'owner' }).catch((e: any) => log.warn('memory', `Second Brain copy: ${e?.message ?? e}`));
  renderAllFiles(); // the agents' memory files reflect the owner's change before this request returns
  return c.json(getFact(fact.id) ?? fact, 201);
});
settingsApi.patch('/memory/:id', async (c) => {
  const b = await body(c);
  const cur = getFact(c.req.param('id'));
  if (!cur) return notFound(c);
  if (typeof b.text === 'string' && containsSecret(b.text)) return bad(c, 'This looks like a secret or credential. Save credentials in Settings → Secrets, not Memory.', 400);
  const scope = ['shared', 'agent', 'project'].includes(b.scope) ? b.scope : undefined;
  const agentId = b.agentId === undefined ? undefined : b.agentId && getAgent(b.agentId) ? b.agentId : null;
  if ((scope ?? cur.scope) !== 'shared' && !(agentId === undefined ? cur.agentId : agentId)) return bad(c, 'A private fact needs the agent it belongs to.');
  // Correcting a fact makes it something the owner stated.
  const f = updateFact(cur.id, { text: typeof b.text === 'string' ? b.text.slice(0, 600) : undefined, scope, agentId, basis: typeof b.text === 'string' && b.text.trim() !== cur.text ? 'stated' : b.basis === 'stated' || b.basis === 'inferred' ? b.basis : undefined }, OWNER);
  if (f) renderAllFiles();
  return f ? c.json(getFact(f.id) ?? f) : notFound(c);
});
settingsApi.delete('/memory/:id', (c) => { const ok = forgetFact(c.req.param('id'), OWNER); renderAllFiles(); return c.json({ ok }); });
settingsApi.post('/memory/sync', async (c) => {
  for (const a of listAgents()) { try { reconcileAgentFiles(a); } catch (e: any) { log.warn('memory', `reconcile ${a.profile}: ${e?.message ?? e}`); } }
  renderAllFiles();
  await syncHoncho();
  return c.json(memoryStatus(await integrationConfigured('honcho')));
});
/** The memory files Hermes actually loads for one agent, exactly as they are on disk. */
settingsApi.get('/memory/files/:id', (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const read = (f: string) => { try { return fs.readFileSync(path.join(memoryDir(a.profile), f), 'utf8'); } catch { return ''; } };
  return c.json({ user: read('USER.md'), memory: read('MEMORY.md'), dir: memoryDir(a.profile) });
});

settingsApi.get('/memory/honcho', async (c) => c.json({ ...honchoSettings(), keyStored: await integrationConfigured('honcho'), plugin: { ...HONCHO_PLUGIN, installed: getSetting('honcho.pluginInstalled', false) }, status: memoryStatus(await integrationConfigured('honcho')) }));
settingsApi.put('/memory/honcho', async (c) => {
  const b = await body(c);
  if (typeof b.workspace === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(b.workspace)) setSetting('honcho.workspace', b.workspace);
  if (typeof b.baseUrl === 'string') {
    try { const u = new URL(b.baseUrl); if (!['https:', 'http:'].includes(u.protocol)) throw new Error(); setSetting('honcho.baseUrl', b.baseUrl.replace(/\/$/, '')); }
    catch { return bad(c, 'The Honcho address must be a web address.'); }
  }
  if (typeof b.enabled === 'boolean') {
    if (b.enabled && !(await integrationConfigured('honcho')) && /api\.honcho\.dev/.test(honchoSettings().baseUrl)) return bad(c, 'Add a Honcho API key first (Settings → Platform).', 409);
    setHonchoEnabled(b.enabled);
  }
  for (const a of listAgents()) writeHonchoConfig(a);
  await provisionAll();
  return c.json({ ...honchoSettings(), health: honchoSettings().enabled ? await honchoHealth() : null });
});
/**
 * Installs the official Honcho memory plugin into every agent's Hermes profile,
 * at one pinned commit. This downloads third-party code, so it only ever runs
 * when the owner presses the button.
 */
settingsApi.post('/memory/honcho/install-plugin', async (c) => {
  if ((await body(c)).confirm !== true) return bad(c, 'This downloads the Honcho plugin for Hermes (plastic-labs/honcho) at a pinned commit. Confirm to continue.', 409);
  const results: { agentId: string; ok: boolean; output: string }[] = [];
  for (const a of listAgents()) {
    const r = await hermes(['plugins', 'install', HONCHO_PLUGIN.name, '--ref', HONCHO_PLUGIN.ref, '--yes-deps', '--no-enable'], { profile: a.profile, timeoutMs: 240_000 });
    const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, '').trim();
    results.push({ agentId: a.id, ok: r.code === 0 || /already installed/i.test(out), output: out.slice(-600) });
  }
  const ok = results.length > 0 && results.every((r) => r.ok);
  setSetting('honcho.pluginInstalled', ok);
  if (ok) { for (const a of listAgents()) writeHonchoConfig(a); await provisionAll(); }
  hub.emit({ type: 'changed', what: 'memory' });
  return c.json({ ok, results });
});
/** What Honcho itself has concluded about the owner from one agent's conversations. Read-only. */
settingsApi.get('/memory/honcho/conclusions/:id', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  if (!honchoSettings().enabled) return c.json({ items: [], error: 'Honcho is turned off.' });
  try { return c.json({ items: await honcho.listConclusions(a.profile, OWNER_PEER), error: null }); }
  catch (e: any) { return c.json({ items: [], error: String(e?.message ?? e) }); }
});
settingsApi.delete('/memory/honcho/conclusions/:cid', async (c) => {
  try { await honcho.deleteConclusion(c.req.param('cid')); return c.json({ ok: true }); } catch (e) { return fail(c, e, 502); }
});

// ---------- service keys ----------
settingsApi.get('/integrations', async (c) => c.json(await integrationStatuses()));
settingsApi.put('/integrations/:id', async (c) => {
  const id = c.req.param('id') as IntegrationId;
  if (!INTEGRATIONS.includes(id)) return notFound(c);
  const key = str((await body(c)).key, 600).trim();
  if (key.length < 8) return bad(c, 'That does not look like a key.');
  try { await setIntegrationKey(id, key); } catch (e) { return fail(c, e, 400); }
  if (id === 'honcho' || id === 'agentmail') await provisionAll();
  return c.json(await checkIntegration(id));
});
settingsApi.delete('/integrations/:id', async (c) => {
  const id = c.req.param('id') as IntegrationId;
  if (!INTEGRATIONS.includes(id)) return notFound(c);
  await setIntegrationKey(id, null);
  if (id === 'honcho') { setHonchoEnabled(false); for (const a of listAgents()) writeHonchoConfig(a); await provisionAll(); }
  return c.json(await integrationStatuses());
});
settingsApi.post('/integrations/:id/check', async (c) => {
  const id = c.req.param('id') as IntegrationId;
  return INTEGRATIONS.includes(id) ? c.json(await checkIntegration(id)) : notFound(c);
});

// ---------- connected apps (Composio is the infrastructure underneath; see connections.ts) ----------
const needComposio = (c: any, e: any) => (e instanceof NotConfigured ? c.json({ error: e.message, need: 'composio' }, 409) : fail(c, e, 502));

settingsApi.get('/apps', async (c) => {
  const configured = await integrationConfigured('composio');
  if (!configured) return c.json({ configured: false, connections: [], catalog: [], featured: [], error: null, emailRoute: await emailRoute() });
  try {
    const cat = await catalog();
    const connections = await listConnections();
    const connected = activeToolkits(connections);
    const q = (c.req.query('q') ?? '').toLowerCase();
    const list = cat.filter((t) => !q || t.name.toLowerCase().includes(q) || t.slug.includes(q)).slice(0, 120).map((t) => ({ ...t, connected: connected.has(t.slug) }));
    return c.json({ configured: true, connections, catalog: list, featured: await featuredApps(connected), error: null, emailRoute: await emailRoute(connected) });
  } catch (e: any) { return c.json({ configured: true, connections: [], catalog: [], featured: [], error: String(e?.message ?? e), emailRoute: await emailRoute() }); }
});
/** Start connecting an app. From a chat card, `chatId` and `seq` say which card; the agent that asked is read from the card, not from the request. */
settingsApi.post('/apps/connect', async (c) => {
  const b = await body(c);
  const toolkit = str(b.toolkit, 60).toLowerCase();
  if (!/^[a-z0-9_-]{1,60}$/.test(toolkit)) return bad(c, 'unknown app');
  const info = (await catalog().catch(() => [])).find((t) => t.slug === toolkit);
  if (info?.needsOwnApp) return bad(c, `${info.name} cannot be connected yet: it needs a developer app of your own registered with the connection service first.`, 409);
  try {
    return c.json(await beginConnect(toolkit, { origin: requestOrigin(c), sessionHash: currentSessionHash(c)!, ...(typeof b.chatId === 'string' && Number.isInteger(b.seq) ? { chatId: b.chatId, seq: b.seq } : {}) }));
  } catch (e) { return needComposio(c, e); }
});
/** The outcome of one attempt, checked against the platform. Used by the page the sign-in returns to. */
settingsApi.post('/apps/attempts/:id/settle', async (c) => {
  try { const r = await settleAttempt(c.req.param('id')); return r ? c.json(r) : notFound(c); } catch (e) { return needComposio(c, e); }
});
settingsApi.delete('/apps/connections/:id', async (c) => {
  try { await disconnect(c.req.param('id'), (c.req.query('toolkit') ?? '').toLowerCase()); return c.json({ ok: true }); } catch (e) { return needComposio(c, e); }
});
/** Which agents may use a connected app. Nothing is shared with an agent until it is ticked here. */
settingsApi.put('/apps/grants/:toolkit', async (c) => {
  const toolkit = c.req.param('toolkit').toLowerCase();
  setGrants(toolkit, strList((await body(c)).agentIds, 100).filter((id) => getAgent(id)));
  return c.json({ toolkit, agentIds: grantsFor(toolkit) });
});
settingsApi.post('/apps/cards/:chatId/:seq/skip', (c) => {
  const row = patchRow<Extract<CardBody, { card: 'connect' }>>(c.req.param('chatId'), Number(c.req.param('seq')), (b) => (b.type === 'card' && b.card === 'connect' && b.status === 'pending' ? { ...b, status: 'skipped' } : b));
  return row ? c.json(row) : notFound(c);
});
settingsApi.post('/apps/cards/:chatId/:seq/resume', async (c) => {
  try { return c.json(await resumeConnectedCard(c.req.param('chatId'), Number(c.req.param('seq')))); } catch (e) { return fail(c, e, 409); }
});
settingsApi.post('/apps/recheck/:toolkit', async (c) => c.json({ connected: await recheckToolkit(c.req.param('toolkit').toLowerCase().replace(/[^a-z0-9_-]/g, '')) }));
/** Test mode only: emails "sent" while testing land in a local file, never a real mailbox. */
settingsApi.get('/apps/test-outbox', (c) => (config.testMode ? c.json(readTestOutbox()) : notFound(c)));

// ---------- vault ----------
settingsApi.get('/vault', async (c) =>
  c.json({
    secrets: listSecrets(), envKeys: await listEnvKeys(),
    profile: getOwnerProfile(),
    store:
      keychain.backend === 'encrypted-file+keychain'
        ? { kind: 'encrypted-file+keychain', label: `Encrypted headless store (~/.kanobot/data/secrets.enc, AES-256-GCM, 0600) with macOS Keychain mirror (service "${keychain.service}")` }
        : { kind: 'test-file', label: 'TEST MODE: plain file store, not for real secrets' },
  }),
);
settingsApi.get('/vault/profile', (c) => c.json(getOwnerProfile()));
settingsApi.put('/vault/profile', async (c) => {
  const b = await body(c);
  try {
    return c.json(saveOwnerProfile({
      fullName: typeof b.fullName === 'string' ? b.fullName : undefined,
      preferredName: typeof b.preferredName === 'string' ? b.preferredName : undefined,
      email: typeof b.email === 'string' ? b.email : undefined,
      phone: typeof b.phone === 'string' ? b.phone : undefined,
      company: typeof b.company === 'string' ? b.company : undefined,
      jobTitle: typeof b.jobTitle === 'string' ? b.jobTitle : undefined,
      website: typeof b.website === 'string' ? b.website : undefined,
      addressLine1: typeof b.addressLine1 === 'string' ? b.addressLine1 : undefined,
      addressLine2: typeof b.addressLine2 === 'string' ? b.addressLine2 : undefined,
      city: typeof b.city === 'string' ? b.city : undefined,
      region: typeof b.region === 'string' ? b.region : undefined,
      postalCode: typeof b.postalCode === 'string' ? b.postalCode : undefined,
      country: typeof b.country === 'string' ? b.country : undefined,
      notes: typeof b.notes === 'string' ? b.notes : undefined,
      shareWithAllAgents: typeof b.shareWithAllAgents === 'boolean' ? b.shareWithAllAgents : undefined,
      agentIds: Array.isArray(b.agentIds) ? strList(b.agentIds, 100) : undefined,
    }));
  } catch (e) { return fail(c, e, 400); }
});
settingsApi.post('/vault/secrets', async (c) => {
  const b = await body(c);
  if (!str(b.name).trim() || !str(b.value, 8000)) return bad(c, 'A secret needs a name and a value.');
  try {
    return c.json(await createSecret({
      name: str(b.name, 80),
      service: str(b.service, 120),
      kind: ['password', 'api_key', 'token', 'note'].includes(b.kind) ? b.kind : 'password',
      username: b.username ? str(b.username, 200) : null,
      allowedHosts: Array.isArray(b.allowedHosts) ? strList(b.allowedHosts, 20) : typeof b.allowedHosts === 'string' ? b.allowedHosts.slice(0, 600) : [],
      loginHosts: Array.isArray(b.loginHosts) ? strList(b.loginHosts, 20) : typeof b.loginHosts === 'string' ? b.loginHosts.slice(0, 600) : [],
      value: str(b.value, 8000),
      agentIds: strList(b.agentIds, 100).filter((id) => getAgent(id)),
    }), 201);
  } catch (e) { return fail(c, e, 400); }
});
settingsApi.patch('/vault/secrets/:id', async (c) => {
  const b = await body(c);
  try {
    const s = await updateSecret(c.req.param('id'), {
      name: typeof b.name === 'string' ? b.name.slice(0, 80) : undefined,
      service: typeof b.service === 'string' ? b.service.slice(0, 120) : undefined,
      username: b.username === undefined ? undefined : b.username ? str(b.username, 200) : null,
      allowedHosts: b.allowedHosts === undefined ? undefined : Array.isArray(b.allowedHosts) ? strList(b.allowedHosts, 20) : typeof b.allowedHosts === 'string' ? b.allowedHosts.slice(0, 600) : [],
      loginHosts: b.loginHosts === undefined ? undefined : Array.isArray(b.loginHosts) ? strList(b.loginHosts, 20) : typeof b.loginHosts === 'string' ? b.loginHosts.slice(0, 600) : [],
      value: typeof b.value === 'string' && b.value ? b.value.slice(0, 8000) : undefined,
    });
    if (Array.isArray(b.agentIds)) setSecretGrants(c.req.param('id'), strList(b.agentIds, 100).filter((id) => getAgent(id)));
    return s ? c.json(listSecrets().find((x) => x.id === s.id)) : notFound(c);
  } catch (e) { return fail(c, e, 400); }
});
settingsApi.delete('/vault/secrets/:id', async (c) => { await deleteSecret(c.req.param('id')); return c.json({ ok: true }); });
settingsApi.put('/vault/env', async (c) => {
  const b = await body(c);
  if (!str(b.value, 4000).trim()) return bad(c, 'Enter the key.');
  try { await setEnvKey(str(b.name, 64), str(b.scope, 80) || 'shared', str(b.value, 4000)); return c.json(await listEnvKeys()); } catch (e) { return fail(c, e, 400); }
});
settingsApi.delete('/vault/env', async (c) => {
  await deleteEnvKey(c.req.query('name') ?? '', c.req.query('scope') || 'shared');
  return c.json(await listEnvKeys());
});

// ---------- model providers ----------
settingsApi.get('/model-providers', async (c) => {
  return c.json(await listModelProviders(c.req.query('refresh') === '1'));
});
settingsApi.put('/model-providers/:slug/key', async (c) => {
  const slug = c.req.param('slug').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
  const b = await body(c);
  try {
    return c.json(await saveProviderKey(slug, str(b.key, 4000), str(b.scope, 80) || 'shared', typeof b.envName === 'string' ? str(b.envName, 64) : undefined));
  } catch (e) { return fail(c, e, 400); }
});
settingsApi.delete('/model-providers/:slug/key', async (c) => {
  const slug = c.req.param('slug').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
  try {
    return c.json(await removeProviderKey(slug, c.req.query('scope') || 'shared', c.req.query('envName') || undefined));
  } catch (e) { return fail(c, e, 400); }
});
settingsApi.post('/model-providers/:slug/oauth/start', async (c) => {
  const slug = c.req.param('slug').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
  const b = await body(c);
  try {
    return c.json(await startProviderOAuth(slug, typeof b.profile === 'string' && b.profile ? str(b.profile, 60) : undefined));
  } catch (e) { return fail(c, e, 400); }
});
settingsApi.get('/model-providers/:slug/oauth/status', (c) => {
  const slug = c.req.param('slug').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
  return c.json({ flow: getProviderOAuthStatus(slug) });
});
settingsApi.post('/model-providers/:slug/oauth/code', async (c) => {
  const slug = c.req.param('slug').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
  const b = await body(c);
  try {
    return c.json(await submitProviderOAuthCode(slug, str(b.code, 4000)));
  } catch (e) { return fail(c, e, 400); }
});
settingsApi.post('/model-providers/:slug/oauth/cancel', (c) => {
  const slug = c.req.param('slug').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
  return c.json(cancelProviderOAuth(slug));
});
settingsApi.post('/model-providers/:slug/oauth/disconnect', async (c) => {
  const slug = c.req.param('slug').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
  try { return c.json(await disconnectProviderOAuth(slug)); } catch (e) { return fail(c, e, 400); }
});
settingsApi.post('/model-providers/assign', async (c) => {
  const b = await body(c);
  try {
    return c.json(await assignProviderModel(str(b.agentId, 60), str(b.provider, 60), str(b.model, 120)));
  } catch (e) { return fail(c, e, 400); }
});
settingsApi.get('/fallback-model', (c) => c.json(getFallbackModel()));
settingsApi.put('/fallback-model', async (c) => {
  const b = await body(c);
  return c.json(setFallbackModel({
    enabled: typeof b.enabled === 'boolean' ? b.enabled : undefined,
    provider: typeof b.provider === 'string' ? str(b.provider, 60) : undefined,
    model: typeof b.model === 'string' ? str(b.model, 120) : undefined,
    effort: typeof b.effort === 'string' ? str(b.effort, 20) : undefined,
  }));
});

// ---------- computer ----------
async function computerSettings() {
  const st = await computerState();
  return {
    idleSuspendMinutes: st.idleSuspendMinutes, autoWake: getSetting('computer.autoWake', true), maxScreens: provider().maxScreens(),
    hourlyRateUsd: getSetting<number | null>('usage.computerUsdPerHour', null), host: hostCapacity(),
    local: { ...localProvider.resources(), maxScreens: localProvider.maxScreens() },
    providers: await Promise.all([localProvider, orgoProvider].map(async (p) => {
      const r = await p.readiness().catch(() => ({ ok: false, detail: 'Could not be checked.' }));
      return { id: p.id, label: p.label, billed: p.billed, selected: p.id === providerId(), ready: r.ok, detail: r.ok ? null : (r as any).detail ?? null };
    })),
  };
}
settingsApi.get('/computer', async (c) => c.json({ state: await (c.req.query('refresh') === '1' ? refreshComputer() : computerState()), settings: await computerSettings() }));
/** Setting up a computer only ever happens here, on the owner's confirmation: Orgo starts billing, and the local machine takes disk space and memory on this Mac. */
settingsApi.post('/computer/create', async (c) => {
  const p = provider();
  if ((await body(c)).confirm !== true) return bad(c, p.billed ? 'Creating the computer starts Orgo usage that is billed to your Orgo account. Confirm to continue.' : 'Setting up the computer downloads Linux and uses disk space and memory on this Mac. Confirm to continue.', 409);
  const ready = await p.readiness();
  if (!ready.ok) return bad(c, `${ready.title}. ${ready.detail}`, 409);
  try { return c.json(await createComputer()); } catch (e) { return fail(c, e, 502); }
});
settingsApi.post('/computer/wake', async (c) => { try { await ensureComputer(); return c.json(await computerState()); } catch (e) { return fail(c, e, 502); } });
settingsApi.post('/computer/suspend', async (c) => { try { await suspendComputer('manual'); return c.json(await computerState()); } catch (e) { return fail(c, e, 502); } });
settingsApi.post('/computer/forget', async (c) => {
  const p = provider();
  if ((await body(c)).confirm !== true) return bad(c, p.id === 'local' ? 'This deletes the Linux computer on this Mac and every file the agents saved in it.' : 'This only removes the computer from Kano Bot. It is not deleted at Orgo and may keep costing money until you delete it there.', 409);
  try { const r = await removeComputer(); return c.json({ ...r.state, note: r.note }); } catch (e) { return fail(c, e, 502); }
});
settingsApi.put('/computer/provider', async (c) => {
  const b = await body(c);
  if (b.provider !== 'local' && b.provider !== 'orgo') return bad(c, 'Choose "local" or "orgo".');
  if ((await computerState()).status === 'creating') return bad(c, 'Wait for the computer to finish being set up first.', 409);
  return c.json({ state: await setProvider(b.provider), settings: await computerSettings() });
});
settingsApi.put('/computer/settings', async (c) => {
  const b = await body(c);
  if (typeof b.idleSuspendMinutes === 'number') setIdleMinutes(Math.min(24 * 60, Math.max(0, Math.round(b.idleSuspendMinutes))));
  if (typeof b.autoWake === 'boolean') setSetting('computer.autoWake', b.autoWake);
  if ([4, 8, 16, 32].includes(b.ramGb)) setSetting('orgo.ramGb', b.ramGb);
  if ([1, 2, 4, 8].includes(b.cpu)) setSetting('orgo.cpu', b.cpu);
  // The local machine's size is fixed when it is created; changing these applies to the next one that is set up.
  const host = hostCapacity();
  if (Number.isInteger(b.localCpus) && b.localCpus >= 1 && b.localCpus <= Math.max(1, host.cores - 2)) setSetting('computer.local.cpus', b.localCpus);
  if (Number.isInteger(b.localMemoryGb) && b.localMemoryGb >= 2 && b.localMemoryGb <= Math.max(2, Math.floor(host.memoryGb / 2))) setSetting('computer.local.memoryGb', b.localMemoryGb);
  if (Number.isInteger(b.localMaxScreens) && b.localMaxScreens >= 1 && b.localMaxScreens <= 4) setSetting('computer.local.maxScreens', b.localMaxScreens);
  hub.emit({ type: 'computer', state: await computerState() });
  return c.json(await computerSettings());
});
settingsApi.post('/agents/:id/takeover', async (c) => { const a = agentOf(c); if (!a) return notFound(c); try { return c.json(await takeControl(a.id)); } catch (e) { return fail(c, e, 409); } });
settingsApi.post('/agents/:id/handback', async (c) => { const a = agentOf(c); if (!a) return notFound(c); return c.json(await handBack(a.id)); });

// ---------- usage ----------
const usageSettings = () => ({
  usdToGbp: getSetting<number | null>('usage.usdToGbp', null), rateBasis: getSetting('usage.rateBasis', 'rate entered by you'),
  voiceUsdPerMinute: getSetting<number | null>('usage.voiceUsdPerMinute', null), computerUsdPerHour: getSetting<number | null>('usage.computerUsdPerHour', null), displayCurrency: config.currency,
});
settingsApi.get('/usage', (c) => {
  const days = Math.min(366, Math.max(1, Number(c.req.query('days')) || 30));
  return c.json({ report: usageReport(days, new Map(listAgents().map((a) => [a.id, a.name]))), settings: usageSettings() });
});
settingsApi.put('/usage/settings', async (c) => {
  const b = await body(c);
  const num = (v: unknown, max: number) => (v === null || v === '' ? null : typeof v === 'number' && v > 0 && v <= max ? v : undefined);
  for (const [key, max] of [['usdToGbp', 10], ['voiceUsdPerMinute', 100], ['computerUsdPerHour', 1000]] as const) {
    const v = num(b[key], max);
    if (v !== undefined) setSetting(`usage.${key}`, v);
  }
  if (typeof b.rateBasis === 'string') setSetting('usage.rateBasis', b.rateBasis.slice(0, 120));
  hub.emit({ type: 'changed', what: 'usage' });
  return c.json(usageSettings());
});
settingsApi.get('/usage/budgets', (c) => c.json(listBudgets()));
settingsApi.post('/usage/budgets', async (c) => {
  const b = await body(c);
  const limitUsd = Number(b.limitUsd);
  if (!(limitUsd > 0)) return bad(c, 'A budget needs an amount above zero.');
  if (b.scope === 'agent' && !getAgent(b.agentId)) return bad(c, 'Choose the agent this budget is for.');
  saveBudget({ id: b.id ? str(b.id, 40) : undefined, scope: b.scope === 'agent' ? 'agent' : 'all', agentId: b.scope === 'agent' ? b.agentId : null, period: b.period === 'day' ? 'day' : 'month', limitUsd, warnAt: typeof b.warnAt === 'number' ? Math.min(1, Math.max(0.1, b.warnAt)) : 0.8, action: b.action === 'stop' ? 'stop' : 'warn' });
  return c.json(listBudgets(), 201);
});
settingsApi.delete('/usage/budgets/:id', (c) => { deleteBudget(c.req.param('id')); return c.json(listBudgets()); });

// ---------- runtime diagnostics ----------
let versionCache: { at: number; value: { version: string | null; commit: string | null } } | null = null;
export async function runtimeStatus(): Promise<RuntimeStatus> {
  // A version that could not be read (Hermes was busy starting, say) is asked for again next time rather than remembered.
  if (!versionCache || !versionCache.value.version || Date.now() - versionCache.at > 10 * 60_000) versionCache = { at: Date.now(), value: hermesInstalled() ? await hermesVersion() : { version: null, commit: null } };
  const pin = hermesPin();
  const g = gateway.status();
  const health = await gatewayHealth(3000);
  const active = db.prepare("SELECT id, hermes_run_id, chat_id, session_id, status, agent_id FROM runs WHERE status IN ('queued','running','waiting')").all() as any[];
  const agents = await Promise.all(listAgents().map(async (a) => {
    let reachable = false;
    let error: string | null = null;
    try { await hermesClient(a.profile).capabilities(); reachable = true; } catch (e: any) { error = String(e?.message ?? e).slice(0, 240); }
    const cfg = (() => { try { return readProfileConfig(a.profile); } catch { return {}; } })() as any;
    return {
      agentId: a.id, name: a.name, profile: a.profile,
      // What the Hermes profile is actually configured with, read back from its own config file.
      provider: String(cfg?.model?.provider ?? a.provider ?? ''), model: String(cfg?.model?.default ?? a.model ?? ''), reachable,
      bridgeEnabled: Array.isArray(cfg?.plugins?.enabled) && cfg.plugins.enabled.includes('kano-bridge'),
      activeRuns: active.filter((r) => r.agent_id === a.id).map((r) => ({ runId: r.id, hermesRunId: r.hermes_run_id, chatId: r.chat_id, sessionId: r.session_id, state: r.status })),
      toolsets: agentToolsets(a.id), error,
    };
  }));
  const p = pauseState();
  const commit = versionCache.value.commit;
  return {
    kano: { version: config.version, uptimeSec: Math.round((Date.now() - startedAt) / 1000), testMode: config.testMode, home: paths.home, timezone: config.timezone, paused: p.paused, pauseReason: p.reason },
    secrets: keychain.status(),
    hermes: {
      installed: hermesInstalled(), version: versionCache.value.version, commit, pinnedTag: pin.tag, pinnedCommit: pin.commit,
      pinMatches: !!commit && (pin.commit.startsWith(commit) || commit.startsWith(pin.commit)),
      gateway: g.state as RuntimeStatus['hermes']['gateway'], gatewayPid: g.pid, gatewayDetail: g.detail, health, home: paths.hermesHome, supervised: g.supervised, restarts: g.restarts,
    },
    agents, integrations: await integrationStatuses(), limits: limits(),
  };
}
settingsApi.get('/runtime', async (c) => c.json(await runtimeStatus()));
settingsApi.get('/runtime/update', async (c) => {
  try { return c.json(await getUpdateStatus({ fetch: c.req.query('fetch') === '1' })); }
  catch (e) { return fail(c, e, 502); }
});
settingsApi.post('/runtime/update/check', async (c) => {
  try { return c.json(await getUpdateStatus({ fetch: true })); }
  catch (e) { return fail(c, e, 502); }
});
settingsApi.post('/runtime/update/apply', async (c) => {
  const b = await body(c);
  if (activeRuns().some((r) => r.status === 'running' || r.status === 'waiting') && b.force !== true) {
    return bad(c, 'Agents are working right now. Updating restarts the Kano server and interrupts active runs.', 409);
  }
  try { return c.json(await applyServerUpdate()); }
  catch (e) { return fail(c, e, 400); }
});
settingsApi.get('/runtime/logs', (c) => c.json({ which: c.req.query('which') === 'gateway' ? 'gateway' : 'kano', text: c.req.query('which') === 'gateway' ? gateway.logTail(40_000) : log.tail(40_000) }));
settingsApi.post('/runtime/restart-gateway', async (c) => {
  if (activeRuns().some((r) => r.status === 'running' || r.status === 'waiting') && (await body(c)).force !== true) return bad(c, 'Agents are working right now. Restarting the Hermes gateway interrupts them; they resume or are marked interrupted afterwards.', 409);
  const ok = await gateway.restart('requested from Settings');
  versionCache = null;
  return c.json({ ok });
});
settingsApi.put('/limits', async (c) => {
  const b = await body(c);
  const set = (key: string, v: unknown, min: number, max: number) => { if (typeof v === 'number' && Number.isFinite(v)) setSetting(`limits.${key}`, Math.min(max, Math.max(min, Math.round(v)))); };
  set('maxConcurrentRuns', b.maxConcurrentRuns, 1, 10);
  set('maxDelegationDepth', b.maxDelegationDepth, 0, 4);
  set('maxRequestsPerRootRun', b.maxRequestsPerRootRun, 0, 20);
  set('maxRunMinutes', b.maxRunMinutes, 1, 240);
  set('requestTimeoutSec', b.requestTimeoutSec, 30, 3600);
  if (typeof b.maxTurns === 'number') { set('maxTurns', b.maxTurns, 5, 200); await provisionAll(); }
  hub.emit({ type: 'changed', what: 'runtime' });
  return c.json({ ...limits(), maxTurns: getSetting('limits.maxTurns', 60) });
});

// ---------- an existing Hermes installation ----------
/**
 * Kano runs its own private Hermes (under ~/.kanobot) and never touches
 * ~/.hermes. If one is already there, this reports what it holds and can copy
 * its notes across, after backing it up. The original is only ever read.
 */
const existingHome = () => path.join(os.homedir(), '.hermes');
function inspectExisting() {
  const home = existingHome();
  const has = (p: string) => fs.existsSync(path.join(home, p));
  const found = has('config.yaml') || has('state.db') || has('profiles') || has('memories');
  if (!found) return { found: false, home, note: fs.existsSync(home) ? 'A ~/.hermes folder exists, but it holds no Hermes configuration, sessions or memory to import.' : 'No other Hermes installation was found on this Mac.' };
  const profiles = (() => { try { return fs.readdirSync(path.join(home, 'profiles')).filter((p) => !p.startsWith('.')); } catch { return []; } })();
  const mem = (dir: string) => ['MEMORY.md', 'USER.md'].filter((f) => fs.existsSync(path.join(dir, 'memories', f)));
  return {
    found: true, home, hasConfig: has('config.yaml'), hasSessions: has('state.db'), hasSoul: has('SOUL.md'), memoryFiles: mem(home), profiles,
    note: 'Found another Hermes installation. Kano Bot does not use or change it. You can copy its memory notes into Kano as facts to review; sessions, credentials and settings are not copied, and whether that installation works has not been checked.',
    lastBackup: getSetting<string | null>('hermesImport.lastBackup', null),
  };
}
settingsApi.get('/runtime/existing-hermes', (c) => c.json(inspectExisting()));
settingsApi.post('/runtime/existing-hermes/import', async (c) => {
  const info = inspectExisting();
  if (!info.found) return bad(c, info.note, 409);
  if ((await body(c)).confirm !== true) return bad(c, 'This backs up ~/.hermes, then copies its memory notes into Kano Bot as facts for you to review. Nothing in ~/.hermes is changed.', 409);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(paths.backups, `existing-hermes-${stamp}.tar.gz`);
  const tar = await new Promise<{ code: number; err: string }>((resolve) =>
    execFile('/usr/bin/tar', ['-czf', dest, '--exclude', 'hermes-agent', '--exclude', '.venv', '--exclude', 'node_modules', '-C', os.homedir(), '.hermes'], { timeout: 300_000 }, (err, _o, stderr) => resolve({ code: err ? 1 : 0, err: String(stderr) })));
  if (tar.code !== 0) return bad(c, `The backup failed, so nothing was imported: ${tar.err.slice(-200)}`, 502);
  fs.chmodSync(dest, 0o600);
  setSetting('hermesImport.lastBackup', dest);
  let imported = 0;
  const existing = new Set(listFacts().map((f) => f.text.replace(/\s+/g, ' ').trim().toLowerCase()));
  for (const f of ['USER.md', 'MEMORY.md']) {
    let text = '';
    try { text = fs.readFileSync(path.join(existingHome(), 'memories', f), 'utf8'); } catch { continue; }
    for (const entry of text.split('\n§\n').map((s) => s.trim()).filter(Boolean).slice(0, 200)) {
      const norm = entry.replace(/\s+/g, ' ').trim().toLowerCase();
      if (existing.has(norm)) continue;
      existing.add(norm);
      const fact = addFact({ text: entry.slice(0, 600), scope: 'shared', agentId: null, basis: 'inferred', source: { kind: 'import', quote: `~/.hermes/memories/${f}` } }, OWNER);
      // Also in the Second Brain, where recall and the memory list look.
      await retainMemory({ content: fact.text, scope: 'global', epistemicType: 'inferred', source: { kind: 'import' } }, { kind: 'owner' })
        .catch((e: any) => log.warn('memory', `Second Brain copy: ${e?.message ?? e}`));
      imported++;
    }
  }
  return c.json({ ok: true, backup: dest, imported });
});

// ---------- agent autonomy & tool permissions ----------
settingsApi.get('/autonomy', (c) => c.json(autonomyState(listAgents().map((a) => a.id))));
settingsApi.put('/autonomy', async (c) => {
  const b = await body(c);
  setGlobalAutonomy({ mode: b.mode, categories: b.categories });
  return c.json(autonomyState(listAgents().map((a) => a.id)));
});
settingsApi.put('/autonomy/:id', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  if (b.inherit === true || b.reset === true) {
    setAgentAutonomy(a.id, null);
  } else {
    setAgentAutonomy(a.id, { mode: b.mode, categories: b.categories });
  }
  return c.json(autonomyState(listAgents().map((x) => x.id)));
});

// ---------- two-model orchestrator ----------
settingsApi.get('/orchestrator', (c) => c.json(orchestratorState(listAgents().map((a) => a.id))));
settingsApi.put('/orchestrator', async (c) => {
  const b = await body(c);
  setDefaultOrchestrator(b);
  return c.json(orchestratorState(listAgents().map((a) => a.id)));
});
settingsApi.put('/orchestrator/:id', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  if (b.inherit === true || b.reset === true) {
    setAgentOrchestrator(a.id, null);
  } else {
    setAgentOrchestrator(a.id, b);
  }
  return c.json(orchestratorState(listAgents().map((x) => x.id)));
});

// ---------- skill curator (Hermes built-in background skill maintenance) ----------
settingsApi.get('/curator', (c) => {
  const agentId = c.req.query('agentId') || null;
  return c.json(getCuratorOverview(listAgents(), agentId));
});
settingsApi.get('/curator/:id', (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  return c.json(getAgentCuratorSnapshot(a));
});
settingsApi.put('/curator/:id/config', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  const patch = {
    ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
    ...(b.intervalHours !== undefined ? { intervalHours: Number(b.intervalHours) } : {}),
    ...(b.minIdleHours !== undefined ? { minIdleHours: Number(b.minIdleHours) } : {}),
    ...(b.staleAfterDays !== undefined ? { staleAfterDays: Number(b.staleAfterDays) } : {}),
    ...(b.archiveAfterDays !== undefined ? { archiveAfterDays: Number(b.archiveAfterDays) } : {}),
    ...(typeof b.consolidate === 'boolean' ? { consolidate: b.consolidate } : {}),
    ...(typeof b.pruneBuiltins === 'boolean' ? { pruneBuiltins: b.pruneBuiltins } : {}),
    ...(typeof b.backupEnabled === 'boolean' ? { backupEnabled: b.backupEnabled } : {}),
    ...(b.backupKeep !== undefined ? { backupKeep: Number(b.backupKeep) } : {}),
  };
  try {
    if (b.applyToAll === true) {
      const all = listAgents();
      updateAllCuratorConfig(all, patch);
      return c.json(getCuratorOverview(all, a.id));
    }
    return c.json(updateAgentCuratorConfig(a, patch));
  } catch (e) { return fail(c, e, 409); }
});
settingsApi.put('/curator/:id/paused', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  if (typeof b.paused !== 'boolean') return bad(c, 'Specify paused as true or false.');
  try { return c.json(await setAgentCuratorPaused(a, b.paused)); } catch (e) { return fail(c, e, 502); }
});
settingsApi.post('/curator/:id/run', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  try {
    return c.json(await runAgentCurator(a, { dryRun: b.dryRun === true, consolidate: b.consolidate === true }));
  } catch (e) { return fail(c, e, 409); }
});
settingsApi.post('/curator/:id/backup', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  try { return c.json(await backupAgentSkills(a, typeof b.reason === 'string' ? b.reason : undefined)); }
  catch (e) { return fail(c, e, 409); }
});
settingsApi.post('/curator/:id/rollback', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  const backupId = typeof b.backupId === 'string' ? b.backupId.trim() : '';
  const entryId = typeof b.entryId === 'string' ? b.entryId.trim() : '';
  if (entryId && !isValidLedgerEntryId(entryId)) return bad(c, 'Invalid ledger entry id.');
  if (backupId && !isValidBackupId(backupId)) return bad(c, 'Invalid backup snapshot id.');
  if (!backupId && !entryId) return bad(c, 'Specify a backupId or entryId to roll back.');
  try { return c.json(await rollbackAgentCurator(a, entryId ? { entryId } : { backupId })); }
  catch (e) { return fail(c, e, 409); }
});
settingsApi.post('/curator/:id/adopt-all', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  try { return c.json(await adoptAllUnmanagedSkills(a)); } catch (e) { return fail(c, e, 409); }
});
settingsApi.post('/curator/:id/skills/:skill/:action', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const skill = c.req.param('skill');
  const action = c.req.param('action') as CuratorSkillAction;
  if (!isValidSkillName(skill)) return bad(c, 'Invalid skill name.');
  if (!VALID_SKILL_ACTIONS.includes(action)) return bad(c, `Unsupported action: ${action}`);
  try { return c.json(await runAgentSkillAction(a, skill, action)); } catch (e) { return fail(c, e, 409); }
});

