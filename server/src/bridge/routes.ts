import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { z } from 'zod';
import { describeTool } from '../activity.js';
import { agentByBridgeToken } from '../agents.js';
import { isLoopback } from '../auth.js';
import { chatForSession, ensureMainChat, getChat } from '../chats.js';
import { config } from '../config.js';
import { hermesClient } from '../hermes/client.js';
import { workspaceDir } from '../hermes/profiles.js';
import { recordChange, registerConflictCheck, registerRestorer, type Actor } from '../history.js';
import { log } from '../lib/log.js';
import { authorize, consumeApproval, decide, evaluatePolicy, pauseState, requestInteractiveApproval, type ToolPolicy } from '../policy.js';
import { activeRunForAgent, activeRunForSession, noteToolActivity } from '../runs.js';
import { collectTurnContext } from '../turn-context.js';
import type { Agent } from '../types.js';
import { allTools, getTool, type ToolCtx } from './registry.js';
import './tools-core.js';
import './tools-computer.js';
import './tools-secrets.js';
import './tools-devices.js';
import './tools-routines.js';
import './tools-present.js';
import './tools-mcp.js';
import './tools-browser.js';
import './tools-macos.js';
import './tools-your-mac.js';
import './tools-playbooks.js';
import './tools-files.js';
import './tools-watchers.js';
import './tools-forge.js';
import './tools-research.js';
import './tools-sandbox.js';
import './tools-proactive.js';
import './tools-context.js';
import './tools-settings.js';
import './tools-diagnostics.js';

/**
 * Endpoints the kano-bridge Hermes plugin calls. Loopback only, and each call
 * carries the calling profile's own bridge token, so a tool call is always
 * attributed to exactly one agent.
 */
export const bridge = new Hono();

bridge.use('*', async (c, next) => {
  if (!isLoopback(c)) return c.json({ error: 'bridge is only available on this machine' }, 403);
  await next();
});

interface BridgeBody { profile?: string; session_id?: string; task_id?: string; tool_call_id?: string; tool?: string; args?: Record<string, unknown>; result?: string; duration_ms?: number }

function identify(c: any, body: BridgeBody): Agent | null {
  const auth = c.req.header('authorization') ?? '';
  const tokenValue = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return tokenValue && body.profile ? agentByBridgeToken(tokenValue, body.profile) : null;
}

function identifyFromHeaders(c: any): Agent | null {
  const auth = c.req.header('authorization') ?? '';
  const tokenValue = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const profile = c.req.header('x-kano-profile') ?? '';
  return tokenValue && profile ? agentByBridgeToken(tokenValue, profile) : null;
}

async function contextForMcp(agent: Agent, sessionHeader: string): Promise<ToolCtx> {
  const actor: Actor = { kind: 'agent', id: agent.id, name: agent.name };
  if (sessionHeader) {
    const run = activeRunForSession(sessionHeader);
    if (run) {
      const chat = getChat(run.chat_id);
      if (chat) return { agent, chat, run, sessionId: sessionHeader, actor, isRoutine: run.origin === 'routine' || run.origin === 'feed' };
    }
  }
  const active = activeRunForAgent(agent.id);
  if (active) {
    const chat = getChat(active.chat_id);
    if (chat) return { agent, chat, run: active, sessionId: String(active.session_id ?? ''), actor, isRoutine: active.origin === 'routine' || active.origin === 'feed' };
  }
  if (sessionHeader) return contextFor(agent, sessionHeader);
  return { agent, chat: ensureMainChat(agent.id), run: null, sessionId: '', actor, isRoutine: false };
}

