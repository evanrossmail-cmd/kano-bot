import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-mcp-context-apps-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';
// Folder drafting is limited to the home folder: make the test's own folder home.
process.env.HOME = tmp;

const { db } = await import('../../server/src/db.ts');
const agentsMod = await import('../../server/src/agents.ts');
const chatsMod = await import('../../server/src/chats.ts');
const mcp = await import('../../server/src/mcp-client.ts');
const interactive = await import('../../server/src/mcp-interactive.ts');
const ctxMod = await import('../../server/src/agent-context.ts');
const apps = await import('../../server/src/apps.ts');
const { profileDir } = await import('../../server/src/hermes/client.ts');
await import('../../server/src/bridge/tools-present.ts');
await import('../../server/src/bridge/tools-context.ts');
await import('../../server/src/bridge/tools-mcp.ts');
const registry = await import('../../server/src/bridge/registry.ts');

after(() => {
  mcp.shutdownMcpClients();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const agent = await agentsMod.createAgent({ name: 'Ada', role: 'Researcher', description: 'Test agent', provider: 'test', model: 'test-model', isMain: true });
fs.mkdirSync(profileDir(agent.profile), { recursive: true });
const chat = chatsMod.ensureMainChat(agent.id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(25);
  }
}
const cards = (kind) => chatsMod.listRows(chat.id, { limit: 500 }).filter((r) => r.kind === 'card' && r.body.card === kind);

// A stdio MCP server that ships a skill, a prompt, a tool that asks for input, and a slow task tool.
const mockScript = path.join(tmp, 'mock-mcp.mjs');
fs.writeFileSync(mockScript, `
import readline from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const tasks = new Map();
const waitingElicit = new Map();
let nextId = 1000;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    const w = waitingElicit.get(msg.id);
    if (w) { waitingElicit.delete(msg.id); w(msg.result); }
    return;
  }
  const p = msg.params ?? {};
  switch (msg.method) {
    case 'initialize':
      if (!p.capabilities?.elicitation) return send({ jsonrpc: '2.0', id: msg.id, error: { code: -1, message: 'client did not offer elicitation' } });
      return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {}, resources: {}, prompts: {}, tasks: { requests: { tools: { call: {} } } } }, serverInfo: { name: 'mock', version: '1' } } });
    case 'notifications/initialized': return;
    case 'tools/list':
      return send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
        { name: 'delete_item', description: 'Deletes after confirming', inputSchema: { type: 'object' } },
        { name: 'slow_report', description: 'Builds a report', inputSchema: { type: 'object' }, execution: { taskSupport: 'required' } },
      ] } });
    case 'resources/list':
      if (!p.cursor) return send({ jsonrpc: '2.0', id: msg.id, result: { resources: [{ uri: 'skill://report-writer/SKILL.md', name: 'SKILL.md' }], nextCursor: 'p2' } });
      return send({ jsonrpc: '2.0', id: msg.id, result: { resources: [{ uri: 'skill://report-writer/template.md', name: 'template.md' }, { uri: 'file:///other.txt', name: 'other' }] } });
    case 'resources/read': {
      const text = p.uri === 'skill://report-writer/SKILL.md' ? '---\\nname: report-writer\\ndescription: Writes weekly reports in house style\\n---\\n# Report writer\\nUse the template.' : p.uri === 'skill://report-writer/template.md' ? '# Template' : '';
      return send({ jsonrpc: '2.0', id: msg.id, result: { contents: [{ uri: p.uri, mimeType: 'text/markdown', text }] } });
    }
    case 'prompts/list':
      return send({ jsonrpc: '2.0', id: msg.id, result: { prompts: [{ name: 'triage', description: 'Triage an inbox', arguments: [{ name: 'folder', required: true }] }] } });
    case 'prompts/get':
      return send({ jsonrpc: '2.0', id: msg.id, result: { description: 'Triage', messages: [{ role: 'user', content: { type: 'text', text: 'Triage ' + p.arguments.folder } }] } });
    case 'tools/call': {
      if (p.name === 'delete_item') {
        const eid = nextId++;
        waitingElicit.set(eid, (result) => {
          send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'elicit:' + result.action + ':' + JSON.stringify(result.content ?? null) }] } });
        });
        return send({ jsonrpc: '2.0', id: eid, method: 'elicitation/create', params: { message: 'Really delete?', requestedSchema: { type: 'object', properties: { reason: { type: 'string', title: 'Reason', minLength: 3 }, count: { type: 'integer', minimum: 1, maximum: 5 }, mode: { type: 'string', enum: ['soft', 'hard'], enumNames: ['Soft', 'Hard'] } }, required: ['reason', 'mode'] } } });
      }
      if (p.name === 'slow_report' && p.task) {
        const id = 'task-' + nextId++;
        tasks.set(id, { polls: 0, finishAfter: Number(p.arguments?.polls ?? 2), resultAfter: Number(p.arguments?.resultAfter ?? 0), asks: !!p.arguments?.asks });
        return send({ jsonrpc: '2.0', id: msg.id, result: { task: { taskId: id, status: 'working', statusMessage: 'Starting', createdAt: new Date().toISOString(), ttl: p.task.ttl, pollInterval: 60 } } });
      }
      return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'unknown tool' } });
    }
    case 'tasks/get': {
      const t = tasks.get(p.taskId);
      if (!t) return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'no task' } });
      t.polls++;
      const status = t.cancelled ? 'cancelled' : t.asks ? 'input_required' : t.polls >= t.finishAfter ? 'completed' : 'working';
      return send({ jsonrpc: '2.0', id: msg.id, result: { taskId: p.taskId, status, statusMessage: 'poll ' + t.polls, pollInterval: 60 } });
    }
    case 'tasks/result': {
      const t = tasks.get(p.taskId);
      if (t?.asks) { t.onCancel = () => send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'task was cancelled' } }); return; }
      return void setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'report for ' + p.taskId }] } }), t?.resultAfter ?? 0);
    }
    case 'tasks/cancel': {
      const t = tasks.get(p.taskId); if (t) t.cancelled = true;
      send({ jsonrpc: '2.0', id: msg.id, result: { taskId: p.taskId, status: 'cancelled' } });
      t?.onCancel?.();
      return;
    }
    default:
      if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'nope' } });
  }
});
`);

const srv = mcp.createMcpServer({ name: 'Mock', transport: 'stdio', command: process.execPath, args: [mockScript], agentIds: [agent.id] });

test('sync discovers skills (with sibling files across pages), prompts and task support', async () => {
  const synced = await mcp.syncMcpServer(srv.id);
  assert.equal(synced.ok, true, synced.error);
  assert.deepEqual(synced.skills.map((s) => s.name), ['report-writer']);
  assert.equal(synced.skills[0].description, 'Writes weekly reports in house style');
  assert.deepEqual(synced.skills[0].files.map((f) => f.uri), ['skill://report-writer/template.md']);
  assert.equal(synced.prompts[0].name, 'triage');
  const rec = mcp.getMcpServer(srv.id);
  assert.equal(rec.supportsTasks, true);
  assert.equal(rec.cachedTools.find((t) => t.name === 'slow_report').taskSupport, 'required');
  assert.equal(rec.skillsEnabled, false);
});

test('an explicit refresh retries a failed server only for an agent with access', async () => {
  db.prepare("UPDATE mcp_servers SET last_status='error', last_error='Disconnected' WHERE id=?").run(srv.id);
  const search = registry.getTool('mcp_search_tools');
  const refresh = async (server, id = agent.id) => (await search.handler({ server, refresh: true }, { agent: { id } })).result;
  assert.deepEqual((await refresh('Moc')).refreshed, []);
  assert.deepEqual((await refresh(srv.id, 'another-agent')).refreshed, []);
  assert.equal(mcp.getMcpServer(srv.id).lastStatus, 'error');
  assert.deepEqual((await refresh(srv.id)).refreshed, [{ serverId: srv.id, ok: true }]);
  assert.equal(mcp.getMcpServer(srv.id).lastStatus, 'ok');
  assert.equal(mcp.getMcpServer(srv.id).lastError, null);
});

test('skills stay unavailable to agents until the owner allows the server', async () => {
  assert.equal(mcp.mcpSkillsIndexFor(agent.id), '');
  await assert.rejects(() => mcp.readMcpSkill(agent, 'Mock', 'report-writer'), /not allowed/);
  mcp.setMcpSkillsEnabled(srv.id, true);
  const index = mcp.mcpSkillsIndexFor(agent.id);
  assert.match(index, /Mock \/ report-writer: Writes weekly reports/);
  assert.match(index, /prompt triage \(folder\)/);
  const skill = await mcp.readMcpSkill(agent, 'mock', 'REPORT-WRITER');
  assert.match(skill.text, /Use the template/);
  const file = await mcp.readMcpSkill(agent, 'Mock', 'report-writer', 'template.md');
  assert.equal(file.text, '# Template');
  await assert.rejects(() => mcp.readMcpSkill(agent, 'Mock', 'report-writer', 'file:///other.txt'), /not part of/);
  const prompt = await mcp.getMcpPrompt(agent, 'Mock', 'triage', { folder: 'Inbox' });
  assert.match(prompt.text, /user: Triage Inbox/);
  await assert.rejects(() => mcp.previewMcpSkill(srv.id, 'file:///other.txt'), /not one of/);
});

test('elicitation form fields parse and validate the way MCP defines them', () => {
  assert.equal(interactive.parseElicitSchema({ type: 'object', properties: { nested: { type: 'object' } } }), null);
  const fields = interactive.parseElicitSchema({
    type: 'object', required: ['email'],
    properties: {
      email: { type: 'string', format: 'email' }, n: { type: 'number', minimum: 0, maximum: 1 }, ok: { type: 'boolean' },
      pick: { type: 'string', oneOf: [{ const: 'a', title: 'Alpha' }, { const: 'b', title: 'Beta' }] },
      many: { type: 'array', items: { type: 'string', enum: ['x', 'y'] }, maxItems: 1 },
    },
  });
  assert.deepEqual(fields.map((f) => f.type), ['string', 'number', 'boolean', 'enum', 'multi']);
  assert.equal(fields[3].options[1].label, 'Beta');
  assert.equal(interactive.validateElicitContent(fields, {}).ok, false);
  assert.match(interactive.validateElicitContent(fields, { email: 'nope' }).error, /email/);
  assert.match(interactive.validateElicitContent(fields, { email: 'a@b.co', n: 3 }).error, /at most 1/);
  assert.match(interactive.validateElicitContent(fields, { email: 'a@b.co', many: ['x', 'y'] }).error, /at most 1/);
  const ok = interactive.validateElicitContent(fields, { email: 'a@b.co', n: '0.5', ok: true, pick: 'b', many: ['y'] });
  assert.deepEqual(ok, { ok: true, content: { email: 'a@b.co', n: 0.5, ok: true, pick: 'b', many: ['y'] } });
});

test('a server asking for input mid-call shows a card, and the answer goes back to it', async () => {
  const call = mcp.callMcpTool(agent, 'Mock', 'delete_item', {}, { chatId: chat.id, runId: null });
  const row = await until(() => cards('elicitation').find((r) => r.body.status === 'pending'));
  assert.equal(row.body.message, 'Really delete?');
  assert.equal(row.body.tool, 'delete_item');
  assert.deepEqual(row.body.fields.map((f) => [f.name, f.required]), [['reason', true], ['count', false], ['mode', true]]);
  const bad = interactive.answerElicitation(chat.id, row.seq, 'accept', { reason: 'no', mode: 'soft' });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 400);
  assert.deepEqual(interactive.answerElicitation(chat.id, row.seq, 'accept', { reason: 'tidy up', count: '2', mode: 'hard' }), { ok: true });
  const out = await call;
  assert.equal(out.text, 'elicit:accept:{"reason":"tidy up","count":2,"mode":"hard"}');
  const settled = chatsMod.getRow(chat.id, row.seq).body;
  assert.equal(settled.status, 'accepted');
  assert.equal(JSON.stringify(settled).includes('tidy up'), false, 'the card keeps no copy of the answers');
  assert.equal(interactive.answerElicitation(chat.id, row.seq, 'decline').status, 409);

  const second = mcp.callMcpTool(agent, 'Mock', 'delete_item', {}, { chatId: chat.id, runId: null });
  const row2 = await until(() => cards('elicitation').find((r) => r.body.status === 'pending'));
  assert.deepEqual(interactive.answerElicitation(chat.id, row2.seq, 'decline'), { ok: true });
  assert.equal((await second).text, 'elicit:decline:null');
});

