import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanobot-code-mode-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_SECRET = 'must-not-be-seen';
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { runScript } = await import('../../server/src/code-mode.ts');
const { db, now } = await import('../../server/src/db.ts');
const { getAgentCore } = await import('../../server/src/agents.ts');
const { ensureMainChat } = await import('../../server/src/chats.ts');
const { addRule } = await import('../../server/src/policy.ts');
const { defineTool, getTool } = await import('../../server/src/bridge/registry.ts');
const { z } = await import('../../server/node_modules/zod/index.js').catch(() => import('zod'));
await import('../../server/src/bridge/routes.ts');
const { continueScript } = await import('../../server/src/bridge/tools-code.ts');
const scripts = await import('../../server/src/routine-scripts.ts');

const plain = (code, call = async () => null, extra = {}) => runScript({ code, call, ...extra });

test('a script loops over tools and returns only what it picks', async () => {
  const seen = [];
  const out = await plain('const r = await Promise.all([1, 2, 3].map((n) => kano.double({ n }))); console.log("hi", { a: 1 }); return r.map((x) => x.v).concat(input.start);',
    async (tool, args) => { seen.push(tool); return { v: args.n * 2, noise: 'x'.repeat(1000) }; }, { input: { start: 9 } });
  assert.equal(out.error, undefined);
  assert.deepEqual(out.result, [2, 4, 6, 9]);
  assert.deepEqual(seen, ['double', 'double', 'double']);
  assert.equal(out.calls.length, 3);
  assert.equal(out.logs, 'hi {"a":1}');
});

test('a failed call throws in the script, can be caught, and is reported', async () => {
  const fail = async () => ({ error: 'no access' });
  const out = await plain('await kano.a({}); return 1;', fail);
  assert.equal(out.ok, false);
  assert.match(out.error, /a: no access/);
  assert.deepEqual(out.calls.map((c) => c.ok), [false]);
  assert.deepEqual((await plain('try { await kano.a({}); } catch (e) { return e.message; }', fail)).result, 'a: no access');
  assert.match((await plain('return 1 +;')).error, /Unexpected token/);
});

test('scripts that hang or are stopped end', async () => {
  assert.match((await plain('for (;;) {}', undefined, { thinkMs: 400 })).error, /without calling a tool/);
  assert.match((await plain('await new Promise(() => {})', undefined, { thinkMs: 400 })).error, /without calling a tool/);
  // Waiting for a tool is not the script's own time.
  assert.equal((await plain('return kano.slow()', () => new Promise((r) => setTimeout(() => r('ok'), 900)), { thinkMs: 400 })).result, 'ok');
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  assert.equal((await plain('await sleep(20000)', undefined, { signal: stop.signal })).error, 'Stopped.');
});

