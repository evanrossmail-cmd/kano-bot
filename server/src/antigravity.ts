import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';
import { deleteSettingsByPrefix, getSetting, setSetting } from './db.js';
import { profileDir } from './hermes/client.js';
import { readEnvFile } from './hermes/gateway.js';
import { workspaceDir } from './hermes/profiles.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import type { ModelProviderOAuthFlow } from './types.js';

/**
 * Official Google Antigravity CLI (`agy`) runtime adapter.
 *
 * Uses only documented, sanctioned `agy` commands:
 *   - `agy login --status` / `agy login --no-browser` / `agy logout`
 *   - `agy models`
 *   - `agy --output-format stream-json --model <id> [--conversation <id>] --print=<prompt>`
 */

export const ANTIGRAVITY_SLUG = 'antigravity';
export const ANTIGRAVITY_NAME = 'Google Antigravity';

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
const stripAnsi = (s: string) => s.replace(ANSI_RE, '').replace(/\r/g, '\n');

/** Where the CLI is. KANO_AGY_BIN, when set, is the only place looked, so an install can be pointed at one binary or at none. */
export function findAgyBin(): string | null {
  const only = process.env.KANO_AGY_BIN;
  const candidates = only ? [only] : [
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ];
  for (const p of candidates) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch { /* try next */ }
  }
  if (only) return null;
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const p = path.join(dir, 'agy');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch { /* try next */ }
  }
  return null;
}

