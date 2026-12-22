import { spawn } from 'node:child_process';
import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { getAgent } from './agents.js';
import { onSessionEnd, sessionFromCookieHeader } from './auth.js';
import { SetupRequired, provider, screenFor } from './computer.js';
import { workspaceDir } from './hermes/profiles.js';
import { OWNER, recordChange } from './history.js';
import { log } from './lib/log.js';
import type { Agent } from './types.js';
import { sameOrigin } from './vnc.js';

/**
 * The Terminal tab: commands the OWNER types, run in the selected agent's
 * workspace.
 *
 *   remote (default)  the agent's folder on the agents' computer (the local Linux
 *                     machine or Orgo, whichever backend is in use)
 *   local             the agent's workspace folder on this Mac, only when that
 *                     agent has been granted local execution
 *   none              no terminal
 *
 * It is a command-at-a-time shell (each command runs to completion and the
 * working directory carries over), not a full TTY: interactive programs such as
 * editors will not work here. Use Take control on the Computer tab for those.
 */
export type TerminalTarget = { kind: 'remote'; cwd: string } | { kind: 'local'; cwd: string } | { kind: 'none'; reason: string };

export function terminalTarget(agent: Agent): TerminalTarget {
  if (agent.execTarget === 'local' || agent.execTarget === 'host') return { kind: 'local', cwd: workspaceDir(agent.profile) };
  if (agent.execTarget === 'remote') return { kind: 'remote', cwd: provider().workDir(agent) };
  return { kind: 'none', reason: 'This agent has no workspace to run commands in. Choose one in its settings.' };
}

const MARK = '__KANO_CWD__';
const wrap = (cwd: string, command: string) => `cd ${JSON.stringify(cwd)} 2>/dev/null || cd ~; ${command}\n__kano_rc=$?; printf '\\n${MARK}%s\\n' "$(pwd)"; exit $__kano_rc`;
function splitCwd(output: string, fallback: string): { text: string; cwd: string } {
  const i = output.lastIndexOf(`\n${MARK}`);
  if (i < 0) return { text: output, cwd: fallback };
  return { text: output.slice(0, i), cwd: output.slice(i + MARK.length + 1).split('\n')[0].trim() || fallback };
}

const MAX_OUTPUT_CHARS = 2 * 1024 * 1024;
const activeChildren = new Set<ReturnType<typeof spawn>>();

function killGroup(child: ReturnType<typeof spawn> | null, sig: NodeJS.Signals) {
  if (!child?.pid) return;
  try { process.kill(-child.pid, sig); } catch {
    try { child.kill(sig); } catch { /* already exited */ }
  }
}

export function stopAllTerminals() {
  for (const ch of activeChildren) killGroup(ch, 'SIGKILL');
  activeChildren.clear();
}

export function attachTerminal(server: Server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    try {
      const m = new URL(req.url ?? '/', 'http://x').pathname.match(/^\/api\/agents\/([^/]+)\/terminal$/);
      if (!m) return;
      const signedIn = sessionFromCookieHeader(req.headers.cookie);
      const agent = signedIn && sameOrigin(req) ? getAgent(m[1]) : null;
      if (!signedIn || !agent) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.once('close', onSessionEnd(signedIn, () => ws.terminate()));
        session(ws, agent.id);
      });
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
    }
  });
}

