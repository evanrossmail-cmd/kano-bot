import { WebSocket } from 'ws';
import { getSetting, setSetting } from '../db.js';
import { integrationConfigured } from '../integrations.js';
import { log } from '../lib/log.js';
import { orgo, OrgoError, orgoSize } from '../orgo.js';
import type { Agent } from '../types.js';
import type { ComputerProvider, MachineStatus, Readiness, VncTransport } from './provider.js';

/**
 * Orgo's cloud computer (from the Grokbot clone), as an optional backend.
 * One paid VM; each agent gets one of its screens. Screens share a disk and a
 * root account, so they keep work tidy but isolate nothing.
 */
const MAX = 4;
const displayOf = (screen: string) => (screen === 'default' ? ':99' : `:${screen.replace('screen-', '')}`);
const work = (agent: Agent) => `/root/kano/work/${agent.id}`;
const profile = (agent: Agent) => `/root/kano/profiles/${agent.id}`;

function mapStatus(s: string, asleep: unknown): MachineStatus {
  if (asleep) return 'suspended';
  if (['running', 'creating', 'suspended', 'suspending', 'resuming', 'error'].includes(s)) return s as MachineStatus;
  if (s === 'frozen' || s === 'stopped') return 'stopped';
  return 'starting';
}

async function waitRunning(id: string, timeoutMs = 240_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await orgo.getComputer(id)).status === 'running') return;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error('Timed out waiting for the computer to start');
}

