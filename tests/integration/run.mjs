#!/usr/bin/env node
// Integration tests: a real Kanto server, the real pinned Hermes gateway, and
// the scripted test model standing in for a provider. Every check drives the
// product through its HTTP API the way the web app does.
//
//   node tests/integration/run.mjs            run everything
//   node tests/integration/run.mjs memory     run checks whose name contains "memory"
//   KANO_TEST_KEEP=1 ...                      keep the temp KANO_HOME for inspection
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Kanto, REPO, cards, filesContaining, hermesAvailable, lastText, sleep, toolRows } from './harness.mjs';

if (!hermesAvailable()) {
  console.error('BLOCKED: Hermes is not installed (expected under ~/.kanobot/hermes-agent). Run scripts/install-hermes.sh first.');
  process.exit(2);
}

const filter = process.argv[2]?.toLowerCase();
const k = new Kanto();
const results = [];
const S = {}; // shared state between checks

function assert(cond, msg) { if (!cond) throw new Error(msg); }
const eq = (a, b, msg) => assert(a === b, `${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

async function check(name, fn, { always = false } = {}) {
  if (filter && !always && !name.toLowerCase().includes(filter)) return;
  const t0 = Date.now();
  try {
    const evidence = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, evidence: evidence ?? '' });
    console.log(`  ok    ${name}${evidence ? `\n          ${String(evidence).slice(0, 400)}` : ''}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, evidence: String(e?.message ?? e) });
    console.log(`  FAIL  ${name}\n          ${String(e?.message ?? e).slice(0, 900)}`);
  }
}

const tool = (name, args = {}) => `[[tool:${name} ${JSON.stringify(args)}]]`;

console.log(`Kanto Bot integration tests\n  temp home: ${k.home}\n  starting server and Hermes gateway...`);
// Ctrl-C or a kill still tears the test server down.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { void k.destroy().finally(() => process.exit(130)); });
await k.start();