const parents = new Map<string, string | null>();
/** Which chat and run a Hermes session belongs to. Helper sessions (delegate_task children) resolve to their parent's. */
async function contextFor(agent: Agent, sessionId: string): Promise<ToolCtx> {
  const actor: Actor = { kind: 'agent', id: agent.id, name: agent.name };
  let sid = sessionId;
  for (let hop = 0; hop < 4 && sid; hop++) {
    const run = activeRunForSession(sid);
    if (run) {
      const chat = getChat(run.chat_id);
      if (chat) return { agent, chat, run, sessionId: sid, actor, isRoutine: run.origin === 'routine' || run.origin === 'feed' };
    }
    const mapped = chatForSession(sid);
    if (mapped) return { agent, chat: mapped.chat, run: null, sessionId: sid, actor, isRoutine: mapped.chat.kind === 'routine' };
    if (!parents.has(sid)) {
      try { parents.set(sid, (await hermesClient(agent.profile).session(sid)).parent_session_id ?? null); } catch { parents.set(sid, null); }
      if (parents.size > 500) parents.delete(parents.keys().next().value!);
    }
    sid = parents.get(sid) ?? '';
  }
  // Scheduled Hermes cron jobs deliver cards, tools, approvals, and replies directly into the agent's Main chat.
  return { agent, chat: ensureMainChat(agent.id), run: null, sessionId, actor, isRoutine: true };
}

// ---------- local file scoping ----------
const LOCAL_ONLY = new Set(['terminal', 'process_manage', 'execute_code', 'write_file', 'patch', 'read_file', 'search_files']);
const WRITES = new Set(['write_file', 'patch']);
const PATH_KEYS = ['path', 'file_path', 'directory', 'workdir', 'cwd'] as const;

function resolveWithAncestors(abs: string): string {
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

const insideWorkspace = (agent: Agent, p: string) => {
  const rawRoot = workspaceDir(agent.profile);
  const root = fs.existsSync(rawRoot) ? fs.realpathSync(rawRoot) : path.resolve(rawRoot);
  const abs = path.resolve(root, p.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
  const real = resolveWithAncestors(abs);
  return { ok: real === root || real.startsWith(root + path.sep), abs: real };
};
/** File content captured just before an agent writes, keyed by tool call, so the change can be shown and restored. */
const snapshots = new Map<string, { file: string; before: string | null }>();
const readSmall = (file: string): string | null => { try { return fs.statSync(file).size <= 1_000_000 ? fs.readFileSync(file, 'utf8') : null; } catch { return null; } };

const preview = (v: unknown) => { try { return JSON.stringify(v, null, 1).slice(0, 700); } catch { return ''; } };
/** Tools with no special risk still carry a policy, so a standing "ask" rule binds its approval to the exact arguments. */
const builtinPolicy = (tool: string, args: Record<string, unknown>): ToolPolicy => ({ risk: 'read', title: `Use ${tool}`, detail: preview(args), payload: args });
async function policyOf(def: NonNullable<ReturnType<typeof getTool>>, data: any, ctx: ToolCtx): Promise<ToolPolicy> {
  return def.policy ? await def.policy(data, ctx) : { risk: 'read', title: `Use ${def.name}`, detail: preview(data), payload: data };
}

/** The plugin's pre_llm_call hook: this turn's context (time, devices, recalled memory), added to the user message. */
bridge.post('/turn-context', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as BridgeBody;
  const agent = identify(c, body);
  if (!agent) return c.json({ context: '' }, 200);
  return c.json({ context: collectTurnContext(agent.profile, String(body.session_id ?? '')) });
});

bridge.post('/policy', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as BridgeBody;
  const agent = identify(c, body);
  if (!agent) return c.json({ action: 'block', message: 'Kano Bot did not recognise this agent.' }, 200);
  const tool = String(body.tool ?? '');
  const args = body.args ?? {};
  const ctx = await contextFor(agent, String(body.session_id ?? ''));
  const liveChatId = ctx.isRoutine ? `cron:${agent.id}` : ctx.chat.id;
  const def = getTool(tool);
  if (!def) {
    if (tool === 'computer_use' && agent.execTarget !== 'host') return c.json({ action: 'block', message: 'Host desktop access is disabled for this agent.' });
    if (LOCAL_ONLY.has(tool) && agent.execTarget !== 'host') {
      if (agent.execTarget !== 'local') return c.json({ action: 'block', message: 'This agent is not allowed to run commands or touch files directly on the host Mac. Use computer_* tools for the Agents\' Computer VM, or device_* tools for paired remote devices.' });
      for (const key of PATH_KEYS) {
        const p = typeof args[key] === 'string' ? (args[key] as string) : null;
        if (!p) continue;
        const scope = insideWorkspace(agent, p);
        if (!scope.ok) return c.json({ action: 'block', message: `That path is outside your workspace folder (${workspaceDir(agent.profile)}). You may only read and write inside it.` });
        if (WRITES.has(tool) && (key === 'path' || key === 'file_path') && body.tool_call_id) {
          snapshots.set(body.tool_call_id, { file: scope.abs, before: readSmall(scope.abs) });
          if (snapshots.size > 200) snapshots.delete(snapshots.keys().next().value!);
        }
      }
    }
    // A Hermes built-in tool. Hermes's own dangerous-command approval still applies; a standing "ask" or "deny" rule adds to it,
    // and an approval is bound to these exact arguments.
    const policy = builtinPolicy(tool, args);
    if (agent.execTarget === 'host' && (LOCAL_ONLY.has(tool) || tool === 'computer_use')) {
      policy.risk = 'access';
      policy.title = `Use ${tool} on the host Mac`;
    }
    const d = decide(agent, ctx.sessionId, tool, policy);
    if (d.action === 'allow') noteToolActivity(ctx.sessionId, tool, describeTool(tool, args), liveChatId, agent.id);
    return c.json({ action: d.action, message: d.message, rule_key: d.ruleKey });
  }
  if (def.available && !def.available(agent)) return c.json({ action: 'block', message: `${tool} is not available to this agent.` });
  const parsed = def.schema.safeParse(args);
  if (!parsed.success) return c.json({ action: 'allow' }); // the handler returns the validation error to the model
  try {
    const d = decide(agent, ctx.sessionId, tool, await policyOf(def, parsed.data, ctx));
    if (d.action !== 'block') noteToolActivity(ctx.sessionId, tool, def.activity(parsed.data), liveChatId, agent.id);
    return c.json({ action: d.action, message: d.message, rule_key: d.ruleKey });
  } catch (e: any) {
    log.warn('bridge', `policy ${tool}: ${e?.message ?? e}`);
    return c.json({ action: 'block', message: 'Kano Bot could not evaluate this action, so it was not run.' });
  }
});

