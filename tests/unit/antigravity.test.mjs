import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-agy-'));
process.env.KANO_HOME = tmp;
process.env.KANO_TEST_MODE = '1';

const {
  antigravityMcpServerName,
  normalizeAgyToolName,
  parseAgyLoginStatus,
  parseAgyLoginUrl,
  parseAgyModelsOutput,
  parseAgyStreamLine,
  syncAntigravityMcpConfig,
} = await import('../../server/src/antigravity.ts');
const { bridge } = await import('../../server/src/bridge/routes.ts');
const { db } = await import('../../server/src/db.ts');
const { sha256 } = await import('../../server/src/lib/ids.ts');

test('parseAgyLoginStatus extracts signed-in email and unauthenticated state', () => {
  const ok = parseAgyLoginStatus(0, 'Signed in as user@example.com (Google OAuth).\n', '');
  assert.equal(ok.authenticated, true);
  assert.equal(ok.account, 'user@example.com');

  const no = parseAgyLoginStatus(1, '', 'Not signed in.');
  assert.equal(no.authenticated, false);
  assert.equal(no.account, null);
});

test('parseAgyModelsOutput parses agy models output with spinner lines', () => {
  const raw = [
    '\r⠋ Fetching available models...\r⠙ Fetching available models...\r',
    'gemini-4-neon-high             Gemini 4 Neon (High)',
    'gemini-4-carbon-medium         Gemini 4 Carbon (Medium)',
    'claude-opus-5-5-high           Claude Opus 5.5 (High)',
    'claude-sonnet-5-5-high         Claude Sonnet 5.5 (High)',
  ].join('\n');
  const models = parseAgyModelsOutput(raw);
  assert.deepEqual(models.map((m) => m.id), [
    'gemini-4-neon-high',
    'gemini-4-carbon-medium',
    'claude-opus-5-5-high',
    'claude-sonnet-5-5-high',
  ]);
  assert.equal(models[0].label, 'Gemini 4 Neon (High)');
});

test('parseAgyLoginUrl extracts Google OAuth authorize URL', () => {
  const out = [
    'Open this URL in a browser to sign in with Google:',
    '',
    '  https://accounts.google.com/o/oauth2/auth?client_id=abc&state=xyz',
    '',
    'Paste the authorization code (or full callback URL) and press Enter:',
  ].join('\n');
  assert.equal(parseAgyLoginUrl(out), 'https://accounts.google.com/o/oauth2/auth?client_id=abc&state=xyz');
});

test('parseAgyStreamLine decodes init, text deltas, tools, and result events', () => {
  const initEv = parseAgyStreamLine(JSON.stringify({
    event: 'init',
    conversation_id: 'conv-123',
    init: { model: 'gemini-4-neon-high' },
  }));
  assert.deepEqual(initEv, { type: 'init', conversationId: 'conv-123', model: 'gemini-4-neon-high' });

  const deltaEv = parseAgyStreamLine(JSON.stringify({
    event: 'step_update',
    step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Hello' },
  }));
  assert.deepEqual(deltaEv, { type: 'text_delta', delta: 'Hello' });

  const toolStart = parseAgyStreamLine(JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 2,
      state: 'ACTIVE',
      step_type: 'tool',
      tool_name: 'run_command',
      tool_info: { name: 'run_command', parameters: { CommandLine: 'ls -la' } },
    },
  }));
  assert.deepEqual(toolStart, { type: 'tool_started', stepIndex: 2, name: 'run_command', preview: 'ls -la' });

  const toolDone = parseAgyStreamLine(JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 2,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'run_command',
      duration_seconds: 0.42,
      tool_info: { name: 'run_command', output: 'file1\nfile2' },
    },
  }));
  assert.deepEqual(toolDone, {
    type: 'tool_completed',
    stepIndex: 2,
    name: 'run_command',
    durationSec: 0.42,
    error: false,
    preview: 'file1\nfile2',
  });

  const resultEv = parseAgyStreamLine(JSON.stringify({
    event: 'result',
    result: {
      conversation_id: 'conv-123',
      status: 'SUCCESS',
      response: 'Hello world',
      usage: { input_tokens: 100, output_tokens: 12, cache_read_tokens: 50 },
    },
  }));
  assert.deepEqual(resultEv, {
    type: 'completed',
    conversationId: 'conv-123',
    response: 'Hello world',
    usage: { input_tokens: 100, output_tokens: 12, cache_read_tokens: 50 },
  });

  const mcpLazy = parseAgyStreamLine(JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 3,
      state: 'ACTIVE',
      step_type: 'tool',
      tool_name: 'call_mcp_tool',
      tool_info: {
        name: 'call_mcp_tool',
        parameters: { ServerName: 'kano_clive', ToolName: 'ask_agent', Arguments: { agent: 'Chief', message: 'Hi' } },
      },
    },
  }));
  assert.equal(mcpLazy?.type, 'tool_started');
  if (mcpLazy?.type === 'tool_started') {
    assert.equal(mcpLazy.name, 'ask_agent');
  }

  assert.equal(normalizeAgyToolName('mcp_kano_clive_ask_agent', 'kano_clive'), 'ask_agent');
  assert.equal(normalizeAgyToolName('kano_clive/list_agents', 'kano_clive'), 'list_agents');
  assert.equal(normalizeAgyToolName('run_command', 'kano_clive'), 'run_command');
});

