import { Hono } from 'hono';
import { listAgents } from './agents.js';
import {
  BRAIN_ENTITY_KINDS,
  brainRecall,
  brainReflect,
  brainRetain,
  getBrainGraph,
  upsertEntity,
} from './brain.js';
import { getChat, listChats } from './chats.js';
import { config } from './config.js';
import { db, now } from './db.js';
import { listConnectedClients, listRemoteDevices } from './devices.js';
import { sendMessage } from './groups.js';
import type { Actor } from './history.js';
import { hub } from './lib/hub.js';
import { newId, sha256, token as randomToken } from './lib/ids.js';
import { addLink, resolveEntity } from './links.js';
import { forgetMemory, retainMemory } from './memory/orchestrator.js';
import { containsSecret } from './memory/scrub.js';
import type { BrainEntityKind, BrainNodeType, EntityType, McpTokenInfo } from './types.js';
import { deleteVaultNote, listVaultNotes, readVaultNote, searchVaultNotes, writeVaultNote } from './vault-notes.js';

/**
 * Built-in MCP (Model Context Protocol) Streamable HTTP server for Kanto Bot's
 * Second Brain. Mounts at /mcp so external AI clients (Claude Desktop, Claude
 * Code, Cursor, Codex, remote Hermes clients) can share the same unified memory
 * graph and local Markdown vault over localhost or Tailscale.
 */

interface McpTokenRow {
  id: string;
  name: string;
  token_hash: string;
  token_prefix: string;
  scope: 'read' | 'read_write';
  last_used_at: number | null;
  request_count: number;
  created_at: number;
  revoked_at: number | null;
}

const toTokenInfo = (r: McpTokenRow): McpTokenInfo => ({
  id: r.id,
  name: r.name,
  tokenPrefix: r.token_prefix,
  scope: r.scope,
  lastUsedAt: r.last_used_at,
  requestCount: r.request_count,
  createdAt: r.created_at,
  revokedAt: r.revoked_at,
});

export function listMcpTokens(): McpTokenInfo[] {
  return (db.prepare('SELECT * FROM mcp_tokens ORDER BY created_at DESC').all() as McpTokenRow[]).map(toTokenInfo);
}

export function createMcpToken(name: string, scope: 'read' | 'read_write' = 'read_write'): { info: McpTokenInfo; secret: string } {
  const cleanName = name.replace(/\s+/g, ' ').trim().slice(0, 80) || 'External agent';
  const cleanScope = scope === 'read' ? 'read' : 'read_write';
  const id = newId('mcp');
  const secret = `kano_mcp_${randomToken(24)}`;
  const prefix = secret.slice(0, 16);
  const ts = now();
  db.prepare('INSERT INTO mcp_tokens(id,name,token_hash,token_prefix,scope,created_at) VALUES (?,?,?,?,?,?)')
    .run(id, cleanName, sha256(secret), prefix, cleanScope, ts);
  hub.emit({ type: 'changed', what: 'brain' });
  const row = db.prepare('SELECT * FROM mcp_tokens WHERE id=?').get(id) as McpTokenRow;
  return { info: toTokenInfo(row), secret };
}

export function revokeMcpToken(id: string): boolean {
  const res = db.prepare('UPDATE mcp_tokens SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(now(), id);
  if (res.changes > 0) hub.emit({ type: 'changed', what: 'brain' });
  return res.changes > 0;
}

export function verifyMcpToken(rawToken: string | null | undefined): McpTokenInfo | null {
  if (!rawToken) return null;
  const hash = sha256(rawToken.trim());
  const row = db.prepare('SELECT * FROM mcp_tokens WHERE token_hash=? AND revoked_at IS NULL').get(hash) as McpTokenRow | undefined;
  if (!row) return null;
  db.prepare('UPDATE mcp_tokens SET last_used_at=?, request_count=request_count+1 WHERE id=?').run(now(), row.id);
  return toTokenInfo({ ...row, last_used_at: now(), request_count: row.request_count + 1 });
}

interface McpToolDef {
  name: string;
  description: string;
  write?: boolean;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, actor: Actor) => unknown;
}

