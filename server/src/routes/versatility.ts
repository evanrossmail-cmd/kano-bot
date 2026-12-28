import { Hono } from 'hono';
import { requireOwner, sessionHash } from '../auth.js';
import {
  browserStatus,
  clearBrowserSiteCookies,
  listBrowserSavedSites,
  liveBrowserClose,
  liveBrowserFrame,
  liveBrowserInput,
  liveBrowserOpen,
  shutdownBrowser,
} from '../browser.js';
import { setSetting } from '../db.js';
import { getMacosNativeSettings, setMacosNativeSettings } from '../macos-native.js';
import {
  createCustomTool,
  deleteCustomTool,
  listCustomTools,
  runCustomTool,
  updateCustomTool,
} from '../custom-tools.js';
import {
  MCP_PRESETS,
  createMcpServer,
  deleteMcpServer,
  listMcpServers,
  previewMcpSkill,
  setMcpSkillsEnabled,
  syncMcpServer,
  updateMcpServer,
} from '../mcp-client.js';
import {
  clearApnsConfig,
  getApnsStatus,
  getNotificationPreferences,
  listNotificationsSince,
  notify,
  registerPushDevice,
  saveApnsConfig,
  setNotificationPreferences,
  unregisterPushDevice,
} from '../notifications.js';
import { removeWebPush, saveWebPush, webPushKey } from '../web-push.js';
import { handleNotificationAction } from '../proactive/actions.js';
import { cancelFollowup, listFollowups, runFollowupNow } from '../proactive/followups.js';
import { getPulseState, getReadySummary, onOwnerPresence } from '../proactive/pulse.js';
import { applyStagedAction, discardStagedAction, listStagedActions } from '../proactive/staged.js';
import {
  PLAYBOOK_TEMPLATES,
  approvePlaybookRun,
  cancelPlaybookRun,
  createPlaybook,
  deletePlaybook,
  listPlaybookRuns,
  listPlaybooks,
  startPlaybookRun,
  updatePlaybook,
} from '../playbooks.js';
import {
  checkWatcherNow,
  createWatcher,
  deleteWatcher,
  listWatcherEvents,
  listWatchers,
  updateWatcher,
} from '../watchers.js';
import { body, fail, notFound, str } from './util.js';

export const versatilityApi = new Hono();
versatilityApi.use('*', requireOwner);

// ---------- Client-Side MCP Hub ----------
versatilityApi.get('/mcp-hub/presets', (c) => c.json({ presets: MCP_PRESETS }));

versatilityApi.get('/mcp-hub/servers', (c) => c.json({ servers: listMcpServers(), presets: MCP_PRESETS }));

