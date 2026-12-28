// How a run ends: once, cleanly, and without starting work the owner has already stopped.
// Hermes and the Antigravity CLI are small stand-ins here; nothing leaves this machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-run-lifecycle-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- a stand-in for the Hermes gateway ----------
const hermes = { calls: [], sent: [], busy: 0, sessionDelay: 0, startDelay: 0, session: null, events: () => [], streams: new Map() };
const reset = () => Object.assign(hermes, { calls: [], sent: [], busy: 0, sessionDelay: 0, startDelay: 0, session: null, events: () => [], streams: new Map() });
let runNo = 0;
const gateway = http.createServer(async (req, res) => {
  const url = req.url.replace(/^\/p\/[^/]+/, '').split('?')[0];
  hermes.calls.push(`${req.method} ${url}`);
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.method === 'GET' && url.startsWith('/api/sessions/')) {
    await sleep(hermes.sessionDelay);
    return hermes.session ? json(200, { session: hermes.session }) : json(404, { error: 'no such session' });
  }
  if (req.method === 'POST' && url === '/v1/runs') {
    let body = '';
    for await (const chunk of req) body += chunk;
    hermes.sent.push({ at: Date.now(), body: JSON.parse(body) });
    if (hermes.busy-- > 0) { res.setHeader('retry-after', '1'); return json(429, { error: 'too many runs' }); }
    await sleep(hermes.startDelay); return json(200, { run_id: `h${++runNo}`, status: 'running' }); }
  const m = url.match(/^\/v1\/runs\/([^/]+)\/(events|stop)$/);
  if (m?.[2] === 'events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    hermes.streams.set(m[1], res);
    hermes.events().forEach((ev, seq) => res.write(`data: ${JSON.stringify({ seq, ...ev })}\n\n`));
    return;
  }
  if (m?.[2] === 'stop') {
    hermes.streams.get(m[1])?.write(`data: ${JSON.stringify({ seq: 999, event: 'run.cancelled' })}\n\n`);
    return json(200, { status: 'stopping' });
  }
  return json(404, { error: 'not found' });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));

// ---------- a stand-in for the Antigravity CLI: it plays back a script, one line at a time ----------
const agy = path.join(tmp, 'agy');
const agyScript = path.join(tmp, 'agy-script.json');
const agyLog = path.join(tmp, 'agy.log');
const agyPrompt = path.join(tmp, 'agy-prompt.txt');
fs.writeFileSync(agy, `#!${process.execPath}
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(agyLog)}, process.argv.slice(2, 4).join(' ') + '\\n');
const prompt = process.argv.find((a) => a.startsWith('--print='));
if (prompt) fs.writeFileSync(${JSON.stringify(agyPrompt)}, prompt);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  if (process.argv[2] === 'login') { await wait(80); console.log('Signed in as tester@example.com'); return; }
  if (process.argv[2] === 'models') { console.log('gemini-test    Gemini Test'); return; }
  for (const step of JSON.parse(fs.readFileSync(${JSON.stringify(agyScript)}, 'utf8'))) {
    if (typeof step === 'number') { await wait(step); continue; }
    const bytes = Buffer.from(JSON.stringify(step) + '\\n');
    const cut = bytes.findIndex((b) => b >= 0x80) + 1; // in the middle of the first accented character, if there is one
    if (cut > 0) { process.stdout.write(bytes.subarray(0, cut)); await wait(40); }
    process.stdout.write(bytes.subarray(Math.max(0, cut)));
  }
})();
`, { mode: 0o755 });
const agySays = (...steps) => fs.writeFileSync(agyScript, JSON.stringify(steps));
const say = (text) => ({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: text } });
const toolStep = (state, index = 1) => ({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'view_file', step_index: index, state, tool_info: { name: 'view_file', parameters: { Path: 'notes.md' } } } });
const begin = { event: 'init', conversation_id: 'conv-1' };

process.env.KANO_HOME = tmp;
process.env.KANO_TEST_MODE = '1';
process.env.KANO_HERMES_PORT = String(gateway.address().port);
process.env.KANO_AGY_BIN = agy;