const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'brain_recall',
    description: 'Search the unified second brain (shared facts, people, places, projects, goals, decisions, and Markdown vault manuals) using BM25 + 1-hop knowledge graph expansion. Returns compact, token-efficient results.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to recall (omit or empty to return most recent items)' },
        limit: { type: 'integer', minimum: 1, maximum: 40, default: 12 },
        types: { type: 'array', items: { type: 'string', enum: ['fact', 'person', 'place', 'topic', 'device', 'preference', 'model', 'vault', 'project', 'goal', 'decision', 'document'] } },
        include_graph: { type: 'boolean', default: true, description: 'Include 1-hop connected neighbors from the memory graph' },
      },
    },
    run(args) {
      const query = typeof args.query === 'string' ? args.query : '';
      const limit = typeof args.limit === 'number' ? args.limit : 12;
      const types = Array.isArray(args.types) ? (args.types.filter((t): t is BrainNodeType => typeof t === 'string')) : undefined;
      const includeGraph = args.include_graph !== false;
      return { hits: brainRecall(query, { sharedOnly: true, limit, types, includeGraph }) };
    },
  },
  {
    name: 'brain_reflect',
    description: 'Synthesize a structured brief around a person, project, goal, device, or topic: stated facts, inferred facts, entities, decisions, goals, relevant vault manual excerpts, and graph connections.',
    inputSchema: {
      type: 'object',
      required: ['topic'],
      properties: {
        topic: { type: 'string', description: 'Person, project, topic, or question to reflect on' },
      },
    },
    run(args) {
      const topic = typeof args.topic === 'string' ? args.topic : '';
      return brainReflect(topic, { sharedOnly: true });
    },
  },
  {
    name: 'brain_retain',
    description: 'Store one durable shared fact in the unified second brain so every connected agent (Kanto Hermes agents, Claude, Cursor, etc.) knows it. Never store passwords, API keys, or secrets.',
    write: true,
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', minLength: 3, maxLength: 600, description: 'Clear, standalone fact to remember' },
        basis: { type: 'string', enum: ['stated', 'inferred'], default: 'stated' },
        category: { type: 'string', default: 'fact', description: 'Optional category (fact, person, place, preference, project, experience, observation)' },
        entities: { type: 'array', items: { type: 'string' }, description: 'Names of people, places, devices, or topics this fact relates to' },
        project: { type: 'string', description: 'Optional project name or id' },
        quote: { type: 'string', maxLength: 300, description: 'Exact user wording if stated' },
      },
    },
    async run(args, actor) {
      const text = typeof args.text === 'string' ? args.text : '';
      if (containsSecret(text)) throw new Error('Refusing to store a secret or credential in Second Brain memory.');
      const basis = args.basis === 'inferred' ? 'inferred' : 'stated';
      const category = typeof args.category === 'string' ? args.category : 'fact';
      const entities = Array.isArray(args.entities) ? args.entities.map(String) : [];
      const projectRef = typeof args.project === 'string' && args.project.trim() ? resolveEntity('project', args.project) : null;
      const fact = brainRetain({
        text,
        scope: 'shared',
        projectId: projectRef?.id ?? null,
        category,
        entities,
        basis,
        source: { kind: 'import', quote: typeof args.quote === 'string' ? args.quote : undefined },
      }, actor);
      let hindsightSynced = true;
      let hindsightError: string | null = null;
      try {
        await retainMemory({
          content: text,
          scope: projectRef ? 'project' : 'global',
          projectId: projectRef?.id ?? null,
          epistemicType: basis === 'stated' ? 'user_explicit' : 'inferred',
          category,
          entities,
          source: { kind: 'mcp', quote: typeof args.quote === 'string' ? args.quote : undefined },
        }, { kind: 'owner', label: actor.name });
      } catch (e: any) {
        hindsightSynced = false;
        hindsightError = String(e?.message ?? e);
      }
      return { saved: true, fact_id: fact.id, scope: fact.scope, hindsight_synced: hindsightSynced, ...(hindsightError ? { hindsight_error: hindsightError } : {}) };
    },
  },
  {
    name: 'brain_forget',
    description: 'Delete a memory record by id from Kanto Second Brain and Hindsight.',
    write: true,
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Memory record id to delete' },
      },
    },
    async run(args, actor) {
      const id = String(args.id ?? '').trim();
      if (!id) throw new Error('id is required');
      await forgetMemory(id, { kind: 'owner', label: actor.name });
      return { deleted: true, id };
    },
  },
  {
    name: 'brain_entity_upsert',
    description: 'Create or update a typed neuron on the memory map (person, place, topic, device, preference, or standing mental model).',
    write: true,
    inputSchema: {
      type: 'object',
      required: ['kind', 'name'],
      properties: {
        kind: { type: 'string', enum: [...BRAIN_ENTITY_KINDS] },
        name: { type: 'string', minLength: 1, maxLength: 120 },
        summary: { type: 'string', maxLength: 1200 },
        tags: { type: 'array', items: { type: 'string' } },
        aliases: { type: 'array', items: { type: 'string' } },
        vault_path: { type: 'string', description: 'Optional path to a detailed Markdown manual in the vault' },
      },
    },
    run(args, actor) {
      const kind = String(args.kind ?? '') as BrainEntityKind;
      const entity = upsertEntity({
        kind,
        name: String(args.name ?? ''),
        summary: typeof args.summary === 'string' ? args.summary : undefined,
        tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
        aliases: Array.isArray(args.aliases) ? args.aliases.map(String) : undefined,
        vaultPath: typeof args.vault_path === 'string' ? args.vault_path : undefined,
      }, actor);
      return { saved: true, entity };
    },
  },
  {
    name: 'brain_link',
    description: 'Connect two nodes on the memory map. Specify endpoints as "type:title or id" (types: entity, fact, vault, project, goal, decision, document).',
    write: true,
    inputSchema: {
      type: 'object',
      required: ['from', 'to'],
      properties: {
        from: { type: 'string', description: 'e.g. "entity:Spencer" or "project:Kanto Bot"' },
        to: { type: 'string', description: 'e.g. "vault:Guides/Video Editing.md" or "goal:Ship v2"' },
        relation: { type: 'string', default: 'related to', maxLength: 40 },
        reason: { type: 'string', default: '', maxLength: 300 },
      },
    },
    run(args, actor) {
      const parse = (raw: string) => {
        const i = raw.indexOf(':');
        if (i <= 0) return null;
        return resolveEntity(raw.slice(0, i).trim() as EntityType, raw.slice(i + 1).trim());
      };
      const from = parse(String(args.from ?? ''));
      const to = parse(String(args.to ?? ''));
      if (!from || !to) throw new Error(`Could not resolve ${!from ? args.from : args.to}. Use "type:title or id".`);
      const link = addLink({
        from,
        to,
        relation: typeof args.relation === 'string' && args.relation.trim() ? args.relation : 'related to',
        reason: typeof args.reason === 'string' && args.reason.trim() ? args.reason : `Linked via MCP (${actor.name})`,
        source: { kind: 'agent', agentId: actor.id ?? undefined },
        status: 'suggested',
      });
      return { linked: !!link, link };
    },
  },
  {
    name: 'brain_graph',
    description: 'Inspect the memory map: returns summary stats, nodes, and edges (optionally filtered by query or node types).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        types: { type: 'array', items: { type: 'string' } },
      },
    },
    run(args) {
      const g = getBrainGraph({
        sharedOnly: true,
        q: typeof args.query === 'string' ? args.query : undefined,
        types: Array.isArray(args.types) ? (args.types.filter((t): t is BrainNodeType => typeof t === 'string')) : undefined,
      });
      return { stats: g.stats, nodes: g.nodes.slice(0, 120), edges: g.edges.slice(0, 200) };
    },
  },
  {
    name: 'vault_list',
    description: 'List Markdown manuals and notes stored in the local Obsidian-compatible vault (~/.kanobot/vault).',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Optional folder name (e.g. People, Projects, Guides, Devices, Notes)' },
        tag: { type: 'string', description: 'Optional tag filter' },
      },
    },
    run(args) {
      const notes = listVaultNotes({
        folder: typeof args.folder === 'string' ? args.folder : undefined,
        tag: typeof args.tag === 'string' ? args.tag : undefined,
      });
      return { count: notes.length, notes };
    },
  },
  {
    name: 'vault_read',
    description: 'Read the full Markdown content, frontmatter metadata, wikilinks, and backlinks of a vault note.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Vault-relative path, e.g. "Guides/Editing.md"' },
      },
    },
    run(args) {
      const note = readVaultNote(String(args.path ?? ''));
      if (!note) throw new Error(`Vault note not found: ${args.path}`);
      return note;
    },
  },
  {
    name: 'vault_write',
    description: 'Create or update a Markdown manual/note in the local Obsidian-compatible vault (~/.kanobot/vault). Use [[WikiLinks]] to connect notes on the memory map.',
    write: true,
    inputSchema: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        path: { type: 'string', description: 'Vault-relative path, e.g. "Devices/Mac-Mini.md"' },
        content: { type: 'string', description: 'Full Markdown content (optional YAML frontmatter supported)' },
        reason: { type: 'string', description: 'Short note on why this file was created or updated' },
      },
    },
    run(args, actor) {
      const note = writeVaultNote(
        String(args.path ?? ''),
        String(args.content ?? ''),
        actor,
        { reason: typeof args.reason === 'string' ? args.reason : `Updated via MCP (${actor.name})` },
      );
      return { saved: true, path: note.path, title: note.title, wikilinks: note.wikilinks };
    },
  },
  {
    name: 'vault_search',
    description: 'Search inside all Markdown manuals and notes in the local vault.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 30, default: 12 },
      },
    },
    run(args) {
      return { results: searchVaultNotes(String(args.query ?? ''), typeof args.limit === 'number' ? args.limit : 12) };
    },
  },
  {
    name: 'vault_delete',
    description: 'Delete a Markdown note from the local Obsidian-compatible vault.',
    write: true,
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Vault-relative path to delete' },
      },
    },
    run(args, actor) {
      const ok = deleteVaultNote(String(args.path ?? ''), actor);
      return { deleted: ok, path: String(args.path ?? '') };
    },
  },
  {
    name: 'kano_list_agents',
    description: 'List Kanto Bot agents so external tools (Claude Code, Cursor, Codex, or remote Hermes) can see who is available.',
    inputSchema: { type: 'object', properties: {} },
    run() {
      return {
        agents: listAgents().map((a) => ({
          id: a.id,
          name: a.name,
          role: a.role,
          exec_target: a.execTarget,
          status: a.status,
          main_chat_id: a.activeChatId,
        })),
      };
    },
  },
  {
    name: 'kano_list_chats',
    description: 'List recent Kanto Bot conversations so external tools on another device can continue a thread.',
    inputSchema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'Optional agent ID to filter chats' },
      },
    },
    run(args) {
      const agentId = typeof args.agent_id === 'string' && args.agent_id.trim() ? args.agent_id.trim() : undefined;
      const seen = new Map<string, ReturnType<typeof listChats>[number]>();
      const source = agentId ? listChats(agentId) : listAgents().flatMap((a) => listChats(a.id));
      for (const c of source) if (!seen.has(c.id)) seen.set(c.id, c);
      return {
        chats: [...seen.values()]
          .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
          .slice(0, 40)
          .map((c) => ({
            id: c.id,
            agent_id: c.agentId,
            kind: c.kind,
            title: c.title,
            last_activity_at: c.lastActivityAt,
          })),
      };
    },
  },
  {
    name: 'kano_send_message',
    description: 'Send a message into a Kanto Bot chat from an external device/agent (Claude Code, Cursor, Codex, etc.) to trigger or coordinate with a Kanto agent.',
    write: true,
    inputSchema: {
      type: 'object',
      required: ['chat_id', 'text'],
      properties: {
        chat_id: { type: 'string', description: 'Target chat ID from kano_list_chats' },
        text: { type: 'string', minLength: 1, maxLength: 12000, description: 'Message text to send into the chat' },
      },
    },
    run(args, actor) {
      const chat = getChat(String(args.chat_id ?? ''));
      if (!chat) throw new Error('Chat not found.');
      const text = String(args.text ?? '').trim();
      if (!text) throw new Error('text is required.');
      const runs = sendMessage(chat, text, [], { originDevice: actor.name });
      return { sent: true, chat_id: chat.id, runs: runs.map((r) => ({ id: r.id, agent_id: r.agentId, status: r.status })) };
    },
  },
  {
    name: 'kano_devices_list',
    description: 'List Kanto Bot connected client devices and paired remote SSH/Tailscale devices.',
    inputSchema: { type: 'object', properties: {} },
    run() {
      return {
        connected_clients: listConnectedClients(),
        remote_devices: listRemoteDevices(),
      };
    },
  },
];

