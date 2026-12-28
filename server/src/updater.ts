import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.js';
import { hub } from './lib/hub.js';
import { log } from './lib/log.js';
import type { UpdateStatus } from './types.js';

const NODE_BIN_DIR = path.dirname(process.execPath);
const PATH_ENV = `${NODE_BIN_DIR}:/opt/homebrew/bin:/opt/homebrew/opt/node@22/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH ?? ''}`;

interface ExecOut {
  code: number;
  stdout: string;
  stderr: string;
}

function runCmd(cmd: string, args: string[], cwd: string, timeoutMs = 120_000): Promise<ExecOut> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PATH: PATH_ENV } }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });
    });
  });
}

/** Strip embedded usernames/tokens from git remote URLs before returning them to the UI. */
export function sanitizeRemoteUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      u.username = '';
      u.password = '';
      return u.toString().replace(/\/$/, '');
    } catch {
      return s.replace(/\/\/[^/@]+@/, '//');
    }
  }
  return s;
}

let lastCheckedAt: number | null = null;
let updating = false;
let lastResult: { ok: boolean; message: string; at: number; fromCommit?: string | null; toCommit?: string | null } | null = null;

export async function getUpdateStatus(opts: { fetch?: boolean; repoDir?: string } = {}): Promise<UpdateStatus> {
  const cwd = opts.repoDir ?? paths.repo;
  const inside = await runCmd('git', ['rev-parse', '--is-inside-work-tree'], cwd, 10_000);
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
    return {
      isGitRepo: false,
      branch: null,
      commit: null,
      commitMessage: null,
      commitDate: null,
      remoteUrl: null,
      upstream: null,
      dirty: false,
      behindCount: 0,
      aheadCount: 0,
      latestCommit: null,
      latestMessage: null,
      updateAvailable: false,
      lastCheckedAt,
      updating,
      lastResult,
    };
  }

  const [branchR, shaR, msgR, dateR, statusR, remoteR, upstreamR] = await Promise.all([
    runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd, 10_000),
    runCmd('git', ['rev-parse', '--short=8', 'HEAD'], cwd, 10_000),
    runCmd('git', ['log', '-1', '--pretty=%s'], cwd, 10_000),
    runCmd('git', ['log', '-1', '--pretty=%cI'], cwd, 10_000),
    runCmd('git', ['status', '--porcelain'], cwd, 10_000),
    runCmd('git', ['remote', 'get-url', 'origin'], cwd, 10_000),
    runCmd('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], cwd, 10_000),
  ]);

  const branch = branchR.code === 0 ? branchR.stdout.trim() : null;
  const commit = shaR.code === 0 ? shaR.stdout.trim() : null;
  const commitMessage = msgR.code === 0 ? msgR.stdout.trim() : null;
  const commitDate = dateR.code === 0 ? dateR.stdout.trim() : null;
  const dirty = statusR.code === 0 && statusR.stdout.trim().length > 0;
  const remoteUrl = remoteR.code === 0 ? sanitizeRemoteUrl(remoteR.stdout) : null;
  let upstream = upstreamR.code === 0 ? upstreamR.stdout.trim() : null;

  if (!upstream && remoteUrl && branch && branch !== 'HEAD') {
    const refCheck = await runCmd('git', ['rev-parse', '--verify', `origin/${branch}`], cwd, 10_000);
    if (refCheck.code === 0) upstream = `origin/${branch}`;
  }

  if (opts.fetch && remoteUrl) {
    const f = await runCmd('git', ['fetch', '--quiet', 'origin'], cwd, 30_000);
    if (f.code !== 0) {
      throw new Error(`Could not reach GitHub remote: ${(f.stderr || f.stdout).trim().slice(0, 240)}`);
    }
    lastCheckedAt = Date.now();
    if (!upstream && branch && branch !== 'HEAD') {
      const refCheck = await runCmd('git', ['rev-parse', '--verify', `origin/${branch}`], cwd, 10_000);
      if (refCheck.code === 0) upstream = `origin/${branch}`;
    }
  }

  let behindCount = 0;
  let aheadCount = 0;
  let latestCommit: string | null = commit;
  let latestMessage: string | null = commitMessage;

  if (upstream) {
    const counts = await runCmd('git', ['rev-list', '--left-right', '--count', `HEAD...${upstream}`], cwd, 10_000);
    if (counts.code === 0) {
      const [aheadStr, behindStr] = counts.stdout.trim().split(/\s+/);
      aheadCount = Number(aheadStr) || 0;
      behindCount = Number(behindStr) || 0;
    }
    const [uSha, uMsg] = await Promise.all([
      runCmd('git', ['rev-parse', '--short=8', upstream], cwd, 10_000),
      runCmd('git', ['log', '-1', '--pretty=%s', upstream], cwd, 10_000),
    ]);
    if (uSha.code === 0) latestCommit = uSha.stdout.trim();
    if (uMsg.code === 0) latestMessage = uMsg.stdout.trim();
  }

  return {
    isGitRepo: true,
    branch,
    commit,
    commitMessage,
    commitDate,
    remoteUrl,
    upstream,
    dirty,
    behindCount,
    aheadCount,
    latestCommit,
    latestMessage,
    updateAvailable: behindCount > 0,
    lastCheckedAt,
    updating,
    lastResult,
  };
}

