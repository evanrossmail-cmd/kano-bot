import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hermesBin, paths } from '../config.js';
import { taggedVersion } from './version.js';

export interface CliResult { code: number; stdout: string; stderr: string }

export const hermesInstalled = () => fs.existsSync(hermesBin);

/** Environment for every Hermes child process: Kanto's private HERMES_HOME, nothing inherited that could leak keys. */
export function hermesEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'];
  const env: NodeJS.ProcessEnv = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, HERMES_HOME: paths.hermesHome, NO_COLOR: '1', ...extra };
}

/** Run the pinned Hermes CLI. `profile` selects a named profile (`hermes -p <name> ...`). */
export function hermes(args: string[], opts: { profile?: string; timeoutMs?: number } = {}): Promise<CliResult> {
  const full = opts.profile ? ['-p', opts.profile, ...args] : args;
  return new Promise((resolve) => {
    execFile(hermesBin, full, { env: hermesEnv(), cwd: paths.home, timeout: opts.timeoutMs ?? 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

let versionCache: { at: number; version: string | null; commit: string | null } | null = null;

/** The Hermes release installed, plus the commit actually checked out. Only a checkout that is not exactly on a release asks Hermes itself, which may wait on the network. */
export async function hermesVersion(): Promise<{ version: string | null; commit: string | null }> {
  if (versionCache?.version && Date.now() - versionCache.at < 60_000) return versionCache;
  let version: string | null = null;
  let commit: string | null = null;
  if (hermesInstalled()) {
    version = await taggedVersion(paths.hermesInstall);
    if (!version) {
      const r = await hermes(['--version'], { timeoutMs: 45_000 });
      version = r.stdout.match(/v(\d+\.\d+\.\d+)/)?.[1] ?? null;
    }
    try {
      const head = fs.readFileSync(path.join(paths.hermesInstall, '.git', 'HEAD'), 'utf8').trim();
      commit = head.startsWith('ref:') ? fs.readFileSync(path.join(paths.hermesInstall, '.git', head.slice(5).trim()), 'utf8').trim() : head;
    } catch { commit = null; }
  }
  versionCache = { at: Date.now(), version, commit };
  return versionCache;
}

/** The release this build of Kanto Bot was tested against (scripts/hermes-pin.env). */
export function hermesPin(): { tag: string; commit: string } {
  try {
    const text = fs.readFileSync(path.join(paths.repo, 'scripts', 'hermes-pin.env'), 'utf8');
    return { tag: text.match(/^HERMES_PIN_TAG=(.+)$/m)?.[1]?.trim() ?? '', commit: text.match(/^HERMES_PIN_COMMIT=(.+)$/m)?.[1]?.trim() ?? '' };
  } catch { return { tag: '', commit: '' }; }
}