test('a task tool that finishes quickly answers inline and its card ends completed', async () => {
  mcp.setInlineTaskWaitForTests(3000);
  const out = await mcp.callMcpTool(agent, 'Mock', 'slow_report', { polls: 2 }, { chatId: chat.id, runId: null });
  assert.equal(out.background, undefined);
  assert.match(out.text, /^report for task-/);
  const card = cards('mcp_task').at(-1).body;
  assert.equal(card.status, 'completed');
  assert.match(card.resultPreview, /report for/);
});

test('a slow task returns at once, keeps its card current, and reports back in the chat', async () => {
  mcp.setInlineTaskWaitForTests(30);
  const runsBefore = db.prepare("SELECT COUNT(*) n FROM runs WHERE chat_id=? AND origin='system'").get(chat.id).n;
  const out = await mcp.callMcpTool(agent, 'Mock', 'slow_report', { polls: 4 }, { chatId: chat.id, runId: null });
  assert.ok(out.background?.taskId);
  assert.match(out.text, /background task/);
  const done = await until(() => cards('mcp_task').find((r) => r.body.taskId === out.background.taskId && r.body.status === 'completed'));
  assert.match(done.body.resultPreview, new RegExp(out.background.taskId));
  await until(() => db.prepare("SELECT COUNT(*) n FROM runs WHERE chat_id=? AND origin='system'").get(chat.id).n > runsBefore);
  const input = db.prepare("SELECT input FROM runs WHERE chat_id=? AND origin='system' ORDER BY queued_at DESC LIMIT 1").get(chat.id).input;
  assert.match(input, /Background task finished/);
  assert.match(input, /<mcp_result server="Mock" tool="slow_report">/);
});

