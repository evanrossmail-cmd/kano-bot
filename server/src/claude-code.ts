import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgyStreamEvent, AgyUsage } from './antigravity.js';
import { config, paths } from './config.js';
import { getSetting, setSetting } from './db.js';
import { profileDir } from './hermes/client.js';
import { readEnvFile } from './hermes/gateway.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import type { ModelProviderOAuthFlow } from './types.js';

/**
 * Claude Code (`claude`) runtime adapter: agents answer through the owner's own Claude plan.
 *
 * Anthropic lets a person sign in to the unmodified Claude Code program with their plan, but does not let another app
 * offer that sign-in, or hold or pass on its credentials (https://code.claude.com/docs/en/legal-and-compliance). So:
 *   - the program is run exactly as installed, and signing in or out happens in it, never here;
 *   - Kanto never reads the login; it only asks `claude auth status` whether there is one;
 *   - it is used only after the owner links it, because the login may have been made for something else;
 *   - Auto never picks it (see auto-model.ts): the plan is shared with the owner's own work in Claude.
 */
export const CLAUDE_CODE_SLUG = 'claude-code';
export const CLAUDE_CODE_NAME = 'Claude Code';
const SIGN_IN = 'run `claude auth login` in Terminal on the Mac that runs Kanto';

/** Where the program is. KANO_CLAUDE_BIN, when set, is the only place looked; tests never find the real one. */
export function findClaudeBin(): string | null {
  const only = process.env.KANO_CLAUDE_BIN;
  if (!only && config.testMode) return null;
  const candidates = only ? [only] : [
    path.join(os.homedir(), '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, 'claude')),
  ];
  return candidates.find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) ?? null;
}

/**
 * API keys in Kanto's own environment are not handed on, or Claude Code would bill them instead of using its sign-in.
 * Nor is what marks a process as started from inside another Claude Code session.
 */