const PROTOCOL_VERSION = '2025-03-26';
const MAX_BATCH_REQUESTS = 25;

async function handleRpc(msg: any, tok: McpTokenInfo): Promise<{ response?: unknown; isNotification?: boolean }> {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return { response: { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' } } };
  }
  const id = msg.id;
  const isNotification = id === undefined;
  const method = msg.method as string;
  const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
  const ok = (result: unknown) => (isNotification ? { isNotification: true } : { response: { jsonrpc: '2.0', id, result } });
  const err = (code: number, message: string) => (isNotification ? { isNotification: true } : { response: { jsonrpc: '2.0', id, error: { code, message } } });

  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION;
    return ok({
      protocolVersion: requested || PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
      serverInfo: { name: 'kano-second-brain', version: config.version },
      instructions: 'Kanto Bot unified Second Brain & cross-device bridge. Use brain_recall and brain_reflect for compact context, brain_retain to save durable shared facts, vault_* tools for Obsidian Markdown manuals, and kano_* tools to coordinate across devices and chats.',
    });
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return { isNotification: true };
  }
  if (method === 'ping') {
    return ok({});
  }
  if (method === 'tools/list') {
    return ok({
      tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    });
  }
  if (method === 'tools/call') {
    const toolName = String(params.name ?? '');
    const tool = MCP_TOOLS.find((t) => t.name === toolName);
    if (!tool) return err(-32602, `Unknown tool: ${toolName}`);
    if (tool.write && tok.scope !== 'read_write') {
      return ok({
        content: [{ type: 'text', text: JSON.stringify({ error: `Token "${tok.name}" is read-only and cannot call ${tool.name}.` }) }],
        isError: true,
      });
    }
    const actor: Actor = { kind: 'agent', id: tok.id, name: `MCP: ${tok.name}` };
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    try {
      const result = await tool.run(args, actor);
      return ok({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
    } catch (e: any) {
      return ok({ content: [{ type: 'text', text: JSON.stringify({ error: String(e?.message ?? e) }) }], isError: true });
    }
  }
  if (method === 'resources/list') {
    const vaultResources = listVaultNotes().map((n) => ({
      uri: `kano://vault/${n.path.split('/').map(encodeURIComponent).join('/')}`,
      name: n.title,
      description: n.summary || n.path,
      mimeType: 'text/markdown',
    }));
    return ok({
      resources: [
        { uri: 'kano://brain/summary', name: 'Second Brain Overview', description: 'Counts and recent highlights from the unified memory graph', mimeType: 'application/json' },
        ...vaultResources,
      ],
    });
  }
  if (method === 'resources/read') {
    const uri = String(params.uri ?? '');
    if (uri === 'kano://brain/summary') {
      const g = getBrainGraph({ sharedOnly: true });
      const summary = { stats: g.stats, recent: g.nodes.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 25).map((n) => ({ id: n.id, type: n.type, label: n.label, detail: n.detail.slice(0, 200) })) };
      return ok({ contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(summary, null, 2) }] });
    }
    if (uri.startsWith('kano://vault/')) {
      let rel: string;
      try { rel = uri.slice('kano://vault/'.length).split('/').map(decodeURIComponent).join('/'); }
      catch { return err(-32002, `Invalid resource URI: ${uri}`); }
      const note = readVaultNote(rel);
      if (!note) return err(-32002, `Resource not found: ${uri}`);
      return ok({ contents: [{ uri, mimeType: 'text/markdown', text: note.content }] });
    }
    return err(-32002, `Unknown resource URI: ${uri}`);
  }

  return err(-32601, `Method not found: ${method}`);
}

