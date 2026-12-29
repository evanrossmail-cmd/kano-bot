// Auto: which model Kanto chooses, why, and what it does when that model cannot answer.
// Hermes and the Antigravity CLI are small stand-ins; nothing leaves this machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-auto-model-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CODEX = ['gpt-6.3-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-4o'];
const inDays = (d) => new Date(Date.now() + d * 86400_000).toISOString();

const hermes = { providers: [], turns: [], reply: () => ({}) };
const gateway = http.createServer(async (req, res) => {
  const url = req.url.replace(/^\/p\/[^/]+/, '').split('?')[0];
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (url === '/api/model/options') return json(200, { providers: hermes.providers });
  if (req.method === 'POST' && url === '/v1/runs') {
    let raw = ''; for await (const c of req) raw += c;
    const turn = { id: `h${hermes.turns.length + 1}`, ...JSON.parse(raw) };
    hermes.turns.push(turn);
    return json(200, { run_id: turn.id, status: 'running' });
  }
  const m = url.match(/^\/v1\/runs\/([^/]+)\/events$/);
  if (m) {
    const turn = hermes.turns.find((t) => t.id === m[1]);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    return res.end(`data: ${JSON.stringify({ seq: 0, event: 'run.completed', output: 'Done.', runtime: { provider: turn.provider, model: turn.model }, usage: { input_tokens: 10, output_tokens: 5 }, ...hermes.reply(turn) })}\n\n`);
  }
  return json(404, { error: 'not found' });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
const agy = path.join(tmp, 'agy');
fs.writeFileSync(agy, `#!/bin/sh\nexit 1\n`, { mode: 0o755 });

process.env.KANO_HOME = tmp;
process.env.KANO_TEST_MODE = '1';
process.env.KANO_HERMES_PORT = String(gateway.address().port);
process.env.KANO_AGY_BIN = agy;
const { db, setSetting, deleteSetting } = await import('../../server/src/db.ts');
const { paths } = await import('../../server/src/config.ts');
const auto = await import('../../server/src/auto-model.ts');
const models = await import('../../server/src/models.ts');
const chats = await import('../../server/src/chats.ts');
const runs = await import('../../server/src/runs.ts');
const agents = await import('../../server/src/agents.ts');
const { turnModel } = await import('../../server/src/orchestrator.ts');
after(() => { gateway.closeAllConnections(); gateway.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

for (const [id, provider, model] of [['hera', 'openai-codex', 'gpt-6.1-sol'], ['home', 'custom', 'my-local-model'], ['bare', '', '']]) {
  fs.mkdirSync(path.join(paths.hermesHome, 'profiles', id), { recursive: true });
  fs.writeFileSync(path.join(paths.hermesHome, 'profiles', id, '.env'), 'API_SERVER_KEY=test-key\n');
  fs.writeFileSync(path.join(paths.hermesHome, 'profiles', id, 'config.yaml'), 'cli: {}\n');
  db.prepare('INSERT INTO agents(id,name,role,profile,provider,model,exec_target,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, id[0].toUpperCase() + id.slice(1), '', id, provider, model, 'none', 'ready', Date.now(), Date.now());
}

const option = (slug, list, extra = {}) => ({ slug, name: slug, authenticated: true, authType: 'oauth', access: 'subscription-login', keyEnv: null, setupHint: null, models: list, totalModels: list.length, isCurrent: false, ...extra });
const key = (slug, list, extra = {}) => option(slug, list, { authType: 'api_key', access: 'api-key-billing', ...extra });
const codex = (used = 10) => option('openai-codex', CODEX, { windows: [{ label: 'Weekly', usedPercent: used, resetsAt: Date.now() + 86400_000 }] });
const claude = (used = 10) => option('anthropic', ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-3-5-sonnet-20241022'], { windows: [{ label: 'Weekly', usedPercent: used, resetsAt: Date.now() + 86400_000 }] });
const gemini = key('gemini', ['gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-embedding-2']);
const agent = { id: 'hera', profile: 'hera', provider: 'openai-codex', effort: 'medium' };
const choose = (level, options, more = {}) => auto.pick({ agent, options, level, ...more });
const name = (p) => p && `${p.provider}/${p.model}`;

beforeEach(() => {
  Object.assign(hermes, { turns: [], reply: () => ({}), providers: [{ slug: 'openai-codex', name: 'Codex', auth_type: 'oauth_device_code', authenticated: true, models: CODEX }] });
  deleteSetting('auto.resting');
  auto.setAutoConfig(auto.DEFAULT_AUTO);
  for (const id of ['hera', 'home', 'bare']) auto.setAgentAuto(id, null);
  models.forgetModelCache();
});

// ---------- models ----------
test('a model is placed by its name, and by its price when the name says nothing', () => {
  assert.deepEqual(['gpt-6.3-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-haiku-5-5', 'google/gemini-3.5-flash-lite', 'gemini-4-neon-high', 'gpt-5.1-codex-mini'].map((m) => auto.tierOf(m)), [4, 3, 2, 1, 4, 3, 1, 1, 3, 1]);
  assert.equal(auto.tierOf('minimax-m3'), 2, '"mini" inside a word is not a size');
  assert.deepEqual([40, 15, 5, 0.4].map((output) => auto.tierOf('newthing-1', { input: 1, output })), [4, 3, 2, 1]);
});

test('versions are read past dates and sizes', () => {
  assert.deepEqual(['gpt-6.1-sol', 'claude-opus-5-5', 'claude-sonnet-4-20250514', 'claude-3-5-sonnet-20241022', 'qwen3-235b', 'gpt-oss-120b', 'astra'].map(auto.versionOf), [6.01, 5.05, 4, 3.05, 3, 0, 0]);
});

test('only the newest model of each kind is considered, and none that cannot chat', () => {
  const ids = auto.candidatesFrom([codex(), gemini, claude()]).map((c) => c.model);
  for (const old of ['gpt-4o', 'claude-3-5-sonnet-20241022', 'gemini-embedding-2']) assert.ok(!ids.includes(old), old);
  assert.ok(ids.includes('gpt-6.3-astra'));
  assert.deepEqual(auto.candidatesFrom([{ ...codex(), authenticated: false }, option('custom', ['x'], { access: 'local' })]), []);
});

test("Hermes's prices, allowances and limits are kept in a form Kanto can compare", () => {
  const at = inDays(1);
  const f = models.providerFacts({
    pricing: { a: { input: '$1.25', output: '10.00' }, b: { input: 'free', output: 'free', free: true }, c: { input: '', output: '?' } },
    capabilities: { a: { reasoning: false }, b: { reasoning: true } },
    usage: { windows: [{ label: 'Weekly', used_percent: 40, resets_at: at, scope: 'account' }, { label: 'Opus weekly', used_percent: 90, resets_at: at, scope: 'model' }, { label: 'Unknown', used_percent: null }] },
    limit: { scope: 'models', models: { a: at } },
  });
  assert.deepEqual(f.pricing, { a: { input: 1.25, output: 10 }, b: { input: 0, output: 0 } });
  assert.deepEqual(f.noReasoning, ['a']);
  assert.deepEqual(f.windows.map((w) => [w.usedPercent, w.models ?? null]), [[40, null], [90, ['opus']]]);
  assert.equal(f.limitedUntil.a, Date.parse(at));
  const two = models.providerFacts({ usage: { accounts: [{ state: 'limited', windows: [{ label: 'W', used_percent: 100 }], resets_at: at }, { state: 'ready', windows: [{ label: 'W', used_percent: 30 }] }] } });
  assert.equal(two.windows[0].usedPercent, 30, 'the login with the most left is the one Hermes will use');
  assert.equal(two.limitedUntil, undefined);
});

// ---------- the task ----------
test('a task is judged by its words, and a go-ahead counts as the work it refers to', () => {
  const level = (t, o) => auto.judgeTask(t, o).level;
  assert.equal(level('hi, how are you?'), 'quick');
  assert.equal(level('What is the capital of Peru?'), 'quick');
  assert.equal(level('Investigate why the sync script fails, refactor it and write tests'), 'hard');
  assert.equal(level('think hard about this'), 'hard');
  assert.equal(level('Please write a short email to the plumber and find a time that suits us both'), 'normal');
  assert.equal(level('yes, go ahead', { previous: 'hard' }), 'hard');
  assert.equal(level('yes, go ahead'), 'normal');
  assert.equal(auto.judgeTask('これを詳しく分析して、改善案を三つ出して、それぞれの長所と短所を比較してください').sure, false, 'other scripts are not guessed at');
});

// ---------- the choice ----------
test('the cheapest model that is good enough, by goal', () => {
  const by = (goal) => { auto.setAutoConfig({ goal }); return ['quick', 'normal', 'hard'].map((l) => choose(l, [codex()]).model); };
  assert.deepEqual(by('balanced'), ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-sol']);
  assert.deepEqual(by('save'), ['gpt-6-luna', 'gpt-6-luna', 'gpt-6.1-terra']);
  assert.deepEqual(by('best'), ['gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6.3-astra']);
});

test('effort follows the task', () => {
  assert.deepEqual(['quick', 'normal', 'hard'].map((l) => choose(l, [codex()]).effort), ['low', 'medium', 'high']);
  assert.equal(choose('normal', [{ ...codex(), noReasoning: ['gpt-6.1-terra'] }]).effort, undefined);
});

test('keys billed per use are left alone unless allowed, and then only up to the daily limit', () => {
  const spent = { ...codex(), limitedUntil: { '*': Date.now() + 3600_000 } };
  assert.equal(choose('normal', [spent, gemini]), null);
  auto.setAutoConfig({ allowPaid: true, paidDailyUsd: 1 });
  assert.equal(choose('normal', [spent, gemini]).provider, 'gemini');
  assert.equal(choose('normal', [codex(), gemini]).provider, 'openai-codex', 'subscriptions still come first');
  db.prepare("INSERT INTO usage_events(id,at,kind,provider,model,cost_usd,cost_basis) VALUES ('u1',?,'model','gemini','gemini-4-carbon',1.5,'estimated')").run(Date.now());
  assert.equal(choose('normal', [spent, gemini]), null);
  auto.setAutoConfig({ allowPaid: false });
  assert.equal(choose('normal', [gemini]), null, 'an agent still set to a plan means its login lapsed');
  db.prepare("UPDATE agents SET provider='', model='' WHERE id='hera'").run();
  assert.equal(choose('normal', [gemini]).provider, 'gemini', 'with no subscription at all, a key is the only way to work');
  db.prepare("UPDATE agents SET provider='openai-codex', model='gpt-6.1-sol' WHERE id='hera'").run();
  db.prepare("DELETE FROM usage_events WHERE id='u1'").run();
});

test('a signed-in plan is never mistaken for a key billed per use, as Hermes stops naming its login once it is connected', async () => {
  // The shape Hermes really sends: no auth_type or key_env on connected rows.
  hermes.providers = [{ slug: 'openai-codex', name: 'Codex', authenticated: true, models: CODEX }, { slug: 'gemini', name: 'Gemini', authenticated: true, models: ['gemini-4-neon'] }];
  const hera = agents.getAgent('hera');
  const options = await models.providerOptions(hera, true);
  assert.equal(options.find((p) => p.slug === 'openai-codex').access, 'subscription-login');
  assert.equal(options.find((p) => p.slug === 'gemini').access, 'api-key-billing');
  const state = auto.autoState([hera], options, hera);
  assert.equal(state.onlyPaid, false);
  assert.equal(state.examples.normal.provider, 'openai-codex');
  // Out of quota, or signed out: the key still is not touched.
  for (const change of [{ limitedUntil: { '*': Date.now() + 3600_000 } }, { authenticated: false }]) {
    const lapsed = options.map((p) => (p.slug === 'openai-codex' ? { ...p, ...change } : p));
    assert.equal(auto.pick({ agent: hera, options: lapsed, level: 'normal' }), null);
  }
});

test('a provider that is nearly used up is kept for hard work', () => {
  assert.equal(choose('normal', [codex(90), claude(20)]).provider, 'anthropic');
  const lighter = choose('normal', [codex(90)]);
  assert.equal(lighter.model, 'gpt-6-luna');
  assert.match(lighter.why, /saving what is left/);
  assert.equal(choose('hard', [codex(90)]).model, 'gpt-6.1-sol');
  assert.equal(choose('normal', [codex(100)]), null, 'used up is used up');
});

test('a chat keeps its model until the work gets harder', () => {
  const last = { provider: 'openai-codex', model: 'gpt-6.1-sol' };
  assert.equal(choose('quick', [codex()], { last }).model, 'gpt-6.1-sol');
  assert.equal(choose('hard', [codex()], { last: { ...last, model: 'gpt-6-luna' } }).model, 'gpt-6.1-sol');
  assert.equal(choose('normal', [codex(90), claude()], { last }).provider, 'anthropic', 'but not on an allowance that is running out');
});

test('Antigravity gets the variant for the effort, and nothing Hermes has to run itself', () => {
  const agy = option('antigravity', ['gemini-4-neon-low', 'gemini-4-neon-high', 'gemini-4-carbon-medium', 'gemini-4-carbon-low']);
  assert.equal(choose('hard', [agy]).model, 'gemini-4-neon-high');
  assert.equal(choose('normal', [agy]).model, 'gemini-4-carbon-medium');
  assert.equal(choose('normal', [agy], { hermesOnly: true }), null);
  assert.equal(choose('normal', [agy, codex()]).provider, 'openai-codex');
  assert.equal(choose('hard', [agy], { exclude: ['antigravity/gemini-4-neon-high'] }).model, 'gemini-4-carbon-medium');
});

// ---------- failures ----------
test('failures are told apart, and the reset time is read when the provider gives one', () => {
  const kinds = {
    'HTTP 429': 'quota',
    'Codex provider quota exhausted (429); retry after 3147s. Credentials are still valid.': 'quota',
    'Codex provider quota exhausted; retry after the usage limit resets.': 'quota',
    'Your credit balance is too low': 'credit',
    "Model 'x' isn't available on Gemini.": 'model',
    'HTTP 401: invalid api key': 'auth',
    'HTTP 503 Service Unavailable': 'outage',
    'the disk is full': null,
  };
  for (const [msg, kind] of Object.entries(kinds)) assert.equal(auto.failureKind(msg), kind, msg);
  const at = 1_800_000_000_000;
  assert.equal(auto.resetTimeIn('Individual quota reached. Resets in 2h 30m.', at), at + 150 * 60_000);
  assert.equal(auto.resetTimeIn('Codex provider quota exhausted (429); retry after 3147s. Credentials are still valid.', at), at + 3147_000);
  assert.equal(auto.resetTimeIn('Please try again in 20s', at), at + 20_000);
  assert.equal(auto.resetTimeIn('Resets in 2h30m', at), at + 150 * 60_000);
  assert.equal(auto.resetTimeIn('quota exceeded', at), null);
});

test('a provider that ran out is skipped until it resets, and tried again once it answers', () => {
  auto.noteFailure(agent, 'openai-codex', 'gpt-6.1-terra', 'usage limit reached, resets in 3h');
  assert.equal(choose('normal', [codex(), claude()]).provider, 'anthropic');
  const state = auto.autoState([agent], [codex(), claude()], agent);
  assert.match(state.providers.find((p) => p.slug === 'openai-codex').note, /Out of quota, tried again/);
  auto.noteSuccess('openai-codex', 'gpt-6.1-terra');
  assert.equal(choose('normal', [codex(), claude()]).provider, 'openai-codex');
});

test('a model the account cannot use is skipped by itself; a new sign-in lifts what a sign-in can fix', () => {
  auto.noteFailure(agent, 'openai-codex', 'gpt-6.1-sol', "The model 'gpt-6.1-sol' is not supported when using this account");
  assert.equal(choose('hard', [codex()]).model, 'gpt-6.3-astra');
  auto.noteFailure(agent, 'openai-codex', 'gpt-6.3-astra', 'HTTP 401 unauthorized');
  assert.equal(choose('hard', [codex()]), null);
  models.forgetModelCache();
  assert.equal(choose('hard', [codex()]).model, 'gpt-6.3-astra');
});

// ---------- settings ----------
test('on for every agent unless switched off, except where the model runs at home', () => {
  const on = (id) => agents.getAgent(id).autoModel;
  assert.deepEqual([on('hera'), on('home'), on('bare')], [true, false, true]);
  auto.setAgentAuto('hera', false);
  assert.equal(on('hera'), false);
  auto.setAutoConfig({ enabled: false });
  assert.equal(on('bare'), false);
  auto.setAgentAuto('home', true);
  assert.equal(on('home'), true);
  auto.setAutoConfig({ goal: 'nonsense', paidDailyUsd: -5 });
  assert.deepEqual([auto.getAutoConfig().goal, auto.getAutoConfig().paidDailyUsd], ['balanced', 0]);
});

test("a chat's own choice wins, and what older versions saved still means the same", () => {
  const uses = (modelOverride) => auto.chatUsesAuto(agent, { modelOverride });
  assert.deepEqual([uses(null), uses({ mode: 'default' }), uses({ effort: 'high' }), uses({ mode: 'fixed' }), uses({ provider: 'x', model: 'y' })], [true, true, true, false, false]);
  auto.setAgentAuto('hera', false);
  assert.deepEqual([uses(null), uses({ mode: 'orchestrator' }), uses({ mode: 'auto' })], [false, true, true]);
});

// ---------- whole runs ----------
const until = async (what, fn) => { for (let i = 0; i < 250; i++) { const v = await fn(); if (v) return v; await sleep(20); } throw new Error(`never happened: ${what}`); };
const ask = async (agentId, text, chat = chats.createChat(agentId, 'chat', 'Test')) => {
  const { id } = runs.startRun({ agentId, chatId: chat.id, input: text, origin: 'chat' });
  const row = await until('the end', () => { const r = runs.getRunRow(id); return ['completed', 'failed'].includes(r.status) && r; });
  const shown = chats.listRows(chat.id).map((r) => r.body);
  return { chat, row, shown, reply: shown.find((b) => b.role === 'assistant' && b.runId === id) };
};

test('a message is answered by the chosen model, and the reply says which and why', async () => {
  const { row, reply } = await ask('hera', 'hello there');
  assert.equal(hermes.turns[0].model, 'gpt-6-luna');
  assert.equal(row.model, 'gpt-6-luna');
  assert.deepEqual(reply.model, { provider: 'openai-codex', model: 'gpt-6-luna', auto: true, why: 'Quick question · on your subscription' });
});

test('an agent without a model works as soon as a provider is signed in', async () => {
  const { row } = await ask('bare', 'hello there');
  assert.equal(row.status, 'completed');
});

test('a hard task is planned by a stronger model first', async () => {
  const { shown, row } = await ask('hera', 'Investigate why the import is slow, refactor it and write tests');
  assert.deepEqual(hermes.turns.map((t) => t.model), ['gpt-6.3-astra', 'gpt-6.1-sol']);
  assert.ok(shown.some((b) => /planned by gpt-6.3-astra/.test(b.text ?? '')));
  assert.equal(row.model, 'gpt-6.1-sol');
});

test('when a provider runs out mid-chat the next best finishes the message, however many it takes', async () => {
  hermes.providers.push({ slug: 'anthropic', name: 'Claude', auth_type: 'oauth_external', authenticated: true, models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] });
  hermes.reply = (t) => (t.model === 'claude-sonnet-5-5' ? {} : { event: 'run.failed', error: t.provider === 'anthropic' ? "model 'claude-haiku-5-5' not found" : 'HTTP 429 usage limit', output: '' });
  const { row, reply, shown } = await ask('hera', 'hello there');
  assert.equal(row.status, 'completed');
  assert.deepEqual(hermes.turns.map((t) => t.model), ['gpt-6-luna', 'claude-haiku-5-5', 'claude-sonnet-5-5']);
  assert.match(reply.model.why, /gpt-6-luna could not answer/);
  assert.equal(shown.filter((b) => /switched to/.test(b.text ?? '')).length, 2);
});

test('when Codex hits quota exhaustion, Auto switches to tab-listed Antigravity models', async () => {
  fs.writeFileSync(agy, [
    '#!/bin/sh',
    'if [ "$1" = "login" ]; then echo "Signed in as test@example.com (Google OAuth)."; exit 0; fi',
    'if [ "$1" = "models" ]; then printf "gemini-4-neon-high\\tGemini Neon (High)\\ngemini-4-carbon-medium\\tGemini Carbon (Medium)\\n"; exit 0; fi',
    'echo \'{"event":"init","conversation_id":"conv-fb","init":{"model":"gemini-4-carbon-medium"}}\'',
    'echo \'{"event":"result","result":{"status":"SUCCESS","conversation_id":"conv-fb","response":"Answered by Antigravity."}}\'',
    'exit 0',
  ].join('\n') + '\n', { mode: 0o755 });
  models.forgetModelCache();
  try {
    hermes.reply = () => ({ event: 'run.failed', error: 'Codex provider quota exhausted (429); retry after 3147s. Credentials are still valid.', output: '' });
    const { row, reply, shown } = await ask('hera', 'hello there');
    assert.equal(row.status, 'completed');
    assert.equal(row.provider, 'antigravity');
    assert.equal(reply.text, 'Answered by Antigravity.');
    assert.ok(shown.some((b) => /switched to .*antigravity/.test(b.text ?? '')));
  } finally {
    fs.writeFileSync(agy, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    models.forgetModelCache();
  }
});

test('when no other provider can take over, the error notice explains why Auto did not switch', async () => {
  hermes.providers.push({ slug: 'gemini', name: 'Gemini', authenticated: true, models: ['gemini-4-carbon'] });
  hermes.reply = () => ({ event: 'run.failed', error: 'Codex provider quota exhausted (429); retry after 3147s. Credentials are still valid.', output: '' });
  const { row, shown } = await ask('hera', 'hello there');
  assert.equal(row.status, 'failed');
  assert.match(row.error, /Pay per use when subscriptions run out/);
  assert.ok(shown.some((b) => b.type === 'notice' && /Pay per use when subscriptions run out/.test(b.text ?? '')));

  // With only Codex linked, the notice says no other provider is signed in.
  hermes.providers.pop();
  models.forgetModelCache();
  const second = await ask('hera', 'hello again');
  assert.equal(second.row.status, 'failed');
  assert.match(second.row.error, /No other provider is signed in/);
});

test('a fixed model is used as it is, and only replaced when it cannot answer', async () => {
  auto.setAgentAuto('hera', false);
  const ok = await ask('hera', 'hello there');
  assert.equal(hermes.turns[0].model, undefined, 'Hermes has it in the profile');
  assert.equal(ok.row.model, 'gpt-6.1-sol');
  hermes.reply = (t) => (t.model ? {} : { event: 'run.failed', error: 'HTTP 503', output: '' });
  assert.equal((await ask('hera', 'hello there')).row.model, 'gpt-6.3-astra', 'by one at least as capable');
  auto.setAutoConfig({ rescueFixed: false });
  assert.equal((await ask('hera', 'hello there')).row.status, 'failed');
});

test('a model at home is never swapped for a company\'s', async () => {
  hermes.reply = () => ({ event: 'run.failed', error: 'HTTP 503', output: '' });
  const { row } = await ask('home', 'hello there');
  assert.equal(row.status, 'failed');
  assert.equal(hermes.turns.length, 1);
});

test('a one-off turn follows Auto too', async () => {
  assert.equal(name(await turnModel(agents.getAgent('hera'), null, 'quick')), 'openai-codex/gpt-6-luna');
});

// ---------- schedules ----------
test("schedules get the choice and a chain of others through the agent's Hermes profile", async () => {
  hermes.providers.push({ slug: 'anthropic', name: 'Claude', auth_type: 'oauth_external', authenticated: true, models: ['claude-sonnet-5-5'] });
  const file = path.join(paths.hermesHome, 'profiles', 'hera', 'config.yaml');
  await agents.refreshAutoRoutes();
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /default: gpt-6.1-terra/);
  assert.match(text, /fallback_providers:\n\s+- provider: anthropic\n\s+model: claude-sonnet-5-5/);
  const stamp = fs.statSync(file).mtimeMs;
  await agents.refreshAutoRoutes();
  assert.equal(fs.statSync(file).mtimeMs, stamp, 'left alone while it still holds');
  auto.setAgentAuto('hera', false);
  await agents.refreshAutoRoutes();
  const fixed = fs.readFileSync(file, 'utf8');
  assert.match(fixed, /default: gpt-6.1-sol/);
  assert.ok(!fixed.includes('fallback_providers'));
});
