import fs from 'node:fs';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { setAgentAuto } from '../auto-model.js';
import {
  agentSoul, applySpecialists, createAgent, defaultModel, deleteAgent, getAgent, listAgents, listAgentsAndChats, mainAgent, provisionAgent, setMainAgent, updateAgent, agentToolsets, BASE_TOOLSETS, LOCAL_TOOLSETS, OPTIONAL_TOOLSETS,
} from '../agents.js';
import { forgetAntigravityConversations } from '../antigravity.js';
import { getAttachment, saveAttachment } from '../attachments.js';
import { recoveryApi } from '../recovery.js';
import { onPassphraseChange, onSessionEnd, changePassphrase, checkPassphrase, createOwner, createSession, currentSessionHash, destroySession, isLoopback, ownerExists, ownerFromCookieHeader, ownerName, requireOwner } from '../auth.js';
import { changeChatPin, allLive, clearLiveForChat, createChat, ensureMainChat, getChat, getRow, listChats, listRows, markRead, patchRow, searchRows, sessionIdFor, updateChat } from '../chats.js';
import { config } from '../config.js';
import { db, deleteSettingsByPrefix, getSetting, now, setSetting, upgradedAccount } from '../db.js';
import { registerConnectedClient, touchConnectedClient } from '../devices.js';
import { addAllowedOrigin, beginGoogle, clearGoogleConfig, finishGoogle, googleSignInReady, googleStatus, removeAllowedOrigin, setGoogleConfig, unlinkGoogle } from '../identity.js';
import { discardDraft, previewSend, saveDraft, sendDraft } from '../drafts.js';
import { membersOf, sendMessage } from '../groups.js';
import { OWNER, recordChange } from '../history.js';
import { hermesClient } from '../hermes/client.js';
import { hub } from '../lib/hub.js';
import { sha256, safeEqual, token } from '../lib/ids.js';
import { log } from '../lib/log.js';
import { forgetModelCache, providerOptions, validateModel } from '../models.js';
import { listNotifications, markNotificationsRead } from '../notifications.js';
import { addRule, deleteRule, listApprovals, listRules, pauseState, resolveApproval, setPaused } from '../policy.js';
import { onOwnerPresence } from '../proactive/pulse.js';
import { forgetAgentMemories } from '../memory/orchestrator.js';
import { answerQuestion } from '../questions.js';
import { answerElicitation, cancelTaskFromCard } from '../mcp-interactive.js';
import { armQueuedPrompts, clearQueuedPrompts, dispatchQueuedPrompt, drainAllQueuedPrompts, enqueuePrompt, listQueuedPrompts, removeQueuedPrompt, updateQueuedPrompt } from '../prompt-queue.js';
import { listRequests } from '../requests.js';
import { activeRuns, getRun, getRunRow, hermesRunIdOf, limits, listRuns, pump, stopChat, stopRun, stopTree } from '../runs.js';
import { installSkill, listSkills, listToolsets, readSkill, searchHub, setSkillEnabled } from '../skills.js';
import { executeSlashCommand, stopAllChatAutomations } from '../slash.js';
import { terminalTarget } from '../terminal.js';
import type { MessageBody, ServerEvent } from '../types.js';
import { agentOf, bad, body, chatOf, deviceName, fail, notFound, str, strList } from './util.js';
import { AGENT_PRESETS, presetsByIds } from '../presets.js';
import { forgetLocalModelKey, hasLocalModelKey, setLocalModelServer } from '../vault.js';

const bootId = token(6);

/** Routes that work before signing in. */
export const authApi = new Hono();
authApi.route('/recovery', recoveryApi());

authApi.get('/state', async (c) => {
  const authenticated = ownerFromCookieHeader(c.req.header('cookie'));
  const exists = ownerExists();
  return c.json({
    setupNeeded: !exists,
    authenticated,
    ownerName: authenticated ? ownerName() : null,
    /** First-run setup is only accepted from this machine itself. */
    canSetupHere: isLoopback(c),
    /** Ways to sign in. The passphrase always works; Google appears once the owner has set it up and linked an account. */
    methods: { passphrase: true, google: exists ? await googleSignInReady() : false },
    testMode: config.testMode,
    version: config.version,
  });
});

/** A welcome guide is shown once after the account is created, and once to an account that existed before sign-in and app connections were reworked. */
if (upgradedAccount && getSetting<string | null>('onboarding.state', null) === null) setSetting('onboarding.state', 'upgrade');