bridge.post('/tool', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as BridgeBody;
  const agent = identify(c, body);
  if (!agent) return c.json({ error: 'Kano Bot did not recognise this agent.' });
  const def = getTool(String(body.tool ?? ''));
  if (!def) return c.json({ error: `Unknown Kano tool ${body.tool}` });
  if (def.available && !def.available(agent)) return c.json({ error: `${def.name} is not available to this agent.` });
  const parsed = def.schema.safeParse(body.args ?? {});
  if (!parsed.success) return c.json({ error: `Invalid arguments for ${def.name}: ${parsed.error.issues.map((i: any) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}` });
  const ctx = await contextFor(agent, String(body.session_id ?? ''));
  try {
    // Second, independent check at execution time: a risky action needs a standing rule or an approval for THIS payload.
    const ok = authorize(agent, def.name, await policyOf(def, parsed.data, ctx));
    if (!ok.ok) return c.json({ error: ok.message });
    const out = await def.handler(parsed.data, ctx);
    return c.json({ result: out.result, ...(out.text ? { text: out.text } : {}), ...(out.image ? { image: out.image } : {}) });
  } catch (e: any) {
    log.warn('bridge', `tool ${def.name} failed: ${e?.message ?? e}`);
    return c.json({ error: String(e?.message ?? e).slice(0, 600) });
  }
});