test('even a script that breaks out of its context has no environment, files, processes or network', async () => {
  const server = http.createServer((_q, r) => r.end('reached')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const secret = path.join(tmp, 'secret.txt');
  fs.writeFileSync(secret, 'private');
  const out = await plain(`
    if (typeof process !== 'undefined' || typeof require !== 'undefined' || typeof fetch !== 'undefined') return 'exposed';
    let p;
    try { p = URL.constructor('return process')(); } catch (e) { return { contained: true }; }
    const attempt = async (f) => { try { return String(await f()); } catch (e) { return 'denied'; } };
    return {
      env: JSON.stringify(p.env),
      read: await attempt(() => p.getBuiltinModule('fs').readFileSync(${JSON.stringify(secret)}, 'utf8')),
      write: await attempt(() => p.getBuiltinModule('fs').writeFileSync(${JSON.stringify(path.join(tmp, 'w'))}, 'x')),
      spawn: await attempt(() => p.getBuiltinModule('child_process').execFileSync('/bin/ls')),
      net: await attempt(() => new Promise((ok, no) => { const s = p.getBuiltinModule('net').connect(${server.address().port}, '127.0.0.1'); s.on('connect', () => ok('open')); s.on('error', no); })),
    };`);
  server.close();
  assert.equal(out.error, undefined);
  if (out.result.contained) return;
  assert.ok(!out.result.env.includes('must-not-be-seen'));
  assert.deepEqual([out.result.read, out.result.write, out.result.spawn], ['denied', 'denied', 'denied']);
  if (process.platform === 'darwin') assert.equal(out.result.net, 'denied');
});

// ---------- as the agent uses it ----------
const profile = 'kanocoder';
db.prepare(`INSERT INTO agents(id,profile,name,role,description,avatar_shape,avatar_color,is_main,pinned,sort,provider,model,effort,exec_target,toolsets,created_at,updated_at)
  VALUES ('agt_c',?,'Coder','','','orb','blue',1,0,0,'custom','m','low','remote','[]',?,?)`).run(profile, now(), now());
const agent = getAgentCore('agt_c');
const chat = ensureMainChat('agt_c');
const jobId = 'a1b2c3d4e5f6';
const session = 'local-8295dc31';
const cron = path.join(tmp, 'hermes', 'profiles', profile, 'cron');
fs.mkdirSync(cron, { recursive: true });
const writeJob = (prompt) => fs.writeFileSync(path.join(cron, 'jobs.json'), JSON.stringify({ jobs: [{ id: jobId, name: 'Digest', prompt, last_run_at: '2026-12-26T08:00:00+00:00' }] }));
writeJob('Summarise my inbox');

let runs = 0;
defineTool({ name: 'test_fetch', description: '', schema: z.object({ n: z.number() }), activity: () => ({ kind: 'working', text: '' }), handler: (a) => { runs++; return { result: { n: a.n } }; } });
const ctx = (over = {}) => ({ agent, chat, run: null, sessionId: session, actor: { kind: 'agent', id: agent.id, name: agent.name }, isRoutine: true, routineId: jobId, ...over });
const use = async (name, args = {}, over) => (await getTool(name).handler(args, ctx(over))).result;

test('a routine saves its script, reuses it, and drops it when the instructions change', async () => {
  assert.match(scripts.routineCodeNote(agent, jobId), /run_code/);
  assert.equal(scripts.routineCodeNote(agent, ''), '');
  assert.match((await use('save_routine_script', { script_id: 'code_unknown' })).error, /No such script/);

  const first = await use('run_code', { code: 'const r = await kano.test_fetch({ n: 2 }); return [r.n, input.last_run_at];' });
  assert.deepEqual(first.result, [2, '2026-12-26T08:00:00+00:00']);
  assert.equal((await use('save_routine_script', { script_id: first.script_id })).saved, true);
  assert.match(scripts.routineCodeNote(agent, jobId), /run_routine_script first/);

  assert.equal((await use('run_routine_script')).result[0], 2);
  assert.deepEqual([runs, scripts.routineCode('agt_c', jobId, 'Summarise my inbox').script.runs], [2, 1]);

  writeJob('Summarise my calendar');
  assert.match(scripts.routineCodeNote(agent, jobId), /instructions have changed/);
  assert.match((await use('run_routine_script')).error, /instructions have changed/);

  scripts.setCodeMode('agt_c', jobId, false);
  assert.equal(scripts.routineCodeNote(agent, jobId), '');
  assert.match((await use('run_routine_script')).error, /turned Code Mode off/);
  scripts.setCodeMode('agt_c', jobId, true);
  await assert.rejects(use('run_routine_script', { routine_id: 'other' }), /only use its own/);
});

test('scripts keep the owner\'s rules and cannot start scripts', async () => {
  addRule({ agentId: null, tool: 'test_fetch', match: null, effect: 'deny' });
  const before = runs;
  const out = await use('run_code', { code: 'return kano.test_fetch({ n: 1 })' });
  assert.match(out.error, /Blocked: standing rule/);
  assert.equal(out.script_id, undefined);
  assert.equal(runs, before);
  assert.match((await use('run_code', { code: 'return kano.run_code({ code: "1" })' })).error, /cannot start another/);
  assert.match((await use('run_code', { code: 'return kano.test_fetch({ n: "x" })' })).error, /Invalid arguments/);
});

test('web search goes to Hermes and back, together when called together', async () => {
  const code = 'const [a, b] = await Promise.all(["x", "y"].map((query) => kano.web_search({ query }))); return a.hit + b.hit;';
  assert.match((await use('run_code', { code })).error, /not available/);
  const asked = (await getTool('run_code').handler({ code }, ctx({ host: true }))).hostCalls;
  assert.deepEqual(asked.calls.map((c) => c.args.query), ['x', 'y']);
  assert.match((await continueScript({ ...agent, id: 'someone' }, asked.id, {})).result.error, /no longer running/);
  const done = await continueScript(agent, asked.id, Object.fromEntries(asked.calls.map((c) => [c.id, JSON.stringify({ hit: c.args.query })])));
  assert.equal(done.result.result, 'xy');
});