function agyEnv(): NodeJS.ProcessEnv {
  const home = os.homedir();
  const basePath = process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin';
  const extraPaths = [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const mergedPath = [...extraPaths, ...basePath.split(path.delimiter)].filter((v, i, a) => v && a.indexOf(v) === i).join(path.delimiter);
  return {
    ...process.env,
    HOME: home,
    PATH: mergedPath,
    NO_COLOR: '1',
    CI: '1',
  };
}

function runAgy(args: string[], timeoutMs = 20_000): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = findAgyBin();
  if (!bin) return Promise.resolve({ code: 127, stdout: '', stderr: 'Antigravity CLI (agy) is not installed on this host.' });
  return new Promise((resolve) => {
    execFile(bin, args, { env: agyEnv(), cwd: os.homedir(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

export interface AntigravityStatus {
  installed: boolean;
  binPath: string | null;
  authenticated: boolean;
  account: string | null;
  detail: string | null;
}

let statusCache: { at: number; value: AntigravityStatus } | null = null;
let modelsCache: { at: number; value: AntigravityModel[] } | null = null;

export interface AntigravityModel {
  id: string;
  label: string;
}

/** A status check under way. Several screens ask at once, and each check starts a process. */
let statusCheck: Promise<AntigravityStatus> | null = null;

export function forgetAntigravityCache() {
  statusCache = null;
  modelsCache = null;
  statusCheck = null; // its answer may predate the sign-in or sign-out that caused this
}

export function parseAgyLoginStatus(code: number, stdout: string, stderr: string): { authenticated: boolean; account: string | null; detail: string | null } {
  const clean = stripAnsi(`${stdout}\n${stderr}`).trim();
  if (code === 0) {
    const email = clean.match(/([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i)?.[1] ?? null;
    return { authenticated: true, account: email, detail: clean || 'Signed in' };
  }
  return { authenticated: false, account: null, detail: clean || 'Not signed in' };
}

export function parseAgyModelsOutput(raw: string): AntigravityModel[] {
  const clean = stripAnsi(raw);
  const out: AntigravityModel[] = [];
  const seen = new Set<string>();
  for (const rawLine of clean.split('\n')) {
    const line = rawLine.trim();
    if (!line || /fetching available models/i.test(line)) continue;
    // Interactive TTY output aligns columns with 2+ spaces; piped output separates id and label with a single tab.
    const m = line.match(/^([a-z0-9][a-z0-9._-]{2,80})(?:\s*\t\s*|\s{2,})(.+)$/i);
    if (!m) continue;
    const id = m[1].trim();
    const label = m[2].trim();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label });
  }
  return out;
}

export function parseAgyLoginUrl(raw: string): string | null {
  const clean = stripAnsi(raw);
  const m = clean.match(/https:\/\/accounts\.google\.com\/[^\s<>)"'`]+/i)
    ?? clean.match(/https:\/\/[^\s<>)"'`]+/i);
  return m ? m[0].replace(/[.,;:!?]+$/, '') : null;
}

export function antigravityStatus(refresh = false): Promise<AntigravityStatus> {
  if (!refresh && statusCache && Date.now() - statusCache.at < 15_000) return Promise.resolve(statusCache.value);
  if (statusCheck) return statusCheck;
  const check = readAntigravityStatus().then((value) => {
    if (statusCheck === check) { statusCache = { at: Date.now(), value }; statusCheck = null; }
    return value;
  });
  statusCheck = check;
  return check;
}

async function readAntigravityStatus(): Promise<AntigravityStatus> {
  const binPath = findAgyBin();
  if (!binPath) {
    return {
      installed: false,
      binPath: null,
      authenticated: false,
      account: null,
      detail: 'Install the Antigravity CLI (agy) on the host Mac, then sign in with Google here.',
    };
  }
  const res = await runAgy(['login', '--status'], 12_000);
  const parsed = parseAgyLoginStatus(res.code, res.stdout, res.stderr);
  return {
    installed: true,
    binPath,
    authenticated: parsed.authenticated,
    account: parsed.account,
    detail: parsed.detail,
  };
}

export async function antigravityModels(refresh = false): Promise<AntigravityModel[]> {
  if (!refresh && modelsCache && Date.now() - modelsCache.at < 5 * 60_000) return modelsCache.value;
  const justChecked = !!statusCache && Date.now() - statusCache.at < 2_000;
  const st = await antigravityStatus(refresh && !justChecked);
  if (!st.installed || !st.authenticated) return [];
  const res = await runAgy(['models'], 25_000);
  if (res.code !== 0) {
    log.warn('antigravity', `agy models failed (${res.code}): ${stripAnsi(res.stderr || res.stdout).slice(0, 200)}`);
    return modelsCache?.value ?? [];
  }
  const parsed = parseAgyModelsOutput(res.stdout);
  if (!parsed.length && res.stdout.trim()) {
    log.warn('antigravity', `agy models returned output that could not be parsed: ${stripAnsi(res.stdout).slice(0, 200)}`);
  }
  if (parsed.length) modelsCache = { at: Date.now(), value: parsed };
  return parsed.length ? parsed : (modelsCache?.value ?? []);
}

// ---------- In-app OAuth login (`agy login --no-browser`) ----------

interface LoginRecord {
  flow: ModelProviderOAuthFlow;
  child: ChildProcess | null;
  timer: NodeJS.Timeout | null;
  output: string;
  waiters: Set<() => void>;
}

let activeLogin: LoginRecord | null = null;
const LOGIN_TIMEOUT_MS = 5 * 60_000;

function notifyLoginWaiters(rec: LoginRecord) {
  for (const fn of rec.waiters) fn();
  rec.waiters.clear();
}

function cleanupLoginProcess(rec: LoginRecord) {
  if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
  if (rec.child && !rec.child.killed) {
    try { rec.child.kill('SIGTERM'); } catch { /* ignore */ }
  }
  rec.child = null;
}

export function getAntigravityLoginFlow(): ModelProviderOAuthFlow | null {
  return activeLogin ? { ...activeLogin.flow } : null;
}

export async function startAntigravityLogin(onSuccess?: () => Promise<void>): Promise<ModelProviderOAuthFlow> {
  const bin = findAgyBin();
  if (!bin) {
    throw new Error('Antigravity CLI (agy) is not installed on the host Mac yet.');
  }
  if (activeLogin) {
    cleanupLoginProcess(activeLogin);
    activeLogin = null;
  }

  const rec: LoginRecord = {
    flow: {
      id: newId('agyoauth'),
      slug: ANTIGRAVITY_SLUG,
      status: 'starting',
      verificationUrl: null,
      userCode: null,
      requiresCodeInput: true,
      message: 'Starting Google Antigravity sign-in…',
      startedAt: Date.now(),
      finishedAt: null,
    },
    child: null,
    timer: null,
    output: '',
    waiters: new Set(),
  };
  activeLogin = rec;

  const child = spawn(bin, ['login', '--no-browser'], {
    env: agyEnv(),
    cwd: os.homedir(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  rec.child = child;

  const onChunk = (chunk: string) => {
    rec.output = (rec.output + chunk).slice(-16_000);
    const url = parseAgyLoginUrl(rec.output);
    // A chunk can end in the middle of the address, so the latest reading replaces an earlier one.
    if (url && url !== rec.flow.verificationUrl && (rec.flow.status === 'starting' || rec.flow.status === 'waiting')) {
      rec.flow.verificationUrl = url;
      rec.flow.status = 'waiting';
      rec.flow.message = 'Open the Google sign-in link, approve access, then paste the authorization code (or callback URL) below.';
      notifyLoginWaiters(rec);
    }
  };

  child.stdout?.setEncoding('utf8').on('data', onChunk);
  child.stderr?.setEncoding('utf8').on('data', onChunk);

  child.on('error', (err) => {
    if (rec.flow.status === 'cancelled') return;
    rec.flow.status = 'failed';
    rec.flow.message = `Could not start agy login: ${err.message}`;
    rec.flow.finishedAt = Date.now();
    cleanupLoginProcess(rec);
    notifyLoginWaiters(rec);
  });

  child.on('close', async (code) => {
    if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
    rec.child = null;
    if (rec.flow.finishedAt) { // cancelled, timed out or never started: that already says why it ended
      notifyLoginWaiters(rec);
      return;
    }
    if (code === 0) {
      forgetAntigravityCache();
      const st = await antigravityStatus(true);
      await onSuccess?.();
      rec.flow.status = 'succeeded';
      rec.flow.message = st.account
        ? `Signed in to Google Antigravity as ${st.account}.`
        : 'Google Antigravity is connected and ready.';
      rec.flow.finishedAt = Date.now();
    } else {
      const lines = stripAnsi(rec.output).split('\n').map((l) => l.trim()).filter(Boolean);
      const errLine = [...lines].reverse().find((l) => /error|failed|invalid|expired|cancel/i.test(l));
      rec.flow.status = 'failed';
      rec.flow.message = errLine || `Sign-in exited with code ${code ?? 1}.`;
      rec.flow.finishedAt = Date.now();
    }
    notifyLoginWaiters(rec);
  });

  rec.timer = setTimeout(() => {
    if (rec.flow.status === 'starting' || rec.flow.status === 'waiting') {
      rec.flow.status = 'failed';
      rec.flow.message = 'Sign-in timed out after 5 minutes. Start again to get a fresh link.';
      rec.flow.finishedAt = Date.now();
      cleanupLoginProcess(rec);
      notifyLoginWaiters(rec);
    }
  }, LOGIN_TIMEOUT_MS);

  await new Promise<void>((resolve) => {
    if (rec.flow.verificationUrl || rec.flow.status === 'succeeded' || rec.flow.status === 'failed') {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(t);
      rec.waiters.delete(done);
      resolve();
    };
    const t = setTimeout(done, 6000);
    rec.waiters.add(done);
  });

  return { ...rec.flow };
}

export async function submitAntigravityLoginCode(codeOrUrl: string): Promise<ModelProviderOAuthFlow> {
  const rec = activeLogin;
  if (!rec || !rec.child || !rec.child.stdin || (rec.flow.status !== 'starting' && rec.flow.status !== 'waiting')) {
    throw new Error('No Antigravity sign-in is waiting for a code. Click Sign in first.');
  }
  const trimmed = codeOrUrl.trim();
  if (!trimmed) throw new Error('Paste the authorization code or callback URL.');

  rec.flow.message = 'Completing Google Antigravity sign-in…';
  rec.child.stdin.on('error', () => { /* it ended first; its exit is reported in the flow */ });
  rec.child.stdin.write(`${trimmed}\n`);
  rec.child.stdin.end();

  await new Promise<void>((resolve) => {
    if (rec.flow.status === 'succeeded' || rec.flow.status === 'failed' || rec.flow.status === 'cancelled') {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(t);
      rec.waiters.delete(done);
      resolve();
    };
    const t = setTimeout(done, 15_000);
    rec.waiters.add(done);
  });

  return { ...rec.flow };
}

export function cancelAntigravityLogin(): { ok: boolean } {
  if (!activeLogin) return { ok: true };
  activeLogin.flow.status = 'cancelled';
  activeLogin.flow.message = 'Sign-in cancelled.';
  activeLogin.flow.finishedAt = Date.now();
  cleanupLoginProcess(activeLogin);
  activeLogin = null;
  return { ok: true };
}

export async function logoutAntigravity(): Promise<void> {
  cancelAntigravityLogin();
  if (findAgyBin()) {
    await runAgy(['logout'], 15_000);
  }
  forgetAntigravityCache();
}

// ---------- Workspace MCP bridge config (`.agents/mcp_config.json`) ----------

const EAGER_KANO_TOOLS = [
  'list_agents',
  'ask_agent',
  'create_automation',
  'list_automations',
  'kano_diagnostics',
  'kano_settings',
  'propose_settings_change',
  'list_routines',
  'inspect_routine',
  'manage_routine',
  'remember_fact',
  'recall_facts',
  'brain_recall',
  'show_briefing',
  'show_cards',
  'show_artifact',
  'draft_email',
  'save_document',
  'send_notification',
  'vault_read',
  'vault_write',
  'clarify',
  'react_with_emoji',
];

/** Unique MCP server name per Kanto agent profile so concurrent workspaces never collide. */
export function antigravityMcpServerName(profile: string): string {
  const safe = profile.toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/^_+|_+$/g, '') || 'agent';
  return `kano_${safe}`;
}

/** Strips Antigravity's MCP server prefix (`mcp_<server>_` or `<server>/`) for friendly tool labels. */
export function normalizeAgyToolName(name: string, mcpServerName?: string | null): string {
  if (!name) return 'tool';
  if (mcpServerName) {
    const eagerPrefix = `mcp_${mcpServerName}_`;
    if (name.startsWith(eagerPrefix)) return name.slice(eagerPrefix.length);
    const slashPrefix = `${mcpServerName}/`;
    if (name.startsWith(slashPrefix)) return name.slice(slashPrefix.length);
  }
  return name;
}

/**
 * Ensures `<workspace>/.agents/mcp_config.json` registers Kanto's loopback Streamable HTTP MCP
 * bridge for this agent profile, preserving any other workspace MCP servers.
 */
export function syncAntigravityMcpConfig(
  profile: string,
  opts?: { cwd?: string; bridgeUrl?: string; bridgeToken?: string },
): string | null {
  const bridgeToken = opts?.bridgeToken ?? readEnvFile(path.join(profileDir(profile), '.env')).KANO_BRIDGE_TOKEN;
  if (!bridgeToken) {
    log.warn('antigravity', `no KANO_BRIDGE_TOKEN found for profile ${profile}; Kanto MCP tools will be unavailable`);
    return null;
  }
  const cwd = opts?.cwd ?? workspaceDir(profile);
  const bridgeUrl = (opts?.bridgeUrl ?? config.bridgeUrl).replace(/\/$/, '');
  const serverName = antigravityMcpServerName(profile);
  const agentsDir = path.join(cwd, '.agents');
  const filePath = path.join(agentsDir, 'mcp_config.json');

  let existing: Record<string, any> = {};
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
    }
  } catch { /* start fresh if corrupted */ }

  const mcpServers: Record<string, any> =
    existing.mcpServers && typeof existing.mcpServers === 'object' && !Array.isArray(existing.mcpServers)
      ? { ...existing.mcpServers }
      : {};

  const eagerTools: Record<string, { eager: boolean }> = {};
  for (const t of EAGER_KANO_TOOLS) eagerTools[t] = { eager: true };

  mcpServers[serverName] = {
    serverUrl: `${bridgeUrl}/bridge/mcp`,
    headers: {
      Authorization: `Bearer ${bridgeToken}`,
      'X-Kano-Profile': profile,
    },
    timeoutSeconds: 600,
    tools: eagerTools,
  };

  const nextJson = JSON.stringify({ ...existing, mcpServers }, null, 2) + '\n';
  fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  let prevJson = '';
  try { prevJson = fs.readFileSync(filePath, 'utf8'); } catch { /* new file */ }
  if (prevJson !== nextJson) {
    fs.writeFileSync(filePath, nextJson, { mode: 0o600 });
  }
  return serverName;
}

// ---------- Conversation persistence & Streaming execution ----------

const convKey = (chatId: string, agentId: string) => `agyConv:${chatId}:${agentId}`;
const mcpNotedKey = (chatId: string, agentId: string) => `agyMcpNoted:${chatId}:${agentId}`;
export const getAntigravityConversationId = (chatId: string, agentId: string): string | null =>
  getSetting<string | null>(convKey(chatId, agentId), null);
export const setAntigravityConversationId = (chatId: string, agentId: string, conversationId: string | null) =>
  setSetting(convKey(chatId, agentId), conversationId);
export const getAntigravityMcpNoted = (chatId: string, agentId: string): boolean =>
  getSetting<boolean>(mcpNotedKey(chatId, agentId), false);
export const setAntigravityMcpNoted = (chatId: string, agentId: string, noted: boolean) =>
  setSetting(mcpNotedKey(chatId, agentId), noted);
/** The persona and handbooks an open conversation was last given, as a hash: it is told again when they change. */
const personaKey = (chatId: string, agentId: string) => `agyPersona:${chatId}:${agentId}`;
export const getAntigravityPersona = (chatId: string, agentId: string): string => getSetting<string>(personaKey(chatId, agentId), '');
export const setAntigravityPersona = (chatId: string, agentId: string, hash: string) => setSetting(personaKey(chatId, agentId), hash);

/** The next message in this chat starts a new conversation, for every agent in it. */
export function forgetAntigravityConversations(chatId: string) {
  for (const key of ['agyConv', 'agyMcpNoted', 'agyPersona']) deleteSettingsByPrefix(`${key}:${chatId}:`);
}

export interface AgyUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  thinking_tokens?: number;
  total_tokens?: number;
}

export type AgyStreamEvent =
  | { type: 'init'; conversationId: string; model?: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'thinking' }
  | { type: 'tool_started'; stepIndex: number; name: string; preview?: string }
  | { type: 'tool_completed'; stepIndex: number; name: string; durationSec?: number; error?: boolean; preview?: string }
  | { type: 'completed'; conversationId?: string; response: string; usage?: AgyUsage }
  | { type: 'failed'; error: string; usage?: AgyUsage };

function summarizeToolParams(params: Record<string, unknown> | undefined): string | undefined {
  if (!params || typeof params !== 'object') return undefined;
  for (const k of ['CommandLine', 'command', 'Path', 'TargetFile', 'AbsolutePath', 'query', 'Url', 'SearchPath']) {
    const v = params[k];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 260);
  }
  try {
    const s = JSON.stringify(params);
    return s.length > 2 ? s.slice(0, 220) : undefined;
  } catch { return undefined; }
}

/** Parses one NDJSON line emitted by `agy --output-format stream-json`. */
export function parseAgyStreamLine(line: string): AgyStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;
  let obj: any;
  try { obj = JSON.parse(trimmed); } catch { return null; }

  if (obj.event === 'init') {
    const cid = String(obj.conversation_id ?? obj.init?.conversation_id ?? '');
    if (!cid) return null;
    return { type: 'init', conversationId: cid, model: typeof obj.init?.model === 'string' ? obj.init.model : undefined };
  }

  if (obj.event === 'step_update' && obj.step_update) {
    const su = obj.step_update;
    const stepType = String(su.step_type ?? '');
    const state = String(su.state ?? '');
    const idx = Number(su.step_index ?? 0);

    if (stepType === 'agent_response') {
      if (typeof su.text_delta === 'string' && su.text_delta.length > 0) {
        return { type: 'text_delta', delta: su.text_delta };
      }
      if (state === 'ACTIVE') return { type: 'thinking' };
      return null;
    }

    if (stepType === 'tool' || su.tool_name || su.tool_info) {
      let name = String(su.tool_name ?? su.tool_info?.name ?? 'tool');
      let params = su.tool_info?.parameters as Record<string, unknown> | undefined;
      if (name === 'call_mcp_tool' && params && typeof params.ToolName === 'string') {
        name = params.ToolName;
        if (params.Arguments && typeof params.Arguments === 'object') {
          params = params.Arguments as Record<string, unknown>;
        }
      }
      if (state === 'ACTIVE' || state === 'PENDING') {
        return { type: 'tool_started', stepIndex: idx, name, preview: summarizeToolParams(params) };
      }
      if (state === 'DONE' || state === 'ERROR' || state === 'FAILED' || state === 'CANCELLED') {
        const out = typeof su.tool_info?.output === 'string' ? su.tool_info.output.trim().slice(0, 400) : undefined;
        const errFlag = state === 'ERROR' || state === 'FAILED' || Boolean(su.tool_info?.error);
        return {
          type: 'tool_completed',
          stepIndex: idx,
          name,
          durationSec: typeof su.duration_seconds === 'number' ? su.duration_seconds : undefined,
          error: errFlag,
          preview: out,
        };
      }
    }
    return null;
  }

  if (obj.event === 'result' && obj.result) {
    const r = obj.result;
    const status = String(r.status ?? '').toUpperCase();
    const usage = r.usage && typeof r.usage === 'object' ? (r.usage as AgyUsage) : undefined;
    if (status === 'SUCCESS' || status === 'OK' || (!r.error && typeof r.response === 'string')) {
      return {
        type: 'completed',
        conversationId: typeof r.conversation_id === 'string' ? r.conversation_id : undefined,
        response: typeof r.response === 'string' ? r.response : '',
        usage,
      };
    }
    return {
      type: 'failed',
      error: String(r.error ?? r.message ?? `Antigravity finished with status ${status || 'ERROR'}`),
      usage,
    };
  }

  if (obj.event === 'error' || obj.error) {
    const msg = typeof obj.error === 'string' ? obj.error : obj.error?.message ?? obj.message ?? 'Antigravity error';
    return { type: 'failed', error: String(msg) };
  }

  return null;
}

/**
 * The reply to show when a turn ends. The CLI's `response` holds either its last message or everything it wrote along the
 * way; `commentary` is what was already shown before tool calls, and `tail` what was written after the last one.
 * Empty when the answer is already on screen as the latest commentary.
 */
export function finalAgyAnswer(response: string, commentary: string, tail: string): string {
  const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
  const full = response.trim();
  const rest = tail.trim();
  if (!full || !commentary.trim()) return full || rest;
  if (rest) return flat(full).endsWith(flat(rest)) ? rest : full;
  if (flat(commentary).endsWith(flat(full))) return '';
  return full.startsWith(commentary.trim()) ? full.slice(commentary.trim().length).trim() : full;
}

export interface RunAntigravityOptions {
  model: string;
  effort?: string;
  prompt: string;
  cwd: string;
  conversationId?: string | null;
  mcpServerName?: string | null;
  execTarget: 'remote' | 'local' | 'host' | 'none';
  signal: AbortSignal;
  onEvent: (ev: AgyStreamEvent) => void;
}

/**
 * Runs one turn through the official `agy` CLI in `--output-format stream-json` mode.
 */
export async function runAntigravityTurn(opts: RunAntigravityOptions): Promise<{
  conversationId: string | null;
  output: string;
  usage?: AgyUsage;
  model: string;
  cancelled?: boolean;
}> {
  const bin = findAgyBin();
  if (!bin) {
    throw new Error('Antigravity CLI (agy) is not installed on this host. Install it and sign in via Settings → Models & AI → Model Providers.');
  }

  fs.mkdirSync(opts.cwd, { recursive: true });

  const args: string[] = [
    '--output-format', 'stream-json',
    '--disable-slash-commands',
    '--model', opts.model,
  ];
  // Only pass --effort if the model id doesn't already encode an explicit tier suffix.
  const hasSuffix = /-(?:none|low|medium|high|xhigh|max)$/i.test(opts.model);
  if (!hasSuffix && opts.effort && ['none', 'low', 'medium', 'high', 'xhigh'].includes(opts.effort)) {
    args.push('--effort', opts.effort);
  }
  if (opts.conversationId) {
    args.push('--conversation', opts.conversationId);
  }
  if (opts.execTarget === 'host') {
    args.push('--mode', 'auto');
  } else if (opts.execTarget === 'local') {
    args.push('--mode', 'accept-edits', '--sandbox');
  } else {
    args.push('--sandbox');
  }
  const sessionSettings: Record<string, unknown> = {
    trustedWorkspaces: [opts.cwd],
  };
  if (opts.mcpServerName) {
    sessionSettings.permissions = {
      allow: [`mcp(${opts.mcpServerName}/*)`],
    };
  }
  args.push('--settings', JSON.stringify(sessionSettings));
  args.push(`--print=${opts.prompt}`);

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      env: agyEnv(),
      cwd: opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let convId: string | null = opts.conversationId ?? null;
    let resolvedModel = opts.model;
    let accumulated = '';
    let finalResponse: string | null = null;
    let finalUsage: AgyUsage | undefined;
    let terminalError: string | null = null;
    let stderrBuf = '';
    let stdoutBuf = '';
    let aborted = false;
    let killTimer: NodeJS.Timeout | undefined;

    const onAbort = () => {
      aborted = true;
      if (!child.killed) {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        // The chat's next message uses the same conversation, so a stopped turn may not linger.
        killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, 5_000);
        killTimer.unref?.();
      }
    };
    if (opts.signal.aborted) {
      onAbort();
    } else {
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    const handleLine = (line: string) => {
      const ev = parseAgyStreamLine(line);
      if (!ev) return;
      if (ev.type === 'init') {
        convId = ev.conversationId;
        if (ev.model) resolvedModel = ev.model;
      } else if (ev.type === 'text_delta') {
        accumulated += ev.delta;
      } else if (ev.type === 'completed') {
        if (ev.conversationId) convId = ev.conversationId;
        finalResponse = ev.response;
        finalUsage = ev.usage;
      } else if (ev.type === 'failed') {
        terminalError = ev.error;
        finalUsage = ev.usage;
      }
      opts.onEvent(ev);
    };

    // Decoded as a stream: a character split between two chunks must not turn into replacement marks.
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdoutBuf += chunk;
      let nl: number;
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        handleLine(line);
      }
    });

    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderrBuf = (stderrBuf + chunk).slice(-8000);
    });

    child.on('error', (err) => {
      opts.signal.removeEventListener('abort', onAbort);
      reject(new Error(`Could not launch Antigravity CLI: ${err.message}`));
    });

    child.on('close', (code) => {
      opts.signal.removeEventListener('abort', onAbort);
      clearTimeout(killTimer);
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      if (aborted) {
        resolve({ conversationId: convId, output: accumulated, usage: finalUsage, model: resolvedModel, cancelled: true });
        return;
      }
      if (terminalError) {
        reject(new Error(terminalError));
        return;
      }
      if (code !== 0 && finalResponse === null) {
        const errText = stripAnsi(stderrBuf).trim();
        reject(new Error(errText || `Antigravity CLI exited with code ${code ?? 1}.`));
        return;
      }
      resolve({
        conversationId: convId,
        output: (finalResponse ?? accumulated).trimEnd(),
        usage: finalUsage,
        model: resolvedModel,
      });
    });
  });
}
