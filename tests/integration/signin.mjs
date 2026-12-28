#!/usr/bin/env node
// Sign-in and app-connection tests.
//
// A real Kanto server and the real pinned Hermes gateway, with two local stand-ins
// (tests/standins/server.mjs): an OpenID Connect provider in place of Google and
// the connection platform's endpoints in place of Composio. Kanto Bot's real code
// runs against them unchanged, so these checks prove Kanto Bot's side of each
// flow: what it asks for, what it refuses, and what it stores. They do not prove
// anything about the real Google or Composio services.
//
//   node tests/integration/signin.mjs            run everything
//   node tests/integration/signin.mjs connect    run checks whose name contains "connect"
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Kanto, REPO, filesContaining, hermesAvailable, toolRows } from './harness.mjs';

if (!hermesAvailable()) {
  console.error('BLOCKED: Hermes is not installed (expected under ~/.kanobot/hermes-agent). Run scripts/install-hermes.sh first.');
  process.exit(2);
}

const filter = process.argv[2]?.toLowerCase();
const k = new Kanto({ port: 18827, hermesPort: 18672, modelPort: 18829, standins: true, standinPort: 18911 });
const results = [];
const S = {};
const PASS = 'correct horse battery staple';

function assert(cond, msg) { if (!cond) throw new Error(msg); }
const eq = (a, b, msg) => assert(a === b, `${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
async function check(name, fn) {
  if (filter && !name.toLowerCase().includes(filter) && !name.startsWith('setup')) return;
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

/** A minimal browser: follows nothing by itself, keeps Kanto Bot's cookies, and lets a test walk a redirect chain one step at a time. */
class Jar {
  constructor(cookies = {}) { this.cookies = { ...cookies }; }
  async get(url) {
    const u = new URL(url, k.base);
    const mine = u.origin === k.base;
    const res = await fetch(u, { redirect: 'manual', headers: mine ? { cookie: Object.entries(this.cookies).map(([n, v]) => `${n}=${v}`).join('; ') } : {} });
    if (mine) for (const c of res.headers.getSetCookie?.() ?? []) { const [pair] = c.split(';'); const i = pair.indexOf('='); const v = pair.slice(i + 1); if (v && !/max-age=0/i.test(c)) this.cookies[pair.slice(0, i)] = v; else delete this.cookies[pair.slice(0, i)]; }
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  }
  signedIn() { return fetch(`${k.base}/api/agents`, { headers: { cookie: Object.entries(this.cookies).map(([n, v]) => `${n}=${v}`).join('; ') } }).then((r) => r.status === 200); }
}
const href = (html, id) => { const m = new RegExp(`id="${id}" href="([^"]+)"`).exec(html); assert(m, `the stand-in page has a "${id}" link`); return m[1].replace(/&amp;/g, '&'); };
const ownerJar = () => new Jar({ kano_session: k.cookie.split('=')[1] });

console.log(`Kanto Bot sign-in and connection tests\n  temp home: ${k.home}\n  starting server, Hermes gateway and stand-ins...`);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { void k.destroy().finally(() => process.exit(130)); });
await k.start();