export function claudeEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(from).filter(([k]) =>
    !/^ANTHROPIC_(API_KEY|AUTH_TOKEN)$/.test(k) && !/^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION)$/.test(k)
    && !/^CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SESSION|CHILD|TASK|MESSAGING|STARTER)/.test(k)));
  const extra = [path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  env.PATH = [...new Set([...extra, ...(from.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin').split(path.delimiter)])].filter(Boolean).join(path.delimiter);
  env.HOME = os.homedir();
  env.NO_COLOR = '1';
  env.MCP_TOOL_TIMEOUT = '1800000'; // approvals and questions wait for the owner
  return env;
}

// ---------- status ----------
export interface ClaudeCodeStatus {
  installed: boolean;
  /** Claude Code itself is signed in with a Claude plan. */
  signedIn: boolean;
  /** Signed in, and the owner has linked it to Kanto. */
  authenticated: boolean;
  account: string | null;
  detail: string;
}

const LINKED = 'claudeCode.linked';
const isLinked = () => getSetting<boolean>(LINKED, false);

export function parseClaudeAuthStatus(stdout: string): { signedIn: boolean; account: string | null; plan: string | null; otherLogin: boolean } {
  let s: any = null;
  try { s = JSON.parse(stdout); } catch { /* not signed in, or a version that says it otherwise */ }
  const signedIn = s?.loggedIn === true && s.authMethod === 'claude.ai';
  return {
    signedIn, otherLogin: s?.loggedIn === true && !signedIn,
    account: signedIn && typeof s.email === 'string' ? s.email : null,
    plan: signedIn && typeof s.subscriptionType === 'string' ? s.subscriptionType : null,
  };
}

let statusCache: { at: number; value: Omit<ClaudeCodeStatus, 'authenticated'> } | null = null;
let statusCheck: Promise<Omit<ClaudeCodeStatus, 'authenticated'>> | null = null;
let modelsCache: { at: number; value: ClaudeCodeModel[] } | null = null;
export function forgetClaudeCodeCache() { statusCache = null; statusCheck = null; modelsCache = null; }

async function readStatus(): Promise<Omit<ClaudeCodeStatus, 'authenticated'>> {
  const bin = findClaudeBin();
  if (!bin) return { installed: false, signedIn: false, account: null, detail: `Install Claude Code on the Mac that runs Kanto, then ${SIGN_IN}.` };
  const stdout = await new Promise<string>((resolve) => {
    execFile(bin, ['auth', 'status'], { env: claudeEnv(), cwd: os.homedir(), timeout: 12_000 }, (_err, out) => resolve(String(out ?? '')));
  });
  const s = parseClaudeAuthStatus(stdout);
  if (!s.signedIn) {
    return {
      installed: true, signedIn: false, account: null,
      detail: s.otherLogin ? 'Claude Code is signed in with an API key, not a Claude plan. To use a key, link Anthropic instead.' : `Not signed in. To sign in, ${SIGN_IN}.`,
    };
  }
  return { installed: true, signedIn: true, account: s.account, detail: `${s.plan ? `Claude ${s.plan[0].toUpperCase()}${s.plan.slice(1)}` : 'Claude'} plan${s.account ? `, ${s.account}` : ''}` };
}

export async function claudeCodeStatus(refresh = false): Promise<ClaudeCodeStatus> {
  let value = !refresh && statusCache && Date.now() - statusCache.at < 60_000 ? statusCache.value : null;
  if (!value) {
    const check = statusCheck ??= readStatus();
    value = await check;
    if (statusCheck === check) { statusCache = { at: Date.now(), value }; statusCheck = null; }
  }
  const linked = isLinked();
  return { ...value, authenticated: value.signedIn && linked, detail: value.signedIn && !linked ? `${value.detail}. Signed in on this Mac but not linked to Kanto.` : value.detail };
}

// ---------- linking ----------
/** Links the sign-in Claude Code already has. There is no sign-in here to start, so this is over at once. */
export async function linkClaudeCode(): Promise<ModelProviderOAuthFlow> {
  const st = await claudeCodeStatus(true);
  if (st.signedIn) setSetting(LINKED, true);
  forgetClaudeCodeCache();
  return {
    id: newId('claude'), slug: CLAUDE_CODE_SLUG, status: st.signedIn ? 'succeeded' : 'failed', verificationUrl: null, userCode: null,
    message: st.signedIn ? 'Linked. Kanto uses it only for agents and chats you set to Claude Code; Auto does not pick it.' : `${st.detail} Then link it here.`,
    startedAt: Date.now(), finishedAt: Date.now(),
  };
}
/** Only Kanto stops using it: signing Claude Code out would also sign out the owner's other tools. */
export function unlinkClaudeCode() { setSetting(LINKED, false); forgetClaudeCodeCache(); }

// ---------- models ----------
export interface ClaudeCodeModel { id: string; label: string }

/** The current models first, then older ones Claude Code still offers. */
export function parseClaudeModels(models: unknown): ClaudeCodeModel[] {
  const out = new Map<string, ClaudeCodeModel>();
  const rows = (Array.isArray(models) ? models : []).filter((m) => m && m.value !== 'default');
  for (const m of [...rows.filter((r) => !r.overflow), ...rows.filter((r) => r.overflow)]) {
    const id = String(m.resolvedModel ?? m.value ?? '');
    if (id && !out.has(id)) out.set(id, { id, label: String(m.displayName ?? id) });
  }
  return [...out.values()];
}

/** Claude Code names its models when a session opens. Nothing is asked of a model, so this uses none of the plan. */
export async function claudeCodeModels(refresh = false): Promise<ClaudeCodeModel[]> {
  if (!refresh && modelsCache && Date.now() - modelsCache.at < 30 * 60_000) return modelsCache.value;
  const bin = findClaudeBin();
  if (!bin || !(await claudeCodeStatus()).authenticated) return [];
  const found = await new Promise<ClaudeCodeModel[]>((resolve) => {
    const child = spawn(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence'],
      { env: claudeEnv(), cwd: os.homedir(), stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    const done = (list: ClaudeCodeModel[]) => { clearTimeout(timer); child.kill('SIGTERM'); resolve(list); };
    const timer = setTimeout(() => done([]), 20_000);
    child.on('error', () => done([]));
    child.on('close', () => done([]));
    child.stdin.on('error', () => { /* it ended first */ });
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const line of lines) {
        try {
          const o = JSON.parse(line);
          if (o.type === 'control_response') done(parseClaudeModels(o.response?.response?.models));
        } catch { /* not for us */ }
      }
    });
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n`);
  });
  if (!found.length) { log.warn('claude-code', 'the model list could not be read'); return modelsCache?.value ?? []; }
  modelsCache = { at: Date.now(), value: found };
  return found;
}

// ---------- Kanto's tools ----------
const MCP_SERVER = 'kanto';
const mcpConfigPath = (profile: string) => path.join(profileDir(profile), 'claude-mcp.json');

/** Writes the file that connects Kanto's tools, readable only by the owner: it holds this agent's token, which must not be on a command line. */
export function syncClaudeMcpConfig(profile: string): string | null {
  const token = readEnvFile(path.join(profileDir(profile), '.env')).KANO_BRIDGE_TOKEN;
  if (!token) { log.warn('claude-code', `no KANO_BRIDGE_TOKEN found for profile ${profile}; Kanto's tools will be unavailable`); return null; }
  const file = mcpConfigPath(profile);
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { [MCP_SERVER]: {
    type: 'http', url: `${config.bridgeUrl.replace(/\/$/, '')}/bridge/mcp`, headers: { Authorization: `Bearer ${token}`, 'X-Kano-Profile': profile },
  } } }), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return MCP_SERVER;
}
export const normalizeClaudeToolName = (name: string) => (name.startsWith(`mcp__${MCP_SERVER}__`) ? name.slice(MCP_SERVER.length + 7) : name);

// ---------- one turn ----------
const text = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((c) => c?.text ?? '').join('\n') : '');

/** Turns Claude Code's stream into the events Kanto shows. One per turn: it numbers the tool calls and times them. */
export function claudeStreamParser(): (line: string) => AgyStreamEvent[] {
  const tools = new Map<string, { index: number; name: string; at: number }>();
  let limit: { resetsAt?: number } | null = null;
  return (line) => {
    let o: any;
    try { o = JSON.parse(line); } catch { return []; }
    if (!o || o.parent_tool_use_id) return []; // a subagent's own steps
    if (o.type === 'system' && o.subtype === 'init' && o.session_id) return [{ type: 'init', conversationId: o.session_id, model: o.model }];
    if (o.type === 'rate_limit_event') { limit = o.rate_limit_info?.status === 'rejected' ? o.rate_limit_info : null; return []; }
    if (o.type === 'stream_event') {
      const ev = o.event;
      if (ev?.type === 'content_block_start' && ev.content_block?.type === 'thinking') return [{ type: 'thinking' }];
      return ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text ? [{ type: 'text_delta', delta: ev.delta.text }] : [];
    }
    const blocks: any[] = Array.isArray(o.message?.content) ? o.message.content : [];
    if (o.type === 'assistant') {
      return blocks.filter((b) => b.type === 'tool_use' && !tools.has(b.id)).map((b) => {
        const t = { index: tools.size + 1, name: String(b.name), at: Date.now() };
        tools.set(b.id, t);
        const i = b.input ?? {};
        const main = [i.command, i.file_path, i.pattern, i.query, i.url].find((v) => typeof v === 'string' && v.trim());
        return { type: 'tool_started', stepIndex: t.index, name: t.name, preview: main ? main.trim().slice(0, 260) : Object.keys(i).length ? JSON.stringify(i).slice(0, 220) : undefined };
      });
    }
    if (o.type === 'user') {
      return blocks.flatMap((b): AgyStreamEvent[] => {
        const t = b.type === 'tool_result' ? tools.get(b.tool_use_id) : undefined;
        return t ? [{ type: 'tool_completed', stepIndex: t.index, name: t.name, durationSec: (Date.now() - t.at) / 1000, error: !!b.is_error, preview: text(b.content).trim().slice(0, 400) || undefined }] : [];
      });
    }
    if (o.type === 'result') {
      const u = o.usage ?? {};
      const cached = u.cache_read_input_tokens ?? 0;
      const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      const usage: AgyUsage = { input_tokens: input, output_tokens: u.output_tokens ?? 0, cache_read_tokens: cached, total_tokens: input + cached + (u.output_tokens ?? 0) };
      if (!o.is_error && o.subtype === 'success') return [{ type: 'completed', conversationId: o.session_id, response: String(o.result ?? ''), usage }];
      const said = String(o.result || (Array.isArray(o.errors) ? o.errors.join(' ') : '') || `Claude Code stopped (${o.subtype ?? 'error'}).`);
      // Said so that the rest of Kanto recognises it, with a time it can read.
      if (limit) return [{ type: 'failed', usage, error: `Claude plan usage limit reached${limit.resetsAt ? `, resets ${new Date(limit.resetsAt * 1000).toISOString()}` : ''}. ${said}` }];
      return [{ type: 'failed', usage, error: o.api_error_status && !said.includes(String(o.api_error_status)) ? `${said} (${o.api_error_status})` : said }];
    }
    return [];
  };
}

export class ClaudeConversationGone extends Error {}

export interface RunClaudeOptions {
  model: string;
  effort?: string;
  prompt: string;
  /** `data:` addresses of pictures sent with the message. */
  images?: string[];
  cwd: string;
  /** Whose tools to connect; none for a one-off question. */
  profile?: string | null;
  conversationId?: string | null;
  /** A one-off question: no tools, and nothing kept. */
  ephemeral?: boolean;
  execTarget: 'remote' | 'local' | 'host' | 'none';
  signal: AbortSignal;
  onEvent: (ev: AgyStreamEvent) => void;
}

export function claudeArgs(o: Pick<RunClaudeOptions, 'model' | 'effort' | 'cwd' | 'profile' | 'conversationId' | 'ephemeral' | 'execTarget'>): string[] {
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', o.model,
    // The owner's own Claude Code set-up (instructions, hooks, plugins, servers) is not this agent's.
    '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome',
  ];
  // Kanto's tools ask the owner by themselves. With nobody named to answer, Claude Code refuses anything else that would ask.
  if (o.effort && o.effort !== 'none') args.push('--effort', o.effort === 'minimal' ? 'low' : o.effort);
  if (o.ephemeral) return [...args, '--tools', '', '--no-session-persistence'];
  if (o.conversationId) args.push('--resume', o.conversationId);
  const allow = ['WebSearch', 'WebFetch'];
  if (o.profile) { args.push('--mcp-config', mcpConfigPath(o.profile)); allow.push(`mcp__${MCP_SERVER}`); }
  const onMac = o.execTarget === 'host' || o.execTarget === 'local';
  args.push('--tools', onMac ? 'Bash,Read,Edit,Write,Glob,Grep,WebSearch,WebFetch,ToolSearch' : 'WebSearch,WebFetch,ToolSearch');
  args.push('--allowedTools', allow.join(','));
  if (o.execTarget === 'host') args.push('--permission-mode', 'auto');
  if (o.execTarget === 'local') {
    // Commands and files inside its own folder only; the rest of Kanto's data, with other agents' tokens, cannot be read.
    args.push('--permission-mode', 'acceptEdits', '--settings', JSON.stringify({ sandbox: {
      enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false,
      filesystem: { denyRead: [paths.home], allowRead: [o.cwd] },
    } }));
  }
  return args;
}

export async function runClaudeTurn(opts: RunClaudeOptions): Promise<{ conversationId: string | null; output: string; usage?: AgyUsage; model: string; cancelled?: boolean }> {
  const bin = findClaudeBin();
  if (!bin) throw new Error('Claude Code is not installed on the Mac that runs Kanto.');
  if (!isLinked()) throw new Error('Claude Code is not signed in to Kanto. Link it under Settings → Models & AI → Model Providers.');
  fs.mkdirSync(opts.cwd, { recursive: true });
  const content = [
    { type: 'text', text: opts.prompt },
    ...(opts.images ?? []).flatMap((url) => {
      const m = url.match(/^data:([^;,]+);base64,(.+)$/s);
      return m ? [{ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } }] : [];
    }),
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(bin, claudeArgs(opts), { env: claudeEnv(), cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const parse = claudeStreamParser();
    let conversationId = opts.conversationId ?? null, model = opts.model, written = '', stderr = '', buf = '';
    let answer: string | null = null, failure: string | null = null, usage: AgyUsage | undefined, aborted = false;
    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      aborted = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5_000);
      killTimer.unref?.();
    };
    if (opts.signal.aborted) onAbort(); else opts.signal.addEventListener('abort', onAbort, { once: true });

    const handle = (line: string) => {
      for (const ev of parse(line)) {
        if (ev.type === 'init') { conversationId = ev.conversationId; model = ev.model ?? model; }
        else if (ev.type === 'text_delta') written += ev.delta;
        else if (ev.type === 'completed') { answer = ev.response; usage = ev.usage; }
        else if (ev.type === 'failed') { failure = ev.error; usage = ev.usage; }
        opts.onEvent(ev);
      }
    };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (buf + chunk).split('\n');
      buf = lines.pop()!;
      lines.forEach(handle);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-8000); });
    child.stdin.on('error', () => { /* it ended first; its exit says why */ });
    child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
    child.on('error', (e) => { opts.signal.removeEventListener('abort', onAbort); clearTimeout(killTimer); reject(new Error(`Could not start Claude Code: ${e.message}`)); });
    child.on('close', (code) => {
      opts.signal.removeEventListener('abort', onAbort);
      clearTimeout(killTimer);
      if (buf.trim()) handle(buf);
      if (aborted) resolve({ conversationId, output: written, usage, model, cancelled: true });
      else if (opts.conversationId && /No conversation found/i.test(`${stderr} ${failure ?? ''}`)) reject(new ClaudeConversationGone('Claude Code no longer has this conversation.'));
      else if (failure || (code !== 0 && answer === null)) reject(new Error(failure ?? (stderr.trim() || `Claude Code exited with code ${code ?? 1}.`)));
      else resolve({ conversationId, output: (answer ?? written).trimEnd(), usage, model });
    });
  });
}
