import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { paths } from '../config.js';
import { getSetting } from '../db.js';
import { log } from '../lib/log.js';
import type { Agent } from '../types.js';
import type { ComputerProvider, MachineStatus, Readiness, ShellResult, VncTransport } from './provider.js';

/**
 * The local computer: one Debian virtual machine on this Mac, run by Lima on
 * Apple's Virtualization framework (deploy/kano-vm.yaml).
 *
 * How agents are kept apart, and how far that goes:
 *   - every agent gets its own Linux user and its own desktop (an X display
 *     with VNC bound to the machine's loopback). Home folders are private to
 *     their user, so one agent cannot read another's files or browser profile.
 *     That is ordinary Unix separation inside ONE machine, not a separate VM.
 *   - agent users have no sudo, and a firewall inside the machine stops them
 *     reaching private address ranges, which includes this Mac and the home
 *     network. They do have the internet.
 *   - nothing from the Mac is mounted into the machine.
 *
 * Everything here goes through `limactl` with a private LIMA_HOME under
 * ~/.kanobot/vm, so it never touches other Lima machines you may have.
 */
const NAME = 'kanobot';
const HOST_PORT_BASE = 15900;
const GUEST_ADMIN_ONLY = ['sudo', '-n'];

function limactlPath(): string | null {
  const fromEnv = process.env.KANO_LIMACTL;
  const candidates = [fromEnv, '/opt/homebrew/bin/limactl', '/usr/local/bin/limactl', ...(process.env.PATH ?? '').split(':').map((d) => path.join(d, 'limactl'))].filter(Boolean) as string[];
  for (const c of candidates) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* next */ } }
  return null;
}

