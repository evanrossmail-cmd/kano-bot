// Work that outlasts one turn: swarms, research, goals, loops and queued prompts.
// Hermes is a small stand-in here; nothing leaves this machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-automations-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `reply(input)` gives the events of a turn, or null to leave it working until it is stopped. */
const hermes = { turns: [], stopped: [], reply: () => null, streams: new Map() };
const answer = (output) => [{ event: 'run.completed', output, usage: { input_tokens: 100, output_tokens: 10 } }];
const failure = (error) => [{ event: 'run.failed', error }];
let runNo = 0;
const gateway = http.createServer(async (req, res) => {
  const url = req.url.replace(/^\/p\/[^/]+/, '').split('?')[0];
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  let body = '';
  for await (const part of req) body += part;
  if (req.method === 'POST' && url === '/v1/runs') {
    const id = `h${++runNo}`;
    hermes.turns.push({ id, ...JSON.parse(body) });
    return json(200, { run_id: id, status: 'running' });
  }
  const m = url.match(/^\/v1\/runs\/([^/]+)\/(events|stop)$/);
  if (m?.[2] === 'events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    hermes.streams.set(m[1], res);
    const turn = hermes.turns.find((t) => t.id === m[1]);
    (hermes.reply(turn) ?? []).forEach((ev, seq) => res.write(`data: ${JSON.stringify({ seq, ...ev })}\n\n`));
    return;
  }
  if (m?.[2] === 'stop') {
    hermes.stopped.push(m[1]);
    hermes.streams.get(m[1])?.write(`data: ${JSON.stringify({ seq: 999, event: 'run.cancelled' })}\n\n`);
    return json(200, { status: 'stopping' });
  }
  return json(404, { error: 'not found' });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));

process.env.KANO_HOME = tmp;
process.env.KANO_VAULT_DIR = path.join(tmp, 'vault');
process.env.KANO_TEST_MODE = '1';
process.env.KANO_HERMES_PORT = String(gateway.address().port);