try {
  // ------------------------------------------------------------------ account
  await check('setup: a new account gets the welcome guide and can sign in with its passphrase', async () => {
    const st0 = (await k.api('GET', '/auth/state')).json;
    assert(st0.setupNeeded && st0.methods.passphrase && !st0.methods.google, 'before setup: passphrase only');
    const b = await k.setup('Alex', PASS);
    eq(b.onboarding, 'new', 'welcome guide');
    S.main = b.agents[0];
    S.mainChat = b.chats[S.main.id].find((c) => c.kind === 'main');
    S.standin = await k.standinState();
    return 'owner created; bootstrap.onboarding = "new"';
  });

  // ------------------------------------------------------------------ Google sign-in
  await check('sign-in: Google is not offered until it has been set up and an account linked', async () => {
    const r = await new Jar().get('/api/auth/google/start');
    eq(r.status, 302, 'status'); eq(r.location, '/?signin=unavailable', 'redirect');
    const wrong = await k.api('PUT', '/signin/google', { passphrase: 'not the passphrase', clientId: S.standin.client.id, clientSecret: S.standin.client.secret });
    eq(wrong.status, 403, 'changing sign-in without the passphrase');
    const g = (await k.put('/signin/google', { passphrase: PASS, clientId: S.standin.client.id, clientSecret: S.standin.client.secret })).google;
    assert(g.configured && !g.linked, 'configured, nothing linked');
    assert(g.redirectUris.includes(`${k.base}/api/auth/google/callback`), `redirect address listed: ${g.redirectUris}`);
    assert(!JSON.stringify(g).includes(S.standin.client.secret), 'the client secret is never sent back');
    assert(!(await k.api('GET', '/auth/state')).json.methods.google, 'still not offered: no account linked');
    return `start -> /?signin=unavailable; wrong passphrase -> 403; redirect URI ${g.redirectUris[0]}`;
  });

  await check('sign-in: linking asks for the passphrase and asks Google for identity only', async () => {
    eq((await k.api('POST', '/signin/google/link', { passphrase: 'wrong wrong wrong' })).status, 403, 'link without passphrase');
    const { url } = await k.post('/signin/google/link', { passphrase: PASS });
    const u = new URL(url);
    eq(u.searchParams.get('scope'), 'openid email profile', 'scopes requested');
    eq(u.searchParams.get('code_challenge_method'), 'S256', 'PKCE');
    assert(u.searchParams.get('state') && u.searchParams.get('nonce'), 'state and nonce present');
    S.linkUrl = url;
    return `scope "${u.searchParams.get('scope')}", PKCE S256, state and nonce`;
  });

  await check('sign-in: a link cannot be finished by a browser that is not signed in', async () => {
    const jar = ownerJar();
    // The link was started through the API client; give this jar the flow cookie by starting again from it.
    const started = await fetch(`${k.base}/api/signin/google/link`, { method: 'POST', headers: { origin: k.base, 'content-type': 'application/json', cookie: `kano_session=${jar.cookies.kano_session}` }, body: JSON.stringify({ passphrase: PASS }) });
    const flow = (started.headers.getSetCookie() ?? []).find((c) => c.startsWith('kano_flow=')).split(';')[0].split('=')[1];
    const { url } = await started.json();
    const pageHtml = (await new Jar().get(url)).text;
    const stranger = new Jar({ kano_flow: flow }); // has the flow cookie but no session
    const r = await stranger.get(href(pageHtml, 'allow'));
    assert(r.location.endsWith('/?settings=account&signin=not-signed-in'), `refused: ${r.location}`);
    assert(!(await k.get('/signin')).google.linked, 'nothing was linked');
    return `callback without a session -> ${r.location.replace(k.base, '')}`;
  });

  await check('sign-in: a native account links through the system browser', async () => {
    const started = await fetch(k.base + '/api/signin/google/link', {method:'POST',headers:{origin:k.base,'content-type':'application/json',cookie:k.cookie},body:JSON.stringify({passphrase:PASS,desktop:true})});
    eq(started.status,200,'started native link');
    const flow = started.headers.getSetCookie().find(c => c.startsWith('kano_flow=')).split(';')[0];
    const browser = new Jar();
    const consent = await browser.get((await started.json()).url);
    const callback = await browser.get(href(consent.text,'allow'));
    const result = new URL(callback.location);
    eq(result.host,'linked','native callback'); assert(!await browser.signedIn(),'system browser stays signed out');
    const finish = await fetch(k.base + '/api/auth/desktop/finish-link',{method:'POST',headers:{origin:k.base,'content-type':'application/json',cookie:k.cookie + '; ' + flow},body:JSON.stringify({receipt:result.searchParams.get('receipt')})});
    eq(finish.status,200,'native link confirmation');
    assert((await k.get('/signin')).google.linked,'linked identity');
  });

  const link = async () => {
    const jar = ownerJar();
    const started = await fetch(`${k.base}/api/signin/google/link`, { method: 'POST', headers: { origin: k.base, 'content-type': 'application/json', cookie: `kano_session=${jar.cookies.kano_session}` }, body: JSON.stringify({ passphrase: PASS }) });
    jar.cookies.kano_flow = (started.headers.getSetCookie() ?? []).find((c) => c.startsWith('kano_flow=')).split(';')[0].split('=')[1];
    const { url } = await started.json();
    return jar.get(href((await new Jar().get(url)).text, 'allow'));
  };
  await check('sign-in: the owner links a Google account, and can then sign in with it', async () => {
    const r = await link();
    assert(r.location.endsWith('/?settings=account&signin=linked'), `linked: ${r.location}`);
    const g = (await k.get('/signin')).google;
    eq(g.linked?.email, 'alex@example.com', 'linked account');
    assert((await k.api('GET', '/auth/state')).json.methods.google, 'now offered on the sign-in screen');

    const fresh = new Jar();
    const start = await fresh.get('/api/auth/google/start');
    assert(start.location.startsWith(`${k.standinBase}/idp/authorize`), 'sent to the identity provider');
    const back = await fresh.get(href((await fresh.get(start.location)).text, 'allow'));
    eq(back.location, `${k.base}/`, 'returned to the app');
    assert(fresh.cookies.kano_session && (await fresh.signedIn()), 'a session was created and works');
    return `linked ${g.linked.email}; a fresh browser signed in through the provider and reached /api/agents`;
  });

  await check('sign-in: native handoff requires its verifier and is one use', async () => {
    const { randomBytes, createHash } = await import('node:crypto');
    const verifier = randomBytes(32).toString('hex');
    const challenge = createHash('sha256').update(verifier).digest('hex');
    const jar = new Jar();
    const start = await jar.get('/api/auth/google/start?desktop=' + challenge);
    const back = await jar.get(href((await jar.get(start.location)).text, 'allow'));
    const result = new URL(back.location);
    eq(result.protocol, 'kanobot-auth:', 'desktop callback');
    const code = result.searchParams.get('code');
    const exchange = v => fetch(k.base + '/api/auth/desktop/exchange', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({code,verifier:v})});
    eq((await exchange('0'.repeat(64))).status,403,'wrong verifier');
    const ok = await exchange(verifier);
    eq(ok.status,200,'native session');
    assert(ok.headers.get('set-cookie')?.includes('kano_session='),'native receives session cookie');
    eq((await exchange(verifier)).status,403,'code consumed');
  });

  await check('sign-in: a different Google account is refused, and creates nothing', async () => {
    await k.standinPost('/__test/person', { sub: 'person-2', email: 'someone.else@example.com', name: 'Someone Else' });
    const jar = new Jar();
    const start = await jar.get('/api/auth/google/start');
    const back = await jar.get(href((await jar.get(start.location)).text, 'allow'));
    await k.standinPost('/__test/person', { sub: 'person-1', email: 'alex@example.com', name: 'Alex Example' });
    assert(back.location.endsWith('/?signin=not-linked'), `refused: ${back.location}`);
    assert(!jar.cookies.kano_session && !(await jar.signedIn()), 'no session');
    eq((await k.get('/signin')).google.linked.email, 'alex@example.com', 'the linked account is unchanged');
    return 'an unlinked account -> /?signin=not-linked, no session; same email would not have helped: matching is by provider subject id';
  });

  await check('sign-in: a callback is refused without the browser that started it, and cannot be replayed', async () => {
    const a = new Jar();
    const start = await a.get('/api/auth/google/start');
    const allow = href((await a.get(start.location)).text, 'allow');
    const other = await new Jar().get(allow); // another browser, no flow cookie
    assert(other.location.endsWith('/?signin=expired'), `other browser: ${other.location}`);
    const first = await a.get(allow);
    eq(first.location, `${k.base}/`, 'the right browser still succeeds');
    const again = await new Jar({ kano_flow: a.cookies.kano_flow ?? 'x' }).get(allow);
    assert(again.location.endsWith('/?signin=expired'), `replay: ${again.location}`);
    const cancelled = new Jar();
    const s2 = await cancelled.get('/api/auth/google/start');
    const c = await cancelled.get(href((await cancelled.get(s2.location)).text, 'cancel'));
    assert(c.location.endsWith('/?signin=cancelled') && !cancelled.cookies.kano_session, `cancel: ${c.location}`);
    return 'other browser -> expired; replay -> expired; cancel at the provider -> cancelled, no session';
  });

  // ------------------------------------------------------------------ connected apps
  await check('connect: nothing is offered until the platform key is added; then the real catalogue appears', async () => {
    const before = await k.get('/apps');
    assert(!before.configured && before.catalog.length === 0, 'no catalogue without the key');
    await k.put('/integrations/composio', { key: S.standin.key });
    const wrong = await k.api('PUT', '/integrations/composio', { key: 'ck_test_consumer_only' });
    eq(wrong.status, 400, 'consumer key rejected before replacing the stored project key');
    assert(/MCP consumer key/.test(wrong.json.error) && !wrong.json.error.includes('ck_test_consumer_only'), 'actionable error without key material');
    const a = await k.get('/apps');
    assert(a.configured && !a.error, `catalogue loads: ${a.error}`);
    const names = a.catalog.map((t) => t.name);
    assert(names.includes('Gmail') && names.includes('Google Calendar'), `apps listed by name: ${names}`);
    assert(a.catalog.find((t) => t.slug === 'twitter').needsOwnApp, 'an app without managed sign-in is marked, not offered');
    assert(a.featured.some((t) => t.slug === 'gmail') && !a.featured.some((t) => t.slug === 'twitter'), 'featured apps come from the catalogue');
    eq(a.connections.length, 0, 'signing in to Kanto Bot connected nothing');
    const refuse = await k.api('POST', '/apps/connect', { toolkit: 'twitter' });
    eq(refuse.status, 409, 'connect for an app that needs its own developer app');
    return `${names.join(', ')}; X marked "needs its own developer app"; no connections after sign-in`;
  });

  const connectVia = async (bodyExtra, { finish = 'allow', jar = ownerJar() } = {}) => {
    const r = await k.post('/apps/connect', bodyExtra);
    const html = (await new Jar().get(r.redirectUrl)).text;
    const back = await new Jar().get(new URL(href(html, finish), r.redirectUrl).href); // the platform's redirect back to Kanto Bot
    const landed = await jar.get(back.location);
    return { ...r, back, landed };
  };

  await check('connect: from Settings, Gmail connects after the platform confirms it, and no agent is given access', async () => {
    const r = await connectVia({ toolkit: 'gmail' });
    assert(r.back.location.startsWith(`${k.base}/api/connections/callback?attempt=`), `callback address: ${r.back.location}`);
    eq(r.landed.location, `/?connect=${r.attemptId}`, 'returns to the app');
    const settled = await Promise.all(Array.from({ length: 5 }, () => k.post(`/apps/attempts/${r.attemptId}/settle`)));
    const out = settled[0];
    eq(out.status, 'connected', 'attempt');
    const a = await k.get('/apps');
    const gmail = a.connections.find((c) => c.toolkit === 'gmail');
    assert(gmail?.status === 'active', 'Gmail is listed as connected');
    eq(gmail.agentIds.length, 0, 'agents with access');
    const st = await k.standinState();
    const user = st.sessions[0][1];
    assert(/^usr_[A-Za-z0-9_-]{12,}$/.test(user) && !/alex/i.test(user), `connections are filed under a random account id (${user})`);
    S.uid = user;
    return `connected under account id ${user}; 0 agents have access`;
  });

  await check('connect: a callback naming someone else\'s account, or an unfinished sign-in, connects nothing', async () => {
    const started = await k.post('/apps/connect', { toolkit: 'notion' });
    const foreign = await k.standinPost('/__test/foreign-account', { toolkit: 'notion' });
    const forged = await ownerJar().get(`/api/connections/callback?attempt=${started.attemptId}&status=success&connected_account_id=${foreign.id}`);
    eq(forged.location, `/?connect=${started.attemptId}`, 'lands on the app');
    const out = await k.post(`/apps/attempts/${started.attemptId}/settle`);
    eq(out.status, 'failed', 'forged account id');
    const unfinished = await k.post('/apps/connect', { toolkit: 'notion' });
    await ownerJar().get(`/api/connections/callback?attempt=${unfinished.attemptId}&status=success`);
    eq((await k.post(`/apps/attempts/${unfinished.attemptId}/settle`)).status, 'pending', 'claimed success, not finished at the app');
    assert(!(await k.get('/apps')).connections.some((c) => c.toolkit === 'notion' && c.status === 'active'), 'Notion is not connected');
    const cancelled = await connectVia({ toolkit: 'notion' }, { finish: 'cancel' });
    eq((await k.post(`/apps/attempts/${cancelled.attemptId}/settle`)).status, 'failed', 'cancelled at the app');
    return 'forged account id -> failed; "success" with nothing finished -> pending; cancelled -> failed; Notion not connected';
  });

  await check('connect: a callback reaching a browser that is not signed in changes nothing until the owner is back', async () => {
    const r = await connectVia({ toolkit: 'github' }, { jar: new Jar() });
    eq(r.landed.location, `/?connect=${r.attemptId}`, 'lands on the app');
    const mid = new Database(path.join(k.home, 'data', 'kano.db'), { readonly: true });
    const row = mid.prepare('SELECT status FROM connect_attempts WHERE id=?').get(r.attemptId);
    mid.close();
    eq(row.status, 'pending', 'attempt after an anonymous callback');
    eq((await fetch(`${k.base}/api/apps/attempts/${r.attemptId}/settle`, { method: 'POST', headers: { origin: k.base } })).status, 401, 'anonymous settle');
    eq((await k.post(`/apps/attempts/${r.attemptId}/settle`)).status, 'connected', 'owner settles');
    assert((await k.get('/apps')).connections.some((c) => c.toolkit === 'github' && c.status === 'active'), 'GitHub connected once the owner returned');
    return 'anonymous callback left the attempt pending; anonymous settle -> 401; the owner\'s settle confirmed it';
  });

  await check('connect: an agent asks with a chat card; connecting gives that agent access and it carries on', async () => {
    S.scout = await k.post('/agents', { name: 'Scout', role: 'Researcher' });
    const first = await k.say(S.mainChat.id, tool('request_connection', { app: 'googlecalendar', reason: 'To check your diary for Friday.' }));
    const card = first.rows.find((r) => r.body.type === 'card' && r.body.card === 'connect');
    assert(card && card.body.status === 'pending' && card.body.agentId === S.main.id, 'a pending connect card from the main agent');
    const denied = await k.say(S.mainChat.id, tool('apps_run', { tool: 'GOOGLECALENDAR_FETCH_ITEMS', arguments: {} }));
    assert(JSON.stringify(denied.rows).includes('not been given access'), `before connecting, the tool is refused: ${JSON.stringify(denied.rows.map((x) => x.body)).slice(0, 700)}`);

    const before = Math.max(...(await k.rows(S.mainChat.id)).map((r) => r.seq));
    const r = await connectVia({ toolkit: 'googlecalendar', chatId: S.mainChat.id, seq: card.seq });
    const out = await k.post(`/apps/attempts/${r.attemptId}/settle`);
    eq(out.status, 'connected', 'attempt'); eq(out.grantedTo, S.main.name, 'access given to');
    const conn = (await k.get('/apps')).connections.find((c) => c.toolkit === 'googlecalendar');
    assert(conn.agentIds.length === 1 && conn.agentIds[0] === S.main.id, 'only the agent that asked has access');
    const after = (await k.rows(S.mainChat.id)).find((x) => x.seq === card.seq).body;
    assert(after.status === 'connected' && after.granted === true, 'the card shows connected');

    // The paused task resumes: a run starts in the same chat without the owner typing anything.
    const db = new Database(path.join(k.home, 'data', 'kano.db'), { readonly: true });
    const run = db.prepare("SELECT id, status, input FROM runs WHERE chat_id=? AND origin='system' ORDER BY queued_at DESC LIMIT 1").get(S.mainChat.id);
    const resumes = db.prepare("SELECT count(*) n FROM runs WHERE chat_id=? AND origin='system' AND input LIKE '%has connected Google Calendar%'").get(S.mainChat.id).n;
    db.close();
    eq(resumes, 1, 'repeated callback and opener checks resume exactly once');
    assert(run && /has connected Google Calendar and allowed you to use it/.test(run.input), 'a resume run was started for the agent');
    await k.waitRuns([run.id]);
    const rowsAfter = (await k.rows(S.mainChat.id)).filter((x) => x.seq > before);
    assert(!rowsAfter.some((x) => x.body.type === 'message' && x.body.role === 'user'), 'no message was put in the owner\'s mouth');
    assert(rowsAfter.some((x) => x.body.type === 'message' && x.body.role === 'assistant'), 'the agent replied after resuming');
    return `card -> connect -> access for ${S.main.name} only -> run ${run.id} resumed the task`;
  });

  await check('connect: a granted agent uses the app through Hermes; another agent cannot', async () => {
    const ok = await k.say(S.mainChat.id, tool('apps_run', { tool: 'GOOGLECALENDAR_FETCH_ITEMS', arguments: { day: 'friday' } }));
    const said = JSON.stringify(ok.rows.map((x) => x.body)).replace(/\\/g, '');
    assert(said.includes('friday') && said.includes('"ok": true') && !said.includes('not been given access'), `the tool ran: ${said.slice(0, 900)}`);
    const st = await k.standinState();
    const call = st.executed.at(-1);
    assert(call.tool === 'GOOGLECALENDAR_FETCH_ITEMS' && call.allowed && call.user === S.uid, 'the platform saw the call under the owner\'s account id');
    const scoutChat = (await k.get(`/agents/${S.scout.id}/chats`)).find((c) => c.kind === 'main');
    const no = await k.say(scoutChat.id, tool('apps_run', { tool: 'GOOGLECALENDAR_FETCH_ITEMS', arguments: {} }));
    assert(toolRows(no.rows, 'apps_run').length === 1 && JSON.stringify(no.rows.map((x) => x.body)).includes('not been given access'), `Scout is refused: ${JSON.stringify(no.rows.map((x) => x.body)).slice(0, 500)}`);
    eq((await k.standinState()).executed.length, st.executed.length, 'Scout\'s call never reached the platform');
    return 'main agent: tool ran at the platform under the owner id; Scout: refused before leaving Kanto Bot';
  });

  // ------------------------------------------------------------------ secrets
  await check('secrets: the platform key and the Google client secret exist only in the secret store', async () => {
    const hits = [...filesContaining(k.home, S.standin.key), ...filesContaining(k.home, S.standin.client.secret)].filter((f) => !f.endsWith('test-secrets.tsv'));
    eq(hits.length, 0, `files holding a secret (${hits.join(', ')})`);
    const dist = path.join(REPO, 'web', 'dist');
    const leaked = fs.existsSync(dist) ? [...filesContaining(dist, 'COMPOSIO_API_KEY'), ...filesContaining(dist, 'backend.composio.dev'), ...filesContaining(dist, 'x-api-key')] : [];
    eq(leaked.length, 0, `web bundle files that mention the platform key or endpoint (${leaked.join(', ')})`);
    const st = (await k.api('GET', '/bootstrap')).json;
    assert(!JSON.stringify(st).includes(S.standin.key), 'not sent to the browser');
    return 'neither secret is in the database, logs, Hermes files or the web bundle (test mode keeps them in its own secrets file; a real install uses the Keychain)';
  });

  // ------------------------------------------------------------------ upgrade
  await check('upgrade: an account from before this version keeps its data, gets a backup first, and is shown the guide', async () => {
    const agentsBefore = (await k.get('/agents')).map((a) => a.id).sort().join(',');
    const rowsBefore = (await k.rows(S.mainChat.id)).length;
    await k.stop();
    const dbFile = path.join(k.home, 'data', 'kano.db');
    const db = new Database(dbFile);
    db.exec("ALTER TABLE owner DROP COLUMN uid; DELETE FROM settings WHERE key IN ('onboarding.state'); DROP TABLE identities; DROP TABLE connect_attempts;"); // the shape an older install has
    db.close();
    for (const f of fs.readdirSync(path.join(k.home, 'backups'))) if (f.startsWith('kano-db-before-signin-')) fs.rmSync(path.join(k.home, 'backups', f));
    await k.start();
    const snap = fs.readdirSync(path.join(k.home, 'backups')).filter((f) => f.startsWith('kano-db-before-signin-'));
    eq(snap.length, 1, 'a copy of the database was made first');
    const old = new Database(path.join(k.home, 'backups', snap[0]), { readonly: true });
    const oldCols = old.prepare('PRAGMA table_info(owner)').all().map((c) => c.name);
    const oldRows = old.prepare('SELECT COUNT(*) n FROM rows').get().n;
    old.close();
    assert(!oldCols.includes('uid') && oldRows > 0, 'the copy is the untouched earlier database');
    k.cookie = '';
    eq((await k.api('POST', '/auth/login', { passphrase: PASS })).status, 200, 'the same passphrase signs in');
    const b = await k.get('/bootstrap');
    eq(b.onboarding, 'upgrade', 'guide shown to the existing account');
    eq(b.agents.map((a) => a.id).sort().join(','), agentsBefore, 'agents');
    eq((await k.rows(S.mainChat.id)).length, rowsBefore, 'chat rows');
    await k.post('/onboarding/done');
    eq((await k.get('/bootstrap')).onboarding, null, 'guide dismissed for good');
    return `backup ${snap[0]} (${oldRows} rows, old shape); passphrase works; agents and chats intact; guide shown once`;
  });
} finally {
  const keep = process.env.KANO_TEST_KEEP === '1';
  await k.destroy({ keep });
  const failed = results.filter((r) => !r.ok);
  const out = { at: new Date().toISOString(), node: process.version, passed: results.length - failed.length, failed: failed.length, results };
  fs.writeFileSync(path.join(REPO, 'tests', 'integration', 'last-results-signin.json'), JSON.stringify(out, null, 2));
  console.log(`\n${out.passed} passed, ${out.failed} failed${keep ? `  (kept ${k.home})` : ''}`);
  process.exitCode = failed.length ? 1 : 0;
}
