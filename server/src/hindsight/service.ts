import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, hindsightBin, paths } from '../config.js';
import { db, getSetting, now, setSetting } from '../db.js';
import { hub } from '../lib/hub.js';
import { keychain } from '../lib/keychain.js';
import { log } from '../lib/log.js';
import type { HindsightMode, HindsightRuntimeStatus, HindsightSettings } from '../memory/types.js';

export const HINDSIGHT_LLM_KEY_ACCOUNT = 'env/shared/HINDSIGHT_API_LLM_API_KEY';
export const HINDSIGHT_REMOTE_TOKEN_ACCOUNT = 'env/shared/HINDSIGHT_API_KEY';

const SETTINGS_KEY = 'hindsight.settings';

const DEFAULT_SETTINGS: HindsightSettings = {
  mode: 'local',
  remoteUrl: '',
  llmProvider: detectDefaultLlmProvider(),
  llmModel: '',
  llmBaseUrl: '',
  retainModel: '',
  autoRetain: true,
  autoRecall: true,
  defaultTokenBudget: 1600,
  maxInjectedMemories: 12,
  librarianIntervalMinutes: 60,
  librarianEventDriven: true,
  exclusions: [],
  vaultPath: '',
  conversationRetentionDays: 0,
};

function detectDefaultLlmProvider(): string {
  if (fs.existsSync(path.join(os.homedir(), '.codex', 'auth.json'))) return 'openai-codex';
  return 'openai';
}

export function hindsightInstalled(): boolean {
  try {
    return fs.existsSync(hindsightBin) && fs.statSync(hindsightBin).isFile();
  } catch {
    return false;
  }
}

export function getHindsightSettings(): HindsightSettings {
  const saved = getSetting<Partial<HindsightSettings>>(SETTINGS_KEY, {});
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    exclusions: Array.isArray(saved.exclusions) ? saved.exclusions.filter((x) => typeof x === 'string') : DEFAULT_SETTINGS.exclusions,
  };
}

export function updateHindsightSettings(patch: Partial<HindsightSettings>): HindsightSettings {
  const cur = getHindsightSettings();
  const next: HindsightSettings = {
    ...cur,
    ...patch,
    defaultTokenBudget: Math.max(256, Math.min(8192, Number(patch.defaultTokenBudget ?? cur.defaultTokenBudget) || 1600)),
    maxInjectedMemories: Math.max(1, Math.min(40, Number(patch.maxInjectedMemories ?? cur.maxInjectedMemories) || 12)),
    librarianIntervalMinutes: Math.max(0, Math.min(1440, Number(patch.librarianIntervalMinutes ?? cur.librarianIntervalMinutes) || 0)),
    conversationRetentionDays: Math.max(0, Math.min(3650, Number(patch.conversationRetentionDays ?? cur.conversationRetentionDays) || 0)),
    exclusions: Array.isArray(patch.exclusions)
      ? [...new Set(patch.exclusions.map((s) => String(s).trim()).filter(Boolean))].slice(0, 100)
      : cur.exclusions,
  };
  setSetting(SETTINGS_KEY, next);
  hub.emit({ type: 'changed', what: 'brain' });
  return next;
}

export function activeHindsightUrl(settings = getHindsightSettings()): string {
  if (settings.mode === 'cloud') {
    return (settings.remoteUrl.trim() || 'https://api.hindsight.vectorize.io').replace(/\/$/, '');
  }
  if (settings.mode === 'remote' && settings.remoteUrl.trim()) {
    return settings.remoteUrl.trim().replace(/\/$/, '');
  }
  return config.hindsightBase;
}

function queueDepth(): number {
  try {
    const r = db.prepare('SELECT COUNT(*) AS n FROM memory_queue').get() as { n: number };
    return Number(r?.n ?? 0);
  } catch {
    return 0;
  }
}