const { db, setSetting } = await import('../../server/src/db.ts');
const { paths } = await import('../../server/src/config.ts');
const chats = await import('../../server/src/chats.ts');
const runs = await import('../../server/src/runs.ts');
const slash = await import('../../server/src/slash.ts');
const research = await import('../../server/src/research.ts');
const queue = await import('../../server/src/prompt-queue.ts');
const { askAgent, listRequests } = await import('../../server/src/requests.ts');
const { takeChatNotes } = await import('../../server/src/notes.ts');
const usage = await import('../../server/src/usage.ts');
const { getAgent } = await import('../../server/src/agents.ts');
const { turnModel } = await import('../../server/src/orchestrator.ts');
const { setAutoConfig } = await import('../../server/src/auto-model.ts');
setAutoConfig({ enabled: false }); // these agents have fixed models; Auto has its own tests
after(() => { slash.shutdownSlashRunners(); gateway.closeAllConnections(); gateway.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

for (const [id, name] of [['hera', 'Hera'], ['odin', 'Odin']]) {
  fs.mkdirSync(path.join(paths.hermesHome, 'profiles', id), { recursive: true });
  fs.writeFileSync(path.join(paths.hermesHome, 'profiles', id, '.env'), 'API_SERVER_KEY=test-key\n');
  db.prepare('INSERT INTO agents(id,name,role,profile,provider,model,exec_target,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, name, '', id, 'openrouter', 'some-model', 'local', 'ready', Date.now(), Date.now());
}
// What index.ts does when a run ends.
runs.onRunFinished.push((r) => { if (r.chat_id && r.status !== 'cancelled') queueMicrotask(() => { void queue.drainNextQueuedPrompt(r.chat_id); }); });

const until = async (what, fn) => { for (let i = 0; i < 150; i++) { const v = await fn(); if (v) return v; await sleep(20); } throw new Error(`never happened: ${what}`); };
const newChat = () => chats.createChat('hera', 'chat', 'Test');
const shown = (chat) => chats.listRows(chat.id).map((r) => r.body);
const automation = (chat, kind) => slash.listChatAutomations(chat.id)[kind][0];
const sent = (text) => hermes.turns.filter((t) => String(typeof t.input === 'string' ? t.input : JSON.stringify(t.input)).includes(text));

beforeEach(() => { Object.assign(hermes, { turns: [], stopped: [], reply: () => null, streams: new Map() }); setSetting('paused', false); });

test('stopping a swarm ends its workers, and it stays stopped', async () => {
  const chat = newChat();
  const swarm = slash.startSwarm(chat, 'hera', 'Compare three hosts');
  await until('three workers', () => hermes.turns.length === 3 && hermes.streams.size === 3);
  await slash.stopSwarmRun(swarm.id);
  await until('the workers to be stopped', () => hermes.stopped.length === 3);
  await sleep(150);
  const now = automation(chat, 'swarms');
  assert.equal(now.status, 'stopped');
  assert.deepEqual(now.workers.map((w) => w.status), ['stopped', 'stopped', 'stopped']);
  assert.equal(hermes.turns.length, 3, 'no final answer was started');
  await slash.stopSwarmRun(swarm.id);
  assert.equal(shown(chat).filter((b) => b.text?.startsWith('Stopped /swarm')).length, 1, 'a second Stop says nothing new');
});

test('stopping a swarm during its final answer ends that answer too', async () => {
  hermes.reply = (t) => (t.input.includes('Your Worker Role') ? answer('A report.') : null);
  const chat = newChat();
  const swarm = slash.startSwarm(chat, 'hera', 'Compare three hosts');
  await until('the final answer', () => sent('Synthesize').length === 1 && hermes.streams.size === 4);
  await slash.stopSwarmRun(swarm.id);
  await until('it to be stopped', () => hermes.stopped.includes(sent('Synthesize')[0].id));
  await sleep(100);
  assert.equal(automation(chat, 'swarms').status, 'stopped');
  assert.ok(!shown(chat).some((b) => b.text?.startsWith('Swarm completed')));
});

test('a goal that fails three times in a row gives up and says why', async () => {
  hermes.reply = () => failure('the disk is full');
  const chat = newChat();
  slash.startGoalLoop(chat, 'hera', 'Tidy the archive --max=10');
  const goal = await until('the end', () => { const g = automation(chat, 'goals'); return g.status !== 'running' && g; });
  assert.equal(goal.status, 'failed');
  assert.equal(goal.iteration, 3);
  assert.ok(shown(chat).some((b) => b.type === 'notice' && /3 failed attempts in a row/.test(b.text)));
});

test('stopping research ends its turns and posts nothing afterwards', async () => {
  hermes.reply = (t) => (t.input.startsWith('Create 3') ? answer('["What does it cost to run?","What are the main risks?","Who else offers this?"]') : null);
  const chat = newChat();
  const started = research.startDeepResearch(chat, getAgent('hera'), 'Heat pumps');
  await until('three angles', () => sent('Your assigned sub-question').length === 3 && hermes.streams.size === 4);
  research.stopResearchRun(started.id);
  await until('the turns to be stopped', () => hermes.stopped.length === 3);
  await sleep(100);
  assert.equal(research.getResearchRun(started.id).status, 'stopped');
  assert.deepEqual(shown(chat).filter((b) => b.type !== 'event'), []);
});

test('research goes on without a plan, but does not write a brief from nothing', async () => {
  hermes.reply = (t) => (t.input.startsWith('Create 3') ? failure('overloaded') : answer(t.input.startsWith('Topic:') ? '# Brief\n[Source](https://example.com/a)' : 'A finding.'));
  const ok = newChat();
  const one = research.startDeepResearch(ok, getAgent('hera'), 'Heat pumps');
  const done = await until('the brief', () => { const r = research.getResearchRun(one.id); return r.status !== 'running' && r; });
  assert.equal(done.status, 'completed', done.error);
  assert.equal(done.subQuestions.length, 3);
  assert.ok(fs.existsSync(path.join(tmp, 'vault', done.vaultPath)));
  const booked = db.prepare("SELECT COUNT(*) n, SUM(input_tokens) tokens FROM usage_events WHERE task_label='Research' AND chat_id=?").get(ok.id);
  assert.deepEqual(booked, { n: 4, tokens: 400 }, 'three threads and the brief are in the usage ledger');

  hermes.reply = () => failure('no credit left');
  const bad = newChat();
  const two = research.startDeepResearch(bad, getAgent('hera'), 'Solar roofs');
  const failed = await until('the end', () => { const r = research.getResearchRun(two.id); return r.status !== 'running' && r; });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /no credit left/);
});

test('a one-off turn names the model only when Hermes cannot know it', async () => {
  assert.deepEqual(await turnModel({ provider: 'openrouter', model: 'some-model' }), {});
  assert.deepEqual(await turnModel({ provider: 'antigravity', model: 'gemini-test' }), { provider: 'antigravity', model: 'gemini-test' });
  assert.deepEqual(await turnModel({ provider: 'openrouter', model: 'some-model' }, { modelOverride: { provider: 'x', model: 'y' } }), { provider: 'x', model: 'y' });
});

test('a queued command that starts no turn does not hold up what is queued behind it', async () => {
  hermes.reply = () => answer('Done.');
  const chat = newChat();
  queue.enqueuePrompt(chat.id, { text: '/recall heat pumps', autoSend: true });
  queue.enqueuePrompt(chat.id, { text: 'And now this.', autoSend: true });
  await queue.drainNextQueuedPrompt(chat.id);
  await until('the next prompt', () => sent('And now this.').length === 1);
  assert.equal(queue.listQueuedPrompts(chat.id).length, 0);
});

test('a queued side question is asked as an ordinary one', async () => {
  hermes.reply = () => answer('Two.');
  const chat = newChat();
  queue.enqueuePrompt(chat.id, { text: '/btw how many are there?', autoSend: true });
  await queue.drainNextQueuedPrompt(chat.id);
  await until('the question', () => sent('how many are there?').length === 1);
  assert.ok(shown(chat).some((b) => b.role === 'user' && b.text === 'how many are there?'));
});

test('a loop whose next turn is due while Kanto is paused is stopped, not left waiting for ever', async () => {
  hermes.reply = () => answer('Nothing new.');
  const chat = newChat();
  const realTimeout = globalThis.setTimeout;
  let due = null;
  globalThis.setTimeout = (fn, ms, ...rest) => { if (ms === 15_000) { due = fn; return realTimeout(() => {}, 0); } return realTimeout(fn, ms, ...rest); };
  try {
    slash.startLoopJob(chat, 'hera', '15s check the feed');
    await until('the wait for the next turn', () => due);
    assert.equal(automation(chat, 'loops').status, 'running');
    setSetting('paused', true);
    due();
    assert.equal(automation(chat, 'loops').status, 'stopped');
    assert.equal(automation(chat, 'loops').nextRunAt, null);
    assert.equal(hermes.turns.length, 1);
  } finally { globalThis.setTimeout = realTimeout; setSetting('paused', false); }
});

test('an answer that comes after the asker gave up is still recorded, and passed on', async () => {
  setSetting('limits.requestTimeoutSec', 0.2);
  const chat = newChat();
  const res = await askAgent(getAgent('hera'), getAgent('odin'), 'How many ravens?', { run: null, chat });
  assert.equal(res.ok, false);
  assert.match(res.refused, /still working/);
  const card = () => shown(chat).find((b) => b.card === 'request');
  assert.equal(card().status, 'running', 'it has not failed');
  hermes.streams.get(hermes.turns[0].id).write(`data: ${JSON.stringify({ seq: 0, event: 'run.completed', output: 'Two.' })}\n\n`);
  await until('the answer', () => card().status === 'answered');
  assert.equal(card().answer, 'Two.');
  assert.equal(listRequests('odin')[0].answer, 'Two.');
  assert.match(takeChatNotes(chat.id, 'hera').join(), /Odin has now answered .*Two\./);
});

test('a budget that holds runs holds swarms, research and side questions too', async () => {
  const id = usage.saveBudget({ scope: 'all', period: 'day', limitUsd: 0, action: 'stop' });
  try {
    const chat = newChat();
    assert.throws(() => slash.startSwarm(chat, 'hera', 'Compare three hosts'), /Held by your daily budget/);
    assert.throws(() => research.startDeepResearch(chat, getAgent('hera'), 'Heat pumps'), /Held by your daily budget/);
    await assert.rejects(slash.runBtwQuery(chat, 'how many?'), /Held by your daily budget/);
    assert.equal(hermes.turns.length, 0);
  } finally { usage.deleteBudget(id); }
});