// ---------- Sign in with Google (identity only; see identity.ts) ----------
// The browser completes OIDC. A one-use code can only be redeemed by the native
// client holding the verifier. Neither a session cookie nor the verifier enters a URL.
const desktopCodes = new Map<string, { challenge: string; expires: number }>();
// Native account linking completes in the session which confirmed its passphrase.
// The system browser only hands back a short-lived receipt for the provider callback.
const desktopLinks = new Map<string, { session: string; expires: number }>();
const linkReceipts = new Map<string, { session: string; query: URLSearchParams; expires: number }>();
onPassphraseChange(() => {
  desktopCodes.clear();
  desktopLinks.clear();
  linkReceipts.clear();
});
const expireDesktopCodes = () => {
  for (const map of [desktopLinks, linkReceipts]) for (const [key, item] of map) if (item.expires <= now()) map.delete(key);
  for (const [code, record] of desktopCodes) if (record.expires <= now()) desktopCodes.delete(code);
};
authApi.post('/desktop/exchange', async c => {
  const { code, verifier } = await body(c);
  expireDesktopCodes();
  const record = typeof code === 'string' && desktopCodes.get(code);
  if (!record || typeof verifier !== 'string' || verifier.length !== 64 || !safeEqual(record.challenge, sha256(verifier)))
    return bad(c, 'Desktop sign-in expired. Start sign-in again.', 403);
  desktopCodes.delete(code);
  createSession(c, c.req.header('user-agent') ?? '');
  return c.json({ok:true});
});
authApi.post('/desktop/finish-link', async c => {
  const { receipt } = await body(c);
  expireDesktopCodes();
  const item = typeof receipt === 'string' && linkReceipts.get(receipt);
  const session = currentSessionHash(c);
  if (!item || !session || item.session !== session) return bad(c, 'The linking request has expired.', 403);
  linkReceipts.delete(receipt);
  const result = await finishGoogle(c, session, item.query);
  if (!result.ok || result.purpose !== 'link') return bad(c, 'Google account linking did not complete.', 400);
  return c.json({ok:true});
});
authApi.get('/google/start', async (c) => {
  if (!ownerExists() || !(await googleSignInReady())) return c.redirect('/?signin=unavailable');
  const challenge = c.req.query('desktop');
  if (challenge !== undefined && !/^[a-f0-9]{64}$/.test(challenge)) return bad(c, 'Invalid desktop sign-in.');
  try { return c.redirect(await beginGoogle(c, 'login', null, challenge)); }
  catch (e: any) { log.warn('signin', `Could not start Google sign-in: ${String(e?.message ?? e).slice(0, 200)}`); return c.redirect('/?signin=failed'); }
});
authApi.get('/google/callback', async (c) => {
  expireDesktopCodes();
  const state = c.req.query('state') ?? '';
  const native = desktopLinks.get(state);
  if (native) {
    desktopLinks.delete(state);
    const receipt = token();
    linkReceipts.set(receipt, {session:native.session, expires:now() + 60_000, query:new URL(c.req.url).searchParams});
    c.header('Cache-Control', 'no-store');
    return c.redirect('kanobot-auth://linked?receipt=' + receipt);
  }
  const r = await finishGoogle(c, currentSessionHash(c));
  if (!r.ok && r.desktopChallenge) return c.redirect('kanobot-auth://signin?error=' + r.reason);
  if (r.ok && r.desktopChallenge) {
    expireDesktopCodes();
    const code = token();
    desktopCodes.set(code, {challenge:r.desktopChallenge, expires: now() + 60_000});
    c.header('Cache-Control', 'no-store');
    return c.redirect('kanobot-auth://signin?code=' + code);
  }
  if (r.ok && r.purpose === 'login') { createSession(c, c.req.header('user-agent') ?? ''); return c.redirect(`${r.origin}/`); }
  if (r.ok) return c.redirect(`${r.origin}/?settings=account&signin=linked`);
  return c.redirect(`${r.origin}/?${r.purpose === 'link' ? 'settings=account&' : ''}signin=${r.reason}`);
});

authApi.post('/setup', async (c) => {
  if (ownerExists()) return bad(c, 'Kanto Bot is already set up. Sign in instead.', 409);
  if (!isLoopback(c)) return bad(c, 'First-run setup must be done in a browser on the Mac that runs Kanto Bot.', 403);
  const b = await body(c);
  try { createOwner(str(b.name, 60), str(b.passphrase, 400)); } catch (e) { return fail(c, e, 400); }
  setSetting('onboarding.state', 'new');
  createSession(c, c.req.header('user-agent') ?? '');
  const m = defaultModel();
  const agent = await createAgent({ name: str(b.agentName, 40) || 'Kanto', role: 'Main assistant', description: 'Your main agent: handles everyday requests and brings in the other agents when their role fits better.', isMain: true, pinned: true, provider: m.provider, model: m.model });
  if (config.testMode) setSetting(`customBaseUrl:${agent.id}`, config.scriptedModelUrl);
  if (config.testMode) await provisionAgent(agent.id);
  return c.json({ ok: true });
});

authApi.post('/login', async (c) => {
  const b = await body(c);
  const r = checkPassphrase(str(b.passphrase, 400));
  if (!r.ok) return c.json({ error: r.retryAfterSec ? `Too many wrong attempts. Try again in ${r.retryAfterSec} seconds.` : 'That passphrase is not right.', retryAfterSec: r.retryAfterSec ?? null }, r.retryAfterSec ? 429 : 401);
  createSession(c, c.req.header('user-agent') ?? '');
  return c.json({ ok: true });
});

authApi.post('/logout', (c) => { destroySession(c); return c.json({ ok: true }); });

/** Test mode only, and only from this machine: lets automated browser tests sign in without a passphrase. */
authApi.post('/test-login', async (c) => {
  if (!config.testMode || !isLoopback(c)) return notFound(c);
  if (!ownerExists()) {
    createOwner('Test Owner', token(18));
    const m = defaultModel();
    const agent = await createAgent({ name: 'Kanto', role: 'Main assistant', isMain: true, pinned: true, provider: m.provider, model: m.model });
    setSetting(`customBaseUrl:${agent.id}`, config.scriptedModelUrl);
    await provisionAgent(agent.id);
  }
  createSession(c, 'test');
  return c.json({ ok: true });
});

/** Everything else needs the owner's session. */
export const coreApi = new Hono();
coreApi.use('*', requireOwner);

coreApi.post('/auth/passphrase', async (c) => {
  const b = await body(c);
  try { changePassphrase(str(b.current, 400), str(b.next, 400)); } catch (e) { return fail(c, e, 400); }
  createSession(c, c.req.header('user-agent') ?? '');
  return c.json({ ok: true });
});