async function resolveLlmApiKey(provider: string): Promise<string | null> {
  const direct = await keychain.get(HINDSIGHT_LLM_KEY_ACCOUNT);
  if (direct) return direct;
  const fallbackMap: Record<string, string[]> = {
    openai: ['env/shared/OPENAI_API_KEY'],
    'openai-responses': ['env/shared/OPENAI_API_KEY'],
    anthropic: ['env/shared/ANTHROPIC_API_KEY'],
    gemini: ['env/shared/GEMINI_API_KEY', 'env/shared/GOOGLE_API_KEY'],
    openrouter: ['env/shared/OPENROUTER_API_KEY'],
    groq: ['env/shared/GROQ_API_KEY'],
  };
  for (const acct of fallbackMap[provider] ?? []) {
    const v = await keychain.get(acct);
    if (v) return v;
  }
  return null;
}

export async function resolveRemoteApiKey(): Promise<string | null> {
  return keychain.get(HINDSIGHT_REMOTE_TOKEN_ACCOUNT);
}

/**
 * Managed local Hindsight sidecar supervisor.
 *
 * Mirrors server/src/hermes/gateway.ts:
 * - Binds strictly to 127.0.0.1 (never exposed externally)
 * - Uses hindsight-api-slim with local ONNX embeddings/reranker & embedded pg0
 * - Auto-restarts with exponential backoff if it crashes
 * - Degrades gracefully without blocking ordinary Kano chats
 */
class HindsightService {
  private child: ChildProcess | null = null;
  private state: HindsightRuntimeStatus['state'] = 'stopped';
  private detail = 'Not started';
  private version: string | null = null;
  private startedAt: number | null = null;
  private lastHealthAt: number | null = null;
  private restarts = 0;
  private stopping = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private installing = false;

  status(): HindsightRuntimeStatus {
    const settings = getHindsightSettings();
    const url = activeHindsightUrl(settings);
    const depth = queueDepth();
    let failed = 0;
    try {
      const r = db.prepare('SELECT COUNT(*) AS n FROM memory_queue WHERE attempts >= 10').get() as { n: number } | undefined;
      failed = Number(r?.n ?? 0);
    } catch { /* ignore */ }
    return {
      mode: settings.mode,
      state: this.state,
      installed: hindsightInstalled(),
      url,
      baseUrl: url,
      version: this.version,
      detail: this.detail,
      pid: this.child?.pid ?? null,
      startedAt: this.startedAt,
      lastHealthAt: this.lastHealthAt,
      restarts: this.restarts,
      queueDepth: depth,
      queuePending: Math.max(0, depth - failed),
      queueFailed: failed,
    };
  }

  private setState(state: HindsightRuntimeStatus['state'], detail: string) {
    const prev = this.state;
    this.state = state;
    this.detail = detail;
    if (prev !== state) hub.emit({ type: 'changed', what: 'brain' });
  }

  async checkHealth(timeoutMs = 3_000): Promise<{ ok: boolean; version?: string | null; detail: string }> {
    const settings = getHindsightSettings();
    if (settings.mode === 'disabled') {
      this.setState('disabled', 'Long-term Hindsight memory is disabled; using local SQLite fallback.');
      return { ok: false, detail: this.detail };
    }
    const base = activeHindsightUrl(settings);
    const token = settings.mode === 'local' ? null : await resolveRemoteApiKey();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;

    try {
      const res = await fetch(`${base}/health`, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        this.setState('degraded', `Hindsight returned HTTP ${res.status}`);
        return { ok: false, detail: this.detail };
      }
      await res.body?.cancel();
      let version: string | null = this.version;
      try {
        const vRes = await fetch(`${base}/version`, { headers, signal: AbortSignal.timeout(2_000) });
        if (vRes.ok) {
          const j = (await vRes.json()) as any;
          version = j?.api_version ?? j?.version ?? version;
        }
      } catch { /* optional */ }
      this.version = version;
      this.lastHealthAt = now();
      if (settings.mode !== 'local' || config.externalHindsight) {
        this.setState('external', `Connected to ${base}`);
      } else {
        this.setState('running', version ? `Running locally (v${version})` : 'Running locally');
      }
      return { ok: true, version, detail: this.detail };
    } catch (e: any) {
      const reason = e?.cause?.code ?? e?.name ?? 'unreachable';
      if (this.state !== 'starting') {
        this.setState('unavailable', `Hindsight unreachable (${reason}) — chats continue with local fallback.`);
      }
      return { ok: false, detail: this.detail };
    }
  }

