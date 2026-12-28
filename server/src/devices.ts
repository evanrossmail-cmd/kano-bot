import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getAttachment, saveAttachmentBuffer } from './attachments.js';
import { appendRow, getChat } from './chats.js';
import { acquireInput, provider } from './computer.js';
import { config, paths } from './config.js';
import { db, now } from './db.js';
import { workspaceDir } from './hermes/profiles.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { notify } from './notifications.js';
import { YOUR_MAC_GUIDANCE, yourMacEverEnabled, yourMacPromptLine } from './your-mac.js';
import type {
  Agent,
  ConnectedClient,
  DeviceActionEvent,
  DevicesOverview,
  RemoteDevice,
  RemoteDeviceKind,
  RemoteDeviceStatus,
  TailscalePeer,
  TailscaleStatus,
} from './types.js';

const execFileAsync = promisify(execFile);

const MAX_REMOTE_OUTPUT_CHARS = 32_000;
const MAX_REMOTE_FILE_BYTES = 512 * 1024;
const ALLOWED_KINDS = new Set<RemoteDeviceKind>(['mac', 'linux', 'server', 'vps', 'windows', 'other']);

// ---------- live connected clients (SSE presence) ----------
const clients = new Map<string, ConnectedClient>();

export function detectPlatform(userAgent: string, explicit?: string): string {
  const e = (explicit ?? '').trim().toLowerCase();
  if (e === 'macos-app' || e === 'macos') return 'macOS App';
  if (e === 'ios-pwa' || e === 'ios') return 'iPhone / iPad';
  if (e === 'web') return 'Web Browser';
  if (e) return explicit!.trim().slice(0, 40);
  const ua = userAgent.toLowerCase();
  if (ua.includes('kanobot') || ua.includes('cfnetwork')) return 'macOS App';
  if (ua.includes('iphone')) return 'iPhone';
  if (ua.includes('ipad')) return 'iPad';
  if (ua.includes('android')) return 'Android';
  if (ua.includes('macintosh') || ua.includes('mac os')) return 'Mac Browser';
  if (ua.includes('windows')) return 'Windows Browser';
  if (ua.includes('linux')) return 'Linux Browser';
  return 'Browser';
}