// ---------- ways to sign in ----------
/** Changing how the owner signs in asks for the passphrase again, so an unattended signed-in browser cannot do it. */
const confirmPassphrase = (c: any, pass: string) => {
  const r = checkPassphrase(pass);
  return r.ok ? null : c.json({ error: r.retryAfterSec ? `Too many wrong attempts. Try again in ${r.retryAfterSec} seconds.` : 'That passphrase is not right.' }, r.retryAfterSec ? 429 : 403);
};
coreApi.get('/signin', async (c) => c.json({ google: await googleStatus(c) }));
coreApi.put('/signin/google', async (c) => {
  const b = await body(c);
  const refused = confirmPassphrase(c, str(b.passphrase, 400));
  if (refused) return refused;
  try { await setGoogleConfig(str(b.clientId, 300), typeof b.clientSecret === 'string' && b.clientSecret ? str(b.clientSecret, 400) : null); } catch (e) { return fail(c, e, 400); }
  return c.json({ google: await googleStatus(c) });
});
coreApi.post('/signin/google/remove', async (c) => {
  const refused = confirmPassphrase(c, str((await body(c)).passphrase, 400));
  if (refused) return refused;
  await clearGoogleConfig();
  return c.json({ google: await googleStatus(c) });
});
/** Linking: confirm the passphrase, then go to Google. The link is completed in the callback, by this same signed-in browser only. */
coreApi.post('/signin/google/link', async (c) => {
  const b = await body(c);
  const refused = confirmPassphrase(c, str(b.passphrase, 400));
  if (refused) return refused;
  try {
    const session = currentSessionHash(c);
    const url = await beginGoogle(c, 'link', session);
    if (session && b.desktop === true) {
      expireDesktopCodes();
      desktopLinks.set(new URL(url).searchParams.get('state')!, {session, expires:now() + 600_000});
    }
    return c.json({url});
  } catch (e) { return fail(c, e, 400); }
});
coreApi.post('/signin/google/unlink', async (c) => {
  const refused = confirmPassphrase(c, str((await body(c)).passphrase, 400));
  if (refused) return refused;
  unlinkGoogle();
  return c.json({ google: await googleStatus(c) });
});
coreApi.post('/signin/origins', async (c) => {
  const b = await body(c);
  try { if (b.remove) removeAllowedOrigin(str(b.origin, 300)); else addAllowedOrigin(str(b.origin, 300)); } catch (e) { return fail(c, e, 400); }
  return c.json({ google: await googleStatus(c) });
});

// ---------- the welcome guide ----------
coreApi.post('/onboarding/done', (c) => { setSetting('onboarding.state', 'done'); return c.json({ ok: true }); });
coreApi.post('/onboarding/reopen', (c) => { setSetting('onboarding.state', 'again'); return c.json({ ok: true }); });

// ---------- live events ----------
const MAX_SSE_QUEUE = 2000;
/** Every connected device gets the same event object, so it is serialised once and shared. */
const sseJson = new WeakMap<ServerEvent, string>();
const sseData = (ev: ServerEvent) => { let s = sseJson.get(ev); if (s === undefined) { s = JSON.stringify(ev); sseJson.set(ev, s); } return s; };
/**
 * Events that carry a whole snapshot (one row's latest body, an agent's live state, a chat's queue,
 * the computer, the pause): a newer one makes an unsent older one redundant. A slow device, such as a
 * phone streaming a long reply every 90 ms, then receives the latest state instead of every interim one
 * and is not dropped for falling behind. Clients already keep only the newest version of each.
 */
function snapshotKey(ev: ServerEvent): string | null {
  switch (ev.type) {
    case 'rows': return ev.rows.length === 1 ? `r:${ev.chatId}:${ev.rows[0].seq}` : null;
    case 'live': return `l:${ev.state.chatId}:${ev.state.agentId}`;
    case 'queue': return `q:${ev.chatId}`;
    case 'computer': return 'c';
    case 'pause': return 'p';
    default: return null;
  }
}
coreApi.get('/events', (c) => {
  const clientId = str(c.req.query('deviceId'), 80) || token(6);
  const clientName = str(c.req.query('deviceName'), 80) || undefined;
  const platform = str(c.req.query('platform'), 40) || undefined;
  const userAgent = c.req.header('user-agent') ?? '';
  const signedIn = currentSessionHash(c);
  return streamSSE(c, async (stream) => {
    const unregisterClient = registerConnectedClient({ id: clientId, name: clientName, platform, userAgent });
    onOwnerPresence('sse_connect');
    let queue: ServerEvent[] = [{ type: 'hello', serverTime: Date.now(), bootId }];
    let head = 0;
    let wake: (() => void) | null = null;
    let open = true;
    /** Unsent snapshot events by key, as positions in `queue`. Cleared whenever the queue is compacted. */
    const unsent = new Map<string, number>();
    const enqueue = (ev: ServerEvent) => {
      if (!open) return;
      const key = snapshotKey(ev);
      if (key) {
        const at = unsent.get(key);
        if (at !== undefined && at >= head && queue[at] && snapshotKey(queue[at]) === key) { queue[at] = ev; return; }
      }
      if (queue.length - head >= MAX_SSE_QUEUE) {
        open = false;
        wake?.();
        return;
      }
      queue.push(ev);
      if (key) unsent.set(key, queue.length - 1);
      wake?.();
    };
    const unsub = hub.connect(enqueue);
    const ping = setInterval(() => { touchConnectedClient(clientId); enqueue({ type: 'ping' }); }, 20_000);
    ping.unref?.();
    const close = () => { open = false; wake?.(); };
    const stopWatching = signedIn ? onSessionEnd(signedIn, close) : onPassphraseChange(close);
    stream.onAbort(close);
    try {
      while (open) {
        while (open && head < queue.length) {
          const ev = queue[head++];
          await stream.writeSSE({ data: sseData(ev) });
        }
        if (head > 0) {
          if (head >= queue.length) { queue = []; head = 0; unsent.clear(); }
          else if (head > 64) { queue = queue.slice(head); head = 0; unsent.clear(); }
        }
        if (!open) break;
        await new Promise<void>((r) => { wake = r; });
        wake = null;
      }
    } finally { stopWatching(); unsub(); unregisterClient(); clearInterval(ping); }
  });
});

