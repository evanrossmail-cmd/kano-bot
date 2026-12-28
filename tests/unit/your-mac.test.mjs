import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanobot-your-mac-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const { db, now } = await import('../../server/src/db.ts');
const { hub } = await import('../../server/src/lib/hub.ts');
const devices = await import('../../server/src/devices.ts');
const yourMac = await import('../../server/src/your-mac.ts');
const policy = await import('../../server/src/policy.ts');
await import('../../server/src/bridge/tools-your-mac.ts');
const registry = await import('../../server/src/bridge/registry.ts');

const ts = now();
db.prepare(
  `INSERT INTO agents(id,profile,name,role,description,avatar_shape,avatar_color,is_main,pinned,sort,provider,model,effort,exec_target,voice,voice_speed,voice_language,status,bridge_token_hash,created_at,updated_at)
   VALUES ('ag_mac','kanomac','Pip','assistant','','star','teal',1,1,0,'custom','test','low','remote','alloy',1.0,'en','ready','hash',?,?)`,
).run(ts, ts);
db.prepare(
  `INSERT INTO chats(id,agent_id,kind,title,hermes_session_id,unread,archived,created_at,updated_at)
   VALUES ('chat_mac','ag_mac','main','Main','sess_mac',0,0,?,?)`,
).run(ts, ts);
const agent = { id: 'ag_mac', name: 'Pip', avatarShape: 'star', avatarColor: 'teal', execTarget: 'remote' };
const ctx = (originDevice = null) => ({ agent, chat: { id: 'chat_mac' }, run: { id: 'run_1', origin_device: originDevice }, sessionId: 'sess_mac', actor: { kind: 'agent', id: 'ag_mac', name: 'Pip' } });

const perms = { screen: true, accessibility: true, microphone: false };
const online = [];
function connect(id, name) { online.push(devices.registerConnectedClient({ id, name, platform: 'macos-app' })); }

/** A pretend Kanto app: answers every request sent to `deviceId` with `answer(request)`. */
function fakeMac(deviceId, answer) {
  return hub.subscribe((ev) => {
    if (ev.type !== 'your_mac' || ev.deviceId !== deviceId) return;
    setTimeout(() => yourMac.deliverMacResult(deviceId, ev.request.id, answer(ev.request)), 5);
  });
}

// The server's request timers do not hold the process open (it has a listening socket for that); the tests need something to.
const keepAlive = setInterval(() => {}, 1000);
after(() => { clearInterval(keepAlive); for (const off of online) off(); });

test('agents get no tools until a Mac is switched on, and only that Mac can switch it on', () => {
  assert.equal(yourMac.yourMacEverEnabled(), false);
  assert.ok(!registry.toolSchemasFor(agent).some((t) => t.name.startsWith('your_mac_')));
  let hooked = 0;
  yourMac.setYourMacFirstEnableHook(() => { hooked++; });
  connect('mac-laptop', 'Laptop');
  yourMac.reportMacStatus('mac-laptop', { name: 'Laptop', enabled: false, mode: 'background', permissions: perms });
  assert.equal(yourMac.yourMacEverEnabled(), false);
  assert.throws(() => yourMac.resolveMac(null, null), /turns it on in the Kanto app/);
  yourMac.reportMacStatus('mac-laptop', { name: 'Laptop', enabled: true, mode: 'background', permissions: perms, frontApp: 'Safari' });
  assert.equal(yourMac.yourMacEverEnabled(), true);
  assert.equal(hooked, 1);
  const names = registry.toolSchemasFor(agent).map((t) => t.name).filter((n) => n.startsWith('your_mac_')).sort();
  assert.deepEqual(names, ['your_mac_act', 'your_mac_find', 'your_mac_look', 'your_mac_point']);
  assert.equal(policy.toolCategory('your_mac_act'), 'computer');
  assert.match(devices.devicesPromptSummary(null), /Laptop \(works in the background, Safari in front\)/);
});

test('the Mac is chosen by name, then by where the message came from, then the only one ready', () => {
  connect('mac-studio', 'Studio');
  yourMac.reportMacStatus('mac-studio', { name: 'Studio', enabled: true, mode: 'drive', permissions: perms });
  assert.throws(() => yourMac.resolveMac(null, null), /Several Macs are open to you: .*Laptop.*Studio|Several Macs are open to you: .*Studio.*Laptop/);
  assert.equal(yourMac.resolveMac('studio', null).deviceId, 'mac-studio');
  assert.equal(yourMac.resolveMac(null, 'Laptop').deviceId, 'mac-laptop');
  assert.throws(() => yourMac.resolveMac('kitchen', null), /No Mac called "kitchen"/);
  yourMac.reportMacStatus('mac-studio', { name: 'Studio', enabled: false, mode: 'drive', permissions: perms });
  assert.equal(yourMac.resolveMac(null, null).deviceId, 'mac-laptop');
  assert.throws(() => yourMac.resolveMac('studio', null), /has not been opened to agents/);
});

test('a look travels to the Mac and comes back as an image the model can see', async () => {
  const off = fakeMac('mac-laptop', (r) => ({ ok: true, result: { width: 1440, height: 900, app: 'Safari', op: r.op }, image: 'data:image/jpeg;base64,AAAA' }));
  try {
    const out = await registry.getTool('your_mac_look').handler({}, ctx());
    assert.equal(out.result.mac, 'Laptop');
    assert.equal(out.result.app, 'Safari');
    assert.equal(out.image.data_url, 'data:image/jpeg;base64,AAAA');
    assert.match(out.text, /1440x900 pixels\. Safari is in front/);
  } finally { off(); }
});

