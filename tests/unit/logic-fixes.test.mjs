// Mistakes that were found and fixed once, kept from coming back: who is asked before what, whose chat, name, price or
// date something is, and what happens to work that fails half way.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-logic-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';
process.env.KANO_TZ = 'Europe/London';
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { db, getSetting, setSetting } = await import('../../server/src/db.ts');
const { hub } = await import('../../server/src/lib/hub.ts');
const chats = await import('../../server/src/chats.ts');
const policy = await import('../../server/src/policy.ts');
const vault = await import('../../server/src/vault.ts');
const notes = await import('../../server/src/vault-notes.ts');
const devices = await import('../../server/src/devices.ts');
const slash = await import('../../server/src/slash.ts');
const drafts = await import('../../server/src/drafts.ts');
await import('../../server/src/bridge/tools-core.ts');
await import('../../server/src/bridge/tools-files.ts');
const { getTool } = await import('../../server/src/bridge/registry.ts');
const { getAgent } = await import('../../server/src/agents.ts');
const { OWNER } = await import('../../server/src/history.ts');

const addAgent = (id, name, extra = {}) => {
  db.prepare('INSERT INTO agents(id,name,role,profile,provider,model,exec_target,status,is_main,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, name, '', id, extra.provider ?? 'openrouter', 'some-model', 'local', 'ready', extra.main ? 1 : 0, Date.now(), Date.now());
  return getAgent(id);
};
const ada = addAgent('ada', 'Ada', { main: true });
const bo = addAgent('bo', 'Bo');
const ctxFor = (agent, chat = chats.ensureMainChat(agent.id)) => ({ agent, chat, run: null, sessionId: `test-${agent.id}`, actor: { kind: 'agent', id: agent.id, name: agent.name } });

test('a tool or app action counts as read-only only when its whole name says so', async () => {
  const { isReadOnlyMcpTool } = await import('../../server/src/mcp-client.ts');
  const { isReadOnlySlug } = await import('../../server/src/connections.ts');
  for (const name of ['list_issues', 'getUser', 'search-files', 'read_file']) assert.equal(isReadOnlyMcpTool(name), true, name);
  for (const name of ['create_list', 'update_view', 'get_or_create_user', 'listen_and_delete', 'send_message', 'budget_set']) assert.equal(isReadOnlyMcpTool(name), false, name);
  for (const slug of ['GMAIL_FETCH_EMAILS', 'GITHUB_LIST_ISSUES', 'NOTION_SEARCH_PAGES']) assert.equal(isReadOnlySlug(slug), true, slug);
  for (const slug of ['CLICKUP_CREATE_LIST', 'TRELLO_ADD_LISTS', 'MAILCHIMP_ADD_MEMBER_TO_LIST', 'NOTION_UPDATE_VIEW', 'GMAIL_SEND_EMAIL']) assert.equal(isReadOnlySlug(slug), false, slug);
});

test('Workspace Auto still asks before a command that could wipe or stop a machine', () => {
  const ask = (command) => policy.evaluatePolicy(ada.id, 'terminal', 'destructive', { command }).action;
  policy.setGlobalAutonomy({ mode: 'workspace_auto', categories: {} });
  try {
    for (const c of ['rm -rf /', 'rm -r -f ~', 'sudo rm -Rf "$HOME"', 'rm -rf --no-preserve-root /*', 'cd /tmp && rm -fr ~/; ls', 'diskutil eraseDisk JHFS+ X disk2', 'sudo shutdown -h now']) assert.equal(ask(c), 'ask', c);
    for (const c of ['rm -rf ./build', 'rm -rf ~/projects/app/dist', 'npm test', 'git clean -fd']) assert.equal(ask(c), 'allow', c);
    assert.equal(policy.evaluatePolicy(ada.id, 'computer_shell', 'destructive').action, 'ask', "Kanto's own shell tools say so themselves");
    policy.setGlobalAutonomy({ mode: 'full_auto', categories: {} });
    assert.equal(ask('rm -rf /'), 'allow', 'Full Auto is the owner saying do not ask');
  } finally { policy.setGlobalAutonomy({ mode: 'ask', categories: {} }); }
});

test('an approval card shows the call that is being approved, when two wait for the same tool', () => {
  const chat = chats.ensureMainChat(ada.id);
  const call = (path) => ({ risk: 'destructive', title: 'Run on Studio Mac', detail: `open ${path}`, payload: { path } });
  const first = policy.decide(ada, 'sess-two', 'device_exec', call('one'));
  const second = policy.decide(ada, 'sess-two', 'device_exec', call('two'));
  assert.deepEqual([first.action, second.action], ['approve', 'approve']);
  const runId = 'run_two';
  db.prepare("INSERT INTO runs(id,agent_id,chat_id,origin,status,input,session_id,root_run_id,queued_at) VALUES (?,?,?,'chat','running','x','sess-two',?,?)").run(runId, ada.id, chat.id, runId, Date.now());
  const open = (n, d) => policy.openApproval({ run: { id: runId }, chat, agent: ada, sessionId: 'sess-two' }, { prompt_id: `p${n}`, execution_generation: 1, command: '<device_exec> (plugin approval rule)', description: d.message });
  assert.equal(open(2, second).detail, 'open two');
  assert.equal(open(1, first).detail, 'open one');
});

test('a shared chat is found from its session, also after /clear has started a new one', async () => {
  const chat = chats.createChat(ada.id, 'group', 'Both', { memberIds: [bo.id] });
  assert.equal(chats.chatForSession(chats.sessionIdFor(chat, bo.id))?.agentId, bo.id);
  await slash.executeSlashCommand(chat, '/clear');
  const fresh = chats.getChat(chat.id);
  assert.notEqual(fresh.hermesSessionId, chat.hermesSessionId);
  const found = chats.chatForSession(chats.sessionIdFor(fresh, bo.id));
  assert.deepEqual([found?.chat.id, found?.agentId], [chat.id, bo.id]);
});

test('/clear makes every Antigravity conversation in the chat start again, and waits for an answer on its way', async () => {
  const chat = chats.createChat(ada.id, 'chat', 'Clear me');
  const other = chats.createChat(ada.id, 'chat', 'Leave me');
  for (const c of [chat, other]) setSetting(`agyConv:${c.id}:${ada.id}`, 'conv-1');
  db.prepare("INSERT INTO runs(id,agent_id,chat_id,origin,status,input,session_id,root_run_id,queued_at) VALUES ('run_busy',?,?,'chat','running','x','s','run_busy',?)").run(ada.id, chat.id, Date.now());
  await assert.rejects(() => slash.executeSlashCommand(chat, '/clear'), /still on its way/);
  db.prepare("UPDATE runs SET status='completed' WHERE id='run_busy'").run();
  await slash.executeSlashCommand(chat, '/clear');
  assert.equal(getSetting(`agyConv:${chat.id}:${ada.id}`, null), null);
  assert.equal(getSetting(`agyConv:${other.id}:${ada.id}`, null), 'conv-1');
});

test("main chats are told apart by their agent when they are linked", async () => {
  const { labelOf, allEntities } = await import('../../server/src/links.ts');
  const main = chats.ensureMainChat(bo.id);
  assert.match(labelOf('chat', main.id), /^Bo · /);
  assert.ok(allEntities().some((e) => e.id === main.id && e.label.startsWith('Bo · ')));
});

test('a run is shown and reviewed by what was asked, not by what Kanto put in front of it', async () => {
  const { askedText } = await import('../../server/src/runs.ts');
  assert.equal(askedText({ input: '<plan>…</plan>\nDo it', request: 'Do it' }), 'Do it');
  assert.equal(askedText({ input: 'Do it', request: null }), 'Do it');
});

test('a device name with accents or emoji survives being sent in a header', async () => {
  const { deviceName } = await import('../../server/src/routes/util.ts');
  const c = (value) => ({ req: { header: () => value } });
  assert.equal(deviceName(c(Buffer.from('Zoë’s iPhone 📱').toString('latin1'))), 'Zoë’s iPhone 📱');
  assert.equal(deviceName(c('Studio Mac')), 'Studio Mac');
  assert.equal(deviceName(c('Zo\xeb')), 'Zo\xeb', 'plain Latin-1 is left alone');
  assert.equal(deviceName(c(undefined), 'From the body'), 'From the body');
});

test('a hand-off to a device that is away waits as a notification and acts on no other screen', () => {
  const client = devices.registerConnectedClient({ id: 'c1', name: 'Kitchen iPad', platform: 'ios' });
  const sent = [];
  const off = hub.subscribe((ev) => { if (ev.type === 'device_action') sent.push(ev.action); });
  try {
    assert.equal(devices.sendDeviceHandoff({ target: 'Office PC', action: 'open_url', url: 'https://example.com' }).delivered, false);
    assert.equal(sent.length, 0);
    assert.equal(devices.sendDeviceHandoff({ target: 'kitchen', action: 'open_url', url: 'https://example.com' }).delivered, true);
    assert.equal(sent[0].targetDeviceId, 'c1');
  } finally { off(); client?.(); }
});

test('signed-in sessions have names a person can read', () => {
  assert.equal(devices.sessionLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'.slice(0, 120)), 'Safari on iPhone');
  assert.equal(devices.sessionLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 Edg/139.0'), 'Edge on Windows');
  assert.equal(devices.sessionLabel('Kanto/1 CFNetwork/3860 Darwin/27.0'), 'Kanto app');
  assert.equal(devices.sessionLabel(''), 'Unknown device');
});

test('prices are read whole, in the way each currency is written', async () => {
  const { extractPrices } = await import('../../server/src/watchers.ts');
  assert.deepEqual(extractPrices('Now $1250'), [1250]);
  assert.deepEqual(extractPrices('Was £1,299.99'), [1299.99]);
  assert.deepEqual(extractPrices('Nur €1.250,00'), [1250]);
  assert.deepEqual(extractPrices('€ 49,90'), [49.9]);
  assert.deepEqual(extractPrices('&pound;49.50'), [49.5]);
  assert.deepEqual(extractPrices('Item 1250, 3 left'), []);
});

test('a date in words becomes the time that was meant, or nothing', async () => {
  const { parseDue } = await import('../../server/src/proactive/open-loops.ts');
  const ref = Date.parse('2026-12-23T10:00:00Z'); // a Wednesday
  const at = (text) => { const d = parseDue(text, ref); return d === null ? null : new Date(d).toISOString().slice(0, 16); };
  assert.equal(at('2027-01-05T09:30:00Z'), '2027-01-05T09:30');
  assert.equal(at('tomorrow 3pm'), new Date(new Date(2026, 11, 24, 15).getTime()).toISOString().slice(0, 16));
  assert.equal(at('5 January at 14:00'), new Date(new Date(2027, 0, 5, 14).getTime()).toISOString().slice(0, 16));
  assert.equal(at('whenever suits'), null);
});

test('an email that may have been sent can be edited or thrown away, and is not sent again as it is', async () => {
  const chat = chats.createChat(ada.id, 'chat', 'Mail');
  const make = () => drafts.createDraft({ chatId: chat.id, agentId: ada.id, runId: null }, { to: ['a@example.com'], subject: 'Hello', body: 'Text' });
  const unsure = (card) => db.prepare("UPDATE email_drafts SET status='unknown' WHERE id=?").run(card.draftId);
  const edited = make(); unsure(edited);
  const saved = drafts.saveDraft(edited.draftId, { to: ['a@example.com'], subject: 'Hello', body: 'Another copy' }, edited.version);
  assert.equal(saved.ok, true);
  assert.equal(saved.card.status, 'draft');
  const dropped = make(); unsure(dropped);
  assert.ok(drafts.discardDraft(dropped.draftId));
});

test('a changed budget warns again; an unchanged one does not', async () => {
  const usage = await import('../../server/src/usage.ts');
  const id = usage.saveBudget({ scope: 'all', period: 'day', limitUsd: 10, action: 'warn' });
  setSetting('usage.budgetWarned', { [id]: 'warning:1' });
  usage.saveBudget({ id, scope: 'all', period: 'day', limitUsd: 10, action: 'stop' });
  assert.ok(getSetting('usage.budgetWarned', {})[id]);
  usage.saveBudget({ id, scope: 'all', period: 'day', limitUsd: 20, action: 'stop' });
  assert.equal(getSetting('usage.budgetWarned', {})[id], undefined);
  usage.deleteBudget(id);
});

test('a secret cannot take the name of another', async () => {
  const one = await vault.createSecret({ name: 'Bank', value: 'v1' });
  const two = await vault.createSecret({ name: 'Shop', value: 'v2' });
  await assert.rejects(() => vault.updateSecret(two.id, { name: 'bank' }));
  assert.equal((await vault.updateSecret(one.id, { name: 'BANK' }))?.name, 'BANK', 'its own name in capitals is fine');
});

test('a new note or attachment never replaces a different one, and keeps the letters of its name', async () => {
  const chat = chats.ensureMainChat(ada.id);
  await slash.executeSlashCommand(chat, '/vault new Idées | first');
  await slash.executeSlashCommand(chat, '/vault new Idées | second');
  assert.match(notes.readVaultNote('Inbox/Idées.md').content, /first/);
  assert.match(notes.readVaultNote('Inbox/Idées 2.md').content, /second/);
  await slash.executeSlashCommand(chat, '/vault new 日本語 | third');
  assert.ok(notes.readVaultNote('Inbox/日本語.md'));

  const a = notes.saveVaultAttachment('Año.png', Buffer.from('one'));
  assert.equal(notes.saveVaultAttachment('Año.png', Buffer.from('one')).name, a.name, 'the same file again is the same file');
  const b = notes.saveVaultAttachment('Año.png', Buffer.from('two'));
  assert.notEqual(b.name, a.name);
  assert.equal(String(notes.readVaultAttachment(a.name).data), 'one');
  assert.equal(String(notes.readVaultAttachment(b.name).data), 'two');
  assert.ok(Buffer.byteLength(notes.saveVaultAttachment(`${'長'.repeat(200)}.png`, Buffer.from('x')).name) <= 255);
});

test('a bundle that failed half way does not make its finished parts again', async () => {
  const staged = await import('../../server/src/proactive/staged.ts');
  const chat = chats.createChat(ada.id, 'chat', 'Bundle');
  const rec = staged.createStagedAction({ kind: 'draft_bundle', title: 'Trip', agentId: ada.id, chatId: chat.id, payload: { to: ['a@example.com'], subject: 'Trip', body: 'Hi', vaultPath: '../outside.md', vaultContent: 'x' } });
  const count = () => db.prepare('SELECT COUNT(*) n FROM email_drafts WHERE chat_id=?').get(chat.id).n;
  assert.equal((await staged.applyStagedAction(rec.id)).ok, false);
  assert.equal(count(), 1);
  assert.equal((await staged.applyStagedAction(rec.id)).ok, false);
  assert.equal(count(), 1, 'the draft is there already');
});

test('one agent whose curator settings cannot be saved does not stop the others', async () => {
  const curator = await import('../../server/src/curator.ts');
  const { paths } = await import('../../server/src/config.ts');
  const config = (id) => path.join(paths.hermesHome, 'profiles', id, 'config.yaml');
  for (const id of ['ada', 'bo']) fs.mkdirSync(path.dirname(config(id)), { recursive: true });
  fs.mkdirSync(config('ada')); // a folder where the file should be
  assert.throws(() => curator.updateAllCuratorConfig([ada, bo], { enabled: false }), /Saved for 1 of 2 agents[\s\S]*Ada/);
  assert.match(fs.readFileSync(config('bo'), 'utf8'), /curator/);
  fs.rmdirSync(config('ada'));
});

test('an agent kept out of the vault does not get at it through recall', async () => {
  notes.writeVaultNote('Knowledge/Zephyr.md', '# Zephyr\n\nThe zephyr budget is 400.', OWNER);
  await new Promise((r) => setTimeout(r, 200));
  const recall = async () => (await getTool('brain_recall').handler({ query: 'zephyr', limit: 12 }, ctxFor(bo))).result;
  assert.ok(JSON.stringify(await recall()).includes('Zephyr.md'), 'found while it may read the vault');
  (await import('../../server/src/memory/policies.ts')).upsertMemoryPolicy('agent', bo.id, { vaultRead: false });
  assert.ok(!JSON.stringify(await recall()).includes('Zephyr.md'));
});

test('making a picture is refused while pay-per-use is off and there is a subscription', async () => {
  const { setAutoConfig } = await import('../../server/src/auto-model.ts');
  const plan = addAgent('cy', 'Cy', { provider: 'openai-codex' });
  setAutoConfig({ allowPaid: false });
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('nothing may be sent'); };
  try {
    const { result } = await getTool('generate_image').handler({ prompt: 'a small boat' }, ctxFor(plan));
    assert.match(result.error, /switched off/);
  } finally { globalThis.fetch = real; }
});

test('a task saved for later is not shown as being worked on', async () => {
  const { Hono } = await import('hono');
  const { createSession } = await import('../../server/src/auth.ts');
  const { workApi } = await import('../../server/src/routes/work.ts');
  const app = new Hono();
  app.get('/in', (c) => { createSession(c); return c.text('ok'); });
  app.route('/', workApi);
  const cookie = (await app.request('/in')).headers.get('set-cookie').split(';')[0];
  const res = await app.request('/tasks', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ agentId: ada.id, title: 'Renew the passport' }) });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).state, 'todo');
});