coreApi.get('/bootstrap', (c) => {
  const { agents, chats } = listAgentsAndChats();
  return c.json({
    owner: { name: ownerName() },
    agents,
    chats,
    live: allLive(),
    pause: pauseState(),
    pendingApprovals: listApprovals('pending'),
    notifications: listNotifications(),
    config: { timezone: config.timezone, locale: config.locale, currency: config.currency, testMode: config.testMode, version: config.version, bootId },
    limits: limits(),
    /** 'new' | 'upgrade' | 'again' while the welcome guide should be shown; null otherwise. */
    onboarding: ((s) => (s && s !== 'done' ? s : null))(getSetting<string | null>('onboarding.state', null)),
    ui: getSetting<Record<string, unknown>>('ui', {}),
  });
});

/** Small per-install UI preferences (which panel was open, and so on). Not security relevant. */
coreApi.put('/ui', async (c) => {
  const b = await body(c);
  const cur = getSetting<Record<string, unknown>>('ui', {});
  const next = { ...cur, ...b };
  if (JSON.stringify(next).length > 80_000) return bad(c, 'too large');
  setSetting('ui', next);
  // Sync cross-device safe UI preferences (theme, selectedAgentId) without forcing viewport panel widths onto other screen sizes.
  const synced: Record<string, unknown> = {};
  if ('theme' in b) synced.theme = next.theme;
  if ('selectedAgentId' in b) synced.selectedAgentId = next.selectedAgentId;
  if (Object.keys(synced).length) hub.emit({ type: 'ui', ui: synced });
  return c.json(next);
});

// ---------- agents ----------
coreApi.get('/agents', (c) => c.json(listAgents()));

coreApi.post('/agents', async (c) => {
  const b = await body(c);
  const specialists = presetsByIds(Array.isArray(b.specialists) ? b.specialists : [b.preset]).map((p) => p.id); // apps from before an agent could have several send one `preset`
  if (!str(b.name).trim() && !specialists.length) return bad(c, 'Give the agent a name.');
  const agent = await createAgent({
    name: str(b.name, 40), role: str(b.role, 80), description: str(b.description, 600), avatarShape: str(b.avatarShape, 20), avatarColor: str(b.avatarColor, 20),
    provider: b.provider !== undefined ? str(b.provider, 60) : undefined, model: b.model !== undefined ? str(b.model, 120) : undefined, effort: b.effort !== undefined ? str(b.effort, 12) : undefined,
    pinned: !!b.pinned, execTarget: ['remote', 'local', 'host', 'none'].includes(b.execTarget) ? b.execTarget : undefined, isMain: !mainAgent(),
    specialists,
  });
  if (typeof b.autoModel === 'boolean') { setAgentAuto(agent.id, b.autoModel); return c.json(getAgent(agent.id), 201); }
  return c.json(agent, 201);
});

coreApi.get('/agent-presets', (c) => c.json(AGENT_PRESETS));

/** Set an agent up as these specialists, main one first, in place of the ones it had. `allowLocal` is the owner's yes to commands on this Mac. */
coreApi.put('/agents/:id/specialists', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  const next = presetsByIds(b.specialists);
  if (!Array.isArray(b.specialists) || next.length !== new Set(b.specialists).size) return bad(c, 'Choose specialists from the list.');
  const agent = await applySpecialists(a.id, next.map((p) => p.id), { allowLocal: b.allowLocal === true });
  if (!agent) return notFound(c);
  recordChange({
    actor: OWNER, targetType: 'agent', targetId: a.id, targetLabel: a.name, action: 'update', restorable: false,
    reason: next.length ? `Set up as ${next.map((p) => p.role).join(', ')}${a.execTarget !== agent.execTarget ? ', with commands on the Mac running Kanto' : ''}` : 'Removed its specialist setup',
  });
  hub.emit({ type: 'roster' });
  return c.json(agent);
});

/** The order of agents in the sidebar, as a full list of ids. The main agent always stays first. */
coreApi.put('/agents/order', async (c) => {
  const ids = strList((await body(c)).ids, 500);
  const known = new Set(listAgents().map((a) => a.id));
  const tx = db.transaction(() => { ids.filter((id) => known.has(id)).forEach((id, i) => db.prepare('UPDATE agents SET sort=?, updated_at=? WHERE id=?').run(i, now(), id)); });
  tx();
  hub.emit({ type: 'roster' });
  return c.json(listAgents());
});

