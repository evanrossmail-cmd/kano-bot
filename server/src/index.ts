import fs from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { getAgentCore, listAgentsCore, provisionAll, startAutoRoutes, stopAutoRoutes, setSecretEnvProvider, setToolSchemaProvider } from './agents.js';
import { ownerExists, sameOriginGuard } from './auth.js';
import { bridge } from './bridge/routes.js';
import { toolSchemasFor } from './bridge/registry.js';
import { ensureMainChat } from './chats.js';
import { releaseRun, startComputerWatcher } from './computer.js';
import { config, paths } from './config.js';
import { db, getSetting, setSetting } from './db.js';
import { recoverDrafts } from './drafts.js';
import { recoverExperiments } from './experiments.js';
import { initGroups } from './groups.js';
import { hermesInstalled } from './hermes/cli.js';
import { gateway, gatewayHealth } from './hermes/gateway.js';
import { registerHealthCheck } from './integrations.js';
import { desSelfTest } from './lib/des.js';
import { hub } from './lib/hub.js';
import { token } from './lib/ids.js';
import { log } from './lib/log.js';
import { honchoHealth, reconcileAgentFiles, renderAllFiles, syncHoncho, writeHonchoConfig } from './memory.js';
import { rebuildBrainIndex } from './brain.js';
import { hindsightService } from './hindsight/service.js';
import { startLibrarianScheduler, stopLibrarianScheduler } from './librarian/index.js';
import { migrateLegacyMemory } from './memory/migrate.js';
import { flushMemoryQueue } from './memory/orchestrator.js';
import { mcpRoute } from './mcp.js';
import { shutdownBrowser } from './browser.js';
import { shutdownMcpClients } from './mcp-client.js';
import { recoverMcpInteractive } from './mcp-interactive.js';
import { notify } from './notifications.js';
import { pauseState } from './policy.js';
import { brainApi } from './routes/brain.js';
import { contextApi } from './routes/context.js';
import { authApi, coreApi } from './routes/core.js';
import { devicesApi } from './routes/devices.js';
import { connectReturnApi, settingsApi } from './routes/settings.js';
import { slashApi } from './routes/slash.js';
import { versatilityApi } from './routes/versatility.js';
import { workApi } from './routes/work.js';
import { drainNextQueuedPrompt } from './prompt-queue.js';
import { emitRoutineEvent, routineHooksRoute } from './event-routines.js';
import { startRoutineWatcher, stopRoutineWatcher } from './routines.js';
import { askedText, onRunFinished, prepareShutdown, recoverRuns } from './runs.js';
import { startComposioPoller, stopComposioPoller } from './composio-poller.js';
import { recoverPlaybookRuns } from './playbooks.js';
import { shutdownSlashRunners } from './slash.js';
import { attachTerminal, stopAllTerminals } from './terminal.js';
import { migrateSecretsFromKeychain, secretEnvFor } from './vault.js';
import { ensureVaultInitialized, startVaultWatcher, stopVaultWatcher, syncVaultIndex } from './vault-notes.js';
import { attachVncRelay } from './vnc.js';
import { voiceApi } from './voice.js';
import { startWatcherEngine, stopWatcherEngine } from './watchers.js';
import { startProactiveEngine, stopProactiveEngine } from './proactive/pulse.js';
import { startLocalWatchers, stopLocalWatchers } from './proactive/local-watchers.js';
import { recoverStagedActions } from './proactive/staged.js';
import { requireOwner } from './auth.js';
import { setYourMacFirstEnableHook } from './your-mac.js';

if (!desSelfTest()) throw new Error('DES self-test failed');
if (!getSetting<string | null>('installId', null)) setSetting('installId', token(6));

setToolSchemaProvider(toolSchemasFor);
// The first Mac switched on gives every agent the your_mac_* tools.
setYourMacFirstEnableHook(() => { void provisionAll().catch((e: any) => log.warn('your-mac', `reprovision: ${e?.message ?? e}`)); });
setSecretEnvProvider(secretEnvFor);
registerHealthCheck('honcho', async () => { const h = await honchoHealth(); if (!h.ok) throw new Error(h.detail); return h.detail; });
initGroups();
try { ensureVaultInitialized(); } catch (e: any) { log.warn('brain', `vault init: ${e?.message ?? e}`); }

