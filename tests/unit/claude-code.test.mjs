// Agents that answer through Claude Code. The program is a small stand-in here; nothing leaves this machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-claude-'));
const f = (n) => path.join(tmp, n);
fs.writeFileSync(f('claude'), `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'auth') { fs.appendFileSync(${JSON.stringify(f('auth.log'))}, args.join(' ') + '\\n'); console.log(fs.readFileSync(${JSON.stringify(f('auth.json'))}, 'utf8')); process.exit(); }
let input = '';
process.stdin.on('data', (d) => {
  input += d;
  if (input.includes('control_request')) console.log(JSON.stringify({ type: 'control_response', response: { response: { models: [
    { value: 'default', resolvedModel: 'claude-new' }, { value: 'old', resolvedModel: 'claude-old', overflow: true }, { value: 'new', resolvedModel: 'claude-new', displayName: 'New' }] } } }));
});
process.stdin.on('end', () => {
  const calls = fs.existsSync(${JSON.stringify(f('calls.json'))}) ? JSON.parse(fs.readFileSync(${JSON.stringify(f('calls.json'))})) : [];
  fs.writeFileSync(${JSON.stringify(f('calls.json'))}, JSON.stringify([...calls, { args, input: JSON.parse(input), key: process.env.ANTHROPIC_API_KEY ?? null }]));
  if (args.includes('gone')) { console.error('No conversation found with session ID: gone'); process.exit(1); }
  for (const l of JSON.parse(fs.readFileSync(${JSON.stringify(f('script.json'))}, 'utf8'))) console.log(JSON.stringify(l));
});
`, { mode: 0o755 });
const login = (o) => fs.writeFileSync(f('auth.json'), JSON.stringify(o));
const PLAN = { loggedIn: true, authMethod: 'claude.ai', email: 'tester@example.com', subscriptionType: 'pro' };
const says = (...lines) => { fs.rmSync(f('calls.json'), { force: true }); fs.writeFileSync(f('script.json'), JSON.stringify(lines)); };
const calls = () => JSON.parse(fs.readFileSync(f('calls.json'), 'utf8'));
const init = { type: 'system', subtype: 'init', session_id: 'conv-1', model: 'claude-new' };
const say = (text) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
const result = (text, more = {}) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 'conv-1', result: text, usage: { input_tokens: 40, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 6 }, ...more });