function session(ws: WebSocket, agentId: string) {
  const send = (m: unknown) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  let agent = getAgent(agentId)!;
  let target = terminalTarget(agent);
  let cwd = target.kind === 'none' ? '' : target.cwd;
  let busy = false;
  let child: ReturnType<typeof spawn> | null = null;
  send({ type: 'ready', target: target.kind, cwd, note: target.kind === 'none' ? target.reason : target.kind === 'local' ? `Local workspace on this Mac: ${cwd}` : `Workspace on the ${provider().noun}` });

  ws.on('message', async (raw) => {
    let msg: any;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.type === 'interrupt') { killGroup(child, 'SIGINT'); return; }
    if (msg.type !== 'run' || typeof msg.command !== 'string' || !msg.command.trim()) return;
    if (busy) { send({ type: 'error', id: msg.id, error: 'A command is still running.' }); return; }
    agent = getAgent(agentId) ?? agent;
    target = terminalTarget(agent); // permissions may have changed since the tab was opened
    if (target.kind === 'none') { send({ type: 'exit', id: msg.id, code: 126, cwd, error: target.reason }); return; }
    busy = true;
    const command = msg.command.slice(0, 8000);
    try {
      if (target.kind === 'local') {
        await new Promise<void>((resolve) => {
          let tail = '';
          let totalSent = 0;
          let truncated = false;
          const proc = spawn('/bin/zsh', ['-c', wrap(cwd, command)], {
            cwd: target.kind === 'local' ? target.cwd : undefined,
            detached: true,
            env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '', LANG: 'en_GB.UTF-8', TERM: 'dumb' },
          });
          child = proc;
          activeChildren.add(proc);
          const timer = setTimeout(() => killGroup(proc, 'SIGKILL'), 10 * 60_000);
          const onData = (d: string) => {
            tail += d;
            const markIdx = tail.lastIndexOf(`\n${MARK}`);
            const safeEnd = markIdx >= 0 ? markIdx : Math.max(0, tail.length - MARK.length - 2);
            if (safeEnd > 0) {
              const chunk = tail.slice(0, safeEnd);
              tail = tail.slice(safeEnd);
              if (!truncated) {
                if (totalSent + chunk.length > MAX_OUTPUT_CHARS) {
                  const room = Math.max(0, MAX_OUTPUT_CHARS - totalSent);
                  if (room > 0) send({ type: 'output', id: msg.id, data: chunk.slice(0, room) });
                  send({ type: 'output', id: msg.id, data: '\n[output truncated after 2 MB]\n' });
                  truncated = true;
                } else {
                  send({ type: 'output', id: msg.id, data: chunk });
                  totalSent += chunk.length;
                }
              }
            }
          };
          proc.stdout?.setEncoding('utf8').on('data', onData);
          proc.stderr?.setEncoding('utf8').on('data', onData);
          // e.g. the workspace folder was deleted. Unhandled, this would take the whole server down.
          proc.on('error', (e) => { tail = `\n${e.message}\n`; });
          proc.on('close', (code) => {
            clearTimeout(timer);
            activeChildren.delete(proc);
            const r = splitCwd(tail, cwd);
            if (r.text.length && !truncated) send({ type: 'output', id: msg.id, data: r.text });
            cwd = r.cwd;
            send({ type: 'exit', id: msg.id, code: code ?? 130, cwd });
            child = null;
            resolve();
          });
        });
        recordChange({ actor: OWNER, targetType: 'external', targetId: agentId, targetLabel: `Terminal (this Mac, ${agent.name}'s workspace)`, action: 'run', reason: 'Command you ran in the Terminal tab', after: command, restorable: false, restoreNote: 'Shell commands cannot be reversed automatically.' });
      } else {
        const { computerId, screenId } = await screenFor(agentId);
        const r = await provider().shell(computerId, screenId, agent, wrap(cwd, command), 300);
        const parsed = splitCwd(String(r.output ?? ''), cwd);
        cwd = parsed.cwd;
        if (parsed.text) send({ type: 'output', id: msg.id, data: parsed.text });
        send({ type: 'exit', id: msg.id, code: r.exit_code, cwd });
        recordChange({ actor: OWNER, targetType: 'external', targetId: agentId, targetLabel: `Terminal (${provider().noun}, ${agent.name}'s workspace)`, action: 'run', reason: 'Command you ran in the Terminal tab', after: command, restorable: false, restoreNote: 'Shell commands cannot be reversed automatically.' });
      }
    } catch (e: any) {
      const text = e instanceof SetupRequired ? `${e.title}. ${e.detail}` : String(e?.message ?? e);
      send({ type: 'exit', id: msg.id, code: 1, cwd, error: text });
      if (!(e instanceof SetupRequired)) log.warn('terminal', text);
    } finally { busy = false; }
  });
  ws.on('close', () => killGroup(child, 'SIGKILL'));
}
