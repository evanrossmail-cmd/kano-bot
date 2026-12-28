import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { config, hermesBin, paths } from '../config.js';
import { hub } from '../lib/hub.js';
import { token } from '../lib/ids.js';
import { hardenRootConfig } from './profiles.js';
import { BoundedLog, log } from '../lib/log.js';
import { hermesEnv, hermesInstalled } from './cli.js';

/**
 * Supervises ONE Hermes gateway process for Kanto's HERMES_HOME. That single
 * process serves every agent profile (Hermes's multi-profile routing), ticks
 * cron for all of them, and hosts the API server Kanto talks to.
 *
 * The Kanto server is the gateway's process manager: `--external-supervisor`
 * tells Hermes to exit back to us on restarts instead of detaching.
 */
type State = 'starting' | 'running' | 'stopped' | 'error' | 'external';

const gatewayLog = new BoundedLog(path.join(paths.logs, 'hermes-gateway.log'));
let child: ChildProcess | null = null;
let state: State = 'stopped';
let detail: string | null = null;
let restarts = 0;
let stopping = false;
let backoff = 1000;
let healthTimer: NodeJS.Timeout | null = null;
let restartTimer: NodeJS.Timeout | null = null;

const envFile = path.join(paths.hermesHome, '.env');

/** Reads KEY=VALUE pairs from a Hermes .env file. */
export function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** Sets keys in a Hermes .env file, leaving every other line untouched. Null removes a key. */
export function patchEnvFile(file: string, patch: Record<string, string | null>) {
  let lines: string[] = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch { /* new file */ }
  const seen = new Set<string>();
  const next: string[] = [];
  for (const line of lines) {
    const key = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];
    if (key && key in patch) {
      seen.add(key);
      if (patch[key] !== null) next.push(`${key}=${patch[key]}`);
    } else next.push(line);
  }
  for (const [k, v] of Object.entries(patch)) if (!seen.has(k) && v !== null) next.push(`${k}=${v}`);
  const text = next.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, text.endsWith('\n') ? text : `${text}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

let cachedApiKey: { mtimeMs: number; key: string } | null = null;

/** The API server refuses to start without a key on the default profile; create one on first run. */
export function defaultApiKey(): string {
  try {
    const st = fs.statSync(envFile);
    if (cachedApiKey && cachedApiKey.mtimeMs === st.mtimeMs) return cachedApiKey.key;
    const existing = readEnvFile(envFile).API_SERVER_KEY;
    if (existing && existing.length >= 16) {
      cachedApiKey = { mtimeMs: st.mtimeMs, key: existing };
      return existing;
    }
  } catch { /* file does not exist yet */ }
  const key = token(32);
  fs.mkdirSync(paths.hermesHome, { recursive: true, mode: 0o700 });
  patchEnvFile(envFile, { API_SERVER_KEY: key, API_SERVER_PORT: String(config.hermesPort), API_SERVER_HOST: '127.0.0.1' });
  try { cachedApiKey = { mtimeMs: fs.statSync(envFile).mtimeMs, key }; } catch { cachedApiKey = null; }
  return key;
}

export async function gatewayHealth(timeoutMs = 4000): Promise<any | null> {
  try {
    const r = await fetch(`${config.hermesBase}/health/detailed`, { headers: { Authorization: `Bearer ${defaultApiKey()}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

function setState(next: State, why: string | null = null) {
  if (state === next && detail === why) return;
  state = next;
  detail = why;
  hub.emit({ type: 'changed', what: 'runtime' });
}

async function waitHealthy(ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await gatewayHealth(2500)) return true;
    if (!child && !config.externalGateway) return false;
    await new Promise((r) => setTimeout(r, 700));
  }
  return false;
}

function spawnGateway() {
  if (stopping) return;
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  defaultApiKey();
  patchEnvFile(envFile, { API_SERVER_PORT: String(config.hermesPort), API_SERVER_HOST: '127.0.0.1' });
  setState('starting');
  gatewayLog.write(`\n--- ${new Date().toISOString()} kano: starting hermes gateway (restart #${restarts}) ---\n`);
  const proc = spawn(hermesBin, ['gateway', 'run', '--replace', '--external-supervisor', '-v'], { env: hermesEnv(), cwd: paths.home, stdio: ['ignore', 'pipe', 'pipe'] });
  child = proc;
  proc.stdout?.on('data', (d) => gatewayLog.write(d));
  proc.stderr?.on('data', (d) => gatewayLog.write(d));
  proc.on('error', (e) => { log.error('hermes', `gateway failed to start: ${e.message}`); setState('error', e.message); });
  proc.on('exit', (code, signal) => {
    if (child === proc) child = null;
    if (stopping) { setState('stopped'); return; }
    restarts++;
    log.warn('hermes', `gateway exited (code ${code}, signal ${signal}); restarting in ${backoff}ms`);
    setState('error', `Gateway exited (code ${code ?? 'none'}${signal ? `, ${signal}` : ''}). Restarting.`);
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => { restartTimer = null; spawnGateway(); }, backoff);
    restartTimer.unref?.();
    backoff = Math.min(backoff * 2, 30_000);
  });
  void waitHealthy(90_000).then((ok) => {
    if (child !== proc) return;
    if (ok) { backoff = 1000; setState('running'); log.info('hermes', `gateway healthy on ${config.hermesBase} (pid ${proc.pid})`); }
    else setState('error', 'Gateway did not become healthy within 90 seconds. See logs/hermes-gateway.log.');
  });
}