coreApi.patch('/agents/:id', async (c) => {
  const b = await body(c);
  const cur = agentOf(c);
  if (!cur) return notFound(c);
  // Running local shell and file tools on this Mac is a broader permission, so it must be asked for explicitly.
  if (b.execTarget === 'local' && cur.execTarget !== 'local' && b.confirmLocal !== true) return bad(c, 'Local execution lets this agent run commands and edit files inside its workspace folder on this Mac. Confirm to allow it.', 409);
  if (b.execTarget === 'host' && cur.execTarget !== 'host' && b.confirmLocal !== true) return bad(c, 'Confirm access to files, commands and the desktop on the Kanto host Mac.', 409);
  if (b.customBaseUrl !== undefined || b.customApiKey !== undefined) {
    try {
      await setLocalModelServer(cur, {
        baseUrl: b.customBaseUrl === undefined ? undefined : str(b.customBaseUrl, 300).trim() || null,
        key: b.customApiKey === null ? null : str(b.customApiKey, 4000) || undefined,
      });
    } catch (e) { return fail(c, e, 400); }
  }
  const patch: Parameters<typeof updateAgent>[1] = {};
  for (const k of ['name', 'role', 'description', 'avatarShape', 'avatarColor', 'provider', 'model', 'effort', 'voice', 'voiceLanguage', 'activeChatId'] as const) if (typeof b[k] === 'string') (patch as any)[k] = b[k];
  if (typeof b.autoModel === 'boolean' || b.autoModel === null) setAgentAuto(cur.id, b.autoModel);
  // Choosing another model by hand means using that one. The first model an agent gets is only its spare.
  else if (cur.model && ((patch.provider !== undefined && patch.provider !== cur.provider) || (patch.model !== undefined && patch.model !== cur.model))) setAgentAuto(cur.id, false);
  if (typeof b.pinned === 'boolean') patch.pinned = b.pinned;
  if (typeof b.sort === 'number') patch.sort = b.sort;
  if (typeof b.voiceSpeed === 'number') patch.voiceSpeed = b.voiceSpeed;
  if (['remote', 'local', 'host', 'none'].includes(b.execTarget)) patch.execTarget = b.execTarget;
  if (Array.isArray(b.toolsets)) patch.toolsets = strList(b.toolsets, 40);
  if (patch.activeChatId && !getChat(patch.activeChatId)) delete patch.activeChatId;
  const agent = await updateAgent(cur.id, patch);
  if (patch.provider !== undefined || patch.model !== undefined) forgetModelCache();
  hub.emit({ type: 'roster' });
  return c.json(agent);
});

coreApi.delete('/agents/:id', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  if (a.isMain) return bad(c, 'The main agent cannot be deleted. Make another agent the main one first.', 409);
  for (const r of activeRuns().filter((r) => r.agentId === a.id)) await stopRun(r.id, 'agent deleted');
  const ok = await deleteAgent(a.id);
  if (ok) { await forgetAgentMemories(a.id); await forgetLocalModelKey(a.profile); } // a later agent may get the same profile name
  return c.json({ ok });
});

coreApi.post('/agents/:id/main', (c) => { const a = agentOf(c); if (!a) return notFound(c); setMainAgent(a.id); return c.json(listAgents()); });
coreApi.post('/agents/:id/reprovision', async (c) => { const a = agentOf(c); if (!a) return notFound(c); return c.json(await provisionAgent(a.id)); });

coreApi.get('/agents/:id/soul', (c) => { const a = agentOf(c); if (!a) return notFound(c); return c.json({ text: agentSoul.read(a) }); });
coreApi.put('/agents/:id/soul', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const text = str((await body(c)).text, 20_000);
  if (!text.trim()) return bad(c, 'The personality file cannot be empty.');
  await agentSoul.write(a, text);
  return c.json({ text: agentSoul.read(a) });
});

coreApi.get('/agents/:id/models', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  try { return c.json({ providers: await providerOptions(a, c.req.query('refresh') === '1'), customBaseUrl: getSetting<string | null>(`customBaseUrl:${a.id}`, null), hasCustomKey: hasLocalModelKey(a.profile) }); }
  catch (e) { return fail(c, e, 502); }
});
coreApi.post('/agents/:id/models/validate', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  return c.json(await validateModel(a, str(b.provider, 60), str(b.model, 120)));
});

coreApi.get('/agents/:id/toolsets', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  let available: unknown[] = [];
  let error: string | null = null;
  try { available = await listToolsets(a); } catch (e: any) { error = String(e?.message ?? e); }
  return c.json({ enabled: agentToolsets(a.id), base: BASE_TOOLSETS, local: LOCAL_TOOLSETS, optional: OPTIONAL_TOOLSETS, available, error });
});

coreApi.get('/agents/:id/skills', async (c) => { const a = agentOf(c); if (!a) return notFound(c); return c.json(await listSkills(a)); });
coreApi.get('/agents/:id/skills/read', (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const text = readSkill(a, c.req.query('path') ?? '');
  return text == null ? notFound(c) : c.json({ text });
});
coreApi.post('/agents/:id/skills/toggle', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  try { await setSkillEnabled(a, str(b.name, 80), !!b.enabled); } catch (e) { return fail(c, e, 400); }
  return c.json(await listSkills(a));
});
coreApi.get('/agents/:id/skills/search', async (c) => { const a = agentOf(c); if (!a) return notFound(c); return c.json({ output: await searchHub(a, c.req.query('q') ?? '') }); });
coreApi.post('/agents/:id/skills/install', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  // Hub skills are third-party instructions; the owner has to confirm each install.
  if (b.confirm !== true) return bad(c, 'Installing a skill adds third-party instructions to this agent. Confirm to continue.', 409);
  return c.json(await installSkill(a, str(b.ref, 160)));
});

coreApi.get('/agents/:id/terminal-target', (c) => { const a = agentOf(c); if (!a) return notFound(c); return c.json(terminalTarget(a)); });

// ---------- chats ----------
coreApi.get('/agents/:id/chats', (c) => { const a = agentOf(c); if (!a) return notFound(c); ensureMainChat(a.id); return c.json(listChats(a.id, c.req.query('archived') === '1')); });

