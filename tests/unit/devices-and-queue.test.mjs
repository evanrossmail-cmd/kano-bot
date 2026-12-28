import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanobot-devices-queue-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const { db, now } = await import('../../server/src/db.ts');
const { hub } = await import('../../server/src/lib/hub.ts');
const queue = await import('../../server/src/prompt-queue.ts');
const devices = await import('../../server/src/devices.ts');
const policy = await import('../../server/src/policy.ts');
const vault = await import('../../server/src/vault.ts');
const secretHttp = await import('../../server/src/secret-http.ts');
await import('../../server/src/bridge/tools-devices.ts');
const registry = await import('../../server/src/bridge/registry.ts');

function seedAgentAndChat() {
  const ts = now();
  db.prepare(
    `INSERT INTO agents(id,profile,name,role,description,avatar_shape,avatar_color,is_main,pinned,sort,provider,model,effort,exec_target,voice,voice_speed,voice_language,status,bridge_token_hash,created_at,updated_at)
     VALUES ('ag_dev','kanodev','Dev','assistant','','orb','ink',1,1,0,'custom','test','low','host','alloy',1.0,'en','ready','hash',?,?)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO chats(id,agent_id,kind,title,hermes_session_id,unread,archived,created_at,updated_at)
     VALUES ('chat_dev','ag_dev','main','Main','sess_dev',0,0,?,?)`,
  ).run(ts, ts);
}

seedAgentAndChat();

test('prompt queue supports enqueue, update, arm, remove, clear, and SSE emission', () => {
  const events = [];
  const off = hub.subscribe((ev) => {
    if (ev.type === 'queue') events.push(ev);
  });
  try {
    // Idle chat -> staged (autoSend = false)
    const first = queue.enqueuePrompt('chat_dev', {
      agentId: 'ag_dev',
      text: 'First queued task',
      originDevice: 'MacBook Pro',
    });
    assert.equal(first.autoSend, false);
    assert.equal(first.originDevice, 'MacBook Pro');
    assert.equal(queue.listQueuedPrompts('chat_dev').length, 1);
    assert.equal(events.at(-1)?.chatId, 'chat_dev');
    assert.equal(events.at(-1)?.items.length, 1);

    // Update text
    const updated = queue.updateQueuedPrompt('chat_dev', first.id, { text: 'Updated queued task' });
    assert.equal(updated?.text, 'Updated queued task');

    // Enqueue second with explicit autoSend
    const second = queue.enqueuePrompt('chat_dev', {
      agentId: 'ag_dev',
      text: 'Second queued task',
      autoSend: true,
    });
    assert.equal(second.autoSend, true);

    // Arm all staged items
    queue.armQueuedPrompts('chat_dev');
    const armed = queue.listQueuedPrompts('chat_dev');
    assert.equal(armed.length, 2);
    assert.equal(armed.every((i) => i.autoSend), true);

    // Remove first
    assert.equal(queue.removeQueuedPrompt('chat_dev', first.id), true);
    assert.equal(queue.listQueuedPrompts('chat_dev').length, 1);
    assert.equal(queue.listQueuedPrompts('chat_dev')[0].id, second.id);

    // Clear all
    assert.equal(queue.clearQueuedPrompts('chat_dev'), 1);
    assert.equal(queue.listQueuedPrompts('chat_dev').length, 0);
  } finally {
    off();
  }
});

test('prompt queue defaults autoSend=true when chat has an active run', () => {
  const ts = now();
  db.prepare(
    `INSERT INTO runs(id,agent_id,chat_id,session_id,origin,status,input,root_run_id,queued_at)
     VALUES ('run_active_1','ag_dev','chat_dev','sess_dev','owner','running','hello','run_active_1',?)`,
  ).run(ts);
  try {
    const item = queue.enqueuePrompt('chat_dev', {
      agentId: 'ag_dev',
      text: 'Run right after active run',
    });
    assert.equal(item.autoSend, true);
    queue.clearQueuedPrompts('chat_dev');
  } finally {
    db.prepare(`DELETE FROM runs WHERE id='run_active_1'`).run();
  }
});