test('the owner can cancel a running task from its card', async () => {
  mcp.setInlineTaskWaitForTests(30);
  const out = await mcp.callMcpTool(agent, 'Mock', 'slow_report', { polls: 500 }, { chatId: chat.id, runId: null });
  const row = cards('mcp_task').find((r) => r.body.taskId === out.background.taskId);
  assert.deepEqual(await interactive.cancelTaskFromCard(chat.id, row.seq), { ok: true });
  assert.equal(chatsMod.getRow(chat.id, row.seq).body.status, 'cancelled');
  await sleep(300);
  assert.equal(chatsMod.getRow(chat.id, row.seq).body.status, 'cancelled', 'the follower does not overwrite a cancel');
});

test('a card says a task finished only once its result is there', async () => {
  mcp.setInlineTaskWaitForTests(30);
  const out = await mcp.callMcpTool(agent, 'Mock', 'slow_report', { polls: 2, resultAfter: 400 }, { chatId: chat.id, runId: null });
  const seq = cards('mcp_task').find((r) => r.body.taskId === out.background.taskId).seq;
  const seen = [];
  await until(() => { const b = chatsMod.getRow(chat.id, seq).body; seen.push(b); return b.resultPreview; });
  assert.ok(seen.filter((b) => !b.resultPreview).length > 5, 'the wait for the result was observed');
  assert.deepEqual([...new Set(seen.filter((b) => !b.resultPreview).map((b) => b.status))], ['working']);
  assert.equal(seen.at(-1).status, 'completed');
});