Object.assign(process.env, { KANO_HOME: tmp, KANO_TEST_MODE: '1', KANO_HERMES_PORT: '1', KANO_CLAUDE_BIN: f('claude'), KANO_AGY_BIN: f('none'), ANTHROPIC_API_KEY: 'sk-must-not-be-used' });
login(PLAN);
const { db } = await import('../../server/src/db.ts');
const { paths } = await import('../../server/src/config.ts');
const chats = await import('../../server/src/chats.ts');
const runs = await import('../../server/src/runs.ts');
const claude = await import('../../server/src/claude-code.ts');
const { cliRuntime, forgetCliConversations } = await import('../../server/src/cli-runtimes.ts');
const { startProviderOAuth, disconnectProviderOAuth } = await import('../../server/src/model-providers.ts');
const { candidatesFrom, setAutoConfig } = await import('../../server/src/auto-model.ts');
setAutoConfig({ enabled: false });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const profile = path.join(paths.hermesHome, 'profiles', 'cleo');
fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, '.env'), 'KANO_BRIDGE_TOKEN=secret-token\n');
db.prepare('INSERT INTO agents(id,name,role,profile,provider,model,exec_target,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
  .run('cleo', 'Cleo', '', 'cleo', 'claude-code', 'claude-new', 'local', 'ready', Date.now(), Date.now());
const turn = async (chat, extra = {}) => {
  const run = runs.startRun({ agentId: 'cleo', chatId: chat.id, input: 'hello', origin: 'chat', ...extra });
  for (let i = 0; i < 200; i++) { const r = runs.getRunRow(run.id); if (r.ended_at) return r; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error('never ended');
};
const shown = (chat) => chats.listRows(chat.id).map((r) => r.body).filter((b) => b.role !== 'user');

test('a sign-in made for something else is not used until it is linked, and unlinking leaves Claude Code signed in', async () => {
  assert.equal((await claude.claudeCodeStatus(true)).authenticated, false);
  assert.deepEqual(await claude.claudeCodeModels(true), []);
  assert.match((await turn(chats.createChat('cleo', 'chat', 'Unlinked'))).error, /not signed in to Kanto/);

  login({ loggedIn: false });
  const no = await startProviderOAuth('claude-code');
  assert.equal(no.status, 'failed');
  assert.match(no.message, /claude auth login/);
  login({ loggedIn: true, authMethod: 'api_key' });
  assert.match((await startProviderOAuth('claude-code')).message, /API key, not a Claude plan/);

  login(PLAN);
  assert.equal((await startProviderOAuth('claude-code')).status, 'succeeded');
  assert.deepEqual((await claude.claudeCodeModels()).map((m) => m.id), ['claude-new', 'claude-old']);
  await disconnectProviderOAuth('claude-code');
  assert.equal((await claude.claudeCodeStatus()).authenticated, false);
  assert.ok(fs.readFileSync(f('auth.log'), 'utf8').trim().split('\n').every((l) => l === 'auth status'), 'Kanto never signs in or out');
  await startProviderOAuth('claude-code');
});

test('a turn shows commentary, tool and answer, on the plan and not an API key, then continues the conversation', async () => {
  const chat = chats.createChat('cleo', 'chat', 'Turn');
  says(init, say('Let me look.'),
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__kanto__recall_facts', input: { query: 'cats' } }] } },
    { type: 'assistant', parent_tool_use_id: 't1', message: { content: [{ type: 'tool_use', id: 'inner', name: 'Read', input: {} }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'two cats' }] } },
    say('Two cats.'), result('Two cats.'));
  const picture = 'data:image/png;base64,AAAA';
  const row = await turn(chat, { inputParts: [{ role: 'user', content: [{ type: 'text', text: 'hello' }, { type: 'image_url', image_url: { url: picture } }] }] });
  assert.equal(row.error, null);
  assert.deepEqual(shown(chat).map((b) => [b.type, b.type === 'tool' ? `${b.name} ${b.status}` : b.text, !!b.interim]), [
    ['message', 'Let me look.', true], ['tool', 'recall_facts done', false], ['message', 'Two cats.', false]]);
  assert.deepEqual([row.provider, row.model, row.input_tokens, row.cache_read_tokens, row.output_tokens, row.tool_calls], ['claude-code', 'claude-new', 45, 100, 6, 1]);
  const [first] = calls();
  assert.equal(first.key, null);
  assert.deepEqual(first.input.message.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
  assert.ok(!first.args.join(' ').includes('secret-token'), 'the token is not on the command line');
  assert.equal(fs.statSync(path.join(profile, 'claude-mcp.json')).mode & 0o777, 0o600);
  await turn(chat);
  const second = calls()[1].args;
  assert.equal(second[second.indexOf('--resume') + 1], 'conv-1');
  forgetCliConversations(chat.id);
  assert.equal(cliRuntime('claude-code').conversation.get(chat.id, 'cleo'), null);
});

test('when Claude Code has cleared an old conversation, the message starts a new one that is told the chat so far', async () => {
  const chat = chats.createChat('cleo', 'chat', 'Gone');
  says(init, say('Blue it is.'), result('Blue it is.'));
  await turn(chat);
  cliRuntime('claude-code').conversation.set(chat.id, 'cleo', 'gone');
  says(init, say('Hi.'), result('Hi.'));
  assert.equal((await turn(chat)).status, 'completed');
  const [lost, fresh] = calls();
  assert.ok(lost.args.includes('gone') && !fresh.args.includes('--resume'));
  assert.match(fresh.input.message.content[0].text, /Blue it is\./);
  assert.equal(shown(chat).filter((b) => b.type === 'message').length, 2);
});

test('a used-up plan is reported with the time it resets', () => {
  const parse = claude.claudeStreamParser();
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  parse(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt } }));
  const [ev] = parse(JSON.stringify(result("You've hit your limit", { is_error: true })));
  assert.equal(ev.type, 'failed');
  assert.match(ev.error, /usage limit reached, resets 20/);
});

test('what an agent may do follows its setting, and one-off questions get no tools', () => {
  const args = (execTarget, more = {}) => claude.claudeArgs({ model: 'm', cwd: '/w', execTarget, ...more });
  const after = (a, flag) => a[a.indexOf(flag) + 1];
  const local = args('local');
  const { sandbox } = JSON.parse(after(local, '--settings'));
  assert.deepEqual([sandbox.enabled, sandbox.failIfUnavailable, sandbox.allowUnsandboxedCommands, sandbox.filesystem], [true, true, false, { denyRead: [paths.home], allowRead: ['/w'] }]);
  for (const t of ['none', 'remote']) assert.doesNotMatch(after(args(t), '--tools'), /Bash|Read|Write|Edit/);
  assert.equal(after(args('host', { ephemeral: true }), '--tools'), '');
  for (const t of ['none', 'remote', 'local', 'host']) assert.ok(!args(t).join(' ').match(/bypass|dangerously/));
});

test('Auto never picks Claude Code', () => {
  assert.deepEqual(candidatesFrom([{ slug: 'claude-code', name: 'Claude Code', authenticated: true, access: 'subscription-login', models: ['claude-opus-5-5'] }]), []);
});
