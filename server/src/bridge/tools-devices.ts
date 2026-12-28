import os from 'node:os';
import { z } from 'zod';
import { computerState } from '../computer.js';
import {
  findRemoteDevice,
  getTailscaleStatus,
  listConnectedClients,
  listRemoteDevices,
  pingRemoteDevice,
  readRemoteFile,
  sendDeviceHandoff,
  sshExecOnDevice,
  transferFileAcrossDevices,
  writeRemoteFile,
} from '../devices.js';
import { recordChange } from '../history.js';
import { DESTRUCTIVE_COMMAND, type ToolPolicy } from '../policy.js';
import { defineTool } from './registry.js';
import { plural } from '../activity.js';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

defineTool({
  name: 'devices_list',
  description:
    'List all available devices and execution targets across the owner\'s setup: the Kanto host machine, the Agents\' Computer VM, '
    + 'all paired remote SSH/Tailscale machines, and all currently connected live clients (MacBook app, iPhone, Web browsers). '
    + 'Set discover=true to also query Tailscale for online peers on the tailnet.',
  schema: z.object({
    discover: z.boolean().default(false).describe('Also run Tailscale discovery to find online machines on the tailnet'),
    ping: z.boolean().default(false).describe('Probe SSH connectivity on paired remote devices'),
  }),
  activity: (a) => ({ kind: 'working', text: a.discover ? 'Discovering devices on Tailscale' : 'Checking connected devices' }),
  handler: async (a) => {
    const remote = listRemoteDevices();
    if (a.ping) {
      await Promise.all(remote.map((d) => pingRemoteDevice(d).catch(() => null)));
    }
    const updatedRemote = listRemoteDevices();
    const tailscale = a.discover ? await getTailscaleStatus() : null;
    const comp = await computerState().catch(() => null);
    return {
      result: {
        host: { hostname: os.hostname(), platform: os.platform(), arch: os.arch(), user: os.userInfo().username },
        computer_vm: comp ? { provider: comp.provider, label: comp.providerLabel, status: comp.status } : null,
        connected_clients: listConnectedClients().map((c) => ({
          id: c.id,
          name: c.name,
          platform: c.platform,
          active_chat_id: c.activeChatId,
          connected_at: c.connectedAt,
        })),
        paired_remote_devices: updatedRemote.map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          host: d.host,
          port: d.port,
          username: d.username || null,
          os: d.os || null,
          workspace_path: d.workspacePath || null,
          allow_shell: d.allowShell,
          allow_files: d.allowFiles,
          status: d.lastStatus,
          last_error: d.lastError,
          tags: d.tags,
          notes: d.notes || null,
        })),
        ...(tailscale ? {
          tailscale: {
            running: tailscale.running,
            self: tailscale.self,
            peers: tailscale.peers,
            error: tailscale.error,
          },
        } : {}),
      },
    };
  },
});