coreApi.post('/agents/:id/chats', async (c) => {
  const a = agentOf(c);
  if (!a) return notFound(c);
  const b = await body(c);
  if (b.kind === 'group') {
    const members = strList(b.memberIds, 12).filter((id) => id !== a.id && getAgent(id));
    if (!members.length) return bad(c, 'Choose at least one other agent for a group chat.');
    return c.json(createChat(a.id, 'group', str(b.title, 80) || `${a.name} and ${members.length} more`, { memberIds: members }), 201);
  }
  return c.json(createChat(a.id, 'chat', str(b.title, 80) || 'New chat'), 201);
});

coreApi.get('/chats/:id', (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  return c.json({
    chat,
    rows: listRows(chat.id, { limit: Number(c.req.query('limit')) || 120 }),
    members: membersOf(chat).map((m) => m.id),
    live: allLive().filter((l) => l.chatId === chat.id),
    queue: listQueuedPrompts(chat.id),
  });
});
coreApi.get('/chats/:id/rows', (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  return c.json(listRows(chat.id, { beforeSeq: Number(c.req.query('before')) || undefined, limit: Number(c.req.query('limit')) || 120 }));
});

coreApi.post('/chats/:id/pin', async c => {
  const b = await body(c);
  const chat = chatOf(c);
  if (!chat || chat.archived) return notFound(c);
  if (!['pin','unpin','up','down','move'].includes(b.action)) return bad(c, 'Unknown pin action.');
  changeChatPin(chat.id, b.action, str(b.target, 80));
  return c.json({ok:true});
});

coreApi.patch('/chats/:id', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const o = b.modelOverride;
  const model = str(o?.model, 120);
  // A model chosen for this chat is used as it is; without one, `mode` says whether Kanto chooses.
  const mode = ({ auto: 'auto', orchestrator: 'auto', fixed: 'fixed' } as const)[String(o?.mode)];
  const override = o === null ? null : o && typeof o === 'object' ? { ...(model && str(o.provider, 60) ? { provider: str(o.provider, 60) } : {}), ...(model && mode !== 'auto' ? { model } : {}), ...(str(o.effort, 12) ? { effort: str(o.effort, 12) as any } : {}), ...(mode && !(model && mode === 'fixed') ? { mode } : {}) } : undefined;
  if (override && mode === 'auto') delete (override as { provider?: string }).provider;
  return c.json(updateChat(chat.id, { title: typeof b.title === 'string' ? b.title : undefined, archived: typeof b.archived === 'boolean' ? b.archived : undefined, modelOverride: override && !Object.keys(override).length ? null : override }));
});

coreApi.delete('/chats/:id', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  if (chat.kind === 'main') return bad(c, "An agent's Main chat is permanent. You can archive other chats or delete them.", 409);
  await stopChat(chat.id);
  const members = membersOf(chat);
  // The transcript's authoritative copy is the Hermes session, so it is deleted there too.
  for (const m of members) { try { await hermesClient(m.profile).deleteSession(sessionIdFor(chat, m.id)); } catch (e: any) { log.warn('chats', `hermes session delete: ${e?.message ?? e}`); } }
  const attachPaths = (db.prepare('SELECT path FROM attachments WHERE chat_id=?').all(chat.id) as { path: string }[]).map((a) => a.path);
  const affectedAgents = (db.prepare('SELECT id FROM agents WHERE active_chat_id=?').all(chat.id) as { id: string }[]).map((a) => a.id);
  db.transaction(() => {
    db.prepare('DELETE FROM rows_fts WHERE chat_id=?').run(chat.id);
    db.prepare('DELETE FROM notifications WHERE chat_id=?').run(chat.id);
    db.prepare('DELETE FROM email_drafts WHERE chat_id=?').run(chat.id);
    db.prepare('DELETE FROM approvals WHERE chat_id=?').run(chat.id);
    db.prepare("DELETE FROM links WHERE (from_type='chat' AND from_id=?) OR (to_type='chat' AND to_id=?)").run(chat.id, chat.id);
    deleteSettingsByPrefix(`notes:${chat.id}:`);
    db.prepare('UPDATE agents SET active_chat_id=NULL WHERE active_chat_id=?').run(chat.id);
    db.prepare('DELETE FROM chats WHERE id=?').run(chat.id);
  })();
  for (const p of attachPaths) { try { fs.unlinkSync(p); } catch { /* already gone */ } }
  clearLiveForChat(chat.id);
  forgetAntigravityConversations(chat.id);
  for (const id of affectedAgents) await updateAgent(id, { activeChatId: ensureMainChat(id).id });
  for (const m of members) hub.emit({ type: 'chats', agentId: m.id });
  hub.emit({ type: 'changed', what: 'notifications' });
  return c.json({ ok: true });
});

coreApi.post('/chats/:id/messages', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const text = str(b.text, 60_000).trim();
  const attachmentIds = strList(b.attachmentIds, 8);
  const originDevice = deviceName(c, b.originDevice) || undefined;
  if (!text && !attachmentIds.length) return bad(c, 'Nothing to send.');
  markRead(chat.id);
  try {
    if (text.startsWith('/') && !attachmentIds.length) {
      const slash = await executeSlashCommand(chat, text, { agentId: str(b.agentId, 40) || undefined });
      if (slash) return c.json({ runs: slash.runs ?? [], slash }, 202);
    }
    const runs = sendMessage(chat, text || 'See the attached file.', attachmentIds, {
      agentId: str(b.agentId, 40) || undefined,
      originDevice,
    });
    armQueuedPrompts(chat.id);
    return c.json({ runs }, 202);
  }
  catch (e) { return fail(c, e, 400); }
});

// ---------- per-chat prompt queue ----------
coreApi.get('/chats/:id/queue', (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  return c.json(listQueuedPrompts(chat.id));
});