test('a queued prompt whose send fails is put back exactly where it was', async () => {
  const ts = now();
  db.prepare(
    `INSERT INTO chats(id,agent_id,kind,title,peer_agent_id,hermes_session_id,unread,archived,created_at,updated_at)
     VALUES ('chat_team_q','ag_dev','team','Dev and Dev','ag_dev','sess_team_q',0,0,?,?)`,
  ).run(ts, ts);
  try {
    const first = queue.enqueuePrompt('chat_team_q', { text: 'first', autoSend: true });
    const second = queue.enqueuePrompt('chat_team_q', { text: 'second', autoSend: false });
    // Sending into a team chat is refused, so the dispatch must fail without losing the prompt.
    await assert.rejects(() => queue.dispatchQueuedPrompt('chat_team_q', first.id), /between the two agents/);
    const after = queue.listQueuedPrompts('chat_team_q');
    assert.deepEqual(after.map((i) => [i.id, i.text, i.autoSend]), [[first.id, 'first', true], [second.id, 'second', false]]);
    // A drain after a finished run fails the same way and still keeps it.
    assert.equal(await queue.drainNextQueuedPrompt('chat_team_q'), false);
    assert.equal(queue.listQueuedPrompts('chat_team_q').length, 2);
    // Nothing to dispatch is a clean no-op.
    assert.deepEqual(await queue.dispatchQueuedPrompt('chat_team_q', 'pq_missing'), { dispatched: null, runs: [] });
  } finally {
    db.prepare(`DELETE FROM chats WHERE id='chat_team_q'`).run();
  }
});

test('remote paths keep a leading ~ expandable and everything else quoted', () => {
  assert.equal(devices.remotePathQuote('~'), '~');
  assert.equal(devices.remotePathQuote('~/projects'), `~/'projects'`);
  assert.equal(devices.remotePathQuote("~/it's here"), `~/'it'\\''s here'`);
  assert.equal(devices.remotePathQuote('/tmp/a b'), `'/tmp/a b'`);
  assert.equal(devices.remotePathQuote('~other/x'), `'~other/x'`);
  assert.equal(devices.remotePathQuote('$(reboot)'), `'$(reboot)'`);
});

test('device_exec asks before a command that could wipe or stop the paired machine', () => {
  const tool = registry.getTool('device_exec');
  assert.ok(tool?.policy);
  assert.equal(tool.policy({ device: 'x', command: 'ls -la', timeout_seconds: 45 }).risk, 'internal');
  assert.equal(tool.policy({ device: 'x', command: 'sudo rm -rf / ', timeout_seconds: 45 }).risk, 'destructive');
  assert.equal(tool.policy({ device: 'x', command: 'sudo shutdown -h now', timeout_seconds: 45 }).risk, 'destructive');
});

test('remote device CRUD, lookup, and strict SSH input validation', () => {
  const dev = devices.createRemoteDevice({
    name: 'Evan MacBook Pro',
    kind: 'mac',
    host: 'evan-mbp.tailnet.ts.net',
    port: 22,
    username: 'evan',
    workspacePath: '~/projects',
    tags: ['laptop', 'xcode'],
    notes: 'Primary dev laptop',
  });
  assert.equal(dev.name, 'Evan MacBook Pro');
  assert.equal(dev.host, 'evan-mbp.tailnet.ts.net');
  assert.equal(dev.allowShell, true);
  assert.equal(dev.allowFiles, true);

  assert.equal(devices.findRemoteDevice(dev.id)?.id, dev.id);
  assert.equal(devices.findRemoteDevice('evan macbook pro')?.id, dev.id);
  assert.equal(devices.findRemoteDevice('macbook')?.id, dev.id);
  assert.equal(devices.findRemoteDevice('evan-mbp.tailnet.ts.net')?.id, dev.id);

  const patched = devices.updateRemoteDevice(dev.id, { allowShell: false, notes: 'Read-only files' });
  assert.equal(patched?.allowShell, false);
  assert.equal(patched?.allowFiles, true);
  assert.equal(patched?.notes, 'Read-only files');

  // Validation rejects unsafe hosts/usernames and clamps extreme ports
  assert.throws(() => devices.createRemoteDevice({ name: 'Bad', host: '-oProxyCommand=evil' }), /hostname|host/i);
  assert.throws(() => devices.createRemoteDevice({ name: 'Bad', host: 'host;rm -rf /' }), /hostname|host/i);
  assert.throws(() => devices.createRemoteDevice({ name: 'Bad', host: 'ok.ts.net', username: '-bad' }), /username/i);

  const clamped = devices.createRemoteDevice({ name: 'HighPort', host: 'ok.ts.net', port: 99999 });
  assert.equal(clamped.port, 65535);
  devices.deleteRemoteDevice(clamped.id);

  assert.equal(devices.deleteRemoteDevice(dev.id), true);
  assert.equal(devices.getRemoteDevice(dev.id), null);
});