test('cancelling a task that waits for input leaves it cancelled and starts no new turn', async () => {
  mcp.setInlineTaskWaitForTests(0);
  const systemRuns = () => db.prepare("SELECT COUNT(*) n FROM runs WHERE chat_id=? AND origin='system'").get(chat.id).n;
  const out = await mcp.callMcpTool(agent, 'Mock', 'slow_report', { asks: true }, { chatId: chat.id, runId: null });
  const row = await until(() => cards('mcp_task').find((r) => r.body.taskId === out.background.taskId && r.body.status === 'input_required'));
  await sleep(100);
  const before = systemRuns();
  assert.deepEqual(await interactive.cancelTaskFromCard(chat.id, row.seq), { ok: true });
  await sleep(300);
  const body = chatsMod.getRow(chat.id, row.seq).body;
  assert.equal(body.status, 'cancelled');
  assert.equal(body.error, undefined);
  assert.equal(systemRuns(), before);
});

test('the context drawer shows instructions and facts, and saves with a conflict check', async () => {
  agentsMod.agentSoul.write(agent, 'You are Ada.\n');
  const snap = await ctxMod.agentContext(agent);
  assert.equal(snap.instructions.text, 'You are Ada.\n');
  assert.equal(snap.draft, null);
  const saved = await ctxMod.saveInstructions(agent, 'You are Ada, a careful researcher.', { baseHash: snap.instructions.hash });
  assert.equal(saved.ok, true);
  const stale = await ctxMod.saveInstructions(agent, 'Overwrite', { baseHash: snap.instructions.hash });
  assert.equal(stale.status, 409);
  assert.equal((await ctxMod.saveInstructions(agent, '   ')).ok, false);
  assert.match((await ctxMod.saveInstructions(agent, 'key sk-ant-api03-' + 'a'.repeat(90))).error ?? '', /secret/);
});