export const gateway = {
  async start(): Promise<void> {
    stopping = false;
    if (config.externalGateway) {
      setState((await waitHealthy(30_000)) ? 'external' : 'error', 'KANO_EXTERNAL_GATEWAY is set; Kanto does not manage the gateway process.');
    } else if (!hermesInstalled()) {
      setState('error', `Hermes is not installed at ${hermesBin}. Run scripts/install-hermes.sh.`);
      return;
    } else {
      try { hardenRootConfig(); } catch (e: any) { log.warn('hermes', `could not write the root Hermes config: ${e?.message ?? e}`); }
      spawnGateway();
    }
    healthTimer ??= setInterval(async () => {
      if (stopping || state === 'starting') return;
      const ok = !!(await gatewayHealth());
      if (config.externalGateway) setState(ok ? 'external' : 'error', ok ? detail : 'External gateway is not answering.');
      else if (child && ok && state !== 'running') setState('running');
      else if (child && !ok && state === 'running') setState('error', 'Gateway is not answering health checks.');
    }, 15_000);
    healthTimer.unref?.();
  },

  /** Resolves once the gateway answers, or false after the timeout. */
  ready: (ms = 90_000) => waitHealthy(ms),

  async stop(): Promise<void> {
    stopping = true;
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (healthTimer) { clearInterval(healthTimer); healthTimer = null; }
    const proc = child;
    if (!proc) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 20_000);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
      try { proc.kill('SIGTERM'); } catch { clearTimeout(t); resolve(); }
    });
  },

  /** Restart to pick up changes Hermes only reads at process start. */
  async restart(reason: string): Promise<boolean> {
    if (config.externalGateway) return false;
    log.info('hermes', `restarting gateway: ${reason}`);
    await this.stop();
    stopping = false;
    backoff = 1000;
    spawnGateway();
    return waitHealthy(90_000);
  },

  status: () => ({ state, detail, pid: child?.pid ?? null, restarts, supervised: !config.externalGateway }),
  logTail: (n?: number) => gatewayLog.tail(n),
};

// ---------- asking the gateway to re-read profiles now ----------
/**
 * Hermes re-reads a profile's config when its files change, but only on a
 * 30-second watcher. Its own CLI nudges the running gateway over a local
 * control socket ("rescan-profiles") after creating a profile; Kanto sends the
 * same verb after it changes a profile, so a message sent straight after an
 * agent is edited runs with the new settings. If the verb is not answered,
 * Kanto simply waits out the watcher interval instead.
 */
function controlSocketPath(): string | null {
  const direct = path.join(paths.hermesHome, 'gateway.sock');
  if (fs.existsSync(direct)) return direct;
  try {
    const target = fs.readFileSync(path.join(paths.hermesHome, 'gateway.sock.path'), 'utf8').trim();
    return target && fs.existsSync(target) ? target : null;
  } catch { return null; }
}

function controlVerb(verb: string, params?: Record<string, unknown>, timeoutMs = 30_000): Promise<Record<string, any> | null> {
  const sockPath = controlSocketPath();
  if (!sockPath) return Promise.resolve(null);
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = (v: Record<string, any> | null) => { if (!done) { done = true; clearTimeout(t); sock.destroy(); resolve(v); } };
    const sock = net.createConnection(sockPath);
    const t = setTimeout(() => finish(null), timeoutMs);
    sock.on('connect', () => sock.write(JSON.stringify({ verb, id: 1, protocol: 1, ...(params ? { params } : {}) }) + '\n'));
    sock.setEncoding('utf8').on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      try { const j = JSON.parse(buf.slice(0, nl)); finish(j?.ok === true && j.result && typeof j.result === 'object' ? j.result : null); } catch { finish(null); }
    });
    sock.on('error', () => finish(null));
    sock.on('close', () => finish(null));
  });
}

const WATCHER_INTERVAL_MS = 32_000;
const settling = new Map<string, Promise<void>>();

/** Call after changing a profile's files. Resolves when the gateway is serving the new settings. */
export function profileChanged(profile: string): Promise<void> {
  const p = (async () => {
    if (state !== 'running' && state !== 'external') return; // a gateway that is not up yet reads fresh files when it starts
    const r = await controlVerb('rescan-profiles');
    const seen = !!r && [...(r.rescanned ?? []), ...(r.added ?? []), ...(r.served_profiles ?? [])].includes(profile);
    // A rescan re-reads config and credentials but not plugins; the bridge plugin (Kanto's tools) needs Hermes's own reload verb.
    const p2 = await controlVerb('reload-plugins', { home: path.join(paths.hermesHome, 'profiles', profile) });
    if (seen && p2?.reloaded !== false && p2) return;
    log.info('hermes', `profile ${profile}: gateway did not confirm an immediate rescan; waiting for its ${WATCHER_INTERVAL_MS / 1000}s watcher`);
    await new Promise((res) => setTimeout(res, WATCHER_INTERVAL_MS));
  })().finally(() => { if (settling.get(profile) === p) settling.delete(profile); });
  settling.set(profile, p);
  return p;
}
/** Runs wait on this so they never start against a profile the gateway has not re-read yet. */
export const profileSettled = (profile: string): Promise<void> => settling.get(profile) ?? Promise.resolve();