test('connected client presence, targeted handoff, and devicesPromptSummary', () => {
  const received = [];
  const off = hub.subscribe((ev) => {
    if (ev.type === 'device_action') received.push(ev.action);
  });
  const unregister = devices.registerConnectedClient({
    id: 'mac-client-1',
    name: 'Evan MacBook App',
    platform: 'macos-app',
    userAgent: 'KantoDesktop/1.0',
  });
  const dev = devices.createRemoteDevice({
    name: 'GPU Box',
    kind: 'linux',
    host: 'gpu.tailnet.ts.net',
    username: 'evan',
  });
  try {
    const clients = devices.listConnectedClients();
    assert.ok(clients.some((c) => c.id === 'mac-client-1' && c.name === 'Evan MacBook App'));

    const res = devices.sendDeviceHandoff({
      target: 'MacBook',
      action: 'open_url',
      url: 'https://example.com/report',
      title: 'Daily Report',
    });
    assert.equal(res.delivered, true);
    assert.equal(res.matchedClients[0]?.id, 'mac-client-1');
    assert.equal(received.length, 1);
    assert.equal(received[0].targetDeviceId, 'mac-client-1');
    assert.equal(received[0].url, 'https://example.com/report');

    // Reject unsafe URL schemes
    assert.throws(
      () => devices.sendDeviceHandoff({ target: 'active', action: 'open_url', url: 'javascript:alert(1)' }),
      /http:\/\/ and https:\/\//,
    );

    // Prompt summary includes host, client, paired remote device, and origin
    const summary = devices.devicesPromptSummary('iPhone (Web)');
    assert.match(summary, /<devices>/);
    assert.match(summary, /Current message came from: iPhone \(Web\)/);
    assert.match(summary, /Evan MacBook App/);
    assert.match(summary, /GPU Box/);
  } finally {
    unregister();
    off();
    devices.deleteRemoteDevice(dev.id);
  }
});

test('cross-device bridge tools are registered and mapped to expected policy categories', () => {
  const expectedTools = [
    'devices_list',
    'device_exec',
    'device_read_file',
    'device_write_file',
    'device_transfer_file',
    'device_handoff',
  ];
  const all = registry.allTools();
  for (const name of expectedTools) {
    assert.ok(all.some((t) => t.name === name), `missing bridge tool ${name}`);
  }
  assert.equal(policy.toolCategory('device_exec'), 'terminal');
  assert.equal(policy.toolCategory('device_read_file'), 'files');
  assert.equal(policy.toolCategory('device_write_file'), 'files');
  assert.equal(policy.toolCategory('device_transfer_file'), 'files');
  assert.equal(policy.toolCategory('device_handoff'), 'computer');
  assert.equal(policy.toolCategory('devices_list'), 'computer');
});

test('secret-http allows Tailscale CGNAT IPs only for explicitly allowed .ts.net hosts', async () => {
  await vault.createSecret({
    name: 'Tailscale Homelab Token',
    service: 'Homelab',
    kind: 'token',
    allowedHosts: ['nas.tailnet.ts.net', 'public.example.com'],
    value: 'ts_secret_value_123456',
    agentIds: ['ag_dev'],
  });

  // Public domain resolving to CGNAT 100.64.x.x is still blocked!
  await assert.rejects(
    () => secretHttp.executeSecretHttpRequest(
      { id: 'ag_dev' },
      { secret: 'Tailscale Homelab Token', url: 'https://public.example.com/api', method: 'GET', authMode: 'bearer' },
      {
        lookupImpl: async () => [{ address: '100.64.12.34' }],
        fetchImpl: async () => new Response('nope', { status: 200 }),
      },
    ),
    /private|loopback/i,
  );

  // Explicitly allowed .ts.net host resolving to Tailscale CGNAT 100.64.x.x succeeds!
  const okRes = await secretHttp.executeSecretHttpRequest(
    { id: 'ag_dev' },
    { secret: 'Tailscale Homelab Token', url: 'https://nas.tailnet.ts.net/api/status', method: 'GET', authMode: 'bearer' },
    {
      lookupImpl: async () => [{ address: '100.64.12.34' }],
      fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
    },
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.ok, true);

  // Even a .ts.net host resolving to 127.0.0.1 is STILL blocked!
  await assert.rejects(
    () => secretHttp.executeSecretHttpRequest(
      { id: 'ag_dev' },
      { secret: 'Tailscale Homelab Token', url: 'https://nas.tailnet.ts.net/api/status', method: 'GET', authMode: 'bearer' },
      {
        lookupImpl: async () => [{ address: '127.0.0.1' }],
        fetchImpl: async () => new Response('nope', { status: 200 }),
      },
    ),
    /private|loopback/i,
  );
});