/** What a signed-in session is called in Settings: "Safari on iPhone", not the browser's full identification string. */
export function sessionLabel(userAgent: string): string {
  const ua = userAgent.trim();
  if (!ua) return 'Unknown device';
  if (/CFNetwork|Kan(?:t)?oBot/i.test(ua)) return 'Kanto app';
  if (!/^Mozilla\//.test(ua)) return ua.slice(0, 60);
  const on = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /\bEdg/.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Version\/|Safari/.test(ua) ? 'Safari' : 'Browser';
  return on ? `${browser} on ${on}` : browser;
}

export function registerConnectedClient(info: {
  id: string;
  name?: string;
  platform?: string;
  userAgent?: string;
  activeChatId?: string | null;
}): () => void {
  const id = info.id.trim().slice(0, 80) || newId('cli');
  const ua = (info.userAgent ?? '').slice(0, 200);
  const platform = detectPlatform(ua, info.platform);
  const name = (info.name ?? '').trim().slice(0, 80) || platform;
  const ts = now();
  const prev = clients.get(id);
  const entry: ConnectedClient = {
    id,
    name,
    platform,
    userAgent: ua,
    activeChatId: info.activeChatId ?? prev?.activeChatId ?? null,
    connectedAt: prev?.connectedAt ?? ts,
    lastSeenAt: ts,
  };
  clients.set(id, entry);
  hub.emit({ type: 'changed', what: 'devices' });
  return () => {
    // A device that already reconnected has a newer entry, which stays.
    if (clients.get(id) === entry) {
      clients.delete(id);
      hub.emit({ type: 'changed', what: 'devices' });
    }
  };
}

export function touchConnectedClient(id: string, activeChatId?: string | null) {
  const cur = clients.get(id);
  if (!cur) return;
  cur.lastSeenAt = now();
  if (activeChatId !== undefined) cur.activeChatId = activeChatId;
}

export function listConnectedClients(): ConnectedClient[] {
  return [...clients.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

// ---------- remote SSH / Tailscale device registry ----------
function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : [];
  } catch {
    return [];
  }
}

function toRemoteDevice(r: any): RemoteDevice {
  return {
    id: r.id,
    name: r.name,
    kind: ALLOWED_KINDS.has(r.kind) ? r.kind : 'other',
    host: r.host,
    port: Number(r.port) || 22,
    username: r.username ?? '',
    sshKeyPath: r.ssh_key_path ?? '',
    workspacePath: r.workspace_path ?? '',
    os: r.os ?? '',
    tags: parseTags(r.tags),
    notes: r.notes ?? '',
    allowShell: Boolean(r.allow_shell),
    allowFiles: Boolean(r.allow_files),
    lastSeenAt: r.last_seen_at ?? null,
    lastStatus: (r.last_status as RemoteDeviceStatus) ?? 'unknown',
    lastError: r.last_error ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function validateDeviceHost(raw: string): string {
  const host = raw.trim().replace(/\.+$/, '');
  if (!host || host.length > 253) throw new Error('Device host is required.');
  if (/[\s/\\:@'"`$;&|<>(){}[\]!*?#]/.test(host) || host.startsWith('-')) {
    throw new Error('Device host must be a plain hostname, Tailscale DNS name, or IP address.');
  }
  return host;
}

export function validateSshUser(raw: string): string {
  const u = raw.trim();
  if (!u) return '';
  if (u.length > 64 || !/^[a-zA-Z0-9._-]+$/.test(u) || u.startsWith('-')) {
    throw new Error('SSH username contains invalid characters.');
  }
  return u;
}

export function listRemoteDevices(): RemoteDevice[] {
  return (db.prepare('SELECT * FROM remote_devices ORDER BY name COLLATE NOCASE ASC').all() as any[]).map(toRemoteDevice);
}

export function getRemoteDevice(id: string): RemoteDevice | null {
  const r = db.prepare('SELECT * FROM remote_devices WHERE id=?').get(id) as any;
  return r ? toRemoteDevice(r) : null;
}

export function findRemoteDevice(query: string): RemoteDevice | null {
  const q = query.trim();
  if (!q) return null;
  const byId = getRemoteDevice(q);
  if (byId) return byId;
  const all = listRemoteDevices();
  const low = q.toLowerCase();
  return (
    all.find((d) => d.name.toLowerCase() === low) ??
    all.find((d) => d.host.toLowerCase() === low) ??
    all.find((d) => d.name.toLowerCase().includes(low) || d.host.toLowerCase().includes(low)) ??
    null
  );
}

export function createRemoteDevice(input: {
  name: string;
  kind?: RemoteDeviceKind;
  host: string;
  port?: number;
  username?: string;
  sshKeyPath?: string;
  workspacePath?: string;
  os?: string;
  tags?: string[];
  notes?: string;
  allowShell?: boolean;
  allowFiles?: boolean;
}): RemoteDevice {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new Error('Device name is required.');
  const host = validateDeviceHost(input.host);
  const port = Math.min(65535, Math.max(1, Math.round(Number(input.port) || 22)));
  const username = validateSshUser(input.username ?? '');
  const kind: RemoteDeviceKind = input.kind && ALLOWED_KINDS.has(input.kind) ? input.kind : 'mac';
  const sshKeyPath = (input.sshKeyPath ?? '').trim().slice(0, 300);
  const workspacePath = (input.workspacePath ?? '').trim().slice(0, 300);
  const osName = (input.os ?? '').trim().slice(0, 60);
  const tags = (input.tags ?? []).map((t) => t.trim().slice(0, 32)).filter(Boolean).slice(0, 12);
  const notes = (input.notes ?? '').trim().slice(0, 500);
  const allowShell = input.allowShell !== false;
  const allowFiles = input.allowFiles !== false;
  const id = newId('dev');
  const ts = now();
  db.prepare(
    `INSERT INTO remote_devices(id,name,kind,host,port,username,ssh_key_path,workspace_path,os,tags,notes,allow_shell,allow_files,last_seen_at,last_status,last_error,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,'unknown',NULL,?,?)`,
  ).run(id, name, kind, host, port, username, sshKeyPath, workspacePath, osName, JSON.stringify(tags), notes, allowShell ? 1 : 0, allowFiles ? 1 : 0, ts, ts);
  hub.emit({ type: 'changed', what: 'devices' });
  return getRemoteDevice(id)!;
}

export function updateRemoteDevice(
  id: string,
  patch: Partial<{
    name: string;
    kind: RemoteDeviceKind;
    host: string;
    port: number;
    username: string;
    sshKeyPath: string;
    workspacePath: string;
    os: string;
    tags: string[];
    notes: string;
    allowShell: boolean;
    allowFiles: boolean;
  }>,
): RemoteDevice | null {
  const cur = getRemoteDevice(id);
  if (!cur) return null;
  const name = patch.name !== undefined ? patch.name.trim().slice(0, 80) : cur.name;
  if (!name) throw new Error('Device name is required.');
  const host = patch.host !== undefined ? validateDeviceHost(patch.host) : cur.host;
  const port = patch.port !== undefined ? Math.min(65535, Math.max(1, Math.round(Number(patch.port) || 22))) : cur.port;
  const username = patch.username !== undefined ? validateSshUser(patch.username) : cur.username;
  const kind = patch.kind && ALLOWED_KINDS.has(patch.kind) ? patch.kind : cur.kind;
  const sshKeyPath = patch.sshKeyPath !== undefined ? patch.sshKeyPath.trim().slice(0, 300) : cur.sshKeyPath;
  const workspacePath = patch.workspacePath !== undefined ? patch.workspacePath.trim().slice(0, 300) : cur.workspacePath;
  const osName = patch.os !== undefined ? patch.os.trim().slice(0, 60) : cur.os;
  const tags = patch.tags !== undefined ? patch.tags.map((t) => t.trim().slice(0, 32)).filter(Boolean).slice(0, 12) : cur.tags;
  const notes = patch.notes !== undefined ? patch.notes.trim().slice(0, 500) : cur.notes;
  const allowShell = patch.allowShell !== undefined ? patch.allowShell : cur.allowShell;
  const allowFiles = patch.allowFiles !== undefined ? patch.allowFiles : cur.allowFiles;
  db.prepare(
    `UPDATE remote_devices SET name=?, kind=?, host=?, port=?, username=?, ssh_key_path=?, workspace_path=?, os=?, tags=?, notes=?, allow_shell=?, allow_files=?, updated_at=? WHERE id=?`,
  ).run(name, kind, host, port, username, sshKeyPath, workspacePath, osName, JSON.stringify(tags), notes, allowShell ? 1 : 0, allowFiles ? 1 : 0, now(), id);
  hub.emit({ type: 'changed', what: 'devices' });
  return getRemoteDevice(id);
}

export function deleteRemoteDevice(id: string): boolean {
  const res = db.prepare('DELETE FROM remote_devices WHERE id=?').run(id);
  if (res.changes > 0) hub.emit({ type: 'changed', what: 'devices' });
  return res.changes > 0;
}

function recordDeviceProbe(id: string, status: RemoteDeviceStatus, error: string | null = null, detectedOs?: string) {
  const ts = now();
  // A device that did not answer was not seen: its last time stays as it was.
  db.prepare(`UPDATE remote_devices SET last_seen_at=CASE WHEN ?='offline' THEN last_seen_at ELSE ? END, last_status=?, last_error=?,
    os=CASE WHEN os='' THEN ? ELSE os END, updated_at=? WHERE id=?`)
    .run(status, ts, status, error, (detectedOs ?? '').slice(0, 60), ts, id);
  hub.emit({ type: 'changed', what: 'devices' });
}

// ---------- Tailscale status & auto-discovery ----------
function findTailscaleBinary(): string | null {
  const candidates = [
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/usr/bin/tailscale',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'tailscale';
}

export async function getTailscaleStatus(): Promise<TailscaleStatus> {
  const bin = findTailscaleBinary();
  if (!bin) {
    return { installed: false, running: false, backendState: 'NotInstalled', self: null, peers: [], error: 'Tailscale CLI not found' };
  }
  try {
    const { stdout } = await execFileAsync(bin, ['status', '--json'], { timeout: 6_000, maxBuffer: 2 * 1024 * 1024 });
    const data = JSON.parse(stdout || '{}');
    const pairedHosts = new Set(listRemoteDevices().map((d) => d.host.toLowerCase()));

    const parsePeer = (raw: any, isSelf: boolean): TailscalePeer => {
      const dnsName = String(raw?.DNSName ?? '').replace(/\.+$/, '');
      const hostname = String(raw?.HostName ?? dnsName.split('.')[0] ?? 'device');
      const ips: string[] = Array.isArray(raw?.TailscaleIPs) ? raw.TailscaleIPs.filter((x: any) => typeof x === 'string') : [];
      const alreadyPaired =
        (dnsName && pairedHosts.has(dnsName.toLowerCase())) ||
        ips.some((ip) => pairedHosts.has(ip.toLowerCase())) ||
        pairedHosts.has(hostname.toLowerCase());
      return {
        id: String(raw?.ID ?? dnsName ?? hostname),
        hostname,
        dnsName,
        ips,
        os: String(raw?.OS ?? ''),
        online: Boolean(raw?.Online ?? isSelf),
        active: Boolean(raw?.Active ?? false),
        isSelf,
        lastSeen: typeof raw?.LastSeen === 'string' && !raw.LastSeen.startsWith('0001-') ? raw.LastSeen : null,
        alreadyPaired,
      };
    };

    const selfPeer = data.Self ? parsePeer(data.Self, true) : null;
    const peersObj = data.Peer && typeof data.Peer === 'object' ? data.Peer : {};
    const peers: TailscalePeer[] = Object.values(peersObj)
      .map((p: any) => parsePeer(p, false))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.hostname.localeCompare(b.hostname));

    const backendState = String(data.BackendState ?? 'Unknown');
    return {
      installed: true,
      running: backendState === 'Running',
      backendState,
      self: selfPeer,
      peers,
      error: null,
    };
  } catch (e: any) {
    const msg = String(e?.stderr || e?.message || e).trim();
    const notInstalled = e?.code === 'ENOENT' || /not found/i.test(msg);
    return {
      installed: !notInstalled,
      running: false,
      backendState: notInstalled ? 'NotInstalled' : 'Error',
      self: null,
      peers: [],
      error: msg.slice(0, 300) || null,
    };
  }
}

// ---------- SSH / SCP cross-device operations ----------
function sshTarget(device: RemoteDevice): string {
  return device.username ? `${device.username}@${device.host}` : device.host;
}

function expandHome(p: string): string {
  if (!p) return '';
  return p.startsWith('~/') || p === '~' ? path.join(os.homedir(), p.slice(1)) : p;
}

function buildSshBaseArgs(device: RemoteDevice, forScp = false): string[] {
  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=8',
    '-o', 'ServerAliveInterval=10',
    '-o', 'ServerAliveCountMax=2',
    '-o', 'StrictHostKeyChecking=accept-new',
  ];
  if (device.port && device.port !== 22) {
    args.push(forScp ? '-P' : '-p', String(device.port));
  }
  if (device.sshKeyPath) {
    args.push('-i', expandHome(device.sshKeyPath));
  }
  return args;
}

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Quotes a path for a remote shell while letting a leading `~` or `~/` expand to
 * that machine's home folder. Fully quoting `~/projects` would make `cd` fail and
 * `mkdir -p` create a literal folder named `~`.
 */
export function remotePathQuote(p: string): string {
  if (p === '~') return '~';
  if (p.startsWith('~/')) return `~/${shellQuote(p.slice(2))}`;
  return shellQuote(p);
}

function classifySshError(stderr: string): RemoteDeviceStatus {
  if (/permission denied|publickey|authentication/i.test(stderr)) return 'auth_error';
  return 'offline';
}

export async function pingRemoteDevice(device: RemoteDevice): Promise<{
  ok: boolean;
  status: RemoteDeviceStatus;
  hostname?: string;
  os?: string;
  latencyMs: number;
  error?: string;
}> {
  const t0 = Date.now();
  const args = [...buildSshBaseArgs(device, false), sshTarget(device), 'uname -s -m && hostname'];
  try {
    const { stdout } = await execFileAsync('ssh', args, { timeout: 12_000, maxBuffer: 64 * 1024 });
    const lines = stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const detectedOs = lines[0] ?? '';
    const hostname = lines[1] ?? device.host;
    recordDeviceProbe(device.id, 'online', null, detectedOs);
    return { ok: true, status: 'online', hostname, os: detectedOs, latencyMs: Date.now() - t0 };
  } catch (e: any) {
    const stderr = String(e?.stderr || e?.message || e).trim().slice(0, 400);
    const status = classifySshError(stderr);
    recordDeviceProbe(device.id, status, stderr);
    return { ok: false, status, latencyMs: Date.now() - t0, error: stderr };
  }
}

export async function sshExecOnDevice(
  device: RemoteDevice,
  command: string,
  opts: { cwd?: string; timeoutSec?: number } = {},
): Promise<{
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
}> {
  if (!device.allowShell) {
    throw new Error(`Remote shell execution is disabled for device "${device.name}". Enable it in Settings → Devices.`);
  }
  const timeoutMs = Math.min(180_000, Math.max(3_000, (opts.timeoutSec ?? 45) * 1000));
  const workdir = (opts.cwd ?? device.workspacePath ?? '').trim();
  const remoteCmd = workdir ? `cd -- ${remotePathQuote(workdir)} && ${command}` : command;
  const args = [...buildSshBaseArgs(device, false), sshTarget(device), remoteCmd];
  const t0 = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync('ssh', args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
    recordDeviceProbe(device.id, 'online', null);
    const outClipped = stdout.length > MAX_REMOTE_OUTPUT_CHARS;
    const errClipped = stderr.length > MAX_REMOTE_OUTPUT_CHARS;
    return {
      ok: true,
      exitCode: 0,
      stdout: stdout.slice(0, MAX_REMOTE_OUTPUT_CHARS),
      stderr: stderr.slice(0, MAX_REMOTE_OUTPUT_CHARS),
      truncated: outClipped || errClipped,
      durationMs: Date.now() - t0,
    };
  } catch (e: any) {
    const stdout = String(e?.stdout ?? '');
    const late = e?.killed === true && e?.signal === 'SIGTERM' && e?.code == null;
    const stderr = `${String(e?.stderr || (late ? '' : e?.message) || '')}${late ? `\nStopped: it was still running after ${Math.round(timeoutMs / 1000)} seconds. Raise timeout_seconds (up to 180) or run it in the background.` : ''}`.trim();
    const exitCode = typeof e?.code === 'number' ? e.code : late ? 124 : 1;
    if (exitCode === 255) {
      recordDeviceProbe(device.id, classifySshError(stderr), stderr.slice(0, 400));
    } else {
      recordDeviceProbe(device.id, 'online', null);
    }
    return {
      ok: false,
      exitCode,
      stdout: stdout.slice(0, MAX_REMOTE_OUTPUT_CHARS),
      stderr: stderr.slice(0, MAX_REMOTE_OUTPUT_CHARS),
      truncated: stdout.length > MAX_REMOTE_OUTPUT_CHARS || stderr.length > MAX_REMOTE_OUTPUT_CHARS,
      durationMs: Date.now() - t0,
    };
  }
}

export async function readRemoteFile(
  device: RemoteDevice,
  filePath: string,
  maxBytes = MAX_REMOTE_FILE_BYTES,
): Promise<{ path: string; content: string; truncated: boolean; size: number }> {
  if (!device.allowFiles) {
    throw new Error(`Remote file access is disabled for device "${device.name}". Enable it in Settings → Devices.`);
  }
  const limit = Math.min(MAX_REMOTE_FILE_BYTES, Math.max(1024, maxBytes));
  const cmd = `p=${remotePathQuote(filePath)}; if [ ! -f "$p" ]; then echo "__KANO_MISSING__" >&2; exit 2; fi; wc -c < "$p"; head -c ${limit} -- "$p"`;
  const args = [...buildSshBaseArgs(device, false), sshTarget(device), cmd];
  const { stdout } = await execFileAsync('ssh', args, { timeout: 20_000, maxBuffer: limit + 4096 }).catch((e: any) => {
    // execFile's own message is the whole ssh command line, which tells nobody anything.
    const stderr = String(e?.stderr ?? '').trim();
    if (stderr.includes('__KANO_MISSING__')) throw new Error(`There is no file at ${filePath} on ${device.name}.`);
    if (e?.code === 255) recordDeviceProbe(device.id, classifySshError(stderr), stderr.slice(0, 400));
    throw new Error(stderr.slice(0, 400) || (e?.killed ? `${device.name} did not answer in time.` : `Could not read ${filePath} on ${device.name}.`));
  });
  recordDeviceProbe(device.id, 'online', null);
  const nl = stdout.indexOf('\n');
  const size = nl >= 0 ? Number(stdout.slice(0, nl).trim()) || 0 : stdout.length;
  const content = nl >= 0 ? stdout.slice(nl + 1) : stdout;
  return { path: filePath, content, truncated: size > limit, size };
}

export async function writeRemoteFile(
  device: RemoteDevice,
  filePath: string,
  content: string,
): Promise<{ path: string; bytes: number }> {
  if (!device.allowFiles) {
    throw new Error(`Remote file access is disabled for device "${device.name}". Enable it in Settings → Devices.`);
  }
  const buf = Buffer.from(content, 'utf8');
  if (buf.length > 5 * 1024 * 1024) throw new Error('File content exceeds 5 MB limit.');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-xfer-'));
  const tmpFile = path.join(tmpDir, 'payload');
  try {
    fs.writeFileSync(tmpFile, buf, { mode: 0o600 });
    // Ensure parent directory exists on remote before scp
    const dir = path.posix.dirname(filePath);
    if (dir && dir !== '.' && dir !== '/') {
      await execFileAsync('ssh', [...buildSshBaseArgs(device, false), sshTarget(device), `mkdir -p -- ${remotePathQuote(dir)}`], { timeout: 12_000 });
    }
    await execFileAsync('scp', [...buildSshBaseArgs(device, true), tmpFile, `${sshTarget(device)}:${filePath}`], { timeout: 30_000 });
    recordDeviceProbe(device.id, 'online', null);
    return { path: filePath, bytes: buf.length };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Copy a file across ANY two Kanto endpoints:
 * - "host:/path/to/file" (or "workspace:relative/path")
 * - "remote:<device-id-or-name>:/remote/path"
 * - "vm:/path/in/agents-computer"
 * - "attachment:<attachment-id>" (source only)
 * - "chat" (destination only: attaches file into current chat so owner can open on iPhone/Mac/Web)
 */
export async function transferFileAcrossDevices(opts: {
  source: string;
  destination: string;
  agent: Agent;
  chatId: string;
  fileName?: string;
}): Promise<{ ok: true; bytes: number; source: string; destination: string; attachmentId?: string; downloadUrl?: string }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-xfer-'));
  const stageFile = path.join(tmpDir, 'transfer.bin');
  let inferredName = opts.fileName?.trim() || '';

  const resolveHostPath = (rawPath: string): string => {
    const expanded = expandHome(rawPath.trim());
    if (opts.agent.execTarget === 'host') return path.resolve(expanded);
    if (opts.agent.execTarget === 'local') {
      const root = path.resolve(workspaceDir(opts.agent.profile));
      const abs = path.resolve(root, expanded);
      if (abs !== root && !abs.startsWith(root + path.sep)) {
        throw new Error(`Host path must be inside your workspace (${root}) unless agent has host access.`);
      }
      return abs;
    }
    // For remote-exec agents, still allow transferring into/out of the agent's own workspace directory
    const root = path.resolve(workspaceDir(opts.agent.profile));
    fs.mkdirSync(root, { recursive: true });
    const abs = path.resolve(root, rawPath.replace(/^\/+/, ''));
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      throw new Error(`Path must stay inside your workspace folder (${root}).`);
    }
    return abs;
  };

  try {
    // 1. Read source into stageFile
    if (opts.source.startsWith('attachment:')) {
      const attId = opts.source.slice('attachment:'.length).trim();
      const att = getAttachment(attId);
      if (!att || !fs.existsSync(att.path)) throw new Error(`Attachment "${attId}" not found.`);
      fs.copyFileSync(att.path, stageFile);
      inferredName = inferredName || att.name;
    } else if (opts.source.startsWith('workspace:')) {
      const rel = opts.source.slice('workspace:'.length).trim();
      const root = path.resolve(workspaceDir(opts.agent.profile));
      const abs = path.resolve(root, rel);
      if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Workspace path escaped workspace root.');
      fs.copyFileSync(abs, stageFile);
      inferredName = inferredName || path.basename(abs);
    } else if (opts.source.startsWith('host:')) {
      const abs = resolveHostPath(opts.source.slice('host:'.length));
      fs.copyFileSync(abs, stageFile);
      inferredName = inferredName || path.basename(abs);
    } else if (opts.source.startsWith('vm:')) {
      const vmPath = opts.source.slice('vm:'.length).trim();
      const grant = await acquireInput(opts.agent.id, null);
      const res = await provider().shell(grant.computerId, grant.screenId, grant.agent, `base64 -- ${remotePathQuote(vmPath)}`, 30);
      if (res.exit_code !== 0) throw new Error(`Failed reading VM file ${vmPath}: ${res.output}`);
      const buf = Buffer.from(String(res.output ?? '').replace(/\s+/g, ''), 'base64');
      fs.writeFileSync(stageFile, buf, { mode: 0o600 });
      inferredName = inferredName || path.posix.basename(vmPath);
    } else if (opts.source.startsWith('remote:')) {
      const rest = opts.source.slice('remote:'.length);
      const colon = rest.indexOf(':');
      if (colon <= 0) throw new Error('Remote source must be formatted as remote:<device-name-or-id>:/path/to/file');
      const devQuery = rest.slice(0, colon);
      const remotePath = rest.slice(colon + 1).trim();
      const dev = findRemoteDevice(devQuery);
      if (!dev) throw new Error(`Remote device "${devQuery}" not found. Check devices_list.`);
      if (!dev.allowFiles) throw new Error(`Remote file access is disabled for "${dev.name}".`);
      await execFileAsync('scp', [...buildSshBaseArgs(dev, true), `${sshTarget(dev)}:${remotePath}`, stageFile], { timeout: 60_000 });
      recordDeviceProbe(dev.id, 'online', null);
      inferredName = inferredName || path.posix.basename(remotePath);
    } else {
      throw new Error('Source must start with host:, workspace:, remote:<device>:, vm:, or attachment:');
    }

    const stat = fs.statSync(stageFile);
    if (stat.size > 20 * 1024 * 1024) throw new Error('Transfer exceeds 20 MB limit.');

    // 2. Write stageFile to destination
    if (opts.destination === 'chat' || opts.destination.startsWith('chat:')) {
      const name = opts.destination.startsWith('chat:') ? opts.destination.slice('chat:'.length).trim() || inferredName || 'file' : (inferredName || 'file');
      const buf = fs.readFileSync(stageFile);
      const att = saveAttachmentBuffer(opts.chatId, name, buf);
      if (getChat(opts.chatId)) {
        appendRow(opts.chatId, 'message', {
          type: 'message',
          role: 'assistant',
          text: `Shared file: **${att.name}** (${Math.max(1, Math.round(att.size / 1024))} KB)`,
          from: { kind: 'agent', id: opts.agent.id, name: opts.agent.name },
          attachments: [att],
        });
      }
      return { ok: true, bytes: stat.size, source: opts.source, destination: `chat:${att.name}`, attachmentId: att.id, downloadUrl: `/api/attachments/${att.id}` };
    }
    if (opts.destination.startsWith('workspace:')) {
      const rel = opts.destination.slice('workspace:'.length).trim();
      const root = path.resolve(workspaceDir(opts.agent.profile));
      const abs = path.resolve(root, rel);
      if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Workspace destination escaped workspace root.');
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.copyFileSync(stageFile, abs);
      return { ok: true, bytes: stat.size, source: opts.source, destination: opts.destination };
    }
    if (opts.destination.startsWith('host:')) {
      const abs = resolveHostPath(opts.destination.slice('host:'.length));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.copyFileSync(stageFile, abs);
      return { ok: true, bytes: stat.size, source: opts.source, destination: opts.destination };
    }
    if (opts.destination.startsWith('vm:')) {
      const vmPath = opts.destination.slice('vm:'.length).trim();
      const buf = fs.readFileSync(stageFile);
      if (buf.length > 4 * 1024 * 1024) throw new Error('Transfers into VM are limited to 4 MB.');
      const b64 = buf.toString('base64');
      const dir = path.posix.dirname(vmPath);
      const grant = await acquireInput(opts.agent.id, null);
      const res = await provider().shell(grant.computerId, grant.screenId, grant.agent, `mkdir -p -- ${remotePathQuote(dir)} && printf %s ${shellQuote(b64)} | base64 -d > ${remotePathQuote(vmPath)}`, 30);
      if (res.exit_code !== 0) throw new Error(`Failed writing VM file ${vmPath}: ${res.output}`);
      return { ok: true, bytes: stat.size, source: opts.source, destination: opts.destination };
    }
    if (opts.destination.startsWith('remote:')) {
      const rest = opts.destination.slice('remote:'.length);
      const colon = rest.indexOf(':');
      if (colon <= 0) throw new Error('Remote destination must be formatted as remote:<device-name-or-id>:/path/to/file');
      const devQuery = rest.slice(0, colon);
      const remotePath = rest.slice(colon + 1).trim();
      const dev = findRemoteDevice(devQuery);
      if (!dev) throw new Error(`Remote device "${devQuery}" not found. Check devices_list.`);
      if (!dev.allowFiles) throw new Error(`Remote file access is disabled for "${dev.name}".`);
      const dir = path.posix.dirname(remotePath);
      if (dir && dir !== '.' && dir !== '/') {
        await execFileAsync('ssh', [...buildSshBaseArgs(dev, false), sshTarget(dev), `mkdir -p -- ${remotePathQuote(dir)}`], { timeout: 12_000 });
      }
      await execFileAsync('scp', [...buildSshBaseArgs(dev, true), stageFile, `${sshTarget(dev)}:${remotePath}`], { timeout: 60_000 });
      recordDeviceProbe(dev.id, 'online', null);
      return { ok: true, bytes: stat.size, source: opts.source, destination: opts.destination };
    }
    throw new Error('Destination must be chat, host:, workspace:, remote:<device>:, or vm:');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------- client-targeted handoff actions ----------
export function sendDeviceHandoff(opts: {
  target?: string;
  action: 'open_url' | 'clipboard' | 'notify';
  url?: string;
  text?: string;
  title?: string;
  body?: string;
  chatId?: string | null;
  agentId?: string | null;
}): { delivered: boolean; event: DeviceActionEvent; matchedClients: ConnectedClient[] } {
  if (opts.action === 'open_url') {
    const raw = (opts.url ?? '').trim();
    let parsed: URL;
    try { parsed = new URL(raw); } catch { throw new Error('A valid http:// or https:// URL is required.'); }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Only http:// and https:// URLs can be handed off to devices.');
    }
  }
  if (opts.action === 'clipboard' && !(opts.text ?? '').trim()) {
    throw new Error('Clipboard handoff requires non-empty text.');
  }
  if (opts.action === 'notify' && !(opts.body ?? opts.title ?? opts.text ?? '').trim()) {
    throw new Error('Notification handoff requires a message.');
  }

  const online = listConnectedClients();
  const targetQuery = (opts.target ?? 'active').trim();
  const low = targetQuery.toLowerCase();
  let matched: ConnectedClient[] = [];
  if (!targetQuery || low === 'all' || low === '*') {
    matched = online;
  } else if (low === 'active') {
    matched = online.length ? [online[0]] : [];
  } else {
    matched = online.filter(
      (c) =>
        c.id.toLowerCase() === low ||
        c.name.toLowerCase().includes(low) ||
        c.platform.toLowerCase().includes(low),
    );
  }

  // A name that fits several devices goes to the one used most recently, and only that one is reported.
  if (low !== 'all' && low !== '*' && targetQuery) matched = matched.slice(0, 1);
  const single = matched.length === 1 ? matched[0] : null;
  const event: DeviceActionEvent = {
    id: newId('act'),
    targetDeviceId: single?.id ?? null,
    targetName: single ? single.name : (targetQuery && low !== 'active' && low !== 'all' ? targetQuery : null),
    action: opts.action,
    url: opts.url?.trim(),
    text: opts.text,
    title: opts.title?.trim(),
    body: opts.body?.trim() ?? opts.text?.trim(),
    chatId: opts.chatId ?? null,
    agentId: opts.agentId ?? null,
    createdAt: now(),
  };

  // Without a device to go to, an event with no target would act on every screen that is open. The notification below waits instead.
  if (matched.length) hub.emit({ type: 'device_action', action: event });

  if (opts.action === 'notify' || matched.length === 0) {
    const summary = opts.action === 'open_url'
      ? `Handoff link: ${opts.url}`
      : opts.action === 'clipboard'
        ? `Clipboard handoff ready (${(opts.text ?? '').slice(0, 60)})`
        : `${opts.title ? `${opts.title}: ` : ''}${opts.body ?? opts.text ?? ''}`;
    notify({ kind: 'system', text: summary.slice(0, 300), agentId: opts.agentId ?? null, chatId: opts.chatId ?? null });
  }

  return { delivered: matched.length > 0, event, matchedClients: matched };
}

// ---------- overview & agent system-prompt summary ----------
export async function getDevicesOverview(currentSessionId?: string | null): Promise<DevicesOverview> {
  const tailscale = await getTailscaleStatus();
  const sessions = (db.prepare('SELECT token_hash, label, created_at, expires_at FROM auth_sessions WHERE expires_at > ? ORDER BY created_at DESC LIMIT 30').all(now()) as any[]).map((r) => ({
    id: r.token_hash,
    label: sessionLabel(r.label ?? ''),
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    current: Boolean(currentSessionId && r.token_hash === currentSessionId),
  }));
  let user = '';
  try { user = os.userInfo().username; } catch { user = process.env.USER || ''; }
  return {
    host: {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      user,
      home: paths.home,
      publicUrl: config.publicUrl || null,
    },
    tailscale,
    clients: listConnectedClients(),
    remoteDevices: listRemoteDevices(),
    sessions,
  };
}

const DEVICE_TOOLS_GUIDANCE = [
  'Cross-device tools: devices_list (inspect host, online clients, paired SSH/Tailscale devices, and optional Tailscale discovery), device_exec (run commands on a paired remote machine over SSH), device_read_file / device_write_file (read/edit files on a paired remote machine), device_transfer_file (move files directly between host:, workspace:, remote:<device>:, vm:, attachment:<id>, and chat), device_handoff (open a URL, copy text to clipboard, or notify the owner\'s active or named connected device).',
  'Cross-device posture: Be proactive and willing to work across devices! When the owner asks to check, build, grab a file, open a link, or run something on another Mac, server, VM, or phone, use these tools directly instead of declining. If a target machine is not paired yet, call devices_list(discover=true) to check Tailscale and tell the owner they can pair it with one click in Settings → Devices.',
];
const pairedLine = (d: RemoteDevice, withStatus: boolean) => {
  const caps = [d.allowShell ? 'shell' : null, d.allowFiles ? 'files' : null].filter(Boolean).join('+') || 'read-only';
  return `- ${d.name} (id:${d.id}, kind:${d.kind}, host:${d.username ? `${d.username}@` : ''}${d.host}:${d.port}, ${withStatus ? `status:${d.lastStatus}, ` : ''}perms:${caps}${d.workspacePath ? `, workspace:${d.workspacePath}` : ''}${d.notes ? `, note:${d.notes}` : ''})`;
};
const NO_PAIRED = 'Paired remote machines (SSH / Tailscale): none registered yet (owner can add or auto-discover Tailscale peers in Settings → Devices).';
const onlineLine = (clients: ConnectedClient[]) => clients.length
  ? `Online connected client devices: ${clients.map((c) => `${c.name} [${c.platform}] (id:${c.id})`).join(', ')}`
  : 'Online connected client devices: none currently streaming live';

/** Everything about devices in one block: the whole picture as of this moment. */
export function devicesPromptSummary(originDevice?: string | null): string {
  const remoteDevices = listRemoteDevices();
  const lines: string[] = ['<devices>', `Kanto host machine: ${os.hostname()} (${os.platform()}/${os.arch()})`];
  if (originDevice) lines.push(`Current message came from: ${originDevice}`);
  lines.push(onlineLine(listConnectedClients()));
  if (remoteDevices.length) {
    lines.push('Paired remote machines (SSH / Tailscale):');
    for (const d of remoteDevices) lines.push(pairedLine(d, true));
  } else lines.push(NO_PAIRED);
  const macs = yourMacPromptLine();
  if (macs) lines.push(macs);
  if (yourMacEverEnabled()) lines.push(YOUR_MAC_GUIDANCE);
  lines.push(...DEVICE_TOOLS_GUIDANCE, '</devices>');
  return lines.join('\n');
}

/**
 * The same picture split by how often it changes. The stable part (host, paired machines, guidance) changes
 * only when the owner edits devices, so it can sit in the agent's cached instructions; the live part (who
 * is online, which device sent this message, each machine's last status) goes with each message.
 */
export function devicesPromptParts(originDevice?: string | null): { stable: string; live: string } {
  const remoteDevices = listRemoteDevices();
  const stable = ['<devices>', `Kanto host machine: ${os.hostname()} (${os.platform()}/${os.arch()})`];
  if (remoteDevices.length) {
    stable.push('Paired remote machines (SSH / Tailscale):');
    for (const d of remoteDevices) stable.push(pairedLine(d, false));
  } else stable.push(NO_PAIRED);
  if (yourMacEverEnabled()) stable.push(YOUR_MAC_GUIDANCE);
  stable.push(...DEVICE_TOOLS_GUIDANCE, '</devices>');
  const live: string[] = [];
  if (originDevice) live.push(`Current message came from: ${originDevice}`);
  live.push(onlineLine(listConnectedClients()));
  if (remoteDevices.length) live.push(`Paired machine status: ${remoteDevices.map((d) => `${d.name} ${d.lastStatus}`).join(', ')}`);
  const macs = yourMacPromptLine();
  if (macs) live.push(macs);
  return { stable: stable.join('\n'), live: live.join('\n') };
}