versatilityApi.post('/mcp-hub/servers', async (c) => {
  const b = await body(c);
  try {
    const server = createMcpServer({
      name: str(b.name, 80),
      transport: b.transport === 'http' ? 'http' : 'stdio',
      command: str(b.command, 300),
      args: Array.isArray(b.args) ? b.args.map((x: unknown) => String(x ?? '')) : [],
      url: str(b.url, 500),
      headers: b.headers && typeof b.headers === 'object' ? (b.headers as Record<string, string>) : {},
      env: b.env && typeof b.env === 'object' ? (b.env as Record<string, string>) : {},
      enabled: b.enabled !== false,
      agentIds: Array.isArray(b.agentIds) ? b.agentIds.map((x: unknown) => String(x ?? '')) : [],
    });
    return c.json(server, 201);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.patch('/mcp-hub/servers/:id', async (c) => {
  const id = c.req.param('id');
  const b = await body(c);
  try {
    const server = updateMcpServer(id, {
      ...(b.name !== undefined ? { name: str(b.name, 80) } : {}),
      ...(b.transport !== undefined ? { transport: b.transport === 'http' ? 'http' : 'stdio' } : {}),
      ...(b.command !== undefined ? { command: str(b.command, 300) } : {}),
      ...(Array.isArray(b.args) ? { args: b.args.map((x: unknown) => String(x ?? '')) } : {}),
      ...(b.url !== undefined ? { url: str(b.url, 500) } : {}),
      ...(b.headers !== undefined && typeof b.headers === 'object' ? { headers: b.headers as Record<string, string> } : {}),
      ...(b.env !== undefined && typeof b.env === 'object' ? { env: b.env as Record<string, string> } : {}),
      ...(b.enabled !== undefined ? { enabled: Boolean(b.enabled) } : {}),
      ...(Array.isArray(b.agentIds) ? { agentIds: b.agentIds.map((x: unknown) => String(x ?? '')) } : {}),
    });
    return server ? c.json(server) : notFound(c);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.delete('/mcp-hub/servers/:id', (c) => {
  deleteMcpServer(c.req.param('id'));
  return c.json({ ok: true });
});

versatilityApi.post('/mcp-hub/servers/:id/sync', async (c) => {
  try {
    const res = await syncMcpServer(c.req.param('id'));
    return c.json(res, res.ok ? 200 : 502);
  } catch {
    return notFound(c);
  }
});

// Skills and prompts a server ships are third-party instructions: the owner opts in per server, and confirms it.
versatilityApi.post('/mcp-hub/servers/:id/skills', async (c) => {
  const b = await body(c);
  const enabled = b.enabled === true;
  if (enabled && b.confirm !== true) return c.json({ error: 'Allowing skills adds this server\'s instructions to your agents. Confirm to continue.' }, 409);
  const server = setMcpSkillsEnabled(c.req.param('id'), enabled);
  return server ? c.json(server) : notFound(c);
});

versatilityApi.get('/mcp-hub/servers/:id/skills/read', async (c) => {
  try {
    return c.json({ text: await previewMcpSkill(c.req.param('id'), c.req.query('uri') ?? '') });
  } catch (e) {
    return fail(c, e, 400);
  }
});

// ---------- Custom Tools (Tool Forge) ----------
versatilityApi.get('/custom-tools', (c) => {
  const agentId = c.req.query('agentId') || undefined;
  return c.json({ tools: listCustomTools(agentId) });
});

versatilityApi.post('/custom-tools', async (c) => {
  const b = await body(c);
  try {
    const tool = createCustomTool({
      name: str(b.name, 60),
      description: str(b.description, 500),
      runtime: b.runtime === 'python' ? 'python' : 'node',
      code: str(b.code, 64_000),
      inputSchema: b.inputSchema && typeof b.inputSchema === 'object' ? (b.inputSchema as Record<string, unknown>) : undefined,
      risk: b.risk === 'read' || b.risk === 'external-send' ? b.risk : 'internal',
      secretNames: Array.isArray(b.secretNames) ? b.secretNames.map((x: unknown) => String(x ?? '')) : [],
      enabled: b.enabled !== false,
      agentIds: Array.isArray(b.agentIds) ? b.agentIds.map((x: unknown) => String(x ?? '')) : [],
    });
    return c.json(tool, 201);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.patch('/custom-tools/:id', async (c) => {
  const b = await body(c);
  try {
    const tool = updateCustomTool(c.req.param('id'), {
      ...(b.description !== undefined ? { description: str(b.description, 500) } : {}),
      ...(b.runtime !== undefined ? { runtime: b.runtime === 'python' ? 'python' : 'node' } : {}),
      ...(b.code !== undefined ? { code: str(b.code, 64_000) } : {}),
      ...(b.inputSchema !== undefined && typeof b.inputSchema === 'object' ? { inputSchema: b.inputSchema as Record<string, unknown> } : {}),
      ...(b.risk !== undefined ? { risk: b.risk === 'read' || b.risk === 'external-send' ? b.risk : 'internal' } : {}),
      ...(Array.isArray(b.secretNames) ? { secretNames: b.secretNames.map((x: unknown) => String(x ?? '')) } : {}),
      ...(b.enabled !== undefined ? { enabled: Boolean(b.enabled) } : {}),
      ...(Array.isArray(b.agentIds) ? { agentIds: b.agentIds.map((x: unknown) => String(x ?? '')) } : {}),
    });
    return tool ? c.json(tool) : notFound(c);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.delete('/custom-tools/:id', (c) => {
  deleteCustomTool(c.req.param('id'));
  return c.json({ ok: true });
});

versatilityApi.post('/custom-tools/:id/run', async (c) => {
  const b = await body(c);
  try {
    const args = b.args && typeof b.args === 'object' ? (b.args as Record<string, unknown>) : {};
    const res = await runCustomTool(c.req.param('id'), args);
    return c.json(res, res.ok ? 200 : 400);
  } catch (e) {
    return fail(c, e, 400);
  }
});

// ---------- Stateful Watchers (Web & Local Folder) ----------
versatilityApi.get('/watchers', (c) => {
  return c.json({
    watchers: listWatchers(),
    events: listWatcherEvents(undefined, 30),
  });
});

versatilityApi.post('/watchers', async (c) => {
  const b = await body(c);
  try {
    const w = createWatcher({
      name: str(b.name, 120),
      kind: b.kind === 'folder' ? 'folder' : 'web',
      target: str(b.target, 600),
      selector: str(b.selector, 300),
      conditionType: typeof b.conditionType === 'string' ? (b.conditionType as any) : 'any_change',
      conditionValue: str(b.conditionValue, 300),
      intervalSec: typeof b.intervalSec === 'number' ? b.intervalSec : Number(b.intervalSec || 900),
      agentId: b.agentId ? str(b.agentId, 80) : undefined,
      playbookId: b.playbookId ? str(b.playbookId, 80) : null,
      prompt: str(b.prompt, 4000),
      enabled: b.enabled !== false,
    });
    return c.json(w, 201);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.patch('/watchers/:id', async (c) => {
  const b = await body(c);
  try {
    const w = updateWatcher(c.req.param('id'), {
      ...(b.name !== undefined ? { name: str(b.name, 120) } : {}),
      ...(b.target !== undefined ? { target: str(b.target, 600) } : {}),
      ...(b.selector !== undefined ? { selector: str(b.selector, 300) } : {}),
      ...(b.conditionType !== undefined ? { conditionType: b.conditionType as any } : {}),
      ...(b.conditionValue !== undefined ? { conditionValue: str(b.conditionValue, 300) } : {}),
      ...(b.intervalSec !== undefined ? { intervalSec: Number(b.intervalSec) } : {}),
      ...(b.agentId !== undefined ? { agentId: str(b.agentId, 80) } : {}),
      ...(b.playbookId !== undefined ? { playbookId: b.playbookId ? str(b.playbookId, 80) : null } : {}),
      ...(b.prompt !== undefined ? { prompt: str(b.prompt, 4000) } : {}),
      ...(b.enabled !== undefined ? { enabled: Boolean(b.enabled) } : {}),
    });
    return w ? c.json(w) : notFound(c);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.delete('/watchers/:id', (c) => {
  deleteWatcher(c.req.param('id'));
  return c.json({ ok: true });
});

versatilityApi.post('/watchers/:id/check', async (c) => {
  try {
    const res = await checkWatcherNow(c.req.param('id'));
    return c.json(res, res.ok ? 200 : 400);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.get('/watchers/events', (c) => {
  const watcherId = c.req.query('watcherId') || undefined;
  const limit = Number(c.req.query('limit') || 30);
  return c.json({ events: listWatcherEvents(watcherId, Number.isFinite(limit) ? limit : 30) });
});

// ---------- Multi-Step Playbooks ----------
versatilityApi.get('/playbooks', (c) => {
  const agentId = c.req.query('agentId') || undefined;
  return c.json({
    playbooks: listPlaybooks(agentId),
    runs: listPlaybookRuns(undefined, 25),
    templates: PLAYBOOK_TEMPLATES,
  });
});

versatilityApi.post('/playbooks', async (c) => {
  const b = await body(c);
  try {
    const pb = createPlaybook({
      name: str(b.name, 100),
      description: str(b.description, 400),
      agentId: b.agentId ? str(b.agentId, 80) : undefined,
      enabled: b.enabled !== false,
      steps: Array.isArray(b.steps) ? (b.steps as any[]) : [],
    });
    return c.json(pb, 201);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.patch('/playbooks/:id', async (c) => {
  const b = await body(c);
  try {
    const pb = updatePlaybook(c.req.param('id'), {
      ...(b.name !== undefined ? { name: str(b.name, 100) } : {}),
      ...(b.description !== undefined ? { description: str(b.description, 400) } : {}),
      ...(b.agentId !== undefined ? { agentId: str(b.agentId, 80) } : {}),
      ...(b.enabled !== undefined ? { enabled: Boolean(b.enabled) } : {}),
      ...(Array.isArray(b.steps) ? { steps: b.steps as any[] } : {}),
    });
    return pb ? c.json(pb) : notFound(c);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.delete('/playbooks/:id', (c) => {
  deletePlaybook(c.req.param('id'));
  return c.json({ ok: true });
});

versatilityApi.post('/playbooks/:id/run', async (c) => {
  const b = await body(c);
  try {
    const run = startPlaybookRun(c.req.param('id'), {
      input: str(b.input, 8000),
      chatId: b.chatId ? str(b.chatId, 80) : null,
    });
    return c.json(run, 201);
  } catch (e) {
    return fail(c, e, 400);
  }
});

versatilityApi.get('/playbooks/runs', (c) => {
  const playbookId = c.req.query('playbookId') || undefined;
  const limit = Number(c.req.query('limit') || 30);
  return c.json({ runs: listPlaybookRuns(playbookId, Number.isFinite(limit) ? limit : 30) });
});

versatilityApi.post('/playbooks/runs/:runId/approve', async (c) => {
  const run = await approvePlaybookRun(c.req.param('runId'));
  return run ? c.json(run) : notFound(c);
});

versatilityApi.post('/playbooks/runs/:runId/cancel', (c) => {
  const run = cancelPlaybookRun(c.req.param('runId'));
  return run ? c.json(run) : notFound(c);
});

// ---------- Native macOS Integration & Structured Browser ----------
versatilityApi.get('/macos-native', (c) => c.json(getMacosNativeSettings()));

versatilityApi.put('/macos-native', async (c) => {
  const b = await body(c);
  const next = setMacosNativeSettings({
    ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
    ...(typeof b.calendar === 'boolean' ? { calendar: b.calendar } : {}),
    ...(typeof b.reminders === 'boolean' ? { reminders: b.reminders } : {}),
    ...(typeof b.notes === 'boolean' ? { notes: b.notes } : {}),
    ...(typeof b.contacts === 'boolean' ? { contacts: b.contacts } : {}),
    ...(typeof b.shortcuts === 'boolean' ? { shortcuts: b.shortcuts } : {}),
    ...(typeof b.clipboard === 'boolean' ? { clipboard: b.clipboard } : {}),
    ...(typeof b.finder === 'boolean' ? { finder: b.finder } : {}),
    ...(typeof b.mail === 'boolean' ? { mail: b.mail } : {}),
  });
  return c.json(next);
});

versatilityApi.get('/browser/status', (c) => c.json(browserStatus()));

versatilityApi.put('/browser/config', async (c) => {
  const b = await body(c);
  const cdpUrl = str(b.cdpUrl, 400).trim();
  if (cdpUrl && !/^(https?|wss?):\/\//i.test(cdpUrl)) {
    return c.json({ error: 'CDP URL must start with http://, https://, ws://, or wss://' }, 400);
  }
  setSetting('browser.cdpUrl', cdpUrl);
  shutdownBrowser();
  return c.json(browserStatus());
});

// ---------- Persistent "Sign in once" Live Browser Sessions ----------
versatilityApi.post('/browser/live/open', async (c) => {
  const b = await body(c);
  try {
    const frame = await liveBrowserOpen(typeof b.url === 'string' ? str(b.url, 1000) : undefined);
    return c.json(frame);
  } catch (e) { return fail(c, e, 400); }
});

versatilityApi.get('/browser/live/frame', async (c) => {
  try { return c.json(await liveBrowserFrame()); }
  catch (e) { return fail(c, e, 500); }
});

versatilityApi.post('/browser/live/input', async (c) => {
  const b = await body(c);
  try {
    const type = str(b.type, 20);
    if (type === 'click') {
      return c.json(await liveBrowserInput({ type: 'click', x: Number(b.x) || 0, y: Number(b.y) || 0, button: b.button === 'right' ? 'right' : 'left' }));
    }
    if (type === 'wheel') {
      return c.json(await liveBrowserInput({ type: 'wheel', x: Number(b.x) || 0, y: Number(b.y) || 0, deltaX: Number(b.deltaX) || 0, deltaY: Number(b.deltaY) || 0 }));
    }
    if (type === 'text') {
      return c.json(await liveBrowserInput({ type: 'text', text: typeof b.text === 'string' ? b.text.slice(0, 1000) : '' }));
    }
    if (type === 'key') {
      return c.json(await liveBrowserInput({ type: 'key', key: str(b.key, 32) || 'Enter' }));
    }
    if (type === 'back' || type === 'forward' || type === 'reload') {
      return c.json(await liveBrowserInput({ type }));
    }
    return c.json({ error: 'Unknown browser input type.' }, 400);
  } catch (e) { return fail(c, e, 400); }
});

versatilityApi.post('/browser/live/close', async (c) => {
  try { return c.json(await liveBrowserClose()); }
  catch (e) { return fail(c, e, 500); }
});

versatilityApi.get('/browser/live/sites', async (c) => {
  try { return c.json({ sites: await listBrowserSavedSites() }); }
  catch (e) { return fail(c, e, 500); }
});

versatilityApi.post('/browser/live/clear-site', async (c) => {
  const b = await body(c);
  try { return c.json(await clearBrowserSiteCookies(str(b.domain, 200))); }
  catch (e) { return fail(c, e, 400); }
});

// ---------- Notification Preferences & Test Push ----------
versatilityApi.get('/notifications/preferences', (c) => c.json(getNotificationPreferences()));

versatilityApi.put('/notifications/preferences', async (c) => {
  const b = await body(c);
  const next = setNotificationPreferences({
    ...(typeof b.desktopEnabled === 'boolean' ? { desktopEnabled: b.desktopEnabled } : {}),
    ...(typeof b.soundEnabled === 'boolean' ? { soundEnabled: b.soundEnabled } : {}),
    ...(typeof b.quietHoursEnabled === 'boolean' ? { quietHoursEnabled: b.quietHoursEnabled } : {}),
    ...(typeof b.quietStart === 'string' ? { quietStart: b.quietStart } : {}),
    ...(typeof b.quietEnd === 'string' ? { quietEnd: b.quietEnd } : {}),
    ...(typeof b.onApproval === 'boolean' ? { onApproval: b.onApproval } : {}),
    ...(typeof b.onRunComplete === 'boolean' ? { onRunComplete: b.onRunComplete } : {}),
    ...(typeof b.onRoutine === 'boolean' ? { onRoutine: b.onRoutine } : {}),
    ...(typeof b.onPlaybook === 'boolean' ? { onPlaybook: b.onPlaybook } : {}),
    ...(typeof b.onAgentNotice === 'boolean' ? { onAgentNotice: b.onAgentNotice } : {}),
  });
  return c.json(next);
});

versatilityApi.post('/notifications/test', async (c) => {
  const b = await body(c);
  const n = notify({
    kind: 'agent',
    title: str(b.title, 100) || 'Kanto Bot',
    text: str(b.text || b.body, 300) || 'Notifications are working on this device.',
    priority: 'high',
  });
  return c.json({ ok: true, notification: n });
});

versatilityApi.get('/notifications/since', (c) => {
  const after = Number(c.req.query('after') ?? '0');
  return c.json(listNotificationsSince(Number.isFinite(after) ? after : 0));
});

versatilityApi.post('/notifications/push-token', async (c) => {
  const b = await body(c);
  try {
    const rec = registerPushDevice({
      token: str(b.token, 300),
      platform: b.platform === 'macos' ? 'macos' : 'ios',
      bundleId: typeof b.bundleId === 'string' ? str(b.bundleId, 120) : undefined,
      sandbox: typeof b.sandbox === 'boolean' ? b.sandbox : undefined,
      label: typeof b.label === 'string' ? str(b.label, 80) : undefined,
    });
    return c.json({ ok: true, device: rec });
  } catch (e) { return fail(c, e, 400); }
});

versatilityApi.delete('/notifications/push-token', async (c) => {
  const b = await body(c);
  const tok = str(b.token || c.req.query('token') || '', 300);
  if (tok) unregisterPushDevice(tok);
  return c.json({ ok: true });
});

versatilityApi.get('/notifications/web-push', async (c) => c.json({ key: await webPushKey() }));

versatilityApi.post('/notifications/web-push', async (c) => {
  const b = await body(c);
  try {
    saveWebPush({ endpoint: str(b.endpoint, 1001), p256dh: str(b.p256dh, 200), auth: str(b.auth, 100), label: str(b.label, 80), session: sessionHash(c) });
    return c.json({ ok: true });
  } catch (e) { return fail(c, e, 400); }
});

versatilityApi.delete('/notifications/web-push', (c) => {
  removeWebPush(c.req.query('endpoint') ?? '');
  return c.json({ ok: true });
});

versatilityApi.get('/notifications/apns', async (c) => c.json(await getApnsStatus()));

versatilityApi.put('/notifications/apns', async (c) => {
  const b = await body(c);
  try {
    return c.json(await saveApnsConfig({
      teamId: str(b.teamId, 32),
      keyId: str(b.keyId, 32),
      bundleId: typeof b.bundleId === 'string' ? str(b.bundleId, 120) : undefined,
      p8Key: typeof b.p8Key === 'string' ? str(b.p8Key, 8000) : undefined,
      sandbox: typeof b.sandbox === 'boolean' ? b.sandbox : true,
    }));
  } catch (e) { return fail(c, e, 400); }
});

versatilityApi.delete('/notifications/apns', async (c) => c.json(await clearApnsConfig()));

// ---------- Proactive Infrastructure API (Ready indicator, OS Presence, Actionable Banners, Staged Actions, Follow-Ups) ----------
versatilityApi.get('/proactive/ready', (c) => c.json(getReadySummary()));

versatilityApi.post('/proactive/presence', async (c) => {
  const b = await body(c);
  const raw = str(b.reason, 32).trim();
  const reason = ['wake', 'unlock', 'focus_exit', 'active'].includes(raw) ? raw : 'active';
  onOwnerPresence(reason, { immediate: reason !== 'active' });
  return c.json({ ok: true, reason, ready: getReadySummary() });
});

versatilityApi.post('/proactive/notification-action', async (c) => {
  const b = await body(c);
  const action = str(b.action, 32).trim();
  if (!['approve', 'snooze', 'dismiss', 'capture_note', 'engaged'].includes(action)) {
    return c.json({ error: 'Invalid notification action.' }, 400);
  }
  const res = await handleNotificationAction({
    action: action as any,
    notificationId: str(b.notificationId, 80) || undefined,
    signalId: str(b.signalId, 80) || undefined,
    proactiveCategory: str(b.proactiveCategory, 48) || undefined,
    approvalId: str(b.approvalId, 80) || undefined,
    stagedActionId: str(b.stagedActionId, 80) || undefined,
    draftId: str(b.draftId, 80) || undefined,
    loopId: str(b.loopId, 80) || undefined,
    followupId: str(b.followupId, 80) || undefined,
    chatId: str(b.chatId, 80) || undefined,
    agentId: str(b.agentId, 80) || undefined,
    meetingTitle: str(b.meetingTitle, 160) || undefined,
    vaultPath: str(b.vaultPath, 260) || undefined,
    noteText: str(b.noteText, 4000) || undefined,
    snoozeMinutes: typeof b.snoozeMinutes === 'number' ? b.snoozeMinutes : undefined,
  });
  return c.json(res, res.ok ? 200 : 400);
});

versatilityApi.get('/proactive/staged', (c) => {
  const status = c.req.query('status') || 'all';
  return c.json(listStagedActions({ status: status as any }));
});

versatilityApi.post('/proactive/staged/:id/apply', async (c) => {
  const res = await applyStagedAction(c.req.param('id'));
  if (!res.ok) return c.json({ error: res.error, action: res.action }, res.status as any);
  return c.json({ ok: true, action: res.action });
});

versatilityApi.post('/proactive/staged/:id/discard', (c) => {
  const updated = discardStagedAction(c.req.param('id'));
  if (!updated) return c.json({ error: 'Staged action not found or already resolved.' }, 404);
  return c.json({ ok: true, action: updated });
});

versatilityApi.get('/proactive/followups', (c) => {
  const status = c.req.query('status') || 'all';
  return c.json(listFollowups({ status: status as any }));
});

versatilityApi.post('/proactive/followups/:id/cancel', async (c) => {
  const b = await body(c);
  const updated = cancelFollowup(c.req.param('id'), str(b.note, 240) || undefined);
  if (!updated) return c.json({ error: 'Watching follow-up not found.' }, 404);
  return c.json({ ok: true, followup: updated });
});

versatilityApi.post('/proactive/followups/:id/run', async (c) => {
  const updated = await runFollowupNow(c.req.param('id'), getPulseState().recentMail);
  if (!updated) return c.json({ error: 'Watching follow-up not found.' }, 404);
  return c.json({ ok: true, followup: updated });
});