test('syncAntigravityMcpConfig writes per-profile MCP config and preserves other servers', () => {
  const ws = fs.mkdtempSync(path.join(tmp, 'ws-'));
  const agentsDir = path.join(ws, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.writeFileSync(path.join(agentsDir, 'mcp_config.json'), JSON.stringify({
    mcpServers: { existing_tool: { command: 'echo', args: ['hi'] } },
  }));

  const name = syncAntigravityMcpConfig('clive-bot', {
    cwd: ws,
    bridgeUrl: 'http://127.0.0.1:8787',
    bridgeToken: 'secret-bridge-token',
  });
  assert.equal(name, antigravityMcpServerName('clive-bot'));
  assert.equal(name, 'kano_clive-bot');

  const written = JSON.parse(fs.readFileSync(path.join(agentsDir, 'mcp_config.json'), 'utf8'));
  assert.deepEqual(written.mcpServers.existing_tool, { command: 'echo', args: ['hi'] });
  assert.equal(written.mcpServers['kano_clive-bot'].serverUrl, 'http://127.0.0.1:8787/bridge/mcp');
  assert.equal(written.mcpServers['kano_clive-bot'].headers.Authorization, 'Bearer secret-bridge-token');
  assert.equal(written.mcpServers['kano_clive-bot'].headers['X-Kano-Profile'], 'clive-bot');
  assert.equal(written.mcpServers['kano_clive-bot'].tools.ask_agent.eager, true);
  assert.equal(written.mcpServers['kano_clive-bot'].tools.list_agents.eager, true);
});

test('Streamable HTTP /bridge/mcp handles auth, initialize, tools/list, and tools/call', async () => {
  const tok = 'test-mcp-bridge-token-12345';
  const nowTs = Date.now();
  db.prepare(`INSERT INTO agents(id,name,role,profile,provider,model,exec_target,bridge_token_hash,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('ag_clive', 'Clive', 'Assistant', 'clive', 'antigravity', 'gemini-4-neon-high', 'local', sha256(tok), 'ready', nowTs, nowTs);
  db.prepare(`INSERT INTO agents(id,name,role,profile,provider,model,exec_target,bridge_token_hash,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('ag_chief', 'Chief', 'Coordinator', 'chief', 'antigravity', 'gemini-4-neon-high', 'local', sha256('other-tok'), 'ready', nowTs, nowTs);

  const app = new Hono();
  app.route('/bridge', bridge);
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/bridge/mcp`;

  const req = (body, headers = {}) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

  try {
    // Unauthenticated -> 401
    const unauth = await req({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(unauth.status, 401);

    const authHeaders = { Authorization: `Bearer ${tok}`, 'X-Kano-Profile': 'clive' };

    // initialize
    const initRes = await req({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, authHeaders);
    assert.equal(initRes.status, 200);
    const initJson = await initRes.json();
    assert.equal(initJson.result.serverInfo.name, 'kano-bridge');
    assert.equal(initJson.result.protocolVersion, '2025-03-26');

    // notifications/initialized -> 202
    const notifRes = await req({ jsonrpc: '2.0', method: 'notifications/initialized' }, authHeaders);
    assert.equal(notifRes.status, 202);

    // tools/list -> contains list_agents, ask_agent, remember_fact
    const listRes = await req({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, authHeaders);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const names = listJson.result.tools.map((t) => t.name);
    assert.ok(names.includes('list_agents'), 'list_agents should be exposed via MCP');
    assert.ok(names.includes('ask_agent'), 'ask_agent should be exposed via MCP');
    assert.ok(names.includes('remember_fact'), 'remember_fact should be exposed via MCP');

    // tools/call list_agents -> returns Chief (the other bot)
    const callRes = await req({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_agents', arguments: {} } }, authHeaders);
    assert.equal(callRes.status, 200);
    const callJson = await callRes.json();
    assert.equal(callJson.result.isError, false);
    const payload = JSON.parse(callJson.result.content[0].text);
    assert.ok(Array.isArray(payload));
    assert.ok(payload.some((a) => a.name === 'Chief'), 'Chief should be listed by list_agents');
  } finally {
    server.close();
  }
});
