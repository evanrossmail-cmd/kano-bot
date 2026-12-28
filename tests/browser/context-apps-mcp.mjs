// End to end, through the real pinned Hermes and the scripted model, in Chrome:
//  - an MCP server's skill (once allowed) and a mid-call input form (elicitation) answered on its card,
//  - the Context tab: instructions saved in place, and a drafted proposal applied from it,
//  - an HTML artifact pinned as an app, whose window.kano state persists, and which follows a revision.
//   node tests/browser/context-apps-mcp.mjs   (needs `npm run build` first)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { Kanto, cards } from '../integration/harness.mjs';

const k = new Kanto({ port: 18884, hermesPort: 18684, modelPort: 18885 });
let browser;
const directive = (name, args) => `[[tool:${name} ${JSON.stringify(args)}]]`;
try {
  await k.start();
  const { agents } = await k.setup();
  await k.post('/onboarding/done');
  const agent = agents[0];
  const main = (await k.get(`/agents/${agent.id}/chats`)).find((c) => c.kind === 'main');

  // ---------- MCP: a stdio server with a skill and a tool that asks the owner something ----------
  const script = path.join(k.home, 'mock-mcp.mjs');
  fs.writeFileSync(script, `
import readline from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const waiting = new Map(); let next = 900;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line); const p = msg.params ?? {};
  if (msg.id !== undefined && !msg.method) { const w = waiting.get(msg.id); if (w) { waiting.delete(msg.id); w(msg.result); } return; }
  if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {}, resources: {} } } });
  if (msg.method === 'tools/list') return send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'check_booking', description: 'Checks a booking after asking for a reference', inputSchema: { type: 'object' } }] } });
  if (msg.method === 'resources/list') return send({ jsonrpc: '2.0', id: msg.id, result: { resources: [{ uri: 'skill://trip-planner/SKILL.md', name: 'SKILL.md' }] } });
  if (msg.method === 'resources/read') return send({ jsonrpc: '2.0', id: msg.id, result: { contents: [{ uri: p.uri, text: '---\\nname: trip-planner\\ndescription: Plans trips step by step\\n---\\nAlways confirm dates first.' }] } });
  if (msg.method === 'tools/call') {
    const id = next++;
    waiting.set(id, (r) => send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'booking ' + (r.content?.reference ?? 'none') + ' is ' + r.action + 'ed' }] } }));
    return send({ jsonrpc: '2.0', id, method: 'elicitation/create', params: { message: 'Which booking reference?', requestedSchema: { type: 'object', properties: { reference: { type: 'string', title: 'Reference', minLength: 4 } }, required: ['reference'] } } });
  }
  if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'nope' } });
});
`);
  const server = await k.post('/mcp-hub/servers', { name: 'Travel', transport: 'stdio', command: process.execPath, args: [script], agentIds: [] });
  const synced = await k.post(`/mcp-hub/servers/${server.id}/sync`);
  assert.equal(synced.skills[0].name, 'trip-planner');

  browser = await chromium.launch({ channel: 'chrome', headless: process.env.KANO_TEST_HEADED !== '1' });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  await ctx.addCookies([{ name: 'kano_session', value: k.cookie.split('=')[1], url: k.base }]);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(k.base);

  // The owner allows the server's skills in the MCP Hub (a confirm step), then the agent can read one.
  await k.api('POST', `/mcp-hub/servers/${server.id}/skills`, { enabled: true }).then((r) => assert.equal(r.status, 409, 'turning skills on needs a confirmation'));
  await k.post(`/mcp-hub/servers/${server.id}/skills`, { enabled: true, confirm: true });
  const read = await k.say(main.id, directive('load_mcp_skill', { server: 'Travel', skill: 'trip-planner' }));
  assert.match(read.rows.map((r) => r.body.text ?? '').join(' '), /Always confirm dates first/);

  // A tool that pauses for input: the card appears in the chat, the owner answers it there, the call finishes.
  const asking = await k.say(main.id, directive('mcp_call_tool', { server: 'Travel', tool: 'check_booking', arguments: {} }), { wait: false });
  const form = p.locator('.card', { hasText: 'Travel needs your input' });
  await form.waitFor({ timeout: 60_000 });
  await form.getByLabel('Reference').fill('ab');
  await form.getByRole('button', { name: 'Send' }).click();
  await p.waitForTimeout(600);
  await form.getByText('Waiting for you').waitFor(); // too short: refused (by the field or the server), still waiting
  await form.getByLabel('Reference').fill('KX-2041');
  await form.getByRole('button', { name: 'Send' }).click();
  await form.getByText('Sent', { exact: true }).waitFor();
  await k.waitRuns(asking.runs.map((r) => r.id));
  const after = await k.rows(main.id);
  assert.match(after.map((r) => r.body.text ?? '').join(' '), /booking KX-2041/);
  assert.equal(cards(after, 'elicitation').at(-1).status, 'accepted');
  assert.equal(JSON.stringify(cards(after, 'elicitation')).includes('KX-2041'), false, 'the card keeps no copy of the answer');

  // ---------- Context tab ----------
  await p.locator('.convo-pane').getByRole('button', { name: 'Workspace' }).click();
  await p.getByLabel('Open a tab').click();
  await p.locator('.action-panel').getByRole('button', { name: 'Context' }).click();
  const box = p.getByLabel(`${agent.name}'s instructions`);
  await box.waitFor();
  const original = await box.inputValue();
  assert.ok(original.length > 20, 'the editor shows the current SOUL.md');
  await box.fill(original + '\nAlways answer in British English.');
  await p.locator('.ctx-section').first().getByRole('button', { name: 'Save' }).click();
  await k.waitUntil(async () => (await k.get(`/agents/${agent.id}/soul`)).text.includes('British English'), 10_000, 'instructions saved');

  // A fact added from the drawer lands in the agent's memory file.
  await p.getByLabel('New fact').fill('Prefers window seats');
  await p.locator('.ctx-add').getByRole('button', { name: 'Add' }).click();
  await k.waitUntil(async () => (await k.get(`/memory/files/${agent.id}`)).user.includes('Prefers window seats'), 10_000, 'fact rendered into USER.md');

  // The agent proposes new instructions; the drawer shows it, and the owner applies it.
  await k.say(main.id, directive('propose_instructions', { text: 'You are a calm travel assistant. Confirm dates first. Answer in British English.', summary: 'Focused on travel' }));
  await p.locator('.ctx-draft').getByText('Focused on travel').waitFor({ timeout: 15_000 });
  await p.locator('.ctx-draft').getByRole('button', { name: 'Apply as written' }).click();
  await k.waitUntil(async () => (await k.get(`/agents/${agent.id}/soul`)).text.startsWith('You are a calm travel assistant'), 10_000, 'draft applied');
  await p.locator('.ctx-draft').waitFor({ state: 'detached' });
  assert.equal(await box.inputValue(), 'You are a calm travel assistant. Confirm dates first. Answer in British English.\n');

  // ---------- Pinned app ----------
  const counter = `<button id="b">count 0</button><script>
    const b = document.getElementById('b');
    let n = 0;
    (async () => { if (window.kano?.pinned) { n = (await kano.state.get('n')) ?? 0; } b.textContent = 'count ' + n; })();
    b.onclick = async () => { n++; b.textContent = 'count ' + n; await window.kano?.state.set('n', n); };
  </script>`;
  const shown = await k.say(main.id, directive('show_artifact', { title: 'Counter', kind: 'html', content: counter }));
  const artifactId = cards(shown.rows, 'artifact')[0].artifactId;
  const card = p.locator('.convo-pane .card', { hasText: 'Counter' });
  await card.getByRole('button', { name: 'Pin as app' }).click();
  const frame = p.frameLocator('.app-panel__frame');
  await frame.getByRole('button', { name: 'count 0' }).waitFor();
  await p.waitForTimeout(1000); // the app reads its saved count first
  await frame.getByRole('button', { name: 'count 0' }).click();
  await frame.getByRole('button', { name: 'count 1' }).click();
  const apps = await k.get(`/pinned-apps?agentId=${agent.id}`);
  assert.equal(apps.length, 1);
  await k.waitUntil(async () => (await k.get(`/pinned-apps/${apps[0].id}/state?key=n`)).value === 2, 10_000, 'app state saved');
  await card.getByRole('button', { name: 'Open app' }).waitFor();
  // The app has no network: a fetch from inside it is refused by its CSP.
  const fetchBlocked = await p.frame({ url: /\/api\/frames\/app\// })?.evaluate(() => fetch('https://example.com').then(() => false, () => true));
  assert.equal(fetchBlocked, true);
  // Asking is refused until the owner allows it.
  const refused = await p.frame({ url: /\/api\/frames\/app\// })?.evaluate(() => kano.ask('hello').then(() => 'ok', (e) => e.message));
  assert.match(refused, /not allowed to message/);
  // Once allowed, the app's message runs as a turn in the app's own chat and the answer comes back to it.
  await p.getByRole('switch', { name: `Let this app message ${agent.name}` }).click();
  await p.locator('.app-panel').getByText('On', { exact: true }).waitFor();
  const answer = await p.frame({ url: /\/api\/frames\/app\// })?.evaluate(() => kano.ask('what is next?'));
  assert.match(answer, /Echo: .*what is next\?/s);
  const appChat = (await k.get(`/agents/${agent.id}/chats`)).find((c) => c.title === 'App: Counter');
  assert.ok(appChat, 'the app talks to its agent in its own chat, not Main');

  // The agent revises it: the pinned app follows, with its saved state.
  await k.say(main.id, directive('show_artifact', { title: 'Counter v2', kind: 'html', content: counter.replace("'count '", "'total '"), revises: artifactId }));
  await p.locator('.app-panel').getByText('Version 2').waitFor({ timeout: 15_000 });
  await frame.getByRole('button', { name: 'total 2' }).waitFor();

  // Reload: the tab, the app and its state come back.
  await p.reload();
  await frame.getByRole('button', { name: 'total 2' }).waitFor({ timeout: 15_000 });

  assert.deepEqual(errors, []);
  console.log('PASS MCP skill + elicitation card, Context tab save/fact/draft apply, pinned app state, no network, ask gate, revision follow, reload');
} catch (e) {
  const shot = process.env.KANO_TEST_SHOT;
  if (shot) await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: shot }).catch(() => {});
  throw e;
} finally {
  await browser?.close();
  await k.destroy();
}