export const mcpRoute = new Hono();

function extractBearer(authHeader: string | undefined, apiKeyHeader: string | undefined): string | null {
  if (authHeader && /^Bearer\s+/i.test(authHeader)) return authHeader.replace(/^Bearer\s+/i, '').trim();
  if (apiKeyHeader?.trim()) return apiKeyHeader.trim();
  return null;
}

mcpRoute.get('/', (c) => {
  return c.json({
    server: 'kano-second-brain',
    protocol: 'mcp-streamable-http',
    protocolVersion: PROTOCOL_VERSION,
    auth: 'Authorization: Bearer <token>',
    tools: MCP_TOOLS.map((t) => t.name),
  });
});

mcpRoute.post('/', async (c) => {
  const bearer = extractBearer(c.req.header('authorization'), c.req.header('x-api-key'));
  const tok = verifyMcpToken(bearer);
  if (!tok) {
    c.header('www-authenticate', 'Bearer realm="kano-second-brain"');
    return c.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized. Supply a valid Kanto MCP bearer token.' } }, 401);
  }
  let payload: unknown;
  try { payload = await c.req.json(); }
  catch { return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON.' } }, 400); }

  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: empty batch.' } }, 400);
    }
    if (payload.length > MAX_BATCH_REQUESTS) {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `Batch size exceeds limit of ${MAX_BATCH_REQUESTS} requests.` } }, 400);
    }
    const results = await Promise.all(payload.map((m) => handleRpc(m, tok)));
    const replies = results.filter((r) => !r.isNotification && r.response !== undefined).map((r) => r.response);
    if (!replies.length) return c.body(null, 202);
    return c.json(replies);
  }
  const out = await handleRpc(payload, tok);
  if (out.isNotification || out.response === undefined) return c.body(null, 202);
  return c.json(out.response);
});