// A finished run gives up its hold on the computer, and anything the agent wrote to its own memory files is taken into the ledger.
onRunFinished.push((run) => releaseRun(run.id));
onRunFinished.push((run) => {
  const a = getAgentCore(run.agent_id);
  if (a) reconcileAgentFiles(a);
  if (run.status !== 'completed' && run.status !== 'failed') return;
  const failed = run.status === 'failed';
  const background = run.origin === 'routine' || run.origin === 'feed';
  // Background checks deliver their own result. A long quiet check must
  // neither echo the original prompt as a notification nor trigger more work.
  if (!background) {
    emitRoutineEvent('run_completed', {
      summary: `${a?.name ?? run.agent_id} run ${run.status}: ${askedText(run).slice(0, 120)}`,
      fields: { agentId: run.agent_id, status: run.status, origin: run.origin },
      payload: { runId: run.id, agentId: run.agent_id, status: run.status, output: String(run.output ?? '').slice(0, 2000), error: run.error ?? null },
    });
  }
  // The one notification a run sends: every failure, and finished work that took a while (>= 12s) or that nobody was
  // there to see. Requests between agents are answered to the agent that asked; an experiment reports once, at its end.
  if (run.origin === 'experiment') return;
  const durationMs = run.started_at && run.ended_at ? run.ended_at - run.started_at : 0;
  if (failed || (!background && run.depth === 0 && run.origin !== 'agent' && (durationMs >= 12_000 || !hub.online))) {
    notify({
      kind: background ? 'routine' : failed ? 'failed' : 'done',
      title: `${a?.name ?? 'Agent'} ${failed ? 'hit an error' : 'finished'}`,
      text: failed
        ? String(run.error || 'Run failed').slice(0, 240)
        : String(run.output || askedText(run) || 'Task completed.').replace(/\s+/g, ' ').trim().slice(0, 220),
      priority: failed ? 'high' : 'normal',
      agentId: run.agent_id,
      chatId: run.chat_id,
    });
  }
});
onRunFinished.push((run) => {
  if (run?.chat_id && run.status !== 'cancelled') {
    queueMicrotask(() => { drainNextQueuedPrompt(run.chat_id).catch((e) => log.warn('queue', `drain failed for ${run.chat_id}: ${e?.message ?? e}`)); });
  }
});

const app = new Hono();
// Every client reads `error` from a JSON answer; without this an unexpected failure is only "Internal Server Error".
app.onError((e: any, c) => {
  if (typeof e?.getResponse === 'function') return e.getResponse();
  log.error('http', `${c.req.method} ${c.req.path}: ${e?.stack ?? e}`);
  return c.json({ error: String(e?.message ?? e).slice(0, 500) }, 500);
});
const compressMiddleware = compress();

app.use('*', async (c, next) => {
  if (c.req.path === '/api/events') return next();
  return compressMiddleware(c, next);
});

app.use('*', async (c, next) => {
  await next();
  c.header('x-content-type-options', 'nosniff');
  c.header('referrer-policy', 'no-referrer');
  if (!c.res.headers.has('content-security-policy')) {
    c.header('x-frame-options', 'SAMEORIGIN');
    c.header('content-security-policy', "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' ws: wss: https://api.x.ai https://api.openai.com; frame-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
  }
});

/** Liveness for launchd and monitoring. Says nothing private. */
app.get('/api/health', async (c) => {
  const g = gateway.status();
  const hs = hindsightService.status();
  const ok = g.state === 'running' || g.state === 'external';
  return c.json({ ok, kano: 'up', hermesGateway: g.state, hindsight: hs.state, hermesInstalled: hermesInstalled(), setupNeeded: !ownerExists(), paused: pauseState().paused, version: config.version }, ok ? 200 : 503);
});

// The Hermes plugin's callbacks: loopback only, authenticated per profile. Not part of the browser API.
app.route('/bridge', bridge);
// Built-in Second Brain MCP server: authenticated via revocable Bearer tokens (not browser cookies).
app.route('/mcp', mcpRoute);
// Token-authenticated inbound webhooks for Event-Driven Routines (no browser cookie required).
app.route('/api/routines/hooks', routineHooksRoute);

app.use('/api/*', sameOriginGuard);
app.route('/api/auth', authApi);
app.route('/api/connections', connectReturnApi);
const voice = new Hono();
voice.use('*', requireOwner);
voice.route('/', voiceApi);
app.route('/api/voice', voice);
app.route('/api', coreApi);
app.route('/api', slashApi);
app.route('/api', workApi);
app.route('/api', brainApi);
app.route('/api', settingsApi);
app.route('/api', devicesApi);
app.route('/api', versatilityApi);
app.route('/api', contextApi);
app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

// The built web app.
const webDist = path.join(paths.repo, 'web', 'dist');
const indexHtmlPath = path.join(webDist, 'index.html');
let cachedIndexHtml: { mtimeMs: number; html: string } | null = null;
function readIndexHtml(): string | null {
  try {
    const st = fs.statSync(indexHtmlPath);
    if (!cachedIndexHtml || cachedIndexHtml.mtimeMs !== st.mtimeMs) {
      cachedIndexHtml = { mtimeMs: st.mtimeMs, html: fs.readFileSync(indexHtmlPath, 'utf8') };
    }
    return cachedIndexHtml.html;
  } catch {
    cachedIndexHtml = null;
    return null;
  }
}
if (fs.existsSync(indexHtmlPath)) {
  app.use('/assets/*', async (c, next) => {
    await next();
    if (c.res.status === 200) c.header('cache-control', 'public, max-age=31536000, immutable');
  });
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), webDist) || '.' }));
  app.get('*', (c) => {
    const html = readIndexHtml();
    if (!html) return c.text('The Kanto Bot web app has not been built yet. Run: npm run build', 503);
    c.header('cache-control', 'no-cache');
    return c.html(html);
  });
} else {
  app.get('*', (c) => c.text('The Kanto Bot web app has not been built yet. Run: npm run build', 503));
}