test('getDevicesOverview and devicesApi list active auth_sessions by token_hash and support revocation', async () => {
  const { createHash } = await import('node:crypto');
  const { devicesApi } = await import('../../server/src/routes/devices.ts');
  const ts = now();
  const currentToken = 'test-session-token-current';
  const currentHash = createHash('sha256').update(currentToken).digest('hex');
  const otherHash = createHash('sha256').update('test-session-token-other').digest('hex');
  const expiredHash = createHash('sha256').update('test-session-token-expired').digest('hex');

  db.prepare('INSERT INTO auth_sessions(token_hash,label,created_at,last_seen_at,expires_at) VALUES (?,?,?,?,?)')
    .run(currentHash, 'MacBook Air', ts - 1000, ts, ts + 60_000);
  db.prepare('INSERT INTO auth_sessions(token_hash,label,created_at,last_seen_at,expires_at) VALUES (?,?,?,?,?)')
    .run(otherHash, 'iPhone Safari', ts - 2000, ts, ts + 60_000);
  db.prepare('INSERT INTO auth_sessions(token_hash,label,created_at,last_seen_at,expires_at) VALUES (?,?,?,?,?)')
    .run(expiredHash, 'Old Browser', ts - 5000, ts - 4000, ts - 1000);

  try {
    const getRes = await devicesApi.request(
      new Request('http://127.0.0.1/devices', {
        method: 'GET',
        headers: { cookie: `kano_session=${currentToken}` },
      }),
    );
    assert.equal(getRes.status, 200);
    const overview = await getRes.json();
    assert.ok(overview.host.hostname);
    assert.equal(overview.sessions.length, 2);
    assert.deepEqual(
      overview.sessions.map((s) => ({ id: s.id, label: s.label, current: s.current })),
      [
        { id: currentHash, label: 'MacBook Air', current: true },
        { id: otherHash, label: 'iPhone Safari', current: false },
      ],
    );

    const { onSessionEnd } = await import('../../server/src/auth.ts');
    let closed = 0, mine = 0;
    onSessionEnd(otherHash, () => closed++);
    const off = onSessionEnd(currentHash, () => mine++);
    const delRes = await devicesApi.request(
      new Request(`http://127.0.0.1/devices/sessions/${otherHash}`, {
        method: 'DELETE',
        headers: { cookie: `kano_session=${currentToken}` },
      }),
    );
    assert.equal(delRes.status, 200);
    assert.equal(closed, 1, 'a removed device loses its open streams and terminals at once');

    assert.equal(mine, 0);
    off();
    const after = await devices.getDevicesOverview(currentHash);
    assert.deepEqual(after.sessions.map((s) => s.id), [currentHash]);
  } finally {
    db.prepare('DELETE FROM auth_sessions WHERE token_hash IN (?,?,?)').run(currentHash, otherHash, expiredHash);
  }
});


test('a device that disconnects is no longer listed as online, however long it was connected', () => {
  const id = 'phone-presence';
  const online = () => devices.listConnectedClients().some((c) => c.id === id);
  const first = devices.registerConnectedClient({ id, platform: 'ios' });
  devices.touchConnectedClient(id); // the 20-second heartbeat
  const second = devices.registerConnectedClient({ id, platform: 'ios' }); // reconnected before the old stream closed
  first();
  assert.equal(online(), true);
  devices.touchConnectedClient(id);
  second();
  assert.equal(online(), false);
});