bridge.post('/event', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as BridgeBody;
  const agent = identify(c, body);
  if (!agent) return c.json({ ok: false });
  const tool = String(body.tool ?? '');
  // A one-time approval for a Hermes built-in tool is used up once that call has run.
  if (!getTool(tool)) consumeApproval(agent, tool, body.args ?? {});
  if (WRITES.has(tool) && body.tool_call_id && snapshots.has(body.tool_call_id)) {
    const snap = snapshots.get(body.tool_call_id)!;
    snapshots.delete(body.tool_call_id);
    const after = readSmall(snap.file);
    if (after !== snap.before && !/"error"\s*:/.test(String(body.result ?? '').slice(0, 200))) {
      const ctx = await contextFor(agent, String(body.session_id ?? ''));
      const rel = path.relative(workspaceDir(agent.profile), snap.file);
      const tooBig = after === null && fs.existsSync(snap.file);
      recordChange({ actor: ctx.actor, targetType: 'file', targetId: snap.file, targetLabel: `${agent.name}'s workspace: ${rel}`, action: snap.before === null ? 'create' : 'update', reason: tool === 'patch' ? 'Edited by the agent' : 'Written by the agent', runId: ctx.run?.id, chatId: ctx.chat.id, before: snap.before, after, restorable: !tooBig, restoreNote: tooBig ? 'The file is too large for Kano Bot to keep a copy of.' : null });
    }
  }
  return c.json({ ok: true });
});

// ---------- Streamable HTTP MCP endpoint (for Antigravity CLI and other MCP-native runtimes) ----------