test('research can be named in any script and is dated by the owner\'s own day', async () => {
  const { fileSlug } = await import('../../server/src/lib/slug.ts');
  const { dayKey } = await import('../../server/src/usage.ts');
  assert.equal(fileSlug('best e-bikes, 2026?'), 'best-e-bikes-2026');
  assert.notEqual(fileSlug('東京の天気'), fileSlug('京都の天気'));
  assert.equal(dayKey(Date.parse('2026-07-01T23:30:00Z')), '2026-07-02', 'already tomorrow in London');
});

test('playbooks in the automations list say whether they are on and when they really ran', async () => {
  const playbooks = await import('../../server/src/playbooks.ts');
  const { listAutomations } = await import('../../server/src/automations.ts');
  const p = playbooks.createPlaybook({ name: 'Morning', agentId: ada.id, steps: [{ kind: 'agent', title: 'Go', prompt: '{{input}}' }] });
  const item = async () => (await listAutomations()).items.find((i) => i.id === p.id || i.id.endsWith(p.id));
  assert.equal((await item()).lastRunAt, null, 'editing it is not running it');
  playbooks.updatePlaybook(p.id, { enabled: false });
  assert.deepEqual([(await item()).enabled, (await item()).status], [false, 'paused']);
});

test('what is typed in the MCP server form is read the way it was meant', async () => {
  const form = await import('../../web/src/lib/mcp-form.ts');
  assert.deepEqual(form.splitArguments('-y pkg “/Users/me/My Files” \'a b\' ""'), ['-y', 'pkg', '/Users/me/My Files', 'a b', '']);
  const args = ['-y', 'with space', ''];
  assert.deepEqual(form.splitArguments(form.joinArguments(args)), args);
  assert.deepEqual(form.textToKv('Authorization: Bearer abc==\nKEY=a:b=c\n\nnonsense'), { Authorization: 'Bearer abc==', KEY: 'a:b=c' });
});
