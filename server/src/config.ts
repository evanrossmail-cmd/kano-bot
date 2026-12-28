import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

/**
 * Everything Kanto Bot keeps on disk lives under KANO_HOME (default ~/.kanobot):
 * its own SQLite database, logs, uploaded files, agent workspaces, and a private
 * Hermes install with its own HERMES_HOME. Nothing is written to ~/.hermes.
 */
const home = path.resolve(process.env.KANO_HOME ?? path.join(os.homedir(), '.kanobot'));

export const paths = {
  home,
  data: path.join(home, 'data'),
  db: process.env.KANO_DB_PATH ?? path.join(home, 'data', 'kano.db'),
  files: path.join(home, 'data', 'files'),
  logs: path.join(home, 'logs'),
  backups: path.join(home, 'backups'),
  workspaces: path.join(home, 'workspaces'),
  experiments: path.join(home, 'workspaces', 'experiments'),
  /** Managed Markdown vault (~/.kanobot/vault) compatible with Obsidian. */
  vault: process.env.KANO_VAULT_DIR ?? path.join(home, 'vault'),
  /** Managed Hindsight local sidecar virtualenv and embedded pg0 data. */
  hindsightVenv: process.env.KANO_HINDSIGHT_VENV ?? path.join(home, 'hindsight-venv'),
  hindsightData: process.env.KANO_HINDSIGHT_DATA ?? path.join(home, 'hindsight-data'),
  hindsightPg0: path.join(process.env.KANO_HINDSIGHT_DATA ?? path.join(home, 'hindsight-data'), 'pg0'),
  hermesHome: process.env.KANO_HERMES_HOME ?? path.join(home, 'hermes'),
  hermesInstall: process.env.KANO_HERMES_INSTALL ?? path.join(home, 'hermes-agent'),
  /** Lima's home for Kanto Bot's own virtual machine. Kept apart from any other Lima machines. */
  vmHome: process.env.KANO_VM_HOME ?? path.join(home, 'vm'),
  repo: path.resolve(new URL('../..', import.meta.url).pathname),
};
export const hermesBin = path.join(paths.hermesInstall, '.hermes', 'bin', 'hermes');
export const hindsightBin = path.join(paths.hindsightVenv, 'bin', 'hindsight-api');

for (const dir of [paths.data, paths.files, paths.logs, paths.backups, paths.workspaces, paths.vault, paths.hindsightData, paths.hindsightPg0]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

const bool = (v: string | undefined, d = false) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()));

const Env = z.object({
  KANO_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  KANO_HOST: z.string().default('127.0.0.1'),
  KANO_PUBLIC_URL: z.string().url().optional(),
  KANO_HERMES_PORT: z.coerce.number().int().min(1).max(65535).default(8642),
  KANO_HINDSIGHT_PORT: z.coerce.number().int().min(1).max(65535).default(8888),
  KANO_TIMEZONE: z.string().default('Europe/London'),
  KANO_LOCALE: z.string().default('en-GB'),
  KANO_CURRENCY: z.enum(['GBP', 'USD']).default('GBP'),
  KANO_MAX_CONCURRENT_RUNS: z.coerce.number().int().min(1).max(10).default(4),
  KANO_LOG_MAX_MB: z.coerce.number().min(1).max(500).default(10),
});

const parsed = Env.safeParse(process.env);
if (!parsed.success) {
  console.error('[kano] invalid configuration:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(78);
}
const env = parsed.data;

export const config = {
  port: env.KANO_PORT,
  host: env.KANO_HOST,
  /** URL the browser uses to reach this server (OAuth callbacks, links). */
  publicUrl: (env.KANO_PUBLIC_URL ?? `http://localhost:${env.KANO_PORT}`).replace(/\/$/, ''),
  hermesPort: env.KANO_HERMES_PORT,
  hermesBase: `http://127.0.0.1:${env.KANO_HERMES_PORT}`,
  hindsightPort: env.KANO_HINDSIGHT_PORT,
  hindsightBase: `http://127.0.0.1:${env.KANO_HINDSIGHT_PORT}`,
  /** Kanto's own loopback address, as Hermes plugins reach it. */
  bridgeUrl: `http://127.0.0.1:${env.KANO_PORT}`,
  timezone: env.KANO_TIMEZONE,
  locale: env.KANO_LOCALE,
  currency: env.KANO_CURRENCY,
  maxConcurrentRuns: env.KANO_MAX_CONCURRENT_RUNS,
  logMaxBytes: env.KANO_LOG_MAX_MB * 1024 * 1024,
  /**
   * Test mode: enables the scripted test model provider, the loopback-only test
   * login, and a non-Keychain secret store. Never set this on a real install.
   */
  /** Also print log lines to stdout. Turned off under launchd, where the bounded log file is the record. */
  logStdout: bool(process.env.KANO_LOG_STDOUT, true),
  testMode: bool(process.env.KANO_TEST_MODE),
  /** Do not spawn the Hermes gateway (it is managed elsewhere, e.g. in tests). */
  externalGateway: bool(process.env.KANO_EXTERNAL_GATEWAY),
  /** Do not spawn Hindsight sidecar (e.g. external Hindsight server or unit tests). */
  externalHindsight: bool(process.env.KANO_EXTERNAL_HINDSIGHT),
  scriptedModelUrl: process.env.KANO_SCRIPTED_MODEL_URL ?? 'http://127.0.0.1:8799/v1',
  /** Vite dev server origin, allowed for same-site requests during development. */
  devOrigin: process.env.KANO_DEV_ORIGIN ?? 'http://localhost:5173',
  version: '0.1.0',
};

export type Config = typeof config;