interface Out { code: number; stdout: Buffer; stderr: string }
function lima(args: string[], opts: { input?: string | Buffer; timeoutMs?: number; onLine?: (l: string) => void } = {}): Promise<Out> {
  const bin = limactlPath();
  if (!bin) return Promise.reject(new Error('Lima is not installed on this Mac.'));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env: { ...process.env, LIMA_HOME: paths.vmHome, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? '/usr/bin:/bin'}` }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    let size = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`The local computer did not answer within ${Math.round((opts.timeoutMs ?? 60_000) / 1000)} seconds.`)); }, opts.timeoutMs ?? 60_000);
    child.stdout.on('data', (b: Buffer) => { size += b.length; if (size < 40 * 1024 * 1024) out.push(b); });
    child.stderr.on('data', (b: Buffer) => {
      const s = b.toString();
      err = (err + s).slice(-8000);
      if (opts.onLine) for (const l of s.split('\n')) if (l.trim()) opts.onLine(l.trim());
    });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr: err }); });
    child.stdin.on('error', () => { /* the guest closed its input early */ });
    child.stdin.end(opts.input ?? '');
  });
}

/** Run a command inside the machine as its administrator (who has sudo). */
const guest = (argv: string[], opts: Parameters<typeof lima>[1] = {}) => lima(['shell', '--workdir', '/', NAME, '--', ...argv], opts);

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** The Linux user for an agent. Derived, so nothing about the agent's name ends up in the machine. */
export const agentKey = (agent: Agent) => crypto.createHash('sha256').update(agent.id).digest('hex').slice(0, 10);
const userOf = (agent: Agent) => `ka${agentKey(agent)}`;
const displayOf = (screen: string) => { const n = Number(screen); if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error(`Unknown desktop ${screen}`); return n; };

/** As the agent's own user, on its own display. No sudo, no access to other users' files. */
const asAgent = (agent: Agent, screen: string, argv: string[], opts: Parameters<typeof lima>[1] = {}) =>
  guest([...GUEST_ADMIN_ONLY, '-u', userOf(agent), '-H', 'env', `DISPLAY=:${displayOf(screen)}`, ...argv], opts);

async function must(p: Promise<Out>, what: string): Promise<Out> {
  const r = await p;
  if (r.code !== 0) throw new Error(`${what} failed on the local computer: ${(r.stderr || r.stdout.toString()).trim().split('\n').slice(-2).join(' ').slice(0, 300) || `exit ${r.code}`}`);
  return r;
}

const KEYS: Record<string, string> = {
  enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', del: 'Delete', space: 'space', insert: 'Insert',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right',
  pageup: 'Prior', pagedown: 'Next', home: 'Home', end: 'End', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', cmd: 'super', command: 'super', meta: 'super', super: 'super', win: 'super',
  plus: 'plus', minus: 'minus', period: 'period', comma: 'comma', slash: 'slash',
};
/** "ctrl+shift+t", "Enter" → what xdotool expects. Throws on anything that is not a plain key name. */
export function xdotoolKey(key: string): string {
  const parts = key.trim().split(/\s*\+\s*/).filter(Boolean);
  if (!parts.length || parts.length > 5) throw new Error(`"${key}" is not a key or key combination.`);
  return parts.map((p) => {
    const k = p.toLowerCase();
    if (KEYS[k]) return KEYS[k];
    if (/^f([1-9]|1[0-2])$/.test(k)) return k.toUpperCase();
    if (/^[a-z0-9]$/.test(k)) return k;
    if (/^[A-Za-z][A-Za-z0-9_]{1,24}$/.test(p)) return p; // an X keysym name such as "bracketleft"
    throw new Error(`"${p}" is not a key name. Use names like Enter, Tab, ctrl+l or F5.`);
  }).join('+');
}

const hostMemoryGb = () => Math.round(os.totalmem() / 1024 ** 3);
export const localSize = () => {
  const cpus = getSetting('computer.local.cpus', Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2))));
  const memoryGb = getSetting('computer.local.memoryGb', Math.min(8, Math.max(4, Math.floor(hostMemoryGb() / 4))));
  return { cpus, memoryGb, diskGb: getSetting('computer.local.diskGb', 30), resolution: getSetting('computer.local.resolution', '1280x800') };
};
/** What this Mac has, for the capacity note in Settings. */
export const hostCapacity = () => ({ cores: os.cpus().length, memoryGb: hostMemoryGb(), arch: os.arch(), macos: os.release() });

async function instance(): Promise<{ status: string; dir?: string } | null> {
  if (!limactlPath()) return null;
  const r = await lima(['list', '--json'], { timeoutMs: 20_000 });
  for (const line of r.stdout.toString().split('\n')) {
    if (!line.trim()) continue;
    try { const j = JSON.parse(line); if (j.name === NAME) return { status: String(j.status), dir: j.dir }; } catch { /* not JSON */ }
  }
  return null;
}

export const localProvider: ComputerProvider = {
  id: 'local',
  label: 'Linux computer on this Mac',
  noun: 'Linux computer',
  billed: false,
  sleepVerb: 'Shut down',
  sleepNote: 'Shutting it down frees its memory. Files are kept; open windows and programs are closed.',

  // Each desktop with a browser needs roughly 1.5 to 2 GB. One GB is left for the system.
  maxScreens: () => Math.min(4, Math.max(1, getSetting('computer.local.maxScreens', Math.max(1, Math.floor((localSize().memoryGb - 1) / 2))))),
  resources: () => localSize(),

  async readiness(): Promise<Readiness> {
    if (process.platform !== 'darwin') return { ok: false, title: 'The local computer needs macOS', detail: 'It uses Apple\'s Virtualization framework. On another system, use Orgo instead.' };
    if (!limactlPath()) return { ok: false, title: 'Lima is not installed', detail: 'The local computer is a Linux virtual machine run by Lima, a free open-source tool built on macOS\'s own virtualisation. Install it once in Terminal, then come back here.', command: 'brew install lima' };
    return { ok: true };
  },

  async create(progress) {
    const size = localSize();
    const template = path.join(paths.repo, 'deploy', 'kano-vm.yaml');
    fs.mkdirSync(paths.vmHome, { recursive: true, mode: 0o700 });
    if (!(await instance())) {
      progress('Downloading Debian and preparing the machine…');
      await must(lima(['create', `--name=${NAME}`, `--cpus=${size.cpus}`, `--memory=${size.memoryGb}`, `--disk=${size.diskGb}`, '--tty=false', template], { timeoutMs: 30 * 60_000, onLine: (l) => progress(tidy(l)) }), 'Creating the machine');
    }
    progress('Starting it and installing the desktop and browser. The first time takes a few minutes…');
    await must(lima(['start', '--tty=false', '--timeout', '40m', NAME], { timeoutMs: 45 * 60_000, onLine: (l) => progress(tidy(l)) }), 'Starting the machine');
    log.info('computer', `local computer ready (${size.cpus} CPUs, ${size.memoryGb} GB, ${size.diskGb} GB disk)`);
    return NAME;
  },

  async status(): Promise<MachineStatus> {
    const i = await instance();
    if (!i) return 'missing';
    if (i.status === 'Running') return 'running';
    if (i.status === 'Stopped') return 'stopped';
    return 'error';
  },

  async wake() {
    await must(lima(['start', '--tty=false', '--timeout', '10m', NAME], { timeoutMs: 11 * 60_000 }), 'Starting the machine');
  },
  async sleep() {
    await must(lima(['stop', NAME], { timeoutMs: 3 * 60_000 }), 'Shutting the machine down');
  },
  async remove() {
    await lima(['stop', '--force', NAME], { timeoutMs: 2 * 60_000 }).catch(() => {});
    await must(lima(['delete', '--force', NAME], { timeoutMs: 2 * 60_000 }), 'Deleting the machine');
    return { deleted: true, note: 'The machine and every file in it were deleted from this Mac.' };
  },

  async allocateScreen(_id, taken) {
    for (let n = 1; n <= this.maxScreens(); n++) if (!taken.has(String(n))) return String(n);
    return null;
  },
  async ensureScreen(_id, screen, agent) {
    const r = await must(guest([...GUEST_ADMIN_ONLY, '/usr/local/bin/kano-screen-up', String(displayOf(screen)), agentKey(agent), localSize().resolution], { timeoutMs: 60_000 }), 'Starting the desktop');
    return r.stdout.toString().trim() === userOf(agent);
  },
  async releaseScreen(_id, screen) {
    await guest([...GUEST_ADMIN_ONLY, '/usr/local/bin/kano-screen-down', String(displayOf(screen))], { timeoutMs: 30_000 }).catch(() => {});
  },

  async screenshot(_id, screen, agent) {
    const r = await must(asAgent(agent, screen, ['import', '-window', 'root', '-quality', '72', 'jpeg:-'], { timeoutMs: 30_000 }), 'Taking a screenshot');
    const [w, h] = localSize().resolution.split('x').map(Number);
    return { base64: r.stdout.toString('base64'), mime: 'image/jpeg', width: w, height: h };
  },
  async click(_id, screen, agent, a) {
    const btn = a.button === 'right' ? '3' : a.button === 'middle' ? '2' : '1';
    await must(asAgent(agent, screen, ['xdotool', 'mousemove', String(a.x), String(a.y), 'click', ...(a.double ? ['--repeat', '2', '--delay', '90'] : []), btn]), 'Clicking');
  },
  async drag(_id, screen, agent, a) {
    await must(asAgent(agent, screen, ['xdotool', 'mousemove', String(a.start_x), String(a.start_y), 'mousedown', '1', 'sleep', '0.15', 'mousemove', String(a.end_x), String(a.end_y), 'sleep', '0.15', 'mouseup', '1']), 'Dragging');
  },
  async scroll(_id, screen, agent, a) {
    await must(asAgent(agent, screen, ['xdotool', 'mousemove', String(a.x), String(a.y), 'click', '--repeat', String(a.amount), '--delay', '40', a.direction === 'up' ? '4' : '5']), 'Scrolling');
  },
  async type(_id, screen, agent, text) {
    // The text travels on standard input, never on a command line, so a secret is not visible in a process list.
    await must(asAgent(agent, screen, ['xdotool', 'type', '--delay', '10', '--file', '-'], { input: text, timeoutMs: 120_000 }), 'Typing');
  },
  async key(_id, screen, agent, key) {
    await must(asAgent(agent, screen, ['xdotool', 'key', xdotoolKey(key)]), 'Pressing a key');
  },
  async shell(_id, screen, agent, command, timeoutSeconds): Promise<ShellResult> {
    const script = `exec 2>&1\nmkdir -p "$HOME/work" && cd "$HOME/work" || exit 1\n${command}\n`;
    const r = await asAgent(agent, screen, ['timeout', '--signal=TERM', '--kill-after=5', String(timeoutSeconds), 'bash', '-l', '-s'], { input: script, timeoutMs: (timeoutSeconds + 30) * 1000 });
    const text = r.stdout.toString() || (r.code !== 0 ? r.stderr : '');
    return { exit_code: r.code, output: r.code === 124 ? `${text}\n(stopped after ${timeoutSeconds} seconds)` : text };
  },
  async openUrl(_id, screen, agent, url) {
    const script = `(setsid nohup chromium --user-data-dir="$HOME/browser" --no-first-run --no-default-browser-check --password-store=basic ${sq(url)} >/dev/null 2>&1 &)\nsleep 2\necho opened\n`;
    const r = await asAgent(agent, screen, ['bash', '-s'], { input: script, timeoutMs: 40_000 });
    return { exit_code: r.code, output: r.stdout.toString() || r.stderr };
  },
  workDir: (agent) => `/home/${userOf(agent)}/work`,

  async vnc(_id, screen) {
    const n = displayOf(screen);
    const r = await must(guest([...GUEST_ADMIN_ONLY, 'cat', `/etc/kano/vnc/${n}.pass`], { timeoutMs: 20_000 }), 'Reading the desktop key');
    return {
      password: r.stdout.toString().trim(),
      connect: () => new Promise<VncTransport>((resolve, reject) => {
        const sock = net.connect({ host: '127.0.0.1', port: HOST_PORT_BASE + n });
        sock.setNoDelay(true);
        sock.once('error', reject);
        sock.once('connect', () => {
          sock.off('error', reject);
          resolve({
            send: (b) => { if (!sock.destroyed) sock.write(b); },
            onData: (cb) => { sock.on('data', cb); },
            onClose: (cb) => { sock.on('close', () => cb('the desktop closed the connection')); sock.on('error', (e) => cb(String(e.message))); },
            close: () => sock.destroy(),
          });
        });
      }),
    };
  },
};

/** Lima logs `time=... level=info msg="..."`; show the message only. */
function tidy(line: string): string {
  const m = line.match(/msg="((?:[^"\\]|\\.)*)"/);
  return (m ? m[1].replace(/\\"/g, '"') : line).slice(0, 200);
}
