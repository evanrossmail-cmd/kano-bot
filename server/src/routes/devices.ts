import { Hono } from 'hono';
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