const { db } = await import('../../server/src/db.ts');
const { paths } = await import('../../server/src/config.ts');
const chats = await import('../../server/src/chats.ts');
const runs = await import('../../server/src/runs.ts');
const antigravity = await import('../../server/src/antigravity.ts');
const { hub } = await import('../../server/src/lib/hub.ts');
const { setAutoConfig } = await import('../../server/src/auto-model.ts');
setAutoConfig({ enabled: false }); // these agents have fixed models; Auto has its own tests
after(() => { gateway.closeAllConnections(); gateway.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const addAgent = (id, provider, model) => {
  fs.mkdirSync(path.join(paths.hermesHome, 'profiles', id), { recursive: true });
  fs.writeFileSync(path.join(paths.hermesHome, 'profiles', id, '.env'), 'API_SERVER_KEY=test-key\n');
  db.prepare('INSERT INTO agents(id,name,role,profile,provider,model,exec_target,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, id, '', id, provider, model, 'local', model ? 'ready' : 'needs_model', Date.now(), Date.now());
};
addAgent('hera', 'openrouter', 'some-model');
addAgent('gem', 'antigravity', 'gemini-test');
addAgent('bare', '', '');

const ended = [];
runs.onRunFinished.push((r) => ended.push(`${r.id} ${r.status}`));
const start = (agentId, opts = {}) => {
  const chat = opts.chat ?? chats.createChat(agentId, 'chat', 'Test');
  return { chat, run: runs.startRun({ agentId, chatId: chat.id, input: 'hello', origin: 'chat' }) };
};
const until = async (what, fn) => { for (let i = 0; i < 150; i++) { const v = await fn(); if (v) return v; await sleep(20); } throw new Error(`never happened: ${what}`); };
const shown = (chat) => chats.listRows(chat.id).map((r) => r.body).filter((b) => b.role !== 'user');
const timesEnded = (run) => ended.filter((e) => e.startsWith(run.id)).length;

beforeEach(reset);

test('stopping a run while it is still being prepared means it never reaches Hermes', async () => {
  hermes.sessionDelay = 300;
  const { chat, run } = start('hera');
  await until('preparation', () => hermes.calls.some((c) => c.startsWith('GET /api/sessions/')));
  await runs.stopRun(run.id);
  await sleep(600);
  assert.ok(!hermes.calls.includes('POST /v1/runs'), 'nothing was sent');
  const row = runs.getRunRow(run.id);
  assert.equal(row.status, 'cancelled');
  assert.equal(row.error, 'stopped by you');
  assert.deepEqual(shown(chat).filter((b) => b.type === 'notice'), [], 'and no error is shown');
  assert.equal(timesEnded(run), 1);
});

test('a run stopped in the moment Hermes accepts it is stopped there too', async () => {
  hermes.startDelay = 300;
  const { chat, run } = start('hera');
  await until('the request to Hermes', () => hermes.calls.includes('POST /v1/runs'));
  await runs.stopRun(run.id);
  await until('the stop in Hermes', () => hermes.calls.some((c) => /^POST \/v1\/runs\/h\d+\/stop$/.test(c)));
  await sleep(50);
  assert.equal(runs.getRunRow(run.id).status, 'cancelled');
  assert.deepEqual(shown(chat).filter((b) => b.type === 'notice'), []);
  assert.equal(timesEnded(run), 1);
});

test('stopping a running Hermes turn closes its unfinished text and tools', async () => {
  hermes.events = () => [{ event: 'message.delta', delta: 'Let me look.' }, { event: 'tool.started', tool: 'web_search', tool_call_id: 't1' }, { event: 'message.delta', delta: 'So far' }];
  const { chat, run } = start('hera');
  await until('text after the tool', () => shown(chat).some((b) => b.type === 'message' && b.text === 'So far'));
  await runs.stopRun(run.id);
  await until('the end', () => runs.getRunRow(run.id).status === 'cancelled');
  const rows = shown(chat);
  assert.ok(!rows.some((b) => b.streaming || b.status === 'running'), JSON.stringify(rows));
  assert.equal(timesEnded(run), 1);
});

test('when Hermes is too busy the same message goes again after the wait, before anything sent later', async () => {
  hermes.busy = 1;
  hermes.events = () => [{ event: 'run.completed', output: 'Hi.' }];
  const { chat, run } = start('hera');
  await until('the refusal', () => hermes.sent.length === 1);
  const later = start('hera', { chat }).run;
  await until('the reply', () => runs.getRunRow(run.id).status === 'completed' && runs.getRunRow(later.id).status === 'completed');
  assert.equal(hermes.sent.length, 3);
  assert.deepEqual(hermes.sent[1].body.input, hermes.sent[0].body.input);
  assert.ok(hermes.sent[1].at - hermes.sent[0].at >= 900, 'not at once');
  assert.ok(runs.getRunRow(run.id).ended_at <= runs.getRunRow(later.id).started_at, 'in the order they were sent');
});

test('an empty final answer does not take back what was already written', async () => {
  hermes.events = () => [{ event: 'message.delta', delta: 'The answer is 42.' }, { event: 'run.completed', output: '' }];
  const { chat, run } = start('hera');
  await until('the end', () => runs.getRunRow(run.id).status === 'completed');
  assert.ok(shown(chat).some((b) => b.type === 'message' && b.text === 'The answer is 42.'), JSON.stringify(shown(chat)));
  assert.equal(runs.getRunRow(run.id).output, 'The answer is 42.');
});

test('an agent without a model of its own runs on the model chosen for the chat, and asks for one otherwise', async () => {
  const refused = start('bare');
  await until('the refusal', () => runs.getRunRow(refused.run.id).status === 'failed');
  assert.ok(shown(refused.chat).some((b) => b.card === 'setup' && b.need === 'model'));

  hermes.events = () => [{ event: 'run.completed', output: 'Hi.' }];
  const chat = chats.createChat('bare', 'chat', 'With a model');
  chats.updateChat(chat.id, { modelOverride: { provider: 'openrouter', model: 'some-model' } });
  const { run } = start('bare', { chat });
  await until('the reply', () => runs.getRunRow(run.id).status === 'completed');
});

test('a session whose earlier total is unknown is never booked to one run', async () => {
  // The totals before the run cannot be read, but those after it can.
  hermes.session = { id: 's', input_tokens: 900_000, output_tokens: 50_000 };
  const realFetch = globalThis.fetch;
  let first = true;
  globalThis.fetch = (url, init) => { if (first && String(url).includes('/api/sessions/')) { first = false; return Promise.reject(new Error('reset')); } return realFetch(url, init); };
  try {
    hermes.events = () => [{ event: 'run.completed', output: 'Hi.', usage: { input_tokens: 120, output_tokens: 8 } }];
    const { run } = start('hera');
    await until('the reply', () => runs.getRunRow(run.id).status === 'completed');
    assert.equal(runs.getRunRow(run.id).input_tokens, 120);
  } finally { globalThis.fetch = realFetch; }
});

test('an Antigravity turn shows its answer after its tools, each tool once, with accents intact and its own usage', async () => {
  hermes.session = { id: 's', input_tokens: 900_000, output_tokens: 50_000 }; // an older Hermes conversation in the same chat
  agySays(begin, say('Let me check.'), toolStep('PENDING'), toolStep('ACTIVE'), toolStep('DONE'), say('Déjà '), say('vu.'),
    { event: 'result', result: { status: 'SUCCESS', response: 'Déjà vu.', usage: { input_tokens: 40, output_tokens: 6 } } });
  const { chat, run } = start('gem');
  await until('the reply', () => runs.getRunRow(run.id).status === 'completed');
  assert.deepEqual(shown(chat).map((b) => [b.type, b.type === 'tool' ? b.status : b.text, !!b.interim, !!b.streaming]), [
    ['message', 'Let me check.', true, false], ['tool', 'done', false, false], ['message', 'Déjà vu.', false, false],
  ]);
  const row = runs.getRunRow(run.id);
  assert.deepEqual([row.input_tokens, row.output_tokens, row.tool_calls], [40, 6, 1]);
});

test('an open Antigravity chat is told once when the persona or a handbook changes', async () => {
  const soul = path.join(paths.hermesHome, 'profiles', 'gem', 'SOUL.md');
  const chat = chats.createChat('gem', 'chat', 'Persona');
  const turn = async () => {
    agySays(begin, say('Hi.'), { event: 'result', result: { status: 'SUCCESS', response: 'Hi.' } });
    const { run } = start('gem', { chat });
    await until('the reply', () => runs.getRunRow(run.id).status === 'completed');
    return fs.readFileSync(agyPrompt, 'utf8');
  };
  fs.writeFileSync(soul, 'Speak like a pirate.');
  try {
    assert.match(await turn(), /<kano_context>[\s\S]*Speak like a pirate\./);
    assert.doesNotMatch(await turn(), /pirate/, 'the conversation already has it');
    fs.writeFileSync(soul, 'Speak like a poet.');
    assert.match(await turn(), /<kano_persona_update>[\s\S]*Speak like a poet\./);
    assert.doesNotMatch(await turn(), /poet/);
  } finally { fs.rmSync(soul); }
});

test('an Antigravity turn that fails part-way does not leave text that looks as if it is still being written', async () => {
  agySays(begin, say('I was about to'), 200, { event: 'result', result: { status: 'ERROR', error: 'something odd happened' } });
  const { chat, run } = start('gem');
  await until('the failure', () => runs.getRunRow(run.id).status === 'failed');
  assert.ok(shown(chat).some((b) => b.text === 'I was about to' && !b.streaming));
  assert.equal(timesEnded(run), 1);
});

test('stopping an Antigravity turn ends it once and keeps the reason', async () => {
  agySays(begin, say('Working on it'), toolStep('ACTIVE'), 20_000);
  const { chat, run } = start('gem');
  await until('the tool', () => shown(chat).some((b) => b.type === 'tool'));
  await runs.stopRun(run.id);
  await until('the note', () => shown(chat).some((b) => b.text === 'Stopped.'));
  await sleep(100);
  const row = runs.getRunRow(run.id);
  assert.deepEqual([row.status, row.error, timesEnded(run)], ['cancelled', 'stopped by you', 1]);
  assert.equal(chats.getLive(chat.id, 'gem').state, 'cancelled');
  assert.ok(!shown(chat).some((b) => b.streaming || b.status === 'running'));
});

test('an Antigravity turn cut off by a restart is reported, not sent a second time', async () => {
  const chat = chats.createChat('gem', 'chat', 'Restart');
  db.prepare("INSERT INTO runs(id,agent_id,chat_id,session_id,origin,status,input,root_run_id,queued_at,started_at,last_event_seq) VALUES ('cut','gem',?,?,'chat','running','send the invoice','cut',?,?,0)").run(chat.id, `s-${chat.id}`, Date.now(), Date.now());
  fs.writeFileSync(agyLog, '');
  runs.recoverRuns();
  await sleep(100);
  assert.equal(runs.getRunRow('cut').status, 'interrupted');
  assert.equal(fs.readFileSync(agyLog, 'utf8'), '');
  assert.match(shown(chat)[0].text, /restarted while this was running/);
});

test('the reply to show is told apart from commentary the CLI repeats', () => {
  const answer = antigravity.finalAgyAnswer;
  assert.equal(answer('Done.', '', 'Done.'), 'Done.');
  assert.equal(answer('Let me check.It is five.', 'Let me check.', 'It is five.'), 'It is five.', 'everything written along the way');
  assert.equal(answer('It is five.', 'Let me check.', 'It is five.'), 'It is five.', 'only the last message');
  assert.equal(answer('It is five.', 'It is five.', ''), '', 'already on screen');
  assert.equal(answer('It is five.', 'Let me check.', ''), 'It is five.', 'never streamed');
  assert.equal(answer('', '', 'Partial'), 'Partial');
});

test('screens that ask for the Antigravity status together share one check', async () => {
  antigravity.forgetAntigravityCache();
  fs.writeFileSync(agyLog, '');
  const [a, , models] = await Promise.all([antigravity.antigravityStatus(true), antigravity.antigravityStatus(true), antigravity.antigravityModels(true)]);
  assert.equal(a.authenticated, true);
  assert.deepEqual(models.map((m) => m.id), ['gemini-test']);
  assert.deepEqual(fs.readFileSync(agyLog, 'utf8').trim().split('\n').map((l) => l.trim()), ['login --status', 'models']);
});

test('KANO_AGY_BIN is the only place looked when it is set', () => {
  process.env.KANO_AGY_BIN = path.join(tmp, 'nowhere');
  try { assert.equal(antigravity.findAgyBin(), null); } finally { process.env.KANO_AGY_BIN = agy; }
});

test('the owner is online while an app is connected, whatever the server itself listens to', () => {
  const inner = hub.subscribe(() => {});
  assert.equal(hub.online, false);
  const one = hub.connect(() => {});
  const two = hub.connect(() => {});
  one(); one();
  assert.equal(hub.online, true, 'closing the same connection twice counts once');
  two();
  assert.equal(hub.online, false);
  inner();
});

test('search follows what a message says now', () => {
  const chat = chats.createChat('hera', 'chat', 'Search');
  const body = { type: 'message', role: 'assistant', text: 'the quokka plan' };
  const { seq } = chats.appendRow(chat.id, 'message', { ...body, streaming: true });
  assert.equal(chats.searchRows('quokka').length, 0, 'not while it is being written');
  chats.updateRow(chat.id, seq, body);
  chats.updateRow(chat.id, seq, { ...body, reactions: [{ emoji: '👍', by: 'owner' }] });
  assert.equal(chats.searchRows('quokka').length, 1, 'once, even after a reaction');
  chats.updateRow(chat.id, seq, { ...body, text: 'the wombat plan' });
  assert.equal(chats.searchRows('quokka').length, 0);
  assert.equal(chats.searchRows('wombat').length, 1);
});