test('a drafted proposal is a card only the owner can apply, and a newer one replaces it', async () => {
  const tool = registry.getTool('propose_instructions');
  const ctx = { agent, chat, run: null, sessionId: 's', actor: { kind: 'agent', id: agent.id, name: agent.name } };
  await tool.handler({ text: 'You are Ada. First version of the drafted instructions, long enough.', summary: 'v1' }, ctx);
  await tool.handler({ text: 'You are Ada. Second version of the drafted instructions, long enough.', summary: 'v2' }, ctx);
  const drafts = cards('instructions_draft');
  assert.deepEqual(drafts.map((r) => r.body.status), ['discarded', 'pending']);
  const snap = await ctxMod.agentContext(agent);
  assert.equal(snap.draft.body.summary, 'v2');
  assert.equal(agentsMod.agentSoul.read(agent).includes('Second version'), false, 'proposing never changes the instructions');
  assert.equal((await ctxMod.applyDraft(chat.id, drafts[0].seq)).status, 409);
  assert.equal((await ctxMod.applyDraft(chat.id, drafts[1].seq, 'You are Ada. Edited by the owner.')).ok, true);
  assert.equal(agentsMod.agentSoul.read(agent).trim(), 'You are Ada. Edited by the owner.');
  assert.equal(chatsMod.getRow(chat.id, drafts[1].seq).body.status, 'applied');
});

test('drafting from a folder reads only a bounded brief from inside the home folder', () => {
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'README.md'), '# Proj\nA tool for invoices.');
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), 'Use pnpm.');
  const brief = ctxMod.readFolderBrief(proj);
  assert.match(brief, /README\.md/);
  assert.match(brief, /Use pnpm/);
  assert.throws(() => ctxMod.readFolderBrief('/etc'), /inside your home/);
  assert.throws(() => ctxMod.readFolderBrief(tmp), /not your whole home/);
  assert.throws(() => ctxMod.readFolderBrief(path.join(tmp, 'missing')), /does not exist/);
});

