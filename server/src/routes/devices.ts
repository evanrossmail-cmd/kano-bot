import { Hono, type Context } from 'hono';
import { listAgents } from '../agents.js';
import { ensureMainChat } from '../chats.js';
import { startRun, stopRun } from '../runs.js';
import { deliverMacResult, forgetMac, listYourMacs, reportMacStatus, stopFromMac } from '../your-mac.js';
import { currentSessionHash, requireOwner } from '../auth.js';
import { db } from '../db.js';
import {
  createRemoteDevice,
  deleteRemoteDevice,
  getDevicesOverview,
  getRemoteDevice,
  getTailscaleStatus,
  pingRemoteDevice,
  sendDeviceHandoff,
  updateRemoteDevice,
} from '../devices.js';
import { hub } from '../lib/hub.js';
import { bad, body, fail, notFound, str, strList } from './util.js';

export const devicesApi = new Hono();
devicesApi.use('*', requireOwner);

devicesApi.get('/devices', async (c) => {
  const sid = currentSessionHash(c);
  return c.json(await getDevicesOverview(sid));
});

devicesApi.get('/devices/discover', async (c) => {
  return c.json(await getTailscaleStatus());
});

devicesApi.post('/devices', async (c) => {
  const b = await body(c);
  try {
    const dev = createRemoteDevice({
      name: str(b.name, 80),
      kind: (str(b.kind, 20) || 'mac') as any,
      host: str(b.host, 253),
      port: b.port !== undefined ? Number(b.port) : 22,
      username: str(b.username, 64),
      sshKeyPath: str(b.sshKeyPath, 300),
      workspacePath: str(b.workspacePath, 300),
      os: str(b.os, 60),
      tags: Array.isArray(b.tags) ? strList(b.tags, 12) : [],
      notes: str(b.notes, 500),
      allowShell: b.allowShell !== false,
      allowFiles: b.allowFiles !== false,
    });
    return c.json(dev, 201);
  } catch (e) {
    return fail(c, e, 400);
  }
});

devicesApi.patch('/devices/:id', async (c) => {
  const id = c.req.param('id');
  const b = await body(c);
  try {
    const dev = updateRemoteDevice(id, {
      ...(b.name !== undefined ? { name: str(b.name, 80) } : {}),
      ...(b.kind !== undefined ? { kind: str(b.kind, 20) as any } : {}),
      ...(b.host !== undefined ? { host: str(b.host, 253) } : {}),
      ...(b.port !== undefined ? { port: Number(b.port) } : {}),
      ...(b.username !== undefined ? { username: str(b.username, 64) } : {}),
      ...(b.sshKeyPath !== undefined ? { sshKeyPath: str(b.sshKeyPath, 300) } : {}),
      ...(b.workspacePath !== undefined ? { workspacePath: str(b.workspacePath, 300) } : {}),
      ...(b.os !== undefined ? { os: str(b.os, 60) } : {}),
      ...(Array.isArray(b.tags) ? { tags: strList(b.tags, 12) } : {}),
      ...(b.notes !== undefined ? { notes: str(b.notes, 500) } : {}),
      ...(b.allowShell !== undefined ? { allowShell: Boolean(b.allowShell) } : {}),
      ...(b.allowFiles !== undefined ? { allowFiles: Boolean(b.allowFiles) } : {}),
    });
    return dev ? c.json(dev) : notFound(c);
  } catch (e) {
    return fail(c, e, 400);
  }
});

devicesApi.delete('/devices/:id', (c) => {
  return deleteRemoteDevice(c.req.param('id')) ? c.json({ ok: true }) : notFound(c);
});

devicesApi.post('/devices/:id/ping', async (c) => {
  const dev = getRemoteDevice(c.req.param('id'));
  if (!dev) return notFound(c);
  const res = await pingRemoteDevice(dev);
  return c.json({ ...res, device: getRemoteDevice(dev.id) });
});