export const orgoProvider: ComputerProvider = {
  id: 'orgo',
  label: 'Orgo cloud computer',
  noun: 'cloud computer',
  billed: true,
  sleepVerb: 'Put to sleep',
  sleepNote: 'Asleep, it does not use compute time at Orgo. Open windows are kept.',

  maxScreens: () => MAX,
  resources: () => { const s = orgoSize(); return { cpus: s.cpu, memoryGb: s.ramGb, diskGb: null, resolution: s.resolution.replace(/x\d+$/, '') }; },

  async readiness(): Promise<Readiness> {
    if (await integrationConfigured('orgo')) return { ok: true };
    return { ok: false, title: 'Orgo is not set up', detail: 'Add an Orgo key under Settings → Platform, or use the Linux computer on this Mac instead, which needs no account.' };
  },

  async create(progress) {
    let workspaceId = getSetting<string>('orgo.workspaceId', '');
    if (!workspaceId) {
      const ws = await orgo.workspaces();
      const list = Array.isArray(ws) ? ws : ws.workspaces ?? ws.projects ?? [];
      if (!list.length) throw new Error('This Orgo key has no workspace to create a computer in.');
      workspaceId = list[0].id;
      setSetting('orgo.workspaceId', workspaceId);
    }
    progress('Asking Orgo for a computer…');
    const c = await orgo.createComputer('kanobot', `kanobot-computer-${getSetting('installId', 'default')}`, workspaceId);
    progress('Waiting for it to start…');
    await waitRunning(c.id);
    try { await orgo.bash(c.id, undefined, 'mkdir -p /root/kano/profiles /root/kano/work', 60); } catch { /* non-fatal */ }
    log.info('computer', `created Orgo computer ${c.id} (${orgoSize().ramGb} GB, ${orgoSize().cpu} vCPU)`);
    return c.id;
  },

  async status(id) {
    try { const c = await orgo.getComputer(id); return mapStatus(c.status, c.asleep); }
    catch (e) { if (e instanceof OrgoError && e.status === 404) return 'missing'; throw e; }
  },

  async wake(id, current) {
    if (current === 'suspended' || current === 'suspending') {
      for (let i = 0; i < 40 && (await orgo.getComputer(id)).status === 'suspending'; i++) await new Promise((res) => setTimeout(res, 3000));
      await orgo.resume(id);
    } else if (current === 'stopped' || current === 'error') {
      await orgo.start(id);
    }
    await waitRunning(id);
  },
  async sleep(id) { await orgo.suspend(id); },
  async remove() {
    return { deleted: false, note: 'It was removed from Kanto Bot only. Delete it in Orgo\'s dashboard to stop any charges.' };
  },

  async allocateScreen(id, taken, agent, anyLeased) {
    if (agent.isMain && !taken.has('default')) return 'default';
    const existing = await orgo.listScreens(id);
    const free = existing.find((s) => !taken.has(s.id) && (s.id !== 'default' || !anyLeased));
    if (free) return free.id;
    if (existing.length < MAX) return (await orgo.createScreen(id)).id;
    return null;
  },
  async ensureScreen(id, screen, agent) {
    try { await orgo.getScreen(id, screen); } catch { return false; }
    if (screen !== 'default') {
      // Orgo's extra screens start as a bare X display; give them the normal desktop (from the Grokbot clone).
      const d = displayOf(screen);
      const pid = `/tmp/kano-desktop-${d.slice(1)}.pid`;
      try {
        await orgo.bash(id, screen,
          `export DISPLAY=${d}; if [ -f ${pid} ] && kill -0 $(cat ${pid}) 2>/dev/null; then echo running; else ` +
          `(setsid nohup dbus-run-session -- xfdesktop --disable-wm-check >/tmp/kano-desktop-${d.slice(1)}.log 2>&1 < /dev/null & echo $! > ${pid}); sleep 2; echo started; fi`, 30);
      } catch { /* cosmetic */ }
    }
    try { await orgo.bash(id, screen, `mkdir -p ${work(agent)} ${profile(agent)}`, 30); } catch { /* best effort */ }
    return true;
  },
  async releaseScreen(id, screen, previous) {
    if (!previous) return;
    try { await orgo.bash(id, screen, `pkill -f "user-data-dir=${profile(previous)}" || true`, 20); } catch { /* best effort */ }
  },

  async screenshot(id, screen) {
    const shot = await orgo.screenshot(id, screen);
    return { base64: shot.image.replace(/^data:[^,]+,/, ''), mime: shot.mime_type ?? 'image/jpeg', width: shot.width, height: shot.height };
  },
  async click(id, screen, _agent, a) { await orgo.click(id, screen, a); },
  async drag(id, screen, _agent, a) { await orgo.drag(id, screen, a); },
  async scroll(id, screen, _agent, a) { await orgo.scroll(id, screen, a); },
  async type(id, screen, _agent, text) { await orgo.type(id, screen, text); },
  async key(id, screen, _agent, key) { await orgo.key(id, screen, key); },
  async shell(id, screen, agent, command, timeoutSeconds) {
    const r = await orgo.bash(id, screen, `mkdir -p ${work(agent)} && cd ${work(agent)} && ${command}`, timeoutSeconds);
    return { exit_code: r.exit_code, output: String(r.output ?? '') };
  },
  async openUrl(id, screen, agent, url) {
    const cmd = `export DISPLAY=${displayOf(screen)}; B=$(command -v google-chrome || command -v chromium || command -v chromium-browser || command -v firefox); [ -n "$B" ] || { echo "no browser installed"; exit 3; }; case "$B" in *firefox*) (setsid nohup "$B" --profile ${profile(agent)} ${JSON.stringify(url)} >/dev/null 2>&1 &) ;; *) (setsid nohup "$B" --user-data-dir=${profile(agent)} --no-first-run --no-default-browser-check ${JSON.stringify(url)} >/dev/null 2>&1 &) ;; esac; sleep 2; echo opened`;
    const r = await orgo.bash(id, screen, cmd, 40);
    return { exit_code: r.exit_code, output: String(r.output ?? '') };
  },
  workDir: (agent) => work(agent),

  async vnc(id, screen) {
    const { password } = await orgo.vncPassword(id);
    const url = `wss://www.orgo.ai/desktops/${id}/ws/websockify?token=${encodeURIComponent(password)}${screen !== 'default' ? `&screen=${encodeURIComponent(screen)}` : ''}`;
    return {
      password,
      connect: () => new Promise<VncTransport>((resolve, reject) => {
        const up = new WebSocket(url, ['binary']);
        up.once('error', reject);
        up.once('open', () => {
          up.off('error', reject);
          resolve({
            send: (b) => { if (up.readyState === WebSocket.OPEN) up.send(b); },
            onData: (cb) => { up.on('message', (d: Buffer) => cb(Buffer.from(d))); },
            onClose: (cb) => { up.on('close', (code, reason) => cb(`upstream ${code} ${reason}`)); up.on('error', (e) => cb(String(e))); },
            close: () => { try { up.close(); } catch { /* already closed */ } },
          });
        });
      }),
    };
  },
};