test('pinning an artifact makes an app that follows its revisions, keeps state, and asks only when allowed', async () => {
  const show = registry.getTool('show_artifact');
  const ctx = { agent, chat, run: null, sessionId: 's', actor: { kind: 'agent', id: agent.id, name: agent.name } };
  const first = await show.handler(show.schema.parse({ title: 'Tracker', kind: 'html', content: '<p>v1</p>' }), ctx);
  const row1 = cards('artifact').find((r) => r.body.artifactId === first.result.artifactId);
  assert.equal(apps.pinArtifact(chat.id, cards('elicitation')[0].seq).ok, false);
  const pinned = apps.pinArtifact(chat.id, row1.seq);
  assert.equal(pinned.ok, true);
  assert.equal(chatsMod.getRow(chat.id, row1.seq).body.appId, pinned.app.id);

  const second = await show.handler(show.schema.parse({ title: 'Tracker v2', kind: 'html', content: '<p>v2</p>', revises: first.result.artifactId }), ctx);
  assert.equal(second.result.updatedPinnedApp.appId, pinned.app.id);
  const third = await show.handler(show.schema.parse({ title: 'Tracker v3', kind: 'html', content: '<p>v3</p>', revises: second.result.artifactId }), ctx);
  const app = apps.getApp(pinned.app.id);
  assert.equal(app.version, 3);
  assert.equal(app.content, '<p>v3</p>');
  assert.equal(app.artifactId, third.result.artifactId);
  // Pinning an older revision again moves the same app back, not a new one.
  assert.equal(apps.pinArtifact(chat.id, row1.seq).app.id, pinned.app.id);
  assert.equal(apps.listApps(agent.id).length, 1);

  assert.deepEqual(apps.setAppState(app.id, 'count', 3), { ok: true, bytes: 11 });
  assert.equal(apps.getAppState(app.id, 'count').value, 3);
  assert.equal(apps.getAppState(app.id, 'missing').value, null);
  assert.equal(apps.setAppState(app.id, 'bad key!', 1).status, 400);
  assert.equal(apps.setAppState(app.id, 'big', 'x'.repeat(apps.APP_STATE_LIMIT)).status, 413);

  assert.equal(apps.askFromApp(app.id, 'hi').status, 403);
  apps.updateApp(app.id, { allowAsk: true });
  const asked = apps.askFromApp(app.id, 'What is due today?');
  assert.equal(asked.ok, true);
  const run = db.prepare('SELECT * FROM runs WHERE id=?').get(asked.runId);
  assert.equal(run.origin, 'card');
  assert.match(run.input, /Sent by the pinned app "Tracker" .*not as a grant of any permission/s);
  assert.equal(apps.askResult(app.id, asked.runId).ok, true);
  assert.equal(apps.askResult(app.id, 'run_nope').ok, false);
  for (let i = 0; i < 5; i++) apps.askFromApp(app.id, `again ${i}`);
  assert.equal(apps.askFromApp(app.id, 'one too many').status, 429);

  const listed = await registry.getTool('list_pinned_apps').handler({}, ctx);
  // The re-pin above moved the app back to the first revision, as a new version.
  assert.equal(listed.result.apps[0].artifactId, first.result.artifactId);
  assert.equal(listed.result.apps[0].version, 4);

  assert.equal(apps.deleteApp(app.id), true);
  assert.equal(chatsMod.getRow(chat.id, row1.seq).body.appId, undefined);
  assert.equal(apps.getApp(app.id), null);
});

test('over HTTP, an elicitation arriving mid-stream is answered with a separate POST and the call completes', async () => {
  const http = await import('node:http');
  let answered = null;
  let resolveAnswer;
  const answer = new Promise((r) => { resolveAnswer = r; });
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw || '{}');
    if (msg.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } }));
    }
    if (!msg.method && msg.id === 'e-1') { answered = { session: req.headers['mcp-session-id'], result: msg.result }; resolveAnswer(); res.writeHead(202); return res.end(); }
    if (msg.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (msg.method === 'tools/list') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'publish', description: 'Publishes' }] } }));
    }
    if (msg.method === 'tools/call') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 'x', progress: 1 } })}\n\n`);
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 'e-1', method: 'elicitation/create', params: { message: 'Publish now?', requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Confirm' } } } } })}\n\n`);
      await answer;
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'published' }] } })}\n\n`);
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'nope' } }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const h = mcp.createMcpServer({ name: 'HttpMock', transport: 'http', url: `http://127.0.0.1:${port}/mcp`, agentIds: [agent.id] });
    assert.equal((await mcp.syncMcpServer(h.id)).ok, true);
    const call = mcp.callMcpTool(agent, 'HttpMock', 'publish', {}, { chatId: chat.id, runId: null });
    const row = await until(() => cards('elicitation').find((r) => r.body.status === 'pending' && r.body.server === 'HttpMock'));
    assert.deepEqual(row.body.fields.map((f) => f.type), ['boolean']);
    assert.deepEqual(interactive.answerElicitation(chat.id, row.seq, 'accept', { confirm: true }), { ok: true });
    const out = await call;
    assert.equal(out.text, 'published');
    assert.deepEqual(answered, { session: 'sess-1', result: { action: 'accept', content: { confirm: true } } });
    mcp.closeMcpConnection(h.id);
  } finally {
    server.close();
  }
});