devicesApi.post('/devices/handoff', async (c) => {
  const b = await body(c);
  const action = str(b.action, 20);
  if (!['open_url', 'clipboard', 'notify'].includes(action)) {
    return bad(c, 'action must be open_url, clipboard, or notify');
  }
  try {
    const res = sendDeviceHandoff({
      target: str(b.target, 100) || 'active',
      action: action as 'open_url' | 'clipboard' | 'notify',
      url: str(b.url, 2000) || undefined,
      text: str(b.text, 20_000) || undefined,
      title: str(b.title, 160) || undefined,
      body: str(b.body, 2000) || undefined,
    });
    return c.json(res);
  } catch (e) {
    return fail(c, e, 400);
  }
});

devicesApi.delete('/devices/sessions/:id', (c) => {
  const id = c.req.param('id');
  const res = db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').run(id);
  if (res.changes > 0) hub.emit({ type: 'changed', what: 'devices' });
  return res.changes > 0 ? c.json({ ok: true }) : notFound(c);
});

// ---------- Your Mac: agents working on the owner's own Macs (your-mac.ts) ----------
const macDeviceId = (c: Context) => str(c.req.header('x-kano-device-id'), 80);

devicesApi.get('/your-mac', (c) => c.json({ macs: listYourMacs() }));

/** The Kano app on a Mac reports its switch, mode and permissions. */
devicesApi.post('/your-mac/status', async (c) => {
  const id = macDeviceId(c);
  if (!id) return bad(c, 'Missing X-Kano-Device-Id.');
  try { return c.json({ mac: reportMacStatus(id, await body(c)) }); }
  catch (e) { return fail(c, e, 400); }
});

/** A Mac answers a request it was sent. */
devicesApi.post('/your-mac/result', async (c) => {
  const id = macDeviceId(c);
  const b = await body(c);
  const requestId = str(b.id, 80);
  if (!id || !requestId) return bad(c, 'Missing device or request id.');
  return deliverMacResult(id, requestId, b) ? c.json({ ok: true }) : notFound(c);
});

/** Esc twice on a Mac. */
devicesApi.post('/your-mac/stop', async (c) => {
  const id = macDeviceId(c);
  if (!id) return bad(c, 'Missing X-Kano-Device-Id.');
  return c.json({ stopped: await stopFromMac(id, (runId) => stopRun(runId, 'stopped by you (Esc twice on your Mac)')) });
});

devicesApi.delete('/your-mac/:id', (c) => { forgetMac(c.req.param('id')); return c.json({ ok: true }); });

/** Push to talk: what the owner said on a Mac goes to an agent as a request to do it there. */
devicesApi.post('/your-mac/talk', async (c) => {
  const id = macDeviceId(c);
  const b = await body(c);
  const text = str(b.text, 4000).trim();
  if (!text) return bad(c, 'Nothing was heard.');
  const agents = listAgents();
  const agent = agents.find((a) => a.id === str(b.agentId, 40)) ?? agents.find((a) => a.isMain) ?? agents[0];
  if (!agent) return bad(c, 'There is no agent to talk to yet.');
  const macName = str(c.req.header('x-kano-device-name') ?? b.deviceName, 100) || 'this Mac';
  const ready = listYourMacs().find((m) => m.deviceId === id)?.ready ?? false;
  const chat = ensureMainChat(agent.id);
  try {
    const run = startRun({
      agentId: agent.id,
      chatId: chat.id,
      input: text,
      origin: 'chat',
      display: text,
      showInput: true,
      originDevice: macName,
      extraInstructions: ready
        ? `The owner said this out loud on their Mac "${macName}" with push to talk, and wants it done on that Mac. Use the your_mac_* tools with mac="${macName}": look first, then act one step at a time. When it is done, answer in one short sentence: it is shown next to your character on their screen.`
        : `The owner said this out loud on their Mac "${macName}" with push to talk. That Mac is not open to agents, so you cannot act on it; do what you can and answer in one short sentence.`,
    });
    return c.json({ runId: run.id, chatId: chat.id, agentId: agent.id }, 202);
  } catch (e) { return fail(c, e, 400); }
});