defineTool({
  name: 'device_exec',
  description:
    'Run a shell command on a paired remote machine (another Mac, Linux box, or VPS) over SSH/Tailscale. '
    + 'Check devices_list first to see paired remote device names/IDs.',
  schema: z.object({
    device: z.string().min(1).max(120).describe('Device ID, name, or hostname from devices_list'),
    command: z.string().min(1).max(8000).describe('Shell command to run on the remote device'),
    cwd: z.string().max(400).optional().describe('Optional working directory on the remote device (defaults to the device\'s configured workspace)'),
    timeout_seconds: z.number().int().min(3).max(180).default(45),
  }),
  activity: (a) => ({ kind: 'terminal', text: `Running on ${clip(a.device, 24)}: ${clip(a.command, 44)}` }),
  policy: (a): ToolPolicy => {
    const dev = findRemoteDevice(a.device);
    const label = dev ? `${dev.name} (${dev.host})` : a.device;
    return {
      risk: DESTRUCTIVE_COMMAND.test(a.command) ? 'destructive' : 'internal',
      facets: { device: (dev?.id ?? a.device).toLowerCase() },
      title: `Run command on ${label}`,
      detail: `${a.cwd ? `cd ${a.cwd} && ` : ''}${clip(a.command, 260)}`,
      payload: { device: dev?.id ?? a.device, command: a.command, ...(a.cwd ? { cwd: a.cwd } : {}) },
    };
  },
  handler: async (a, ctx) => {
    const dev = findRemoteDevice(a.device);
    if (!dev) return { result: { error: `Remote device "${a.device}" is not paired. Call devices_list(discover=true) or ask the owner to pair it in Settings → Devices.` } };
    try {
      const res = await sshExecOnDevice(dev, a.command, { cwd: a.cwd, timeoutSec: a.timeout_seconds });
      recordChange({
        actor: ctx.actor,
        targetType: 'external',
        targetId: dev.id,
        targetLabel: `Remote device ${dev.name}: ${clip(a.command.replace(/\s+/g, ' '), 80)}`,
        action: 'run',
        reason: `exit ${res.exitCode} (${res.durationMs}ms) on ${dev.host}`,
        runId: ctx.run?.id,
        chatId: ctx.chat.id,
        after: clip(a.command, 400),
        restorable: false,
        restoreNote: 'Remote SSH commands cannot be reversed automatically.',
      });
      return {
        result: {
          device: dev.name,
          host: dev.host,
          ok: res.ok,
          exit_code: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
          truncated: res.truncated,
          duration_ms: res.durationMs,
        },
        summary: `${dev.name}: exit ${res.exitCode} (${res.durationMs}ms)`,
      };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'device_read_file',
  description: 'Read a text file from a paired remote machine over SSH/Tailscale.',
  schema: z.object({
    device: z.string().min(1).max(120).describe('Device ID, name, or hostname from devices_list'),
    path: z.string().min(1).max(500).describe('Path on the remote machine'),
    max_bytes: z.number().int().min(1024).max(524288).default(131072),
  }),
  activity: (a) => ({ kind: 'working', text: `Reading ${clip(a.path, 36)} on ${clip(a.device, 20)}` }),
  handler: async (a) => {
    const dev = findRemoteDevice(a.device);
    if (!dev) return { result: { error: `Remote device "${a.device}" not found. Check devices_list.` } };
    try {
      const res = await readRemoteFile(dev, a.path, a.max_bytes);
      return { result: { device: dev.name, ...res } };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'device_write_file',
  description: 'Create or overwrite a text file on a paired remote machine over SSH/SCP.',
  schema: z.object({
    device: z.string().min(1).max(120).describe('Device ID, name, or hostname from devices_list'),
    path: z.string().min(1).max(500).describe('Destination file path on the remote machine'),
    content: z.string().max(1_000_000).describe('UTF-8 text content to write'),
  }),
  activity: (a) => ({ kind: 'writing', text: `Writing ${clip(a.path, 36)} on ${clip(a.device, 20)}` }),
  policy: (a): ToolPolicy => {
    const dev = findRemoteDevice(a.device);
    const label = dev ? `${dev.name} (${dev.host})` : a.device;
    return {
      risk: 'internal',
      facets: { device: (dev?.id ?? a.device).toLowerCase() },
      title: `Write file on ${label}`,
      detail: `${a.path} (${a.content.length} chars)`,
      payload: { device: dev?.id ?? a.device, path: a.path, bytes: Buffer.byteLength(a.content, 'utf8') },
    };
  },
  handler: async (a, ctx) => {
    const dev = findRemoteDevice(a.device);
    if (!dev) return { result: { error: `Remote device "${a.device}" not found. Check devices_list.` } };
    try {
      const res = await writeRemoteFile(dev, a.path, a.content);
      recordChange({
        actor: ctx.actor,
        targetType: 'file',
        targetId: dev.id,
        targetLabel: `${dev.name}:${a.path}`,
        action: 'update',
        reason: `Wrote ${res.bytes} bytes over SSH`,
        runId: ctx.run?.id,
        chatId: ctx.chat.id,
        restorable: false,
      });
      return { result: { device: dev.name, ok: true, ...res }, summary: `Wrote ${res.bytes}B to ${dev.name}:${a.path}` };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'device_transfer_file',
  description:
    'Copy a file directly between any two Kanto endpoints: host:/abs/path, workspace:rel/path, remote:<device>:/path, vm:/path, attachment:<id>, or destination="chat" (attaches the file into this chat so the owner can open or download it on iPhone, Mac, or Web).',
  schema: z.object({
    source: z.string().min(3).max(600).describe('Source endpoint, e.g. "remote:MacBook:/tmp/report.pdf", "host:/path/file", "workspace:out.csv", "vm:/home/agent/chart.png", or "attachment:att_..."'),
    destination: z.string().min(3).max(600).describe('Destination endpoint, e.g. "chat", "chat:report.pdf", "remote:VPS:/tmp/app.tar.gz", "vm:/tmp/input.bin", "workspace:file.txt", or "host:/path"'),
    file_name: z.string().max(160).optional().describe('Optional filename override when attaching to chat'),
  }),
  activity: (a) => ({ kind: 'working', text: `Transferring file ${clip(a.source, 24)} → ${clip(a.destination, 24)}` }),
  policy: (a): ToolPolicy => ({
    risk: 'internal',
    facets: { destination: a.destination.split(':')[0] ?? 'unknown' },
    title: `Transfer file ${clip(a.source, 50)} → ${clip(a.destination, 50)}`,
    detail: `From ${a.source} to ${a.destination}`,
    payload: { source: a.source, destination: a.destination },
  }),
  handler: async (a, ctx) => {
    try {
      const res = await transferFileAcrossDevices({
        source: a.source,
        destination: a.destination,
        agent: ctx.agent,
        chatId: ctx.chat.id,
        fileName: a.file_name,
      });
      recordChange({
        actor: ctx.actor,
        targetType: 'file',
        targetId: ctx.chat.id,
        targetLabel: `Cross-device transfer: ${clip(a.source, 40)} → ${clip(res.destination, 40)}`,
        action: 'create',
        reason: `${Math.max(1, Math.round(res.bytes / 1024))} KB`,
        runId: ctx.run?.id,
        chatId: ctx.chat.id,
        restorable: false,
      });
      return { result: res, summary: `Transferred ${res.bytes}B (${a.source} → ${res.destination})` };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'device_handoff',
  description:
    'Send an instant live handoff action to the owner\'s connected device (MacBook app, iPhone, or Web browser): '
    + 'open a URL in their browser (open_url), copy text to their clipboard (clipboard), or pop an alert notification (notify).',
  schema: z.object({
    target: z.string().max(100).default('active').describe('Target device: "active" (most recent connected device), "all", or a connected client ID/name/platform like "MacBook", "macOS", or "iPhone"'),
    action: z.enum(['open_url', 'clipboard', 'notify']),
    url: z.string().max(2000).optional().describe('http:// or https:// URL when action="open_url"'),
    text: z.string().max(20_000).optional().describe('Text to copy when action="clipboard", or message body for action="notify"'),
    title: z.string().max(160).optional().describe('Optional title for action="notify"'),
  }),
  activity: (a) => ({ kind: 'computer', text: `Handoff (${a.action}) to ${clip(a.target, 22)}` }),
  policy: (a): ToolPolicy => ({
    risk: 'internal',
    facets: { action: a.action, target: a.target.toLowerCase() },
    title: `Device handoff: ${a.action} on ${a.target}`,
    detail: a.action === 'open_url' ? String(a.url ?? '') : clip(a.text ?? a.title ?? '', 180),
    payload: { target: a.target, action: a.action, ...(a.url ? { url: a.url } : {}), ...(a.title ? { title: a.title } : {}) },
  }),
  handler: async (a, ctx) => {
    try {
      const res = sendDeviceHandoff({
        target: a.target,
        action: a.action,
        url: a.url,
        text: a.text,
        title: a.title,
        body: a.text,
        chatId: ctx.chat.id,
        agentId: ctx.agent.id,
      });
      recordChange({
        actor: ctx.actor,
        targetType: 'external',
        targetId: res.event.id,
        targetLabel: `Device handoff (${a.action}) → ${res.matchedClients.map((c) => c.name).join(', ') || a.target}`,
        action: 'run',
        reason: a.url ?? clip(a.text ?? a.title ?? '', 160),
        runId: ctx.run?.id,
        chatId: ctx.chat.id,
        restorable: false,
      });
      return {
        result: {
          delivered: res.delivered,
          action: a.action,
          matched_clients: res.matchedClients.map((c) => ({ id: c.id, name: c.name, platform: c.platform })),
          note: res.delivered
            ? `Handoff sent to ${plural(res.matchedClients.length, 'connected device')}.`
            : 'No matching device was streaming live; saved to notifications for when the owner reconnects.',
        },
        summary: res.delivered ? `Sent ${a.action} to ${res.matchedClients.map((c) => c.name).join(', ')}` : `Saved ${a.action} handoff notification`,
      };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});