  async start(): Promise<void> {
    const settings = getHindsightSettings();
    this.stopping = false;

    if (this.healthTimer) { clearInterval(this.healthTimer); this.healthTimer = null; }
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }

    if (settings.mode === 'disabled') {
      this.setState('disabled', 'Hindsight disabled in settings.');
      return;
    }

    if (settings.mode !== 'local' || config.externalHindsight || config.testMode) {
      if (config.testMode && !process.env.KANO_TEST_HINDSIGHT_LIVE) {
        this.setState('disabled', 'Test mode uses SQLite fallback unless KANO_TEST_HINDSIGHT_LIVE=1.');
        return;
      }
      await this.checkHealth(4_000);
      this.startHealthLoop();
      return;
    }

    // Check if an already-running loopback Hindsight instance is answering on our port.
    const existing = await this.checkHealth(1_500);
    if (existing.ok) {
      this.startHealthLoop();
      return;
    }

    if (!hindsightInstalled()) {
      this.setState('unavailable', 'Hindsight is not installed yet. Click Install or run scripts/kano-hindsight-setup.sh.');
      return;
    }

    if (this.child) return;

    await this.spawnLocal(settings);
    this.startHealthLoop();
  }

  private async spawnLocal(settings: HindsightSettings): Promise<void> {
    this.setState('starting', 'Starting local Hindsight engine...');
    fs.mkdirSync(paths.hindsightData, { recursive: true, mode: 0o700 });
    fs.mkdirSync(paths.hindsightPg0, { recursive: true, mode: 0o700 });

    const llmKey = await resolveLlmApiKey(settings.llmProvider);
    const baseEnv: Record<string, string> = {
      HOME: os.homedir(),
      USER: process.env.USER ?? '',
      PATH: `${path.join(paths.hindsightVenv, 'bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      HINDSIGHT_API_HOST: '127.0.0.1',
      HINDSIGHT_API_PORT: String(config.hindsightPort),
      HINDSIGHT_API_DATABASE_URL: 'pg0',
      PG0_DATA_DIR: paths.hindsightPg0,
      HINDSIGHT_API_EMBEDDINGS_PROVIDER: 'onnx',
      HINDSIGHT_API_RERANKER_PROVIDER: 'rrf',
      HINDSIGHT_API_EMBEDDINGS_ONNX_CPU_MEM_ARENA: 'false',
      HINDSIGHT_API_LLM_PROVIDER: settings.llmProvider || 'openai',
      HINDSIGHT_API_LOG_LEVEL: 'warning',
      HINDSIGHT_API_WORKERS: '1',
    };
    if (settings.llmModel.trim()) baseEnv.HINDSIGHT_API_LLM_MODEL = settings.llmModel.trim();
    if (settings.llmBaseUrl.trim()) baseEnv.HINDSIGHT_API_LLM_BASE_URL = settings.llmBaseUrl.trim();
    if (settings.retainModel.trim()) baseEnv.HINDSIGHT_API_RETAIN_LLM_MODEL = settings.retainModel.trim();
    if (llmKey) baseEnv.HINDSIGHT_API_LLM_API_KEY = llmKey;
    if (process.env.CODEX_HOME) baseEnv.CODEX_HOME = process.env.CODEX_HOME;

    const logFile = path.join(paths.logs, 'hindsight.log');
    const out = fs.createWriteStream(logFile, { flags: 'a', mode: 0o600 });
    out.on('error', (e) => log.warn('hindsight', `log file: ${e.message}`)); // e.g. a full disk must not take Kano down

    const child = spawn(
      hindsightBin,
      ['--host', '127.0.0.1', '--port', String(config.hindsightPort), '--no-access-log'],
      {
        cwd: paths.hindsightData,
        env: baseEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    this.startedAt = now();

    child.stdout?.pipe(out);
    child.stderr?.pipe(out);

    child.on('error', (err) => {
      log.error('hindsight', `spawn error: ${err.message}`);
      this.child = null;
      this.setState('unavailable', `Failed to launch Hindsight: ${err.message}`);
    });

    child.on('exit', (code, signal) => {
      out.end();
      const wasChild = this.child === child;
      if (wasChild) this.child = null;
      if (this.stopping) {
        this.setState('stopped', 'Stopped');
        return;
      }
      log.warn('hindsight', `exited (code=${code}, signal=${signal})`);
      this.setState('unavailable', `Hindsight stopped unexpectedly (exit ${code ?? signal ?? 'unknown'}).`);
      // Only crashes close together count towards giving up.
      if (this.startedAt && now() - this.startedAt > 10 * 60_000) this.restarts = 0;
      this.restarts += 1;
      const delayMs = Math.min(30_000, 1_500 * Math.pow(2, Math.min(this.restarts - 1, 4)));
      if (!this.restartTimer && this.restarts <= 8) {
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (!this.stopping) void this.start();
        }, delayMs);
        this.restartTimer.unref();
      }
    });

    log.info('hindsight', `spawned local hindsight-api pid=${child.pid} on 127.0.0.1:${config.hindsightPort} (provider=${baseEnv.HINDSIGHT_API_LLM_PROVIDER})`);
  }

  private startHealthLoop() {
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = setInterval(() => {
      if (!this.stopping) void this.checkHealth(3_000);
    }, 15_000);
    this.healthTimer.unref();
  }

  async ready(timeoutMs = 45_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const h = await this.checkHealth(2_000);
      if (h.ok) return true;
      if (this.state === 'disabled' || (!this.child && getHindsightSettings().mode === 'local' && !config.externalHindsight)) {
        return false;
      }
      await new Promise((r) => setTimeout(r, 750));
    }
    return false;
  }

  async restart(): Promise<HindsightRuntimeStatus> {
    this.restarts = 0;
    await this.stop();
    await this.start();
    await this.ready(25_000);
    return this.status();
  }

  async installLocal(): Promise<{ ok: boolean; output: string }> {
    if (this.installing) return { ok: false, output: 'Installation is already in progress.' };
    this.installing = true;
    this.setState('starting', 'Installing Hindsight engine into ~/.kanobot/hindsight-venv...');
    const script = path.join(paths.repo, 'scripts', 'kano-hindsight-setup.sh');
    try {
      const out = await new Promise<{ code: number; text: string }>((resolve) => {
        const p = spawn('bash', [script], { cwd: paths.repo, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
        let buf = '';
        p.stdout?.setEncoding('utf8').on('data', (d) => { buf += d; });
        p.stderr?.setEncoding('utf8').on('data', (d) => { buf += d; });
        p.on('close', (code) => resolve({ code: code ?? 1, text: buf.slice(-4000) }));
        p.on('error', (err) => resolve({ code: 1, text: err.message }));
      });
      if (out.code !== 0) {
        this.setState('unavailable', 'Hindsight installation failed. See logs.');
        return { ok: false, output: out.text };
      }
      await this.start();
      await this.ready(30_000);
      return { ok: true, output: out.text };
    } finally {
      this.installing = false;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.healthTimer) { clearInterval(this.healthTimer); this.healthTimer = null; }
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    const child = this.child;
    if (!child) {
      this.setState('stopped', 'Stopped');
      return;
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* exited */ }
        finish();
      }, 10_000);
      killTimer.unref();
      child.once('exit', () => { clearTimeout(killTimer); finish(); });
      try { child.kill('SIGTERM'); } catch { clearTimeout(killTimer); finish(); }
    });
    this.child = null;
    this.setState('stopped', 'Stopped');
  }
}

export const hindsightService = new HindsightService();