function scheduleGracefulRestart() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const timer = setTimeout(() => {
    log.info('updater', 'restarting Kanto Bot server after update');
    if (uid != null && process.platform === 'darwin') {
      // If supervised by launchd com.kanobot.server, kickstart -k performs an atomic restart.
      const child = spawn('/bin/launchctl', ['kickstart', '-k', `gui/${uid}/com.kanobot.server`], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      // Fallback if not running under launchd: clean SIGTERM 1.5s later
      setTimeout(() => {
        try { process.kill(process.pid, 'SIGTERM'); } catch { process.exit(0); }
      }, 1500).unref();
    } else {
      try { process.kill(process.pid, 'SIGTERM'); } catch { process.exit(0); }
    }
  }, 1200);
  timer.unref?.();
}

/**
 * Safely pull latest commits from GitHub (fast-forward only), reinstall dependencies if
 * package-lock.json changed, rebuild web + server, and schedule a graceful restart.
 * Never touches ~/.kanobot (database, encrypted secrets, Vault, Hindsight, Hermes profiles).
 */
export async function applyServerUpdate(opts: { repoDir?: string; restart?: boolean } = {}): Promise<{
  ok: boolean;
  fromCommit: string | null;
  toCommit: string | null;
  rebuilding: boolean;
  restarting: boolean;
  message: string;
}> {
  if (updating) throw new Error('An update is already in progress.');
  const cwd = opts.repoDir ?? paths.repo;
  const st = await getUpdateStatus({ fetch: true, repoDir: cwd });
  if (!st.isGitRepo) throw new Error('This Kanto Bot installation is not a git clone. Re-clone from GitHub to enable in-app updates.');
  if (!st.remoteUrl) throw new Error('No GitHub remote ("origin") is configured on this server yet.');
  if (st.dirty) throw new Error('This server has uncommitted local code edits. Commit or stash them before updating.');

  const fromCommit = st.commit;
  updating = true;
  hub.emit({ type: 'changed', what: 'runtime' });
  try {
    const lockBefore = await runCmd('git', ['rev-parse', 'HEAD:package-lock.json'], cwd, 10_000);
    const pullArgs = st.upstream ? ['pull', '--ff-only'] : ['pull', '--ff-only', 'origin', st.branch || 'main'];
    const pulled = await runCmd('git', pullArgs, cwd, 60_000);
    if (pulled.code !== 0) {
      throw new Error(`git pull failed: ${(pulled.stderr || pulled.stdout).trim().slice(0, 300)}`);
    }

    const toCommitR = await runCmd('git', ['rev-parse', '--short=8', 'HEAD'], cwd, 10_000);
    const toCommit = toCommitR.code === 0 ? toCommitR.stdout.trim() : fromCommit;
    const lockAfter = await runCmd('git', ['rev-parse', 'HEAD:package-lock.json'], cwd, 10_000);

    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    if (lockBefore.stdout.trim() !== lockAfter.stdout.trim() || !fs.existsSync(path.join(cwd, 'node_modules'))) {
      log.info('updater', 'package-lock.json changed; running npm ci');
      const ci = await runCmd(npm, ['ci'], cwd, 300_000);
      if (ci.code !== 0) throw new Error(`npm ci failed: ${(ci.stderr || ci.stdout).trim().slice(-300)}`);
    }

    log.info('updater', `building Kanto Bot (${fromCommit ?? '?'} -> ${toCommit ?? '?'})`);
    const built = await runCmd(npm, ['run', 'build'], cwd, 300_000);
    if (built.code !== 0) throw new Error(`npm run build failed: ${(built.stderr || built.stdout).trim().slice(-300)}`);

    if (!fs.existsSync(path.join(cwd, 'server', 'dist', 'index.js')) || !fs.existsSync(path.join(cwd, 'web', 'dist', 'index.html'))) {
      throw new Error('Build completed but server/dist or web/dist output is missing.');
    }

    const changed = fromCommit !== toCommit;
    const message = changed
      ? `Updated ${fromCommit ?? '?'} → ${toCommit ?? '?'} and rebuilt. Restarting server now…`
      : `Already on latest commit (${toCommit ?? '?'}); rebuilt cleanly. Restarting server now…`;
    lastResult = { ok: true, message, at: Date.now(), fromCommit, toCommit };
    log.info('updater', message);

    const shouldRestart = opts.restart !== false;
    if (shouldRestart) scheduleGracefulRestart();
    return { ok: true, fromCommit, toCommit, rebuilding: true, restarting: shouldRestart, message };
  } catch (e: any) {
    const message = String(e?.message ?? e).slice(0, 400);
    lastResult = { ok: false, message, at: Date.now(), fromCommit, toCommit: fromCommit };
    log.error('updater', message);
    throw e;
  } finally {
    updating = false;
    hub.emit({ type: 'changed', what: 'runtime' });
  }
}