interface JsonRpcReq {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function mcpToolSchemas(agent: Agent) {
  return allTools()
    .filter((t) => !t.available || t.available(agent))
    .map((t) => {
      const js = z.toJSONSchema(t.schema, { target: 'draft-7' }) as Record<string, unknown>;
      delete js.$schema;
      if (!js.type) js.type = 'object';
      if (!js.properties) js.properties = {};
      return { name: t.name, description: t.description, inputSchema: js };
    });
}

async function handleMcpRequest(agent: Agent, sessionHeader: string, req: JsonRpcReq): Promise<Record<string, unknown> | null> {
  const method = String(req.method ?? '');
  const id = req.id;
  const params = (req.params && typeof req.params === 'object') ? req.params : {};

  // Notifications have no id and require no JSON-RPC response body.
  if (id === undefined || method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'initialize') {
    const protocolVersion = typeof params.protocolVersion === 'string' && params.protocolVersion.trim()
      ? params.protocolVersion.trim()
      : '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'kano-bridge', version: config.version },
        instructions: [
          'Kano Bot workspace tools for this agent.',
          'Use kano_diagnostics for failures, list_routines and inspect_routine before manage_routine, and kano_settings before propose_settings_change.',
          'Use list_agents and ask_agent to message or coordinate with other Kano bots on the team (do NOT use local subagent send_message for other Kano bots).',
          'Use remember_fact, memory_update, forget_fact, recall_facts, and brain_recall for persistent shared/agent memory.',
          'Use vault_list, vault_read, vault_write, vault_search, and vault_delete for the Obsidian knowledge vault.',
          'Use show_briefing, show_cards, show_artifact, show_weather, draft_email, save_document, send_notification, clarify, and react_with_emoji to present rich results to the owner.',
        ].join(' '),
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: mcpToolSchemas(agent) } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name ?? '');
    const rawArgs = (params.arguments && typeof params.arguments === 'object') ? (params.arguments as Record<string, unknown>) : {};
    const def = getTool(toolName);
    if (!def) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Unknown Kano tool: ${toolName}` }], isError: true } };
    }
    if (def.available && !def.available(agent)) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `${def.name} is not available to this agent.` }], isError: true } };
    }
    const parsed = def.schema.safeParse(rawArgs);
    if (!parsed.success) {
      const msg = `Invalid arguments for ${def.name}: ${parsed.error.issues.map((i: any) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`;
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: msg }], isError: true } };
    }
    const ctx = await contextForMcp(agent, sessionHeader);
    const liveChatId = ctx.isRoutine ? `cron:${agent.id}` : ctx.chat.id;
    try {
      const pol = await policyOf(def, parsed.data, ctx);
      const ok = authorize(agent, def.name, pol);
      if (!ok.ok) {
        if (pauseState().paused || evaluatePolicy(agent.id, def.name, pol.risk, pol.facets ?? {}).action === 'deny') {
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: ok.message }], isError: true } };
        }
        // Prompt the owner with a live interactive Approve/Deny card in chat and wait for their decision.
        const decision = await requestInteractiveApproval(ctx, def.name, pol);
        if (decision !== 'once' && decision !== 'always' && decision !== 'session') {
          const reason = decision === 'expired'
            ? 'Approval request timed out before the owner responded.'
            : 'The owner denied this action. Do not retry it without asking.';
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: reason }], isError: true } };
        }
      }
      if (ctx.sessionId) noteToolActivity(ctx.sessionId, def.name, def.activity(parsed.data), liveChatId, agent.id);
      const out = await def.handler(parsed.data, ctx);
      const content: Array<Record<string, unknown>> = [];
      const text = typeof out.text === 'string' && out.text.length > 0
        ? out.text
        : JSON.stringify(out.result ?? { ok: true });
      content.push({ type: 'text', text });
      if (out.image?.data_url) {
        const m = out.image.data_url.match(/^data:([^;]+);base64,(.+)$/);
        if (m) content.push({ type: 'image', mimeType: m[1], data: m[2] });
      }
      return { jsonrpc: '2.0', id, result: { content, isError: false } };
    } catch (e: any) {
      log.warn('bridge', `mcp tool ${def.name} failed: ${e?.message ?? e}`);
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(e?.message ?? e).slice(0, 600) }], isError: true } };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

bridge.get('/mcp', (c) => c.text('Method Not Allowed', 405));
bridge.delete('/mcp', (c) => c.body(null, 200));
bridge.post('/mcp', async (c) => {
  const agent = identifyFromHeaders(c);
  if (!agent) {
    return c.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Kano Bot did not recognise this agent.' } }, 401);
  }
  const body = await c.req.json().catch(() => null);
  if (!body || (typeof body !== 'object')) {
    return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: expected JSON-RPC request.' } }, 400);
  }
  const sessionHeader = c.req.header('x-kano-session') ?? '';
  if (Array.isArray(body)) {
    const replies: Record<string, unknown>[] = [];
    for (const item of body) {
      const r = await handleMcpRequest(agent, sessionHeader, item as JsonRpcReq);
      if (r) replies.push(r);
    }
    if (!replies.length) return c.body(null, 202);
    return c.json(replies);
  }
  const reply = await handleMcpRequest(agent, sessionHeader, body as JsonRpcReq);
  if (!reply) return c.body(null, 202);
  return c.json(reply);
});

// A workspace file can be restored when it still holds exactly what the agent wrote.
registerConflictCheck('file', (c) => (fs.existsSync(c.target_id) ? readSmall(c.target_id) : null) !== c.after);
registerRestorer('file', (c, opts) => {
  if (!path.isAbsolute(c.target_id)) return { ok: false, conflict: false, message: 'This change cannot be restored from here.' };
  const current = fs.existsSync(c.target_id) ? readSmall(c.target_id) : null;
  if (current !== c.after && !opts.overwriteLater) return { ok: false, conflict: true, message: 'The file was changed again after this edit. Nothing was changed.' };
  try {
    if (c.before === null) fs.rmSync(c.target_id, { force: true }); else fs.writeFileSync(c.target_id, c.before);
    recordChange({ actor: opts.actor, targetType: 'file', targetId: c.target_id, targetLabel: c.target_label, action: c.before === null ? 'delete' : 'update', reason: 'Restored to how it was before an earlier change', before: current, after: c.before, restorable: true });
    return { ok: true, note: c.before === null ? 'The file the agent created was removed.' : 'File restored.' };
  } catch (e: any) { return { ok: false, conflict: false, message: String(e?.message ?? e) }; }
});
