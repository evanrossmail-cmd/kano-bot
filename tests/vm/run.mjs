#!/usr/bin/env node
// Local-computer tests: drive the REAL Linux virtual machine through Kanto Bot,
// the same way agents and the Computer tab do. A throwaway Kanto Bot (real pinned
// Hermes, scripted test model) is pointed at the existing machine.
//
//   npm run test:vm          needs the machine to exist: scripts/kano-vm.sh create
//
// It uses the machine but does not create or delete it. It makes two temporary
// Linux users inside it and removes them again. Stop the Kanto Bot service first
// if it is using the computer, so two controllers do not share its desktops.
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { WebSocket } from 'ws';
import { Kanto, REPO, hermesAvailable, lastText, sleep, toolRows } from '../integration/harness.mjs';

const VM_HOME = process.env.KANO_VM_HOME ?? path.join(os.homedir(), '.kanobot', 'vm');
const results = [];
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const tool = (name, args = {}) => `[[tool:${name} ${JSON.stringify(args)}]]`;
const lima = (args, input) => spawnSync('limactl', args, { env: { ...process.env, LIMA_HOME: VM_HOME, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH}` }, input, encoding: 'utf8', timeout: 120_000 });
const guest = (...argv) => lima(['shell', '--workdir', '/', 'kanobot', '--', ...argv]);
const userOf = (agent) => `ka${crypto.createHash('sha256').update(agent.id).digest('hex').slice(0, 10)}`;
const mouse = (agent, display) => { const m = guest('sudo', '-n', '-u', userOf(agent), '-H', 'env', `DISPLAY=:${display}`, 'xdotool', 'getmouselocation').stdout.match(/x:(\d+) y:(\d+)/); return m ? [Number(m[1]), Number(m[2])] : null; };

if (!hermesAvailable()) { console.error('Hermes is not installed (run scripts/install-hermes.sh).'); process.exit(2); }
const list = lima(['list', '--json']);
if (list.error || !/"name":"kanobot"/.test(list.stdout ?? '')) { console.error(`There is no local computer in ${VM_HOME}. Create it first: scripts/kano-vm.sh create`); process.exit(2); }

const k = new Kanto({ port: 18807, hermesPort: 18662, modelPort: 18819, env: { KANO_VM_HOME: VM_HOME } });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { void k.destroy().finally(() => process.exit(130)); });

async function check(name, fn) {
  try { const detail = await fn(); results.push({ name, ok: true }); console.log(`  ok    ${name}${detail ? `\n          ${detail}` : ''}`); }
  catch (e) { results.push({ name, ok: false }); console.log(`  FAIL  ${name}\n          ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n          ')}`); }
}

/** Open the desktop relay as a browser would and complete the RFB handshake. Returns the socket and the desktop's size. */
function openScreen(agentId, withCookie = true) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${k.port}/api/agents/${agentId}/screen`, ['binary'], { headers: { origin: k.base, ...(withCookie ? { cookie: k.cookie } : {}) } });
    let buf = Buffer.alloc(0);
    let stage = 0;
    const timer = setTimeout(() => { ws.terminate(); reject(new Error(`the relay did not finish its handshake (stage ${stage})`)); }, 60_000);
    ws.on('unexpected-response', (_req, res) => { clearTimeout(timer); reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })); });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    ws.on('message', (d) => {
      buf = Buffer.concat([buf, Buffer.from(d)]);
      if (stage === 0 && buf.length >= 12) { const v = buf.subarray(0, 12).toString(); buf = buf.subarray(12); if (!v.startsWith('RFB 003.')) return reject(new Error(`not RFB: ${v}`)); ws.send(Buffer.from('RFB 003.008\n')); stage = 1; }
      if (stage === 1 && buf.length >= 2) { const types = [...buf.subarray(1, 1 + buf[0])]; buf = buf.subarray(1 + buf[0]); if (!types.includes(1)) return reject(new Error(`the browser was offered security types ${types}; it should only ever be offered "none", after the server has authenticated upstream`)); ws.send(Buffer.from([1])); stage = 2; }
      if (stage === 2 && buf.length >= 4) { if (buf.readUInt32BE(0) !== 0) return reject(new Error('security result was not OK')); buf = buf.subarray(4); ws.send(Buffer.from([1])); stage = 3; }
      if (stage === 3 && buf.length >= 24) { clearTimeout(timer); stage = 4; resolve({ ws, width: buf.readUInt16BE(0), height: buf.readUInt16BE(2) }); }
    });
  });
}
const pointer = (ws, x, y) => { const b = Buffer.alloc(6); b[0] = 5; b[1] = 0; b.writeUInt16BE(x, 2); b.writeUInt16BE(y, 4); ws.send(b); };

console.log('Kanto Bot local-computer tests');
console.log(`  machine: ${VM_HOME}/kanobot    temp home: ${k.home}`);
const S = {};
try {
  await k.start();
  const boot = await k.setup();
  S.a = boot.agents[0];
  S.aChat = boot.chats[S.a.id][0];
  S.b = await k.post('/agents', { name: 'Scout', role: 'Researcher' });
  await k.waitUntil(async () => (await k.get('/agents')).find((x) => x.id === S.b.id)?.status === 'ready', 90_000, 'the second agent to be ready');
  S.bChat = (await k.get(`/agents/${S.b.id}/chats`))[0];

  await check('status: the existing machine is found and reported as it really is', async () => {
    const c = await k.get('/computer?refresh=1');
    assert(c.state.provider === 'local' && c.state.computerId === 'kanobot', `the machine was adopted (${c.state.provider}, ${c.state.computerId})`);
    const real = JSON.parse(lima(['list', '--json']).stdout.split('\n').find((l) => /"name":"kanobot"/.test(l)));
    if (real.status !== 'Running') { await k.post('/computer/wake'); }
    const now = await k.get('/computer?refresh=1');
    assert(now.state.status === 'running', `status is ${now.state.status}`);
    assert(real.arch === 'aarch64' || real.arch === 'x86_64', 'a native-architecture guest');
    assert(real.vmType === 'vz', `runs on Apple's Virtualization framework (${real.vmType})`);
    return `${now.state.providerLabel}: ${real.arch}, ${real.vmType}, ${real.cpus} cores, ${Math.round(real.memory / 1024 ** 3)} GB memory, ${Math.round(real.disk / 1024 ** 3)} GB disk; status "${now.state.status}"`;
  });

  await check('tools: screenshot, pointer, keyboard and a browser, through Hermes', async () => {
    const shot = await k.say(S.aChat.id, tool('computer_screenshot', {}), { timeoutMs: 180_000 });
    assert(toolRows(shot.rows, 'computer_screenshot')[0]?.body.status === 'done', `screenshot tool finished (${JSON.stringify(toolRows(shot.rows)).slice(0, 300)})`);
    assert(/1280x800 pixels/.test(lastText(shot.rows)), `a 1280x800 screenshot came back (${lastText(shot.rows).slice(0, 200)})`);
    const st = (await k.get('/computer')).state;
    S.aScreen = st.screens.find((s) => s.agentId === S.a.id)?.screenId;
    assert(S.aScreen, 'the agent was given a desktop');
    const acts = await k.say(S.aChat.id, `${tool('computer_click', { x: 640, y: 400 })} ${tool('computer_type', { text: 'hello from kano' })} ${tool('computer_key', { key: 'ctrl+a' })} ${tool('computer_scroll', { x: 640, y: 400, direction: 'down', amount: 2 })}`, { timeoutMs: 180_000 });
    for (const n of ['computer_click', 'computer_type', 'computer_key', 'computer_scroll']) assert(toolRows(acts.rows, n)[0]?.body.status === 'done', `${n} finished`);
    assert(String(mouse(S.a, S.aScreen)) === '640,400', `the pointer really moved on the desktop (${mouse(S.a, S.aScreen)})`);
    const web = await k.say(S.aChat.id, tool('computer_open_url', { url: 'https://example.com' }), { timeoutMs: 180_000 });
    assert(/"opened":\s*"https:\/\/example.com"/.test(lastText(web.rows)), `the browser opened (${lastText(web.rows).slice(0, 200)})`);
    await sleep(6000);
    const procs = guest('sudo', '-n', 'pgrep', '-u', userOf(S.a), '-fc', 'chromium').stdout.trim();
    assert(Number(procs) > 0, 'a browser is running as that agent\'s own user');
    return `desktop ${S.aScreen} for the main agent (Linux user ${userOf(S.a)}); screenshot 1280x800; click, type, key, scroll done; pointer at 640,400; browser running with ${procs} processes`;
  });

  await check('isolation: agents are separate unprivileged users with no sudo, no Mac files, and no route to this Mac', async () => {
    const probe = `id -u; sudo -n true 2>&1 | head -c 40; echo; ls /Users 2>&1 | head -c 50; echo; curl -s -m 4 -o /dev/null -w "mac=%{http_code}" http://192.168.5.2:${k.port}/api/health; echo; curl -s -m 10 -o /dev/null -w "net=%{http_code}" https://example.com; echo; echo kano-a-private > note.txt; pwd`;
    const r = await k.say(S.aChat.id, tool('computer_shell', { command: probe }), { timeoutMs: 180_000 });
    const out = lastText(r.rows);
    const uid = Number(out.match(/"output":\s*"(\d+)/)?.[1]);
    assert(uid >= 3000 && uid < 4000, `runs as an agent user (uid ${uid})`);
    assert(/password is required|not allowed|sudoers/.test(out), 'no sudo');
    assert(/No such file|cannot access/.test(out), 'the Mac\'s /Users is not there');
    assert(/mac=000/.test(out), `this Mac's own Kanto Bot port cannot be reached from the agent (${out.match(/mac=\d+/)?.[0]})`);
    assert(/net=200/.test(out), `the internet can (${out.match(/net=\d+/)?.[0]})`);
    assert(new RegExp(`/home/${userOf(S.a)}/work`).test(out), 'commands run in the agent\'s own folder');
    const other = await k.say(S.bChat.id, tool('computer_shell', { command: `whoami; cat /home/${userOf(S.a)}/work/note.txt 2>&1 | head -c 80; echo; ls /home/${userOf(S.a)} 2>&1 | head -c 80` }), { timeoutMs: 180_000 });
    const o2 = lastText(other.rows);
    assert(o2.includes(userOf(S.b)) && userOf(S.b) !== userOf(S.a), 'the second agent is a different user');
    assert(/Permission denied/.test(o2) && !/kano-a-private/.test(o2), `one agent cannot read another's files (${o2.slice(0, 200)})`);
    const st = (await k.get('/computer')).state;
    S.bScreen = st.screens.find((s) => s.agentId === S.b.id)?.screenId;
    assert(S.bScreen && S.bScreen !== S.aScreen, 'each agent has its own desktop');
    const running = guest('sudo', '-n', '/usr/local/bin/kano-screens').stdout.trim().split('\n').sort().join(', ');
    return `uid ${uid}, no sudo, no /Users, Mac unreachable (000), internet reachable (200); second agent is ${userOf(S.b)} and was refused the first one's file; desktops in the machine: ${running}`;
  });

  await check('viewing: the desktop is only reachable through Kanto Bot\'s signed-in relay, and the relay does the authentication', async () => {
    let refused = null;
    try { await openScreen(S.a.id, false); } catch (e) { refused = e.status ?? String(e.message); }
    assert(refused === 401, `without a Kanto Bot session the screen is refused (${refused})`);
    const s = await openScreen(S.a.id);
    assert(s.width === 1280 && s.height === 800, `the relay delivered the desktop (${s.width}x${s.height})`);
    S.ws = s.ws;
    const listen = spawnSync('/usr/sbin/lsof', ['-nP', '-iTCP:15901-15908', '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout;
    assert(listen.includes('127.0.0.1:1590') && !/\*:1590|0\.0\.0\.0:1590/.test(listen), 'the desktops\' ports listen on this Mac\'s loopback only');
    return 'no session: 401; with a session: RFB handshake completed with security type "none" for the browser (the password stayed on the server) and a 1280x800 desktop; VNC ports bound to 127.0.0.1 only';
  });

  await check('take control: input from the viewer is dropped until you take control, and the agent waits until you hand back', async () => {
    const before = mouse(S.a, S.aScreen);
    pointer(S.ws, 111, 222);
    await sleep(1500);
    assert(String(mouse(S.a, S.aScreen)) === String(before), `watching only: a pointer event from the viewer did not move the pointer (${mouse(S.a, S.aScreen)})`);
    const taken = await k.post(`/agents/${S.a.id}/takeover`);
    assert(taken.control.find((c) => c.screenId === S.aScreen)?.owner === 'owner', 'you hold the desktop');
    pointer(S.ws, 111, 222);
    await sleep(1500);
    assert(String(mouse(S.a, S.aScreen)) === '111,222', `after Take control the same event moved it (${mouse(S.a, S.aScreen)})`);
    const { runs } = await k.say(S.aChat.id, tool('computer_click', { x: 500, y: 300 }), { wait: false });
    await k.waitUntil(async () => (await k.get('/computer')).state.queue.some((q) => q.agentId === S.a.id && q.reason === 'owner-control'), 60_000, 'the agent to be shown as waiting for you');
    await sleep(2500);
    assert(String(mouse(S.a, S.aScreen)) === '111,222', 'the agent did not act while you had control');
    const back = await k.post(`/agents/${S.a.id}/handback`);
    assert(back.control.find((c) => c.screenId === S.aScreen)?.owner !== 'owner', 'handed back');
    const done = await k.waitRuns(runs.map((r) => r.id), 120_000);
    assert(done[0].status === 'completed' && String(mouse(S.a, S.aScreen)) === '500,300', `the agent's click went through after hand-back (${mouse(S.a, S.aScreen)})`);
    pointer(S.ws, 50, 50);
    await sleep(1500);
    assert(String(mouse(S.a, S.aScreen)) === '500,300', 'after handing back, the viewer is watch-only again');
    S.ws.close();
    return 'watching: pointer event dropped; Take control: it moved the pointer; the agent\'s click queued ("owner-control") and did nothing; Hand back: the click ran; watch-only again';
  });

  await check('queueing: with every desktop in use, more desktop work waits visibly instead of starting another machine', async () => {
    await k.put('/computer/settings', { localMaxScreens: 1 });
    const c = await k.post('/agents', { name: 'Quill', role: 'Writer' });
    S.c = c;
    await k.waitUntil(async () => (await k.get('/agents')).find((x) => x.id === c.id)?.status === 'ready', 90_000, 'the third agent to be ready');
    const cChat = (await k.get(`/agents/${c.id}/chats`))[0];
    // Both existing desktops are held by you, so neither can be handed to the new agent.
    await k.post(`/agents/${S.a.id}/takeover`);
    await k.post(`/agents/${S.b.id}/takeover`);
    const { runs } = await k.say(cChat.id, tool('computer_shell', { command: 'whoami' }), { wait: false });
    const q = await k.waitUntil(async () => (await k.get('/computer')).state.queue.find((x) => x.agentId === c.id && x.reason === 'display-limit'), 60_000, 'the third agent to be queued for a desktop');
    assert(lima(['list', '--json']).stdout.split('\n').filter((l) => l.trim()).length === 1, 'there is still exactly one machine');
    await k.post(`/agents/${S.a.id}/handback`);
    await k.post(`/agents/${S.b.id}/handback`);
    const done = await k.waitRuns(runs.map((r) => r.id), 180_000);
    assert(done[0].status === 'completed', `the queued work ran once a desktop was free (${done[0].status})`);
    const rows = await k.rows(cChat.id);
    assert(lastText(rows).includes(userOf(c)), 'it ran as the third agent\'s own user');
    await k.put('/computer/settings', { localMaxScreens: 2 });
    return `queued with reason "${q.reason}" while both desktops were held; ran after one was handed back; still one machine`;
  });

  await check('persistence: shutting the machine down and starting it again keeps files; it starts by itself when an agent needs it', async () => {
    await k.post('/computer/suspend');
    const stopped = await k.get('/computer?refresh=1');
    assert(stopped.state.status === 'stopped', `Kanto Bot reports it shut down (${stopped.state.status})`);
    assert(/"status":"Stopped"/.test(lima(['list', '--json']).stdout), 'and it really is stopped');
    const t0 = Date.now();
    const r = await k.say(S.aChat.id, tool('computer_shell', { command: 'cat note.txt; uptime -p' }), { timeoutMs: 300_000 });
    assert(/kano-a-private/.test(lastText(r.rows)), `the file written before the shutdown is still there (${lastText(r.rows).slice(0, 200)})`);
    const again = await k.get('/computer?refresh=1');
    assert(again.state.status === 'running', 'running again');
    const s = await openScreen(S.a.id);
    assert(s.width === 1280, 'the desktop came back and can be viewed');
    s.ws.close();
    return `shut down, then an agent's command started it again in ${Math.round((Date.now() - t0) / 1000)} s; the file was intact; the desktop reconnected`;
  });

  await check('in the app: the Computer tab shows the live desktop, and Take control / Hand back work from the page', async () => {
    await k.say(S.aChat.id, tool('computer_open_url', { url: 'https://example.com' }), { timeoutMs: 180_000 });
    await sleep(7000);
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'Europe/London' });
      const [name, ...rest] = k.cookie.split('=');
      await ctx.addCookies([{ name, value: rest.join('='), url: k.base }]);
      const page = await ctx.newPage();
      await page.goto(k.base);
      await page.locator('.chat-topbar__id').waitFor({ timeout: 30_000 });
      // A new account opens the welcome guide over the app first.
      if (await page.getByRole('dialog', { name: 'Welcome guide' }).waitFor({ timeout: 10_000 }).then(() => true, () => false)) await page.getByRole('button', { name: 'Skip the guide' }).click();
      await page.locator('.atile__main').first().click();
      if (!(await page.locator('.wpanel').count())) await page.locator('.chat-topbar__id').click();
      await page.locator('.tabstrip__add').click();
      await page.locator('.menu__item').filter({ hasText: /^Computer/ }).click();
      // Give the desktop some room, as you would by dragging the panel's edge.
      await page.locator('.wpanel__resize').dblclick();
      const open = page.getByRole('button', { name: /^Open .* desktop$/ });
      if (await open.count()) await open.click();
      await page.locator('.screen__canvas canvas').waitFor({ timeout: 60_000 });
      await page.locator('.screen__overlay').waitFor({ state: 'detached', timeout: 60_000 });
      await page.waitForTimeout(2500);
      const lit = await page.locator('.screen__canvas canvas').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4000) if (d[i] + d[i + 1] + d[i + 2] > 60) n++; return n; });
      assert(lit > 20, `the viewer is drawing the desktop, not a blank frame (${lit} lit samples)`);
      await page.screenshot({ path: path.join(REPO, 'docs', 'screenshots', '50-computer-live-desktop.png'), animations: 'disabled' });
      await page.getByRole('button', { name: 'Take control' }).click();
      await page.getByRole('button', { name: 'Hand back' }).waitFor();
      await page.getByText(/You are in control/).waitFor();
      await page.screenshot({ path: path.join(REPO, 'docs', 'screenshots', '51-computer-take-control.png'), animations: 'disabled' });
      await page.getByRole('button', { name: 'Hand back' }).click();
      await page.getByRole('button', { name: 'Take control' }).waitFor();
      return 'the Computer tab drew the machine\'s desktop through the relay; Take control and Hand back switched who holds it; screenshots saved as 50 and 51 in docs/screenshots';
    } finally { await browser.close(); }
  });
} finally {
  // Remove what this test added inside the machine: its desktops and its three temporary users.
  for (const n of ['1', '2', '3', '4']) guest('sudo', '-n', '/usr/local/bin/kano-screen-down', n);
  for (const a of [S.a, S.b, S.c]) if (a) { guest('sudo', '-n', 'pkill', '-KILL', '-u', userOf(a)); guest('sudo', '-n', 'userdel', '-r', userOf(a)); }
  await k.destroy({ keep: process.env.KANO_TEST_KEEP === '1' });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  await sleep(100);
  process.exitCode = failed ? 1 : 0;
}