test('only the Mac a request was sent to can answer it, and silence times out', async () => {
  const seen = [];
  const off = hub.subscribe((ev) => { if (ev.type === 'your_mac') seen.push(ev); });
  try {
    const pending = yourMac.requestMac('mac-laptop', 'look', {}, {}, 120);
    const id = seen.at(-1).request.id;
    assert.equal(yourMac.deliverMacResult('mac-studio', id, { ok: true }), false);
    const r = await pending;
    assert.equal(r.ok, false);
    assert.match(r.error, /did not answer in time/);
  } finally { off(); }
});

test('risky steps ask first: send, delete, pay, passwords, and enter in a chat app', () => {
  const c = yourMac.classifyMacAction;
  assert.equal(c({ action: 'click' }, { app: 'Mail', name: 'Send' }).risk, 'external-send');
  assert.equal(c({ action: 'click' }, { app: 'Finder', name: 'Move to Trash' }).risk, 'destructive');
  assert.equal(c({ action: 'click' }, { app: 'Safari', name: 'Place your order' }).risk, 'purchase');
  assert.equal(c({ action: 'click' }, { app: 'Safari', name: 'Search' }).risk, 'internal');
  assert.equal(c({ action: 'type', text: 'hunter2' }, { app: 'Safari', field: 'Password', secure: true }).risk, 'secret');
  assert.equal(c({ action: 'type', text: 'hello' }, { app: 'Notes', field: 'Body' }).risk, 'internal');
  assert.equal(c({ action: 'type', text: 'hi\n' }, { app: 'Messages' }).risk, 'external-send');
  assert.equal(c({ action: 'key', key: 'enter' }, { app: 'Slack' }).risk, 'external-send');
  assert.equal(c({ action: 'key', key: 'enter' }, { app: 'Notes' }).risk, 'internal');
  assert.equal(c({ action: 'key', key: 'cmd+delete' }, { app: 'Finder' }).risk, 'destructive');
  assert.equal(c({ action: 'click' }, { app: '1Password 8', name: 'Copy' }).risk, 'secret');
});

test('the act policy asks the Mac what is under the click and binds approval to the exact step', async () => {
  const off = fakeMac('mac-laptop', (r) => r.op === 'describe'
    ? { ok: true, result: { app: 'Mail', role: 'button', name: 'Send' } }
    : { ok: true, result: { clicked: 'Send' } });
  try {
    const def = registry.getTool('your_mac_act');
    const args = def.schema.parse({ action: 'click', x: 100, y: 40 });
    const p = await def.policy(args, ctx());
    assert.equal(p.risk, 'external-send');
    assert.equal(p.title, 'Click "Send" in Mail on Laptop');
    assert.deepEqual(p.facets, { mac: 'Laptop', app: 'Mail', action: 'click' });
    assert.deepEqual(p.payload, { mac: 'mac-laptop', action: 'click', x: 100, y: 40 });
    const again = await def.policy(def.schema.parse({ action: 'click', x: 100, y: 40, look_after: false }), ctx());
    assert.deepEqual(again.payload, p.payload, 'look_after does not change what is approved');
  } finally { off(); }
});

test('look-only Macs refuse to act, and bad arguments are explained', async () => {
  const def = registry.getTool('your_mac_act');
  assert.match((await def.handler(def.schema.parse({ action: 'click' }), ctx())).result.error, /needs element_id, or x and y/);
  assert.match((await def.handler(def.schema.parse({ action: 'open_url', url: 'file:///etc/passwd' }), ctx())).result.error, /http or https/);
  yourMac.reportMacStatus('mac-laptop', { name: 'Laptop', enabled: true, mode: 'look', permissions: perms });
  const out = await def.handler(def.schema.parse({ action: 'key', key: 'cmd+t' }), ctx());
  assert.match(out.result.error, /look only/);
  yourMac.reportMacStatus('mac-laptop', { name: 'Laptop', enabled: true, mode: 'background', permissions: perms });
});

test('Esc twice answers waiting requests, stops the runs working there, and holds new ones off', async () => {
  const seen = [];
  const off = hub.subscribe((ev) => { if (ev.type === 'your_mac') seen.push(ev); });
  try {
    const waiting = yourMac.requestMac('mac-laptop', 'act', { action: 'key', key: 'tab' }, { runId: 'run_9' }, 5_000);
    const stopped = [];
    const count = await yourMac.stopFromMac('mac-laptop', async (id) => { stopped.push(id); return true; });
    // run_1 looked at this Mac in an earlier test, so it is stopped too.
    assert.equal(count, 2);
    assert.deepEqual(stopped.sort(), ['run_1', 'run_9']);
    assert.match((await waiting).error, /Esc twice/);
    const next = await yourMac.requestMac('mac-laptop', 'look', {}, {}, 5_000);
    assert.equal(next.ok, false);
    assert.match(next.error, /pressed Esc twice/);
  } finally { off(); }
});

test('a Mac that goes offline is listed but not used', () => {
  online.shift()(); // the laptop's event stream closes
  const laptop = yourMac.listYourMacs().find((m) => m.deviceId === 'mac-laptop');
  assert.equal(laptop.online, false);
  assert.equal(laptop.ready, false);
  assert.throws(() => yourMac.resolveMac('laptop', null), /not online/);
});