try {
  // ------------------------------------------------------------------ access
  await check('security: API refuses requests without a session', async () => {
    const r = await k.api('GET', '/agents');
    eq(r.status, 401, 'status');
    return 'GET /api/agents -> 401 before sign-in';
  }, { always: true });

  await check('security: first-run setup is refused when it does not come from this machine', async () => {
    const r = await k.api('POST', '/auth/setup', { name: 'x', passphrase: 'a long enough passphrase' }, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    eq(r.status, 403, 'status');
    return 'setup via a proxy header -> 403';
  }, { always: true });

  await check('setup: owner and main agent are created', async () => {
    const b = await k.setup();
    eq(b.agents.length, 1, 'agents');
    S.main = b.agents[0];
    S.mainChat = b.chats[S.main.id].find((c) => c.kind === 'main');
    assert(S.main.isMain && S.mainChat, 'main agent with a Main chat');
    return `agent "${S.main.name}" -> Hermes profile ${S.main.profile}; Main chat session ${S.mainChat.hermesSessionId}`;
  }, { always: true });

  await check('security: a cross-site POST is refused even with a valid session', async () => {
    const r = await k.api('POST', '/agents', { name: 'Evil' }, { headers: { origin: 'https://attacker.example' } });
    eq(r.status, 403, 'status');
    const wrong = await new Kanto({ port: k.port }).api('POST', '/auth/login', { passphrase: 'not the passphrase' });
    eq(wrong.status, 401, 'wrong passphrase');
    return 'foreign Origin -> 403; wrong passphrase -> 401';
  });

  // ------------------------------------------------------------------ runtime
  await check('runtime: diagnostics report the pinned Hermes and a reachable profile', async () => {
    let r = await k.get('/runtime');
    for (let i = 0; i < 3 && !r.hermes.version; i++) { await sleep(3000); r = await k.get('/runtime'); } // the first `hermes --version` can be slow while the gateway is still warming up
    assert(r.hermes.installed && r.hermes.version, 'Hermes version reported');
    assert(r.hermes.pinMatches, `installed commit ${r.hermes.commit} does not match pin ${r.hermes.pinnedCommit}`);
    eq(r.hermes.gateway, 'running', 'gateway');
    const a = r.agents.find((x) => x.agentId === S.main.id);
    assert(a.reachable && a.bridgeEnabled, 'profile reachable with the bridge plugin enabled');
    return `Hermes v${r.hermes.version} @ ${r.hermes.commit.slice(0, 12)} (pin ${r.hermes.pinnedTag}); profile ${a.profile} model ${a.provider}/${a.model}`;
  });

  // ------------------------------------------------------------------ chat -> Hermes -> tool
  await check('chat: a message runs in Hermes and performs a real tool action', async () => {
    const { runs, rows } = await k.say(S.mainChat.id, `${tool('save_document', { title: 'Packing list', content: '# Packing list\n- passport\n- charger' })} [[say:Saved your packing list.]]`);
    eq(runs[0].status, 'completed', 'run status');
    assert(runs[0].hermesRunId?.startsWith('run_'), 'run has a Hermes run id');
    const t = toolRows(rows, 'save_document')[0];
    assert(t && t.body.status === 'done', 'tool row done');
    const card = cards(rows, 'document')[0];
    assert(card, 'document card shown');
    const doc = await k.get(`/documents/${card.documentId}`);
    assert(doc.content.includes('passport'), 'document really stored');
    S.docId = doc.id;
    eq(lastText(rows), 'Saved your packing list.', 'final answer');
    // Backend trace: Hermes's own transcript for this session holds the tool call and its result.
    const trace = await k.get(`/chats/${S.mainChat.id}/trace`);
    const call = trace.messages.find((m) => m.role === 'assistant' && JSON.stringify(m.tool_calls ?? '').includes('save_document'));
    const result = trace.messages.find((m) => m.role === 'tool');
    assert(call && result, 'Hermes session transcript contains the tool call and tool result');
    assert(runs[0].inputTokens > 0 && runs[0].outputTokens > 0, 'token usage recorded from Hermes');
    return `Kanto run ${runs[0].id} = Hermes ${runs[0].hermesRunId}; Hermes session ${trace.sessionId} has ${trace.messages.length} messages incl. tool call; tokens in/out ${runs[0].inputTokens}/${runs[0].outputTokens}`;
  });

  await check('chat: activity shown comes from real tool events', async () => {
    const rows = await k.rows(S.mainChat.id);
    const t = toolRows(rows, 'save_document')[0];
    assert(/Packing list/.test(t.body.label), `label "${t.body.label}" names what the tool was really doing`);
    return `tool row label: "${t.body.label}"`;
  });

  // ------------------------------------------------------------------ agents
  await check('agents: a new agent works on its first message, with its own Hermes profile', async () => {
    S.scout = await k.post('/agents', { name: 'Scout', role: 'Researcher', description: 'Finds and checks facts.' });
    S.quill = await k.post('/agents', { name: 'Quill', role: 'Writer', description: 'Drafts and edits text.', avatarColor: 'teal' });
    assert(S.scout.profile !== S.main.profile && S.quill.profile !== S.scout.profile, 'distinct profiles');
    S.scoutChat = (await k.get(`/agents/${S.scout.id}/chats`))[0];
    S.quillChat = (await k.get(`/agents/${S.quill.id}/chats`))[0];
    const { rows } = await k.say(S.scoutChat.id, `${tool('list_agents')} [[say:Checked the team.]]`);
    assert(toolRows(rows, 'list_agents')[0]?.body.status === 'done', 'Kanto tool available immediately after creation');
    return `Scout -> ${S.scout.profile}, Quill -> ${S.quill.profile}; first message used a Kanto tool`;
  });

  await check('models: logins from other tools on this Mac are never adopted', async () => {
    const { providers } = await k.get(`/agents/${S.scout.id}/models`);
    const real = providers.filter((p) => p.slug !== 'custom');
    assert(real.length > 5, `Hermes lists its providers (${real.length})`);
    const signedIn = real.filter((p) => p.authenticated).map((p) => p.slug);
    eq(signedIn.join(','), '', 'providers reported as signed in without the owner signing in');
    const YAML = (await import('yaml')).default;
    const cfg = YAML.parse(fs.readFileSync(path.join(k.home, 'hermes', 'profiles', S.scout.profile, 'config.yaml'), 'utf8'));
    eq(cfg.auth?.adopt_external_logins, false, "the profile's Hermes config turns off borrowed logins");
    const root = YAML.parse(fs.readFileSync(path.join(k.home, 'hermes', 'config.yaml'), 'utf8'));
    eq(root.auth?.adopt_external_logins, false, 'so does the root Hermes config');
    return `${real.length} providers listed by Hermes, none signed in; auth.adopt_external_logins is false for the profile and the root`;
  });

  await check('agents: settings are independent per agent', async () => {
    const before = await k.get('/agents');
    await k.patch(`/agents/${S.quill.id}`, { role: 'Editor', avatarShape: 'gem', effort: 'high' });
    const after = await k.get('/agents');
    const q = after.find((a) => a.id === S.quill.id);
    eq(q.role, 'Editor', 'role'); eq(q.effort, 'high', 'effort');
    for (const a of after.filter((x) => x.id !== S.quill.id)) eq(a.effort, before.find((b) => b.id === a.id).effort, `${a.name} effort unchanged`);
    const rt = await k.get('/runtime');
    return `Quill effort=high, others unchanged; profiles: ${rt.agents.map((a) => `${a.name}:${a.profile}`).join(', ')}`;
  });

  // ------------------------------------------------------------------ memory
  await check('memory: shared facts reach every agent, private facts stay with one', async () => {
    await k.say(S.mainChat.id, `${tool('remember_fact', { text: 'The owner drinks oolong tea, never coffee.', scope: 'shared', basis: 'stated', quote: 'I only drink oolong' })} ${tool('remember_fact', { text: 'Kanto keeps the surprise party plan for March confidential.', scope: 'private', basis: 'inferred' })} [[say:Noted.]]`);
    const all = (await k.get('/memory')).facts;
    const shared = all.find((f) => f.text.includes('oolong'));
    const priv = all.find((f) => f.text.includes('surprise party'));
    assert(shared?.scope === 'shared' && shared.basis === 'stated', 'shared stated fact stored');
    assert(priv?.scope === 'agent' && priv.agentId === S.main.id && priv.basis === 'inferred', 'private inferred fact stored');
    assert(shared.source.chatId === S.mainChat.id, 'provenance points at the chat');
    S.sharedFact = shared; S.privFact = priv;
    const { rows } = await k.say(S.scoutChat.id, tool('recall_facts', {}));
    const said = lastText(rows);
    assert(said.includes('oolong'), 'Scout can recall the shared fact');
    assert(!said.includes('surprise party'), 'Scout cannot see Kanto\'s private fact');
    const scoutFiles = await k.get(`/memory/files/${S.scout.id}`);
    const kanoFiles = await k.get(`/memory/files/${S.main.id}`);
    assert((scoutFiles.user + scoutFiles.memory).includes('oolong') && !(scoutFiles.user + scoutFiles.memory).includes('surprise party'), 'Scout\'s Hermes memory files hold only the shared fact');
    assert((kanoFiles.user + kanoFiles.memory).includes('surprise party'), 'Kanto\'s Hermes memory files hold its private fact');
    return `shared fact visible to Scout; private fact only in ${S.main.profile}'s memory files; provenance chat=${shared.source.chatId}`;
  });

  await check('memory: correct, re-scope and forget are honoured in the agents\' files', async () => {
    await k.patch(`/memory/${S.sharedFact.id}`, { text: 'The owner drinks jasmine tea, never coffee.' });
    await k.patch(`/memory/${S.privFact.id}`, { scope: 'shared', agentId: null });
    let f = await k.get(`/memory/files/${S.scout.id}`);
    assert((f.user + f.memory).includes('jasmine') && !(f.user + f.memory).includes('oolong'), 'correction written to files');
    assert((f.user + f.memory).includes('surprise party'), 're-scoped fact now shared');
    await k.del(`/memory/${S.privFact.id}`);
    f = await k.get(`/memory/files/${S.scout.id}`);
    assert(!(f.user + f.memory).includes('surprise party'), 'forgotten fact removed from files');
    const st = (await k.get('/memory')).status;
    eq(st.honcho.configured, false, 'Honcho not configured in this test');
    eq(st.files.pending, 0, 'no files pending');
    return 'edit -> files updated; private -> shared re-scope applied; forget removed it everywhere local; Honcho off (no key) and app still fully usable';
  });

  // ------------------------------------------------------------------ chats and restart
  await check('chats: Main and a specialist chat are separate Hermes sessions and survive a restart', async () => {
    S.trip = await k.post(`/agents/${S.main.id}/chats`, { title: 'Trip planning' });
    assert(S.trip.hermesSessionId !== S.mainChat.hermesSessionId, 'separate sessions');
    await k.say(S.trip.id, 'We are going to Lisbon in May.');
    const agentsBefore = (await k.get('/agents')).length;
    const mainRowsBefore = (await k.rows(S.mainChat.id)).length;
    const tripRowsBefore = (await k.rows(S.trip.id)).length;
    await k.patch(`/agents/${S.main.id}`, { activeChatId: S.trip.id });
    await k.restart();
    const b = await k.get('/bootstrap');
    eq(b.agents.length, agentsBefore, 'a new chat did not create a new agent');
    eq(b.agents.find((a) => a.id === S.main.id).activeChatId, S.trip.id, 'active chat restored');
    eq((await k.rows(S.mainChat.id)).length, mainRowsBefore, 'Main chat rows after restart');
    eq((await k.rows(S.trip.id)).length, tripRowsBefore, 'specialist chat rows after restart');
    const { rows } = await k.say(S.trip.id, 'And what did I say about May?');
    assert(lastText(rows).startsWith('Echo:'), 'chat continues after restart');
    const trace = await k.get(`/chats/${S.trip.id}/trace`);
    assert(trace.messages.filter((m) => m.role === 'user').length >= 2, 'the same Hermes session holds messages from before and after the restart');
    const mainTrace = await k.get(`/chats/${S.mainChat.id}/trace`);
    assert(!JSON.stringify(mainTrace.messages).includes('Lisbon'), 'Main chat session does not contain the specialist chat');
    return `sessions ${S.mainChat.hermesSessionId} and ${S.trip.hermesSessionId}; ${trace.messages.length} Hermes messages in the specialist chat across the restart`;
  });

  // ------------------------------------------------------------------ delegation
  await check('delegation: agent A asks agent B; the exchange is inspectable and bounded', async () => {
    const { rows, runs } = await k.say(S.mainChat.id, `${tool('ask_agent', { agent: 'Scout', request: 'What is the tallest mountain in Wales?' })}`);
    const card = cards(rows, 'request')[0];
    assert(card && card.status === 'answered', `request card answered (got ${card?.status})`);
    const team = await k.get(`/chats/${card.teamChatId}`);
    eq(team.chat.kind, 'team', 'team chat kind');
    const texts = team.rows.filter((r) => r.body.type === 'message').map((r) => `${r.body.from?.name ?? r.body.role}: ${r.body.text.slice(0, 60)}`);
    assert(texts.length >= 2, 'team chat holds the request and the answer');
    const reqs = await k.get(`/requests?agentId=${S.scout.id}`);
    const rec = reqs.find((r) => r.id === card.requestId);
    eq(rec.depth, 1, 'depth');
    const child = await k.get(`/runs/${rec.toRunId}`);
    eq(child.parentRunId, runs[0].id, 'child run is linked to the asking run');
    eq(child.origin, 'agent', 'child origin');
    assert(lastText(rows).includes('tallest mountain'), 'A received B\'s answer');
    // Bound: B is told to ask A back, which would be a loop.
    const loop = await k.say(S.mainChat.id, tool('ask_agent', { agent: 'Scout', request: '<<tool:ask_agent {"agent":"Kanto","request":"ping"}>>' }));
    const all = await k.get(`/requests?agentId=${S.main.id}`);
    const back = all.find((r) => r.fromAgentId === S.scout.id && r.toAgentId === S.main.id);
    const teamAfter = await k.get(`/chats/${card.teamChatId}`);
    const scoutSaid = teamAfter.rows.filter((r) => r.body.type === 'message' && r.body.from?.id === S.scout.id).map((r) => r.body.text).join(' ');
    assert(!back || back.status === 'refused', 'the loop back to the asker was refused');
    assert(/loop|already|back and forth|refus|cannot ask|not ask/i.test(scoutSaid + JSON.stringify(loop.rows)), 'B was told why it could not ask A back');
    return `request ${card.requestId}: depth ${rec.depth}, child run ${child.id} parent ${child.parentRunId}; team chat "${team.chat.title}" has ${texts.length} messages; loop back refused`;
  });

  // ------------------------------------------------------------------ cards
  await check('cards: an email draft can be edited; a changed draft invalidates approval; retries never send twice', async () => {
    const { rows } = await k.say(S.mainChat.id, `${tool('draft_email', { to: ['sam@example.com'], subject: 'Lunch on Friday', body: 'Hi Sam, are you free for lunch on Friday?' })} [[say:Draft ready.]]`);
    const card = cards(rows, 'email')[0];
    assert(card && card.status === 'draft', 'draft card');
    assert((await k.get('/apps/test-outbox')).length === 0, 'creating a draft sends nothing');
    const reviewed = await k.get(`/drafts/${card.draftId}/preview`);
    eq(reviewed.route.via, 'test-outbox', 'test mode route');
    const edited = await k.put(`/drafts/${card.draftId}`, { draft: { ...card.draft, body: 'Hi Sam, are you free for lunch on Friday at 1pm?' }, version: card.version });
    assert(edited.payloadHash !== reviewed.payloadHash, 'editing changes the payload hash');
    const stale = await k.api('POST', `/drafts/${card.draftId}/send`, { payloadHash: reviewed.payloadHash });
    eq(stale.status, 409, 'sending with the approval for the old text');
    eq((await k.get('/apps/test-outbox')).length, 0, 'nothing sent after stale approval');
    const staleEdit = await k.api('PUT', `/drafts/${card.draftId}`, { draft: card.draft, version: card.version });
    eq(staleEdit.status, 409, 'saving over a newer version');
    const sent = await k.post(`/drafts/${card.draftId}/send`, { payloadHash: edited.payloadHash });
    eq(sent.card.status, 'sent', 'sent');
    const again = await k.post(`/drafts/${card.draftId}/send`, { payloadHash: edited.payloadHash });
    eq(again.replayed, true, 'second send is a replay');
    const [a, b] = await Promise.all([k.api('POST', `/drafts/${card.draftId}/send`, { payloadHash: edited.payloadHash }), k.api('POST', `/drafts/${card.draftId}/send`, { payloadHash: edited.payloadHash })]);
    assert(a.status === 200 && b.status === 200, 'concurrent retries answered');
    const outbox = await k.get('/apps/test-outbox');
    eq(outbox.length, 1, 'messages in the outbox');
    assert(outbox[0].body.includes('1pm'), 'the edited text is what was sent');
    const hist = await k.get('/history?targetType=external');
    assert(hist.some((h) => h.action === 'send' && !h.restorable), 'the send is in history, marked as not reversible');
    return `stale approval -> 409; sent once; 3 retries replayed; outbox holds 1 message with the edited body; history marks it irreversible`;
  });

  await check('cards: weather card carries real forecast data (needs internet)', async () => {
    const { rows } = await k.say(S.mainChat.id, tool('show_weather', { location: 'London' }));
    const card = cards(rows, 'weather')[0];
    if (!card) return `SKIPPED: forecast service not reachable from this machine (${lastText(rows).slice(0, 120)})`;
    assert(/London/.test(card.location) && card.days.length >= 3 && typeof card.current.tempC === 'number', 'forecast fields');
    return `${card.location}: ${card.current.tempC}°C ${card.current.condition}, ${card.days.length} days, source ${card.source}`;
  });

  await check('cards: tasks created by an agent appear on the Tasks list and update', async () => {
    const { rows } = await k.say(S.mainChat.id, `${tool('task_update', { title: 'Book train tickets', state: 'working', progress: 0.4, note: 'Comparing times' })} [[say:On it.]]`);
    const card = cards(rows, 'task')[0];
    assert(card, 'task card');
    const t = (await k.get(`/tasks?agentId=${S.main.id}`)).find((x) => x.id === card.taskId);
    eq(t.state, 'working', 'state'); eq(t.progress, 0.4, 'progress');
    await k.patch(`/tasks/${t.id}`, { state: 'done' });
    eq((await k.get(`/tasks?agentId=${S.main.id}`)).find((x) => x.id === t.id).state, 'done', 'owner update');
    return `task ${t.id} "${t.title}" working 40% -> done`;
  });

  // ------------------------------------------------------------------ approvals
  await check('approvals: bound to the exact payload, single use, and denial blocks the action', async () => {
    const rule = await k.post('/rules', { agentId: S.scout.id, tool: 'save_document', effect: 'ask', note: 'Scout must ask before saving documents' });
    const first = await k.say(S.scoutChat.id, `${tool('save_document', { title: 'Findings', content: 'Version A' })} [[say:Saved.]]`, { wait: false });
    const runId = first.runs[0].id;
    await k.waitRunState(runId, ['waiting']);
    let pending = (await k.get('/approvals?status=pending')).filter((a) => a.runId === runId);
    eq(pending.length, 1, 'pending approvals');
    assert(pending[0].payloadHash && JSON.stringify(pending[0].payload).includes('Version A'), 'approval shows and is bound to the exact payload');
    const hashA = pending[0].payloadHash;
    assert(!(await k.get('/documents')).some((d) => d.title === 'Findings'), 'nothing saved before approval');
    await k.post(`/approvals/${pending[0].id}`, { choice: 'once' });
    await k.waitRuns([runId]);
    assert((await k.get('/documents')).some((d) => d.title === 'Findings'), 'saved after approval');
    // Same tool, different payload: the earlier approval must not cover it.
    const second = await k.say(S.scoutChat.id, `${tool('save_document', { title: 'Findings 2', content: 'Version B' })} [[say:Saved.]]`, { wait: false });
    await k.waitRunState(second.runs[0].id, ['waiting']);
    pending = (await k.get('/approvals?status=pending')).filter((a) => a.runId === second.runs[0].id);
    eq(pending.length, 1, 'changed payload asks again');
    assert(pending[0].payloadHash !== hashA, 'different payload, different hash');
    await k.post(`/approvals/${pending[0].id}`, { choice: 'deny' });
    await k.waitRuns([second.runs[0].id]);
    assert(!(await k.get('/documents')).some((d) => d.title === 'Findings 2'), 'denied action did not happen');
    // The identical payload again: the one-time approval was used up.
    const third = await k.say(S.scoutChat.id, `${tool('save_document', { title: 'Findings', content: 'Version A' })} [[say:Saved.]]`, { wait: false });
    await k.waitRunState(third.runs[0].id, ['waiting']);
    const again = (await k.get('/approvals?status=pending')).filter((a) => a.runId === third.runs[0].id);
    eq(again.length, 1, 'identical payload needs a fresh approval once the first was used');
    await k.post(`/runs/${third.runs[0].id}/stop`, {});
    await k.waitRuns([third.runs[0].id]);
    const expired = (await k.get('/approvals')).find((a) => a.id === again[0].id);
    eq(expired.status, 'expired', 'approval of a stopped run expires');
    await k.del(`/rules/${rule.id}`);
    return `approve-once ran exactly that payload (hash ${hashA.slice(0, 10)}…); a different payload asked again and was denied; reuse asked again; stopping the run expired its request`;
  });

  // ------------------------------------------------------------------ local execution scope
  await check('permissions: local execution needs an explicit grant and stays inside the workspace', async () => {
    const noLocal = await k.say(S.quillChat.id, tool('terminal', { command: 'echo hello' }));
    assert(!toolRows(noLocal.rows, 'terminal').some((r) => r.body.status === 'done'), 'no terminal without the grant');
    const refused = await k.api('PATCH', `/agents/${S.quill.id}`, { execTarget: 'local' });
    eq(refused.status, 409, 'local execution without confirmation');
    await k.patch(`/agents/${S.quill.id}`, { execTarget: 'local', confirmLocal: true });
    const ok = await k.say(S.quillChat.id, `${tool('write_file', { path: 'notes/draft.md', content: 'first draft\n' })} ${tool('terminal', { command: 'pwd && cat notes/draft.md' })}`);
    assert(toolRows(ok.rows, 'write_file')[0]?.body.status === 'done', 'write inside the workspace works');
    assert(lastText(ok.rows).includes('first draft'), 'terminal ran in the workspace');
    const ws = path.join(k.home, 'workspaces', S.quill.profile);
    assert(fs.existsSync(path.join(ws, 'notes', 'draft.md')), 'file is in the agent workspace');
    const escape = path.join(k.home, 'outside.txt');
    const out = await k.say(S.quillChat.id, tool('write_file', { path: escape, content: 'escaped' }));
    assert(!fs.existsSync(escape), 'a path outside the workspace was not written');
    assert(/outside your workspace/i.test(JSON.stringify(out.rows)), 'the agent was told why');
    return `without grant: blocked; grant needs confirm (409 without); in-workspace write ok at ${path.relative(k.home, ws)}; outside path blocked`;
  });

  await check('specialists: Hermes loads the handbook, runs its script, and an existing agent can become one or several mid-conversation', async () => {
    const systemOf = async (agentWords) => {
      const { requests } = await (await fetch(`http://127.0.0.1:${k.modelPort}/_log`)).json();
      const hit = requests.filter((r) => r.tools > 0 && r.raw.includes(agentWords)).at(-1); // not the call that names the chat
      return hit?.raw ?? '';
    };
    const maker = await k.post('/agents', { name: '', specialists: ['3d-printing'] });
    eq(maker.name, '3D printing expert', 'named after its role when no name is given');
    eq(maker.execTarget, 'local', 'this specialist works on the Mac');
    const makerChat = (await k.get(`/agents/${maker.id}/chats`))[0];
    const skill = path.join(k.home, 'hermes', 'profiles', maker.profile, 'skills', 'specialist', 'kano-3d-printing');
    // A 20 mm tetrahedron: closed, so the check must pass it.
    const v = [[0, 0, 0], [20, 0, 0], [0, 20, 0], [0, 0, 20]];
    const stl = `solid t\n${[[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]].map((f) => `facet normal 0 0 0\nouter loop\n${f.map((i) => `vertex ${v[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid t\n`;
    fs.writeFileSync(path.join(k.home, 'workspaces', maker.profile, 'part.stl'), stl);
    const used = await k.say(makerChat.id, `maker-marker ${tool('skill_view', { name: 'kano-3d-printing' })} ${tool('skill_view', { name: 'kano-3d-printing', file_path: 'references/materials.md' })} ${tool('terminal', { command: `python3 '${skill}/scripts/mesh_check.py' part.stl --json` })}`);
    const seen = await systemOf('maker-marker');
    assert(/# 3D printing/.test(seen) && seen.includes('skill_dir'), 'Hermes handed over the handbook and where it is');
    assert(/PETG/.test(seen) && /closed_mesh\W+true/.test(seen), 'the reference file opened, and the mesh check ran and passed the part');
    assert(seen.includes('kano-3d-printing') && seen.includes('## As a 3D printing expert'), 'the habits and the handbook are named in its instructions');
    assert(!toolRows(used.rows, 'skill_view').some((r) => r.body.status === 'error'), 'no failed handbook step');

    const helper = await k.post('/agents', { name: 'Helper', role: 'homework helper' });
    eq(helper.specialists.length, 0, 'a role of the owner\'s own is not a specialist');
    const helperChat = (await k.get(`/agents/${helper.id}/chats`))[0];
    await k.say(helperChat.id, 'Hello');
    eq((await k.api('PUT', `/agents/${helper.id}/specialists`, { specialists: ['teacher', 'wizard'] })).status, 400, 'an unknown specialist');
    const taught = await k.put(`/agents/${helper.id}/specialists`, { specialists: ['teacher'] });
    eq(taught.role, 'homework helper', 'the owner\'s own role');
    await k.say(helperChat.id, `helper-marker ${tool('skill_view', { name: 'kano-teacher', file_path: 'templates/quiz.html' })}`);
    const lesson = await systemOf('helper-marker');
    assert(lesson.includes('## As a teacher'), 'the open conversation has the new habits');
    assert(lesson.includes('Replace QUIZ only'), 'it can open the quiz template');
    const both = await k.put(`/agents/${helper.id}/specialists`, { specialists: ['teacher', 'chef'] });
    eq(both.specialists.join(), 'teacher,chef', 'two specialists');
    await k.say(helperChat.id, `both-marker ${tool('skill_view', { name: 'kano-chef' })}`);
    const pair = await systemOf('both-marker');
    assert(pair.includes('## As a teacher') && pair.includes('## As a chef') && pair.includes('## Your specialisms'), 'the open conversation has both, and how to choose between them');
    assert(pair.includes('# Chef') && pair.includes('kano-teacher'), 'the second handbook opens and the first is still listed');
    await k.put(`/agents/${helper.id}/soul`, { text: '# Helper\n\nAlways end with the word ZEBRA.' });
    await k.say(helperChat.id, 'soul-marker');
    assert((await systemOf('soul-marker')).includes('the word ZEBRA'), 'an edited personality reaches the open conversation');
    await k.patch(`/agents/${helper.id}`, { toolsets: [] });
    await k.put(`/agents/${helper.id}/specialists`, { specialists: ['researcher'] });
    const sets = await k.get(`/agents/${helper.id}/toolsets`);
    assert(sets.enabled.includes('browser') && sets.enabled.includes('web') && sets.enabled.includes('skills'), `the browser is added to the standard tools, not instead of them (${sets.enabled.join(' ')})`);
    const coder = await k.put(`/agents/${helper.id}/specialists`, { specialists: ['researcher', 'coder'] });
    eq(coder.execTarget, helper.execTarget, 'Mac commands without the owner\'s yes');
    eq((await k.put(`/agents/${helper.id}/specialists`, { specialists: ['researcher', 'coder'], allowLocal: true })).execTarget, 'local', 'Mac commands with it');
    await k.del(`/agents/${maker.id}`); await k.del(`/agents/${helper.id}`);
    return 'handbook, reference file and mesh check used through Hermes; an existing agent became a teacher, then a teacher and a chef, in the same conversation; Mac commands need an explicit yes';
  });

  await check('approvals: Hermes\'s own dangerous-command gate is surfaced and deny holds', async () => {
    const ws = path.join(k.home, 'workspaces', S.quill.profile);
    fs.mkdirSync(path.join(ws, 'keepme'), { recursive: true });
    const r = await k.say(S.quillChat.id, tool('terminal', { command: 'rm -rf keepme' }), { wait: false });
    await k.waitRunState(r.runs[0].id, ['waiting']);
    const p = (await k.get('/approvals?status=pending')).filter((a) => a.runId === r.runs[0].id);
    eq(p.length, 1, 'approval requested');
    eq(p[0].tool, 'terminal', 'tool');
    assert(JSON.stringify(p[0].payload).includes('rm -rf keepme'), 'the exact command is shown');
    const live = (await k.get(`/chats/${S.quillChat.id}`)).live.find((l) => l.agentId === S.quill.id);
    eq(live.state, 'waiting', 'live state');
    await k.post(`/approvals/${p[0].id}`, { choice: 'deny' });
    await k.waitRuns([r.runs[0].id]);
    assert(fs.existsSync(path.join(ws, 'keepme')), 'folder still exists after deny');
    return 'rm -rf paused for approval with the exact command; denied; folder untouched';
  });

  // ------------------------------------------------------------------ change history
  await check('history: agent file changes can be previewed and undone; later edits are respected', async () => {
    const ws = path.join(k.home, 'workspaces', S.quill.profile);
    const changes = await k.get('/history?targetType=file');
    const created = changes.find((c) => c.targetLabel.includes('draft.md') && c.action === 'create');
    assert(created && created.restorable && created.actor.id === S.quill.id && created.runId, 'file creation recorded with agent and run');
    // A later edit by the owner, outside Kanto.
    fs.writeFileSync(path.join(ws, 'notes', 'draft.md'), 'first draft\nedited later by the owner\n');
    const preview = await k.post('/history/preview-undo', { ids: [created.id] });
    assert(preview[0].conflict === true, 'preview reports the later edit');
    const kept = await k.post('/history/undo', { ids: [created.id] });
    assert(kept[0].ok === false, 'undo refuses to discard the later edit by default');
    assert(fs.readFileSync(path.join(ws, 'notes', 'draft.md'), 'utf8').includes('edited later'), 'later edit kept');
    const forced = await k.post('/history/undo', { ids: [created.id], overwriteLater: [created.id] });
    assert(forced[0].ok === true && !fs.existsSync(path.join(ws, 'notes', 'draft.md')), 'explicit overwrite restores the earlier state');
    const ext = (await k.get('/history?targetType=external'))[0];
    const extPreview = await k.post('/history/preview-undo', { ids: [ext.id] });
    assert(extPreview[0].canRestore === false, 'a sent email is shown as not reversible');
    return `change ${created.id} by Quill (run ${created.runId}); conflict detected; default undo kept the later edit; explicit overwrite restored; sent email not reversible`;
  });

  await check('documents: versions, conflict detection and restore', async () => {
    const d1 = await k.get(`/documents/${S.docId}`);
    const v2 = await k.put(`/documents/${S.docId}`, { content: d1.content + '\n- sunscreen', baseVersion: d1.version });
    eq(v2.version, d1.version + 1, 'new version');
    const stale = await k.api('PUT', `/documents/${S.docId}`, { content: 'overwrite', baseVersion: d1.version });
    eq(stale.status, 409, 'editing from an old version');
    const agentEdit = await k.say(S.mainChat.id, tool('save_document', { title: 'Packing list', content: 'agent rewrite', document_id: S.docId, base_version: d1.version }));
    assert(/changed|newer|version/i.test(lastText(agentEdit.rows)), 'the agent\'s stale write was refused too');
    const staleRestore = await k.api('POST', `/documents/${S.docId}/restore`, { version: 1, expectedCurrent: 1 });
    eq(staleRestore.status, 409, 'restore with a stale view');
    const restored = await k.post(`/documents/${S.docId}/restore`, { version: 1, expectedCurrent: v2.version });
    const now = await k.get(`/documents/${S.docId}`);
    assert(!now.content.includes('sunscreen') && now.versions.length === restored.version, 'restored as a new version; history kept');
    return `v${d1.version} -> v${v2.version}; stale writes (owner and agent) -> conflict; restore made v${restored.version} with ${now.versions.length} versions kept`;
  });

  // ------------------------------------------------------------------ simultaneous work
  await check('runs: simultaneous sessions, queueing, waiting and stop are tracked truthfully', async () => {
    const slow = await k.say(S.quillChat.id, tool('terminal', { command: 'sleep 25; echo finished' }), { wait: false });
    await k.waitRunState(slow.runs[0].id, ['running']);
    const queued = await k.say(S.quillChat.id, 'second message while busy', { wait: false });
    const other = await k.say(S.scoutChat.id, 'Scout works at the same time');
    eq(other.runs[0].status, 'completed', 'another agent finished while Quill was busy');
    const q = await k.get(`/runs/${queued.runs[0].id}`);
    eq(q.status, 'queued', 'second message in the same chat is queued');
    const live = (await k.get(`/chats/${S.quillChat.id}`)).live.find((l) => l.agentId === S.quill.id);
    assert(live.state === 'running' && live.queued === 1 && live.activity, `live state ${JSON.stringify(live)}`);
    const activity = live.activity.text;
    await k.post(`/chats/${S.quillChat.id}/stop`, {});
    const done = await k.waitRuns([slow.runs[0].id, queued.runs[0].id], 40_000);
    assert(done.every((r) => r.status === 'cancelled'), `both stopped (${done.map((r) => r.status)})`);
    return `Quill running ("${activity}") with 1 queued while Scout completed a run; stop cancelled both`;
  });

  await check('permissions: global pause holds new work and resume releases it', async () => {
    await k.post('/pause', { paused: true, reason: 'integration test' });
    const held = await k.say(S.scoutChat.id, 'hello while paused', { wait: false });
    await sleep(2500);
    eq((await k.get(`/runs/${held.runs[0].id}`)).status, 'queued', 'run held while paused');
    const live = (await k.get(`/chats/${S.scoutChat.id}`)).live.find((l) => l.agentId === S.scout.id);
    eq(live.state, 'paused', 'live state');
    await k.post('/pause', { paused: false });
    const [r] = await k.waitRuns([held.runs[0].id]);
    eq(r.status, 'completed', 'ran after resume');
    return 'paused: run queued and shown as paused; resumed: run completed';
  });

  // ------------------------------------------------------------------ routines
  await check('routines: an agent diagnoses and repairs an existing schedule with owner approval', async () => {
    const chat = await k.post(`/agents/${S.main.id}/chats`, { title: 'Routine maintenance' });
    const job = await k.post('/routines', {
      agentId: S.main.id, name: 'Weekly report', prompt: 'Summarise the week.', schedule: '0 7 * * 1', paused: true,
    });
    const ref = { kind: 'scheduled', routine_id: job.id };
    const readJob = async () => (await k.get(`/routines?agentId=${S.main.id}`)).routines.find((r) => r.id === job.id);
    try {
      const { rows } = await k.say(chat.id, [tool('kano_diagnostics'), tool('list_routines'), tool('inspect_routine', ref)].join(' '));
      for (const name of ['kano_diagnostics', 'list_routines', 'inspect_routine']) {
        eq(toolRows(rows, name)[0]?.body.status, 'done', name);
      }
      const trace = await k.get(`/chats/${chat.id}/trace`);
      const inspection = JSON.parse(trace.messages.filter((m) => m.role === 'tool').at(-1).content);
      eq(inspection.prompt, job.prompt, 'agent can inspect the exact routine');
      assert(inspection.revision, 'inspection includes revision');
      const edit = { ...ref, revision: inspection.revision, action: 'update', changes: { schedule: '30 8 * * 1', prompt: 'Summarise the previous week.' } };
      const { runs } = await k.say(chat.id, tool('manage_routine', edit), { wait: false });
      const runId = runs[0].id;
      await k.waitRunState(runId, ['waiting', 'failed', 'completed']);
      const pending = (await k.get('/approvals?status=pending')).find((a) => a.runId === runId);
      eq(pending?.tool, 'manage_routine', 'approval tool');
      eq(pending.payload.changes.prompt, edit.changes.prompt, 'approval contains exact instructions');
      eq((await readJob()).prompt, job.prompt, 'no change before approval');
      await k.post(`/approvals/${pending.id}`, { choice: 'once' });
      await k.waitRuns([runId]);
      const updated = await readJob();
      eq(updated.schedule, edit.changes.schedule, 'schedule saved');
      eq(updated.prompt, edit.changes.prompt, 'instructions saved');
      eq(updated.enabled, false, 'repair kept the routine paused');
      const history = await k.get('/history?targetType=routine');
      assert(history.some((h) => h.targetId === job.id && h.runId === runId && h.actor.id === S.main.id), 'history ties repair to agent and run');
      return 'Hermes exposed the diagnostic tools, waited for owner approval and kept the same paused job id.';
    } finally {
      await k.del(`/routines/${job.id}?agentId=${S.main.id}`);
    }
  });

  await check('routines: only the owner can apply a scheduled model repair, and the pin can be released', async () => {
    const chat = await k.post(`/agents/${S.main.id}/chats`, { title: 'Scheduled model repair' });
    const job = await k.post('/routines', {
      agentId: S.main.id, name: 'Model repair', prompt: 'Read the weekly report.', schedule: '0 7 * * 1', paused: true,
    });
    const read = async () => (await k.get(`/routines?agentId=${S.main.id}`)).routines.find((r) => r.id === job.id);
    const propose = async (binding) => {
      await k.say(chat.id, tool('inspect_routine', { kind: 'scheduled', routine_id: job.id }));
      const trace = await k.get(`/chats/${chat.id}/trace`);
      const { revision } = JSON.parse(trace.messages.filter((m) => m.role === 'tool').at(-1).content);
      const { rows } = await k.say(chat.id, tool('propose_settings_change', {
        change: { kind: 'routine_model', routine_id: job.id, revision, binding }, reason: 'Check the scheduled model.',
      }));
      const card = rows.find((r) => r.body.card === 'settings_change' && r.body.status === 'pending');
      assert(card && card.body.change.routineId === job.id, 'owner sees one job-specific proposal');
      return () => k.post(`/chats/${chat.id}/rows/${card.seq}/settings-change`, { action: 'apply' });
    };
    try {
      const applyPin = await propose('pin_current');
      eq((await read()).modelOverride, null, 'proposing leaves the old setting untouched');
      await applyPin();
      const pinned = await read();
      eq(pinned.providerOverride, S.main.provider, 'provider pinned');
      eq(pinned.modelOverride, S.main.model, 'agent model pinned');
      eq(pinned.enabled, false, 'applying retained pause');
      const release = await propose('inherit');
      eq((await read()).modelOverride, S.main.model, 'pin retained until the owner applies the card');
      await release();
      const inherited = await read();
      eq(inherited.modelOverride, null, 'pin removed');
      eq(inherited.providerOverride, null, 'provider follows default again');
      eq(inherited.prompt, job.prompt, 'unchanged prompt');
      eq(inherited.lastRunAt, null, 'no run was started');
      eq(inherited.enabled, false, 'still paused');
    } finally {
      await k.del(`/routines/${job.id}?agentId=${S.main.id}`);
    }
  });

  await check('routines: an agent requests an event test and verifies its actual outcome', async () => {
    const chat = await k.post(`/agents/${S.main.id}/chats`, { title: 'Event maintenance' });
    const event = await k.post('/event-routines', {
      agentId: S.main.id, name: 'Event test', triggerType: 'webhook', prompt: 'Review {{event}}. [[say:NO_REPLY]]',
    });
    const ref = { kind: 'event', routine_id: event.id };
    const ask = async (name, args) => {
      const { runs } = await k.say(chat.id, tool(name, args));
      eq(runs[0].status, 'completed', name);
      const trace = await k.get(`/chats/${chat.id}/trace`);
      return JSON.parse(trace.messages.filter((m) => m.role === 'tool').at(-1).content);
    };
    const rule = await k.post('/rules', {
      agentId: S.main.id, tool: 'manage_routine', effect: 'allow', match: { routine: event.id, action: 'run_now' },
    });
    try {
      const info = await ask('inspect_routine', ref);
      assert(info.revision && !JSON.stringify(info).includes(event.webhookToken), 'revision available without exposing the hook URL');
      const test = await ask('manage_routine', { ...ref, revision: info.revision, action: 'run_now' });
      assert(test.queued && test.run_id, 'a new run was requested');
      await k.waitRuns([test.run_id]);
      const checked = await ask('inspect_routine', ref);
      eq(checked.runs.length, 1, 'one event test');
      eq(checked.runs[0].run_id, test.run_id, 'matched by Kanto run id');
      eq(checked.runs[0].status, 'completed', 'actual outcome, not dispatch status');
    } finally {
      await k.del(`/rules/${rule.id}`);
      await k.del(`/event-routines/${event.id}`);
    }
  });

  await check('routines: a scheduled task lives in Hermes cron, survives a restart and is shown once per run', async () => {
    S.scout ??= await k.post('/agents', { name: 'Scout', role: 'Researcher' });
    const routine = await k.post('/routines', { agentId: S.scout.id, name: 'Morning check', prompt: 'Say good morning. [[say:Good morning from the routine.]]', schedule: '0 7 * * *' });
    assert(routine.id && routine.nextRunAt, 'created with a next run time');
    eq(routine.timezone, 'Europe/London', 'timezone');
    await k.restart();
    const after = (await k.get(`/routines?agentId=${S.scout.id}`)).routines;
    const same = after.find((r) => r.id === routine.id);
    assert(same && same.enabled, 'still scheduled after restart');
    eq(same.nextRunAt, routine.nextRunAt, 'next run time unchanged by the restart');
    await k.post(`/routines/${routine.id}/run?agentId=${S.scout.id}`, {});
    const runs = await k.waitUntil(async () => { const r = await k.get(`/routines/${routine.id}/runs?agentId=${S.scout.id}`); return r.length ? r : null; }, 120_000, 'the routine run to finish');
    eq(runs.length, 1, 'runs recorded by Hermes');
    const chats = await k.get(`/agents/${S.scout.id}/chats`);
    const rc = await k.waitUntil(async () => {
      const list = await k.get(`/agents/${S.scout.id}/chats`);
      const c = list.find((x) => x.kind === 'main');
      if (!c) return null;
      const rows = await k.rows(c.id);
      return rows.some((r) => r.body.type === 'message' && r.body.from?.kind === 'routine') ? c : null;
    }, 60_000, 'the run to be shown in the Main chat');
    await k.restart();
    await sleep(25_000); // more than one watcher tick after the restart
    const shown = (await k.rows(rc.id)).filter((r) => r.body.type === 'message' && r.body.from?.kind === 'routine');
    eq(shown.length, 1, 'the run is shown exactly once, also after another restart');
    eq((await k.get(`/routines/${routine.id}/runs?agentId=${S.scout.id}`)).length, 1, 'Hermes did not run it again');
    assert(!(await k.get(`/agents/${S.scout.id}/chats`)).some((c) => c.kind === 'routine'), 'no separate routine chat created');
    S.routine = routine;
    return `Hermes job ${routine.id} (07:00 ${routine.timezone}); unchanged across restart; 1 run, surfaced once (${chats.length} chats before)`;
  });

  await check('code mode: a scheduled run keeps its script, a later one is told to reuse it, and Hermes runs web tools for it', async () => {
    const agentId = S.main.id, query = `?agentId=${agentId}`;
    const code = "const team = await kano.list_agents({}); let web = 'ran'; try { await kano.web_extract({ urls: ['http://127.0.0.1:9/'] }); } catch (e) { web = e.message; } return { team, web };";
    const job = await k.post('/routines', {
      agentId, name: 'Team digest', schedule: '0 9 * * *',
      prompt: `${tool('run_code', { code })} ${tool('save_routine_script')} ${tool('run_routine_script')} [[say:Digest written.]]`,
    });
    const url = `/routines/${job.id}`;
    const read = async () => (await k.get(`/routines${query}`)).routines.find((r) => r.id === job.id);
    const runOnce = async (n) => {
      await k.post(`${url}/run${query}`, {});
      return k.waitUntil(async () => { const r = await k.get(`${url}/runs${query}`); return r.length >= n && !(await read()).execution ? r : null; }, 120_000, `scheduled run ${n} to finish`);
    };
    const notes = async () => JSON.stringify(await (await fetch(`http://127.0.0.1:${k.modelPort}/_log`)).json());
    try {
      eq(job.codeMode, true, 'on for a new routine');
      const runs = await runOnce(1);
      eq(runs[0].status, 'ok', 'run succeeded');
      let r = await read();
      eq(r.script?.code, code, 'the script that worked is kept');
      eq(r.script.runs, 1, 'and was run again from the saved copy');
      eq(r.script.lastOk, true, `saved script worked (${r.script.lastError})`);
      eq(r.script.lastCalls, 2, 'its tool calls, one of them made by Hermes');
      assert((await notes()).includes('several tool calls, make them in one run_code script'), 'the first run was told how');
      assert(!(await notes()).includes('not available in scripts'), 'web_extract reached Hermes');
      await runOnce(2);
      assert((await notes()).includes('Call run_routine_script first'), 'the second run was told to reuse it');
      await k.patch(`${url}${query}`, { prompt: 'Something else. [[say:ok]]' });
      eq((await read()).script.outdated, true, 'new instructions retire the script');
      await k.del(`${url}/script${query}`);
      await k.patch(`${url}${query}`, { codeMode: false });
      r = await read();
      assert(r.script === null && r.codeMode === false, 'the owner can discard it and turn Code Mode off');
      return 'saved in run 1, offered in run 2, retired with its instructions';
    } finally { await k.del(`${url}${query}`); }
  });

  await check('routines: a quiet scheduled run stays in history without posting or incrementing unread', async () => {
    const agentId = S.main.id;
    const path = '/agents/' + agentId + '/chats';
    const chat = (await k.get(path)).find(c => c.kind === 'main');
    const before = (await k.rows(chat.id)).at(-1)?.seq ?? 0;
    const quiet = await k.post('/routines', {
      agentId, name: 'Quiet monitor', prompt: 'No changes. [[say:NO_REPLY]]', schedule: '0 8 * * *',
    });
    const url = '/routines/' + quiet.id;
    const query = '?agentId=' + agentId;
    try {
      await k.post(url + '/run' + query, {});
      const runs = await k.waitUntil(async () => {
        const list = await k.get(url + '/runs' + query);
        return list.length ? list : null;
      }, 120_000, 'the quiet scheduled run to finish');
      eq(runs[0].status, 'ok', 'quiet run succeeded');
      eq(runs[0].summary, '', 'no user-facing summary');
      await sleep(25_000);
      eq((await k.rows(chat.id)).at(-1)?.seq ?? 0, before, 'no trigger, placeholder, or message in Main');
      eq((await k.get(path)).find(c => c.id === chat.id).unread, chat.unread, 'no new unread count');
    } finally { await k.del(url + query); }
  });

  await check('routines: event outcomes and cards reach Main once without creating a separate routine chat', async () => {
    const main = S.mainChat.id;
    const chatsPath = '/agents/' + S.main.id + '/chats';
    for (const [reply, expected] of [['NO_REPLY', 0], ['Actionable report', 1]]) {
      const trigger = await k.post('/event-routines', { agentId: S.main.id, name: 'Event check', triggerType: 'webhook', prompt: '[[say:' + reply + ']]' });
      const before = (await k.rows(main)).at(-1)?.seq ?? 0;
      const started = await k.post('/event-routines/' + trigger.id + '/test');
      const [done] = await k.waitRuns([started.runId]);
      eq(done.status, 'completed', 'trigger completed');
      const rows = (await k.rows(main)).filter(r => r.seq > before);
      eq(rows.length, expected, 'new Main chat rows');
      if (expected) {
        eq(rows[0].body.text, reply, 'actual result');
        eq(rows[0].body.from?.id, trigger.id, 'event attribution');
      }
      await k.del('/event-routines/' + trigger.id);
    }
    const beforeCard = (await k.rows(main)).at(-1)?.seq ?? 0;
    const unreadBefore = (await k.get(chatsPath)).find(c => c.id === main).unread;
    const cardTrigger = await k.post('/event-routines', {
      agentId: S.main.id,
      name: 'Briefing event',
      triggerType: 'webhook',
      prompt: `${tool('show_briefing', { title: 'Routine brief', sections: [{ heading: 'Status', text: 'All clear' }] })} [[say:NO_REPLY]]`,
    });
    try {
      const started = await k.post('/event-routines/' + cardTrigger.id + '/test');
      const [done] = await k.waitRuns([started.runId]);
      eq(done.status, 'completed', 'briefing trigger completed');
      const rows = (await k.rows(main)).filter(r => r.seq > beforeCard);
      assert(rows.some(r => r.kind === 'card' && r.body.card === 'a2ui'), 'routine briefing card posted directly to Main');
      assert(!rows.some(r => r.kind === 'tool'), 'routine tool-call rows suppressed from Main');
      assert((await k.get(chatsPath)).find(c => c.id === main).unread > unreadBefore, 'routine card increments Main unread');
      assert(!(await k.get(chatsPath)).some(c => c.kind === 'routine'), 'no separate routine chat created');
    } finally {
      await k.del('/event-routines/' + cardTrigger.id);
    }
  });

  // ------------------------------------------------------------------ secrets
  await check('vault: secret values never reach prompts, transcripts, logs, memory or the database', async () => {
    const value = 'kanoTestSecret-7f3a91c2e5b84d06';
    const key = 'sk-kanotest-4b8e2d9a7c1f6e3055aa';
    const s = await k.post('/vault/secrets', { name: 'Train site login', service: 'trains.example', kind: 'password', username: 'tester', value, agentIds: [S.main.id] });
    await k.put('/vault/env', { name: 'OPENAI_API_KEY', scope: 'shared', value: key });
    const listed = await k.get('/vault');
    assert(!JSON.stringify(listed).includes(value) && !JSON.stringify(listed).includes(key), 'the API never returns secret values');
    const mine = await k.say(S.mainChat.id, tool('list_secrets', {}));
    assert(lastText(mine.rows).includes('Train site login') && !JSON.stringify(mine.rows).includes(value), 'the granted agent sees the name only');
    const other = await k.say(S.scoutChat.id, tool('list_secrets', {}));
    assert(!lastText(other.rows).includes('Train site login'), 'an agent without the grant does not even see the name');
    await sleep(1500);
    const hitsV = filesContaining(k.home, value);
    const hitsK = filesContaining(k.home, key);
    assert(hitsV.length === 1 && hitsV[0].endsWith('test-secrets.tsv'), `secret value found in: ${hitsV.join(', ')}`);
    assert(hitsK.length === 1 && hitsK[0].endsWith('test-secrets.tsv'), `provider key found in: ${hitsK.join(', ')}`);
    await k.del(`/vault/secrets/${s.id}`);
    eq(filesContaining(k.home, value).length, 0, 'revoked secret is gone from the store');
    // The OpenAI key also switches on voice calls, so the made-up one must be gone, at once, before those are tested.
    assert((await k.get('/voice/options')).configured, 'a key added for agents also counts for voice');
    await k.del('/vault/env?name=OPENAI_API_KEY&scope=shared');
    eq((await k.get('/voice/options')).configured, false, 'a removed key stops counting straight away');
    return `values exist only in the secret store (test file standing in for the Keychain); absent from kano.db, Hermes state, sessions, memory files and logs; revoke removed it`;
  });

  await check('models: a local model server that needs a key gets it, and nothing else does', async () => {
    const key = 'sk-flash-kanotest-91d7c3';
    const YAML = (await import('yaml')).default;
    const a = await k.post('/agents', { name: 'Homebody', role: 'Tester' });
    const chat = (await k.get(`/agents/${a.id}/chats`))[0];
    const url = `http://127.0.0.1:${k.modelPort}/keyed/v1`;
    const modelCfg = () => YAML.parse(fs.readFileSync(path.join(k.home, 'hermes', 'profiles', a.profile, 'config.yaml'), 'utf8')).model;
    const saved = async () => (await k.get(`/agents/${a.id}/models`)).hasCustomKey;
    eq((await k.api('PATCH', `/agents/${a.id}`, { customBaseUrl: '', customApiKey: key })).status, 400, 'a key without an address');
    eq((await k.api('PATCH', `/agents/${a.id}`, { customBaseUrl: url, customApiKey: 'Bearer x' })).status, 400, 'a key with a space');
    await k.patch(`/agents/${a.id}`, { customBaseUrl: url });
    const refused = await k.say(chat.id, '[[say:should not arrive]]');
    eq(refused.runs[0].status, 'failed', 'without the key the server refuses');
    const res = await k.patch(`/agents/${a.id}`, { customApiKey: key });
    assert(!JSON.stringify(res).includes(key), 'the key is not sent back');
    eq(await saved(), true, 'key reported as saved');
    const { runs, rows } = await k.say(chat.id, '[[say:Hello from home.]]');
    eq(runs[0].status, 'completed', `run with the key (${runs[0].error})`);
    eq(lastText(rows), 'Hello from home.', 'answer');
    const hits = filesContaining(k.home, key);
    assert(hits.length === 1 && hits[0].endsWith('test-secrets.tsv'), `key found in: ${hits.join(', ')}`);
    assert(modelCfg().key_env && !modelCfg().api_key, 'the profile names the variable only');
    // A new port on the same computer keeps the key; another computer does not get it.
    await k.patch(`/agents/${a.id}`, { customBaseUrl: 'http://127.0.0.1:9/v1' });
    eq(await saved(), true, 'kept for another port');
    await k.patch(`/agents/${a.id}`, { customBaseUrl: 'http://elsewhere.example/v1' });
    eq(await saved(), false, 'forgotten for another computer');
    eq(modelCfg().key_env, undefined, 'and no longer named in the profile');
    await k.patch(`/agents/${a.id}`, { customBaseUrl: url, customApiKey: key });
    await k.patch(`/agents/${a.id}`, { customApiKey: null });
    eq(await saved(), false, 'removed on request');
    await k.patch(`/agents/${a.id}`, { customApiKey: key });
    await k.del(`/agents/${a.id}`);
    eq(filesContaining(k.home, key).length, 0, 'deleting the agent deletes its key');
    return 'refused without the key, answered with it; the key is only in the secret store';
  });

  // ------------------------------------------------------------------ usage
  await check('usage: totals come from Hermes token counts and unknown costs are labelled, not invented', async () => {
    const { report, settings } = await k.get('/usage?days=7');
    assert(report.totals.inputTokens > 0 && report.totals.outputTokens > 0 && report.totals.runs > 5, 'token totals');
    assert(report.byAgent.length >= 3 && report.byModel.some((m) => /kano-scripted-test/.test(m.label)), 'breakdowns by agent and model');
    assert(report.byModel.every((m) => m.costBasis !== 'provider-reported' || m.costUsd != null), 'cost basis consistent');
    const basis = report.byModel.find((m) => /kano-scripted-test/.test(m.label)).costBasis;
    eq(basis, 'unavailable', 'the test model has no price, so cost is marked unavailable');
    eq(report.totals.costBasis, 'unavailable', 'with nothing priced, the total is unavailable rather than a reported zero');
    eq(report.display.currency, 'USD', 'no exchange rate entered, so nothing is converted');
    eq(report.timezone, 'Europe/London', 'timezone');
    await k.put('/usage/settings', { usdToGbp: 0.79, rateBasis: 'rate entered for this test' });
    const gbp = (await k.get('/usage?days=7')).report.display;
    eq(gbp.currency, 'GBP', 'converted once a rate is entered');
    await k.post('/usage/budgets', { scope: 'agent', agentId: S.quill.id, period: 'day', limitUsd: 5, action: 'stop' });
    eq((await k.get('/usage/budgets')).length, 1, 'budget saved');
    return `${report.totals.runs} runs, ${report.totals.inputTokens}/${report.totals.outputTokens} tokens (from Hermes); cost basis "${basis}"; USD until a rate is entered (was ${settings.usdToGbp}), then GBP`;
  });

  // ------------------------------------------------------------------ voice path
  await check('voice: a spoken request runs through the same Hermes path as chat (no voice provider configured)', async () => {
    const opts = await k.api('POST', '/voice/session', { agentId: S.main.id });
    assert(opts.status === 424 && opts.json?.need === 'xai', `starting a call without a voice key reports setup needed (got ${opts.status})`);
    const call = await k.post('/voice/test-call', { agentId: S.main.id });
    const r = await k.post('/voice/tool', { callId: call.callId, name: 'send_task', args: { request: `${tool('list_tasks', {})} [[say:You have one task.]]` } });
    assert(r.runId, `voice tool started a run: ${JSON.stringify(r).slice(0, 200)}`);
    const [done] = await k.waitRuns([r.runId]);
    eq(done.origin, 'voice', 'run origin');
    await k.post('/voice/end', { callId: call.callId, transcript: [{ role: 'user', text: 'what are my tasks' }] });
    eq(done.status, 'completed', 'voice run status');
    assert(done.hermesRunId, 'voice run executed in Hermes');
    eq(done.model, 'kano-scripted-test', 'the agent\'s own text model ran it (not a voice provider model)');
    return `voice request -> run ${done.id} (origin voice) -> Hermes ${done.hermesRunId} on ${done.provider}/${done.model}; live xAI audio not verified (no key)`;
  });

  // ------------------------------------------------------------------ computer
  await check('computer: the Linux computer on this Mac is the default backend, reports its real state, and is never set up unasked', async () => {
    const c = await k.get('/computer');
    eq(c.state.provider, 'local', 'the default backend');
    eq(c.state.billed, false, 'the local computer costs nothing');
    // On a Mac with Lima installed the honest state is "absent" (no machine yet); without Lima it is "unconfigured" with the command to install it.
    assert(c.state.status === 'absent' || (c.state.status === 'unconfigured' && /brew install lima/.test(c.state.setup?.command ?? '')), `state is ${c.state.status}`);
    eq(c.state.computerId, null, 'no machine exists');
    assert(c.settings.host.cores >= 1 && c.settings.host.memoryGb >= 1 && c.settings.local.memoryGb <= c.settings.host.memoryGb / 2, `the machine is sized within this Mac (${c.settings.local.cpus} of ${c.settings.host.cores} cores, ${c.settings.local.memoryGb} of ${c.settings.host.memoryGb} GB)`);
    const create = await k.api('POST', '/computer/create', {});
    eq(create.status, 409, 'setting the computer up needs explicit confirmation');
    const { rows } = await k.say(S.mainChat.id, tool('computer_screenshot', {}));
    const setup = cards(rows, 'setup');
    assert(setup.length === 1 && setup[0].need === 'computer', `the agent gets a setup card, not an error or a machine (${JSON.stringify(setup).slice(0, 200)})`);
    assert(!/Orgo/.test(JSON.stringify(setup)), 'nothing about the local computer asks for Orgo');
    const after = await k.get('/computer?refresh=1');
    assert(after.state.computerId === null && after.state.screens.length === 0, 'still no machine and no desktops');
    assert(!fs.existsSync(path.join(k.home, 'vm', 'kanobot')), 'no virtual machine was created on disk');
    return `local backend, status "${c.state.status}", sized ${c.settings.local.cpus} cores / ${c.settings.local.memoryGb} GB on a ${c.settings.host.cores}-core, ${c.settings.host.memoryGb} GB Mac; create needs confirmation; an agent asking for it got a setup card and nothing was provisioned`;
  });

  await check('computer: Orgo is an optional backend behind the same interface, and chat does not depend on either', async () => {
    const o = await k.put('/computer/provider', { provider: 'orgo' });
    eq(o.state.provider, 'orgo', 'switched to Orgo');
    eq(o.state.status, 'unconfigured', 'without a key Orgo reports that it is not set up');
    assert(/Orgo is not set up/.test(o.state.setup?.title ?? '') && /Settings → Platform/.test(o.state.setup?.detail ?? ''), 'it says where the key goes');
    const refused = await k.api('POST', '/computer/create', { confirm: true });
    eq(refused.status, 409, 'creating an Orgo computer without a key is refused');
    const { rows } = await k.say(S.mainChat.id, '[[say:Still here.]]');
    assert(/Still here\./.test(JSON.stringify(rows)), 'chat works with no computer backend set up at all');
    const bad = await k.api('PUT', '/computer/provider', { provider: 'someone-elses-cloud' });
    eq(bad.status, 400, 'an unknown backend is refused');
    const l = await k.put('/computer/provider', { provider: 'local' });
    eq(l.state.provider, 'local', 'switched back');
    return 'switched to Orgo (reported "not set up", create refused), chatted normally, switched back to the local computer';
  });

  // ------------------------------------------------------------------ connected apps
  await check('connected apps: the platform underneath is infrastructure, not an app; without its key nothing is listed or pretended', async () => {
    const apps = await k.get('/apps');
    assert(apps.configured === false && apps.catalog.length === 0 && apps.connections.length === 0, 'no catalogue is invented when the platform is not switched on');
    const platform = (await k.get('/integrations')).find((i) => i.id === 'composio');
    assert(/Powers Connected apps/.test(platform.purpose) && platform.health === 'missing', 'the platform key is described as what powers Connected apps');
    const connect = await k.api('POST', '/apps/connect', { toolkit: 'gmail' });
    assert(connect.status === 409 && connect.json.need === 'composio' && /Settings → Platform/.test(connect.json.error), `a sign-in cannot start (${connect.status})`);
    const { rows } = await k.say(S.mainChat.id, tool('request_connection', { app: 'gmail', reason: 'To read the inbox' }));
    const setup = cards(rows, 'setup');
    assert(setup.length === 1 && setup[0].need === 'composio' && /Settings → Platform/.test(setup[0].detail) && !/Composio key/.test(setup[0].detail), 'the agent\'s request produced a Kanto Bot setup card pointing at Platform');
    const listed = await k.say(S.mainChat.id, tool('apps_list', {}));
    assert(!/"connected"\s*:\s*\[\s*\{/.test(JSON.stringify(listed.rows)), 'no connected apps are reported');
    return 'no app catalogue and no connections without the platform key; starting a sign-in is refused; an agent asking for Gmail got a setup card';
  });

  await check('agents: pins and their order are stored on the server', async () => {
    await k.patch(`/agents/${S.scout.id}`, { pinned: true });
    await k.patch(`/agents/${S.quill.id}`, { pinned: true });
    const order = [S.main.id, S.quill.id, S.scout.id];
    await k.put('/agents/order', { ids: order });
    const list = await k.get('/agents');
    const pinned = list.filter((a) => a.isMain || a.pinned).sort((a, b) => Number(b.isMain) - Number(a.isMain) || a.sort - b.sort).map((a) => a.id);
    assert(pinned.join() === order.join(), `order is main, Quill, Scout (${pinned.map((id) => list.find((a) => a.id === id).name).join(', ')})`);
    await k.patch(`/agents/${S.quill.id}`, { pinned: false });
    assert((await k.get('/agents')).find((a) => a.id === S.quill.id).pinned === false, 'unpinned');
    const ui = await k.put('/ui', { workspaces: { [S.scout.id]: { tabs: [{ id: 'main', kind: 'main' }, { id: 'tasks', kind: 'tasks' }], active: 'tasks', open: true } } });
    assert((await k.get('/bootstrap')).ui.workspaces[S.scout.id].active === 'tasks' && ui.workspaces, 'an agent\'s workspace tabs are kept with the install, so they follow you to another device');
    return 'pin, order and unpin are saved; workspace tabs are saved per agent';
  });

  // ------------------------------------------------------------------ experiments
  await check('experiments: variants are built in isolated branches and compared on measured evidence; merge needs a choice', async () => {
    const repo = path.join(k.home, 'sample-repo');
    fs.mkdirSync(repo, { recursive: true });
    const git = (...a) => execFileSync('git', a, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).toString();
    git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'README.md'), '# sample\n'); git('add', '-A'); git('commit', '-q', '-m', 'init');
    const project = await k.post('/projects', { name: 'Sample', repoPath: repo });
    const exp = await k.post('/experiments', {
      projectId: project.id, agentId: S.quill.id, title: 'Answer file', goal: 'Create answer.txt containing the number 42', checkCommand: 'grep -q 42 answer.txt',
      approaches: [
        { label: 'right', approach: `Write it directly. ${tool('terminal', { command: 'cd experiments/*/right-1 && echo 42 > answer.txt' })}` },
        { label: 'wrong', approach: `Write a different number. ${tool('terminal', { command: 'cd experiments/*/wrong-2 && echo 41 > answer.txt' })}` },
      ],
    });
    eq(exp.status, 'draft', 'draft first');
    await k.post(`/experiments/${exp.id}/start`, {});
    const ready = await k.waitUntil(async () => { const e = await k.get(`/experiments/${exp.id}`); return ['ready', 'failed'].includes(e.status) ? e : null; }, 180_000, 'the experiment to finish');
    eq(ready.status, 'ready', 'status');
    const right = ready.variants.find((v) => v.label === 'right');
    const wrong = ready.variants.find((v) => v.label === 'wrong');
    eq(right.checkExitCode, 0, 'right variant check'); assert(wrong.checkExitCode !== 0, 'wrong variant check fails');
    assert(right.branch !== wrong.branch && right.diffStat.files === 1, 'separate branches with measured diffs');
    assert(right.measurements.every((m) => m.how), 'every measurement says how it was measured');
    eq(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main', 'repo still on main');
    assert(!fs.existsSync(path.join(repo, 'answer.txt')), 'nothing merged without a choice');
    const noChoice = await k.api('POST', `/experiments/${exp.id}/merge`, {});
    assert(noChoice.status >= 400, 'merge without choosing a variant is refused');
    const merged = await k.post(`/experiments/${exp.id}/merge`, { variantId: right.id });
    eq(merged.status, 'merged', 'merged');
    eq(fs.readFileSync(path.join(repo, 'answer.txt'), 'utf8').trim(), '42', 'winning variant is in the repo');
    return `right: check passed, ${right.diffStat.files} file, ${right.tokens} tokens; wrong: check exit ${wrong.checkExitCode}; merged only after choosing "${right.label}"`;
  });

  // ------------------------------------------------------------------ related knowledge
  await check('related: links are explicit, sourced and editable', async () => {
    const goal = await k.post('/goals', { title: 'Lisbon trip in May', kind: 'personal' });
    await k.say(S.mainChat.id, tool('link_related', { from: 'document:Packing list', to: 'goal:Lisbon trip in May', relation: 'supports', reason: 'The packing list is for this trip.' }));
    const rel = await k.get('/related');
    const link = rel.links.find((l) => l.to.id === goal.id);
    assert(link && link.status === 'suggested' && link.source.kind === 'agent' && link.reason, `agent link is a suggestion with a reason (${JSON.stringify(rel.links).slice(0, 200)})`);
    await k.patch(`/links/${link.id}`, { status: 'confirmed' });
    const mine = await k.post('/links', { from: { type: 'chat', id: S.trip.id }, to: { type: 'goal', id: goal.id }, relation: 'discusses', reason: 'Planning happens here.' });
    eq(mine.status, 'confirmed', 'owner link');
    const forGoal = (await k.get(`/related?type=goal&id=${goal.id}`)).links;
    eq(forGoal.length, 2, 'links for the goal');
    await k.del(`/links/${mine.id}`);
    eq((await k.get(`/related?type=goal&id=${goal.id}`)).links.length, 1, 'removed');
    return `agent-suggested link (reason: "${link.reason}") confirmed by owner; owner link added and removed`;
  });

  // ------------------------------------------------------------------ group chat
  await check('prompt queue: every change answers with the whole queue, and a queued slash command runs as that command', async () => {
    const chatId = S.mainChat.id;
    await k.del(`/chats/${chatId}/queue`);
    // The web and macOS apps both replace their copy of the queue with `items` from each answer.
    const a = await k.post(`/chats/${chatId}/queue`, { text: 'queued one' });
    assert(a.item?.id && Array.isArray(a.items) && a.items.some((i) => i.id === a.item.id), `add answers with item and items: ${JSON.stringify(a).slice(0, 200)}`);
    eq(a.item.autoSend, false, 'an idle chat stages the prompt');
    const b = await k.post(`/chats/${chatId}/queue`, { text: 'queued two' });
    eq(b.items.length, 2, 'queue length after two adds');
    const edited = await k.patch(`/chats/${chatId}/queue/${b.item.id}`, { text: 'queued two, edited' });
    eq(edited.items.find((i) => i.id === b.item.id)?.text, 'queued two, edited', 'edit answers with items');
    const ran = await k.post(`/chats/${chatId}/queue/${a.item.id}/run`, {});
    assert(ran.dispatched?.id === a.item.id && ran.runs?.length === 1, 'running one item starts its run');
    eq(ran.items.map((i) => i.id).join(), b.item.id, 'run answers with the remaining items');
    await k.waitRuns(ran.runs.map((r) => r.id));
    const removed = await k.del(`/chats/${chatId}/queue/${b.item.id}`);
    eq(removed.items.length, 0, 'remove answers with items');
    const none = await k.post(`/chats/${chatId}/queue/run`, {});
    assert(none.dispatched === null && Array.isArray(none.items) && none.items.length === 0, 'running an empty queue is a no-op');
    const before = Math.max(0, ...(await k.rows(chatId)).map((r) => r.seq));
    const slash = await k.post(`/chats/${chatId}/queue`, { text: '/orchestrator status' });
    const sent = await k.post(`/chats/${chatId}/queue/${slash.item.id}/run`, {});
    eq(sent.slash?.command, 'auto', 'the queued slash command ran as a command');
    eq(sent.runs.length, 0, 'no model run was started for it');
    const after = (await k.rows(chatId)).filter((r) => r.seq > before);
    assert(after.some((r) => r.body.type === 'notice' && /Auto is (ON|OFF) for this chat/.test(r.body.text)), 'the command answered in the chat');
    assert(!after.some((r) => r.body.type === 'message' && r.body.role === 'user'), 'it was not sent to the agent as a message');
    // An armed prompt waits while Kanto is paused, and goes out when the owner resumes.
    await k.post('/pause', { paused: true });
    let armed;
    try {
      armed = await k.post(`/chats/${chatId}/queue`, { text: 'sent after resume', autoSend: true });
      eq((await k.get(`/chats/${chatId}/queue`)).length, 1, 'held while paused');
    } finally {
      await k.post('/pause', { paused: false });
    }
    eq((await k.get(`/chats/${chatId}/queue`)).length, 0, 'sent on resume');
    const resumed = (await k.get(`/runs?chatId=${chatId}&limit=5`)).find((r) => r.inputPreview.includes('sent after resume'));
    assert(resumed, `a run was started for prompt ${armed.item.id}`);
    await k.waitRuns([resumed.id]);
    return 'add, edit, run, remove and run-empty all answer with the queue; "/orchestrator status" from the queue ran as a command; an armed prompt went out on resume';
  });

  await check('group chat: @mentions route to the named agents, each in its own Hermes session', async () => {
    const g = await k.post(`/agents/${S.main.id}/chats`, { kind: 'group', title: 'Team room', memberIds: [S.scout.id, S.quill.id] });
    const one = await k.say(g.id, '@Scout please check this');
    eq(one.runs.length, 1, 'one mention, one run'); eq(one.runs[0].agentId, S.scout.id, 'routed to Scout');
    const two = await k.say(g.id, '@Scout and @Quill both look at this');
    eq(two.runs.length, 2, 'two mentions, two runs');
    const none = await k.say(g.id, 'no mention here');
    eq(none.runs[0].agentId, S.main.id, 'no mention goes to the lead agent');
    const rows = await k.rows(g.id);
    const speakers = new Set(rows.filter((r) => r.body.type === 'message' && r.body.role === 'assistant').map((r) => r.body.from?.name));
    assert(speakers.has('Scout') && speakers.has('Quill') && speakers.has('Kanto'), `speakers: ${[...speakers]}`);
    const t = await k.get(`/chats/${g.id}/trace?agentId=${S.scout.id}`);
    assert(t.sessionId.endsWith(S.scout.id) && t.profile === S.scout.profile, 'Scout\'s part of the group is its own session in its own profile');
    return `runs routed by mention; speakers ${[...speakers].join(', ')}; Scout session ${t.sessionId}`;
  });

  // ------------------------------------------------------------------ recovery
  await check('recovery: a run in progress when Kanto restarts is picked up again, not duplicated', async () => {
    const r = await k.say(S.quillChat.id, `${tool('terminal', { command: 'sleep 8; echo survived' })}`, { wait: false });
    await k.waitRunState(r.runs[0].id, ['running']);
    await k.restart();
    const [done] = await k.waitRuns([r.runs[0].id], 90_000);
    const rows = await k.rows(S.quillChat.id);
    const mine = rows.filter((x) => x.body.runId === r.runs[0].id);
    const inputs = mine.filter((x) => x.body.type === 'message' && x.body.role === 'user').length;
    eq(inputs, 1, 'the message appears once');
    assert(['completed', 'interrupted', 'failed'].includes(done.status), `final state recorded (${done.status})`);
    const trace = await k.get(`/chats/${S.quillChat.id}/trace`);
    const sends = trace.messages.filter((m) => m.role === 'user' && String(m.content).includes('sleep 8')).length;
    eq(sends, 1, 'Hermes received the message once');
    return `run ${done.id} ended "${done.status}" after the restart; message delivered to Hermes once`;
  });
} finally {
  const keep = process.env.KANO_TEST_KEEP === '1';
  await k.destroy({ keep });
  const failed = results.filter((r) => !r.ok);
  const out = { at: new Date().toISOString(), node: process.version, passed: results.length - failed.length, failed: failed.length, results };
  fs.writeFileSync(path.join(REPO, 'tests', 'integration', 'last-results.json'), JSON.stringify(out, null, 2));
  console.log(`\n${out.passed} passed, ${out.failed} failed${keep ? `  (kept ${k.home})` : ''}`);
  process.exitCode = failed.length ? 1 : 0;
}