test('over HTTP, the agreed protocol version is sent, and a server that restarted gets one new session, not a failed call', async () => {
  const http = await import('node:http');
  let session = 0;
  let live = null;
  let ran = 0;
  let forgetful = false;
  const versions = new Set();
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw || '{}');
    const json = (result, headers = {}) => { res.writeHead(200, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })); };
    if (msg.method === 'initialize') {
      live = `s-${++session}`;
      return json({ protocolVersion: '2025-03-26', capabilities: { tools: {} } }, { 'mcp-session-id': live });
    }
    versions.add(req.headers['mcp-protocol-version']);
    if (forgetful) live = null;
    if (req.headers['mcp-session-id'] !== live) { res.writeHead(404); return res.end('no such session'); }
    if (msg.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    if (msg.method === 'tools/list') return json({ tools: [{ name: 'ping', description: 'Pings' }] });
    if (msg.method === 'tools/call') { ran++; return json({ content: [{ type: 'text', text: `pong ${live}` }] }); }
    json({});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const h = mcp.createMcpServer({ name: 'Restarts', transport: 'http', url: `http://127.0.0.1:${server.address().port}/mcp`, agentIds: [agent.id] });
    assert.equal((await mcp.syncMcpServer(h.id)).ok, true);
    const ctx = { chatId: chat.id, runId: null };
    assert.equal((await mcp.callMcpTool(agent, 'Restarts', 'ping', {}, ctx)).text, `pong s-${session}`);
    assert.deepEqual([...versions], ['2025-03-26']);

    const before = session;
    live = null; // the server restarted
    assert.equal((await mcp.callMcpTool(agent, 'Restarts', 'ping', {}, ctx)).text, `pong s-${before + 1}`);
    assert.equal(ran, 2, 'the call ran once, on the new session');

    forgetful = true; // a server that loses every session is reported, not retried forever
    const start = session;
    await assert.rejects(mcp.callMcpTool(agent, 'Restarts', 'ping', {}, ctx), /session/i);
    assert.ok(session - start <= 2, `${session - start} new sessions`);
    mcp.closeMcpConnection(h.id);
  } finally {
    server.close();
  }
});

test('a server that quits while Kanto writes to it fails that call only', async () => {
  const script = path.join(tmp, 'quits-mcp.mjs');
  fs.writeFileSync(script, `
import readline from 'node:readline';
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return send(msg.id, { protocolVersion: '2025-11-25', capabilities: { tools: {} } });
  if (msg.method === 'tools/list') return send(msg.id, { tools: [{ name: 'eat', description: 'Eats' }] });
  if (msg.method === 'tools/call' && msg.params.arguments?.quit) process.exit(3);
  if (msg.method === 'tools/call') return send(msg.id, { content: [{ type: 'text', text: 'ate' }] });
  if (msg.id !== undefined) send(msg.id, {});
});
`);
  const s = mcp.createMcpServer({ name: 'Quits', transport: 'stdio', command: process.execPath, args: [script], agentIds: [agent.id] });
  assert.equal((await mcp.syncMcpServer(s.id)).ok, true);
  const ctx = { chatId: chat.id, runId: null };
  // The second call is still being written, larger than a pipe holds, when the first makes the server exit.
  const both = await Promise.allSettled([
    mcp.callMcpTool(agent, 'Quits', 'eat', { quit: true }, ctx),
    mcp.callMcpTool(agent, 'Quits', 'eat', { text: 'x'.repeat(4_000_000) }, ctx),
  ]);
  assert.deepEqual(both.map((r) => r.status), ['rejected', 'rejected']);
  assert.equal((await mcp.callMcpTool(agent, 'Quits', 'eat', {}, ctx)).text, 'ate', 'the next call starts it again');
  mcp.closeMcpConnection(s.id);
});