coreApi.post('/chats/:id/queue', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const text = str(b.text, 60_000).trim();
  const attachmentIds = strList(b.attachmentIds, 8);
  const originDevice = deviceName(c, b.originDevice) || null;
  if (!text && !attachmentIds.length) return bad(c, 'Nothing to queue.');
  try {
    const item = enqueuePrompt(chat.id, {
      text: text || 'See the attached file.',
      attachmentIds,
      agentId: str(b.agentId, 40) || null,
      autoSend: b.autoSend !== undefined ? Boolean(b.autoSend) : undefined,
      originDevice,
    });
    return c.json({ ...item, item, items: listQueuedPrompts(chat.id) }, 201);
  } catch (e) { return fail(c, e, 400); }
});

coreApi.patch('/chats/:id/queue/:itemId', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  try {
    const updated = updateQueuedPrompt(chat.id, c.req.param('itemId'), {
      ...(b.text !== undefined ? { text: str(b.text, 60_000) } : {}),
      ...(b.autoSend !== undefined ? { autoSend: Boolean(b.autoSend) } : {}),
    });
    return updated ? c.json({ ...updated, item: updated, items: listQueuedPrompts(chat.id) }) : notFound(c);
  } catch (e) { return fail(c, e, 400); }
});

coreApi.delete('/chats/:id/queue/:itemId', (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  return removeQueuedPrompt(chat.id, c.req.param('itemId')) ? c.json({ ok: true, items: listQueuedPrompts(chat.id) }) : notFound(c);
});

coreApi.delete('/chats/:id/queue', (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  return c.json({ ok: true, removed: clearQueuedPrompts(chat.id), items: listQueuedPrompts(chat.id) });
});

coreApi.post('/chats/:id/queue/run', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  try {
    const res = await dispatchQueuedPrompt(chat.id, undefined, true);
    return c.json({ ...res, items: listQueuedPrompts(chat.id) }, 202);
  } catch (e) { return fail(c, e, 400); }
});

coreApi.post('/chats/:id/queue/:itemId/run', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  try {
    const res = await dispatchQueuedPrompt(chat.id, c.req.param('itemId'), false);
    return res.dispatched ? c.json({ ...res, items: listQueuedPrompts(chat.id) }, 202) : notFound(c);
  } catch (e) { return fail(c, e, 400); }
});

coreApi.post('/chats/:id/stop', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  await stopAllChatAutomations(chat.id);
  await stopChat(chat.id);
  return c.json({ ok: true });
});
coreApi.post('/chats/:id/read', (c) => { const chat = chatOf(c); if (!chat) return notFound(c); markRead(chat.id); return c.json({ ok: true }); });

/** Answer an agent's question card: `answer` is the chosen or typed text, or a list of labels for multi-select. */
coreApi.post('/chats/:id/rows/:seq/answer', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const raw = Array.isArray(b.answer) ? strList(b.answer, 4).map((x) => x.slice(0, 200)) : str(b.answer, 4000);
  const r = await answerQuestion(chat.id, Number(c.req.param('seq')), raw, {
    profileOf: (id) => getAgent(id)?.profile ?? null,
    runOf: (id) => getRunRow(id) ?? null,
  });
  return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
});

// An MCP server asked the owner for input mid-call (elicitation): accept with the form's answers, decline, or cancel.
coreApi.post('/chats/:id/rows/:seq/elicit', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const b = await body(c);
  const r = answerElicitation(chat.id, Number(c.req.param('seq')), str(b.action, 20), b.content);
  return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
});

coreApi.post('/chats/:id/rows/:seq/cancel-task', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const r = await cancelTaskFromCard(chat.id, Number(c.req.param('seq')));
  return r.ok ? c.json({ ok: true }) : c.json({ error: r.error }, r.status);
});