// Work only a running server drives. After a crash or a power cut it would otherwise show as running for ever.
shutdownSlashRunners();
recoverPlaybookRuns();

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  log.info('kano', `Kanto Bot ${config.version} listening on http://${config.host}:${info.port}${config.testMode ? ' (TEST MODE)' : ''}`);
});
attachVncRelay(server as unknown as Server);
attachTerminal(server as unknown as Server);

async function boot() {
  try {
    const count = await migrateSecretsFromKeychain();
    if (count > 0) log.info('kano', `verified ${count} secret(s) in headless-safe encrypted store`);
  } catch (e: any) {
    log.warn('kano', `secret migration check skipped: ${e?.message ?? e}`);
  }
  if (!hermesInstalled() && !config.externalGateway) {
    log.error('kano', 'Hermes is not installed. Run scripts/install-hermes.sh, then restart Kanto Bot. The app will open, but agents cannot work.');
  }
  // Hermes registers plugin tools at startup. Publish schemas before it snapshots them.
  for (const a of listAgentsCore()) { ensureMainChat(a.id); writeHonchoConfig(a); }
  try { await provisionAll(); } catch (e: any) { log.error('kano', `provisioning failed: ${e?.message ?? e}`); }
  await gateway.start();
  const healthy = await gateway.ready(config.externalGateway ? 5_000 : 90_000);
  if (!healthy) log.error('kano', 'The Hermes gateway is not answering. Agents cannot work until it is; see Settings → Runtime.');

  try { renderAllFiles(); } catch (e: any) { log.warn('kano', `memory files: ${e?.message ?? e}`); }
  try { rebuildBrainIndex(); } catch (e: any) { log.warn('brain', `index: ${e?.message ?? e}`); }
  if (healthy && !(await gatewayHealth())) await gateway.ready(30_000);

  // Start managed local Hindsight engine, Obsidian vault watcher & Librarian in background (never blocks chat startup)
  void (async () => {
    try {
      await hindsightService.start();
      const hsReady = await hindsightService.ready(25_000);
      if (hsReady) {
        await migrateLegacyMemory();
        await flushMemoryQueue({ retryAll: true });
      }
      await syncVaultIndex({ syncHindsight: hsReady });
      startVaultWatcher();
      startLibrarianScheduler();
      log.info('brain', `memory subsystem ready (hindsight=${hindsightService.status().state})`);
    } catch (e: any) {
      log.warn('brain', `memory boot warning: ${e?.message ?? e}`);
    }
  })();

  recoverDrafts();
  recoverStagedActions();
  recoverMcpInteractive();
  recoverExperiments();
  recoverRuns();
  startAutoRoutes();
  startRoutineWatcher();
  startWatcherEngine();
  startComposioPoller();
  startComputerWatcher();
  startProactiveEngine();
  startLocalWatchers();
  void syncHoncho();
  log.info('kano', `ready: ${listAgentsCore().length} agent(s), hermes gateway ${gateway.status().state}`);
}
void boot().catch((e) => log.error('kano', `boot failed: ${e?.stack ?? e}`));

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  log.info('kano', `${signal}: shutting down`);
  // Runs in progress stay alive inside Hermes only while its gateway lives; they are recorded so the next start resumes or settles them.
  prepareShutdown();
  shutdownSlashRunners();
  stopLocalWatchers();
  stopProactiveEngine();
  stopAutoRoutes();
  stopRoutineWatcher();
  stopWatcherEngine();
  stopComposioPoller();
  stopLibrarianScheduler();
  stopVaultWatcher();
  stopAllTerminals();
  shutdownMcpClients();
  shutdownBrowser();
  await Promise.race([
    new Promise<void>((resolve) => server.close(() => resolve())),
    new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
  ]);
  await Promise.allSettled([gateway.stop(), hindsightService.stop()]);
  try { db.close(); } catch { /* already closed */ }
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
// Test mode only: a test server never outlives the test process that started it.
const testParent = config.testMode ? Number(process.env.KANO_TEST_PARENT_PID) : 0;
if (testParent) setInterval(() => { try { process.kill(testParent, 0); } catch { void shutdown('test runner exited'); } }, 2000).unref();
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (e: any) => log.error('kano', `unhandled rejection: ${e?.stack ?? e}`));