coreApi.post('/chats/:id/rows/:seq/react', async (c) => {
  const chat = chatOf(c);
  const seq = Number(c.req.param('seq'));
  if (!chat || !getRow(chat.id, seq)) return notFound(c);
  const emoji = str((await body(c)).emoji, 16);
  if (!emoji || /[<>&"'\s]/.test(emoji)) return bad(c, 'not a reaction');
  const row = patchRow<MessageBody>(chat.id, seq, (m) => {
    if (m.type !== 'message') return m;
    const mine = (m.reactions ?? []).some((r) => r.by === 'owner' && r.emoji === emoji);
    const rest = (m.reactions ?? []).filter((r) => !(r.by === 'owner' && r.emoji === emoji));
    return { ...m, reactions: mine ? rest : [...rest, { emoji, by: 'owner' }] };
  });
  return c.json(row);
});

/**
 * The backend trace for a chat: what Hermes itself holds for the session (its
 * transcript, including tool calls and results) next to Kanto's run records.
 */
coreApi.get('/chats/:id/trace', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const members = membersOf(chat);
  const agent = members.find((m) => m.id === c.req.query('agentId')) ?? members[0];
  if (!agent) return notFound(c);
  const sessionId = sessionIdFor(chat, agent.id);
  const runs = listRuns({ chatId: chat.id, limit: 30 }).filter((r) => r.agentId === agent.id);
  try {
    const client = hermesClient(agent.profile);
    const [session, messages] = await Promise.all([client.session(sessionId).catch(() => null), client.messages(sessionId).catch(() => [])]);
    return c.json({ agentId: agent.id, profile: agent.profile, sessionId, session, messages: messages.slice(-200).map((m) => ({ ...m, content: typeof m.content === 'string' ? m.content.slice(0, 6000) : m.content })), runs, error: null });
  } catch (e: any) {
    return c.json({ agentId: agent.id, profile: agent.profile, sessionId, session: null, messages: [], runs, error: String(e?.message ?? e) });
  }
});

coreApi.post('/chats/:id/attachments', async (c) => {
  const chat = chatOf(c);
  if (!chat) return notFound(c);
  const form = await c.req.parseBody({ all: true });
  const files = (Array.isArray(form.file) ? form.file : [form.file]).filter((f): f is File => f instanceof File).slice(0, 8);
  if (!files.length) return bad(c, 'No file was uploaded.');
  try { return c.json(await Promise.all(files.map((f) => saveAttachment(chat.id, f))), 201); } catch (e) { return fail(c, e, 400); }
});
coreApi.get('/attachments/:id', async (c) => {
  const a = getAttachment(c.req.param('id'));
  if (!a) return notFound(c);
  let st: fs.Stats;
  try { st = await fs.promises.stat(a.path); } catch { return notFound(c); }
  const etag = `"att-${a.id}-${st.size}"`;
  if (c.req.header('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { etag, 'cache-control': 'private, max-age=31536000, immutable' } });
  }
  const inline = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain)$/.test(a.mime);
  const stream = Readable.toWeb(fs.createReadStream(a.path)) as ReadableStream;
  return new Response(stream, {
    headers: {
      'content-type': inline ? a.mime : 'application/octet-stream',
      'content-length': String(st.size),
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`,
      etag,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
});

// ---------- runs ----------
coreApi.get('/runs', (c) => c.json(c.req.query('active') === '1' ? activeRuns() : listRuns({ agentId: c.req.query('agentId') || undefined, chatId: c.req.query('chatId') || undefined, limit: Number(c.req.query('limit')) || 50 })));
coreApi.get('/runs/:id', (c) => { const r = getRun(c.req.param('id')); return r ? c.json(r) : notFound(c); });
coreApi.post('/runs/:id/stop', async (c) => {
  const r = getRun(c.req.param('id'));
  if (!r) return notFound(c);
  if ((await body(c)).tree) await stopTree(r.rootRunId); else await stopRun(r.id);
  return c.json({ ok: true });
});
coreApi.get('/requests', (c) => c.json(listRequests(c.req.query('agentId') || undefined)));

// ---------- approvals, rules, pause ----------
coreApi.get('/approvals', (c) => c.json(listApprovals(c.req.query('status') || undefined)));
coreApi.post('/approvals/:id', async (c) => {
  const choice = str((await body(c)).choice, 10);
  if (!['once', 'session', 'always', 'deny'].includes(choice)) return bad(c, 'choice must be once, session, always or deny');
  const r = await resolveApproval(c.req.param('id'), choice as any, (agentId) => getAgent(agentId)?.profile ?? null, hermesRunIdOf);
  return r.ok ? c.json(r) : c.json(r, 409);
});

coreApi.get('/rules', (c) => c.json(listRules()));
coreApi.post('/rules', async (c) => {
  const b = await body(c);
  if (!str(b.tool, 80) || !['allow', 'ask', 'deny'].includes(b.effect)) return bad(c, 'A rule needs a tool and an effect.');
  // Without this, a rule meant for an agent that has just been deleted would be saved for every agent.
  if (b.agentId && !getAgent(str(b.agentId, 40))) return bad(c, 'That agent no longer exists.');
  const match = b.match && typeof b.match === 'object' ? Object.fromEntries(Object.entries(b.match).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k.slice(0, 40), String(v).slice(0, 200)])) : null;
  return c.json(addRule({ agentId: b.agentId ? str(b.agentId, 40) : null, tool: str(b.tool, 80), match: match && Object.keys(match).length ? match : null, effect: b.effect, note: str(b.note, 160), source: 'owner' }), 201);
});
coreApi.delete('/rules/:id', (c) => { deleteRule(c.req.param('id')); return c.json({ ok: true }); });

coreApi.get('/pause', (c) => c.json(pauseState()));
coreApi.post('/pause', async (c) => {
  const b = await body(c);
  await setPaused(!!b.paused, str(b.reason, 200) || null);
  if (b.paused && b.stopRunning) for (const r of activeRuns()) await stopRun(r.id, 'paused by you');
  if (!b.paused) {
    pump();
    await drainAllQueuedPrompts().catch((e) => log.warn('queue', `drain after resume failed: ${e?.message ?? e}`));
  }
  return c.json(pauseState());
});

// ---------- email drafts ----------
coreApi.get('/drafts/:id/preview', async (c) => { const p = await previewSend(c.req.param('id')); return p ? c.json(p) : notFound(c); });
coreApi.put('/drafts/:id', async (c) => {
  const b = await body(c);
  const r = saveDraft(c.req.param('id'), b.draft ?? {}, Number(b.version));
  return r.ok ? c.json(r.card) : c.json({ error: r.error }, r.status as any);
});
coreApi.post('/drafts/:id/send', async (c) => {
  const b = await body(c);
  // The owner approves one exact payload: the hash they reviewed must still be the draft's hash.
  const r = await sendDraft(c.req.param('id'), str(b.payloadHash, 80));
  return r.ok ? c.json({ card: r.card, replayed: r.replayed }) : c.json({ error: r.error, card: r.card ?? null }, r.status as any);
});
coreApi.post('/drafts/:id/discard', (c) => { const card = discardDraft(c.req.param('id')); return card ? c.json(card) : bad(c, 'This draft can no longer be discarded.', 409); });

// ---------- search, notifications ----------
coreApi.get('/search', (c) => {
  const q = (c.req.query('q') ?? '').trim();
  return c.json(q.length < 2 ? [] : searchRows(q, c.req.query('agentId') || undefined));
});
coreApi.get('/notifications', (c) => c.json(listNotifications()));
coreApi.post('/notifications/read', async (c) => { markNotificationsRead(strList((await body(c)).ids, 300)); return c.json({ ok: true }); });
