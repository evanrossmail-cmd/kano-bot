import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config, paths } from '../config.js';
import { log, registerRedaction } from './log.js';

/**
 * Headless-safe secret storage.
 *
 * Why this exists:
 *   On a headless Mac mini running Kanto Bot under launchd, the macOS login Keychain
 *   auto-locks after reboots, sleep, or idle timeouts. When locked, Apple's `security`
 *   CLI fails with exit code 36 (errSecInteractionNotAllowed), which previously made
 *   every API key and Connected Apps integration look wiped.
 *
 * How it works now (outside testMode):
 *   1. Primary store: AES-256-GCM encrypted file at `~/.kanobot/data/secrets.enc`
 *      using an owner-only (0600) 256-bit machine key at `~/.kanobot/data/.secrets.key`.
 *      Both live outside the git repository, survive every code update/reboot/SSH session,
 *      and never lock out launchd or Hermes.
 *   2. Seamless macOS Keychain migration & mirror:
 *      - Reads check `secrets.enc` first. If missing, we check the macOS login Keychain;
 *        if found there, it is automatically migrated into `secrets.enc` for future reboots.
 *      - Writes persist to `secrets.enc` atomically and mirror to macOS Keychain best-effort
 *        (a locked Keychain never blocks saving a key).
 *   3. Test mode continues to use a throwaway `test-secrets.tsv` inside the test home.
 */
const SERVICE = config.testMode ? 'kanobot-test' : 'kanobot';
const SECURITY = '/usr/bin/security';
export const testSecretsFile = path.join(paths.data, 'test-secrets.tsv');

interface EncryptedEnvelope {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

export interface EncryptedSecretStore {
  readonly filePath: string;
  readonly keyPath: string;
  readAll(): Record<string, string>;
  get(account: string): string | null;
  has(account: string): boolean;
  set(account: string, value: string): void;
  delete(account: string): boolean;
}

/** Create an AES-256-GCM encrypted secret store inside a data directory (mode 0600, atomic writes). */
export function createEncryptedSecretStore(dataDir: string): EncryptedSecretStore {
  const filePath = path.join(dataDir, 'secrets.enc');
  const keyPath = path.join(dataDir, '.secrets.key');

  const ensureDir = () => {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  };

  const loadOrCreateKey = (createIfMissing: boolean): Buffer | null => {
    try {
      const hex = fs.readFileSync(keyPath, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
    } catch {
      // key does not exist yet
    }
    if (!createIfMissing) return null;
    ensureDir();
    const raw = crypto.randomBytes(32);
    const tmp = `${keyPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, raw.toString('hex') + '\n', { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, keyPath);
    return raw;
  };

  const readAll = (): Record<string, string> => {
    if (!fs.existsSync(filePath)) return {};
    const key = loadOrCreateKey(false);
    if (!key) return {};
    try {
      const env = JSON.parse(fs.readFileSync(filePath, 'utf8')) as EncryptedEnvelope;
      if (!env || env.v !== 1 || !env.iv || !env.tag || !env.data) return {};
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(env.data, 'base64')), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(plain);
      if (!parsed || typeof parsed !== 'object') return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    } catch (e: any) {
      log.warn('keychain', `failed reading encrypted secrets store: ${e?.message ?? e}`);
      return {};
    }
  };

  const writeAll = (records: Record<string, string>) => {
    ensureDir();
    const key = loadOrCreateKey(true)!;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = JSON.stringify(records);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const envelope: EncryptedEnvelope = {
      v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: encrypted.toString('base64'),
    };
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(envelope) + '\n', { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, filePath);
  };

  return {
    filePath,
    keyPath,
    readAll,
    get(account: string): string | null {
      const all = readAll();
      return Object.prototype.hasOwnProperty.call(all, account) ? all[account] : null;
    },
    has(account: string): boolean {
      const all = readAll();
      return Object.prototype.hasOwnProperty.call(all, account);
    },
    set(account: string, value: string): void {
      const all = readAll();
      all[account] = value;
      writeAll(all);
    },
    delete(account: string): boolean {
      const all = readAll();
      if (!Object.prototype.hasOwnProperty.call(all, account)) return false;
      delete all[account];
      writeAll(all);
      return true;
    },
  };
}

const encryptedStore = createEncryptedSecretStore(paths.data);

const run = (args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(SECURITY, args, { timeout: 10_000 }, (err, stdout, stderr) => resolve({ code: err ? ((err as any).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }));
  });

let warnedKeychainLocked = false;
function noteKeychainLock(r: { code: number; stderr: string }) {
  if (r.code === 36 || /interaction is not allowed|keychain.*locked/i.test(r.stderr)) {
    if (!warnedKeychainLocked) {
      warnedKeychainLocked = true;
      log.warn('keychain', 'macOS login Keychain is locked; using ~/.kanobot/data/secrets.enc. Re-save any missing keys once or unlock Keychain so Kanto can migrate them permanently.');
    }
  }
}

function readTest(): Record<string, string> {
  const out: Record<string, string> = {};
  let text = '';
  try { text = fs.readFileSync(testSecretsFile, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    const i = line.indexOf('\t');
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}
function writeTest(v: Record<string, string>) {
  fs.writeFileSync(testSecretsFile, Object.entries(v).map(([k, val]) => `${k}\t${val}\n`).join(''), { mode: 0o600 });
}

const assertAccount = (account: string) => {
  if (!/^[A-Za-z0-9._:/@-]{1,160}$/.test(account)) throw new Error('invalid secret account name');
};

async function writeMacKeychainBestEffort(account: string, value: string): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(SECURITY, ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Keychain write failed (${code}) ${err.slice(0, 200)}`))));
      const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      child.stdin.on('error', () => { /* 'close' reports why it ended */ });
      child.stdin.end(`add-generic-password -U -s ${q(SERVICE)} -a ${q(account)} -l ${q(`Kanto Bot: ${account}`)} -w ${q(value)}\n`);
    });
  } catch (e: any) {
    // Do not fail saving a secret just because the headless login Keychain is locked.
    log.warn('keychain', `macOS Keychain mirror skipped for ${account}: ${String(e?.message ?? e).slice(0, 140)}`);
  }
}

export const keychain = {
  backend: config.testMode ? ('test-file' as const) : ('encrypted-file+keychain' as const),
  service: SERVICE,
  encryptedFilePath: encryptedStore.filePath,

  async get(account: string): Promise<string | null> {
    assertAccount(account);
    let value: string | null;
    if (config.testMode) {
      value = readTest()[account] ?? null;
    } else {
      value = encryptedStore.get(account);
      if (value == null) {
        const r = await run(['find-generic-password', '-s', SERVICE, '-a', account, '-w']);
        if (r.code === 0) {
          value = r.stdout.replace(/\n$/, '');
          // Auto-migrate into the headless-safe encrypted store so future reboots never lose this key.
          try { encryptedStore.set(account, value); } catch { /* ignore migration write errors */ }
        } else {
          noteKeychainLock(r);
          value = null;
        }
      }
    }
    registerRedaction(value);
    return value;
  },

  /** Stores a value in the headless-safe encrypted store and mirrors best-effort to macOS Keychain. */
  async set(account: string, value: string): Promise<void> {
    assertAccount(account);
    if (/[\r\n\0]/.test(value)) throw new Error('secret values cannot contain line breaks');
    registerRedaction(value);
    if (config.testMode) { writeTest({ ...readTest(), [account]: value }); return; }
    encryptedStore.set(account, value);
    await writeMacKeychainBestEffort(account, value);
  },

  async delete(account: string): Promise<void> {
    assertAccount(account);
    if (config.testMode) { const v = readTest(); delete v[account]; writeTest(v); return; }
    encryptedStore.delete(account);
    await run(['delete-generic-password', '-s', SERVICE, '-a', account]);
  },

  async has(account: string): Promise<boolean> {
    assertAccount(account);
    if (config.testMode) return account in readTest();
    if (encryptedStore.has(account)) return true;
    const r = await run(['find-generic-password', '-s', SERVICE, '-a', account]);
    if (r.code !== 0) noteKeychainLock(r);
    return r.code === 0;
  },

  /** Summary for Runtime diagnostics (never exposes values). */
  status(): { backend: string; encryptedCount: number; filePath: string; keychainLockedWarning: boolean } {
    return {
      backend: this.backend,
      encryptedCount: config.testMode ? Object.keys(readTest()).length : Object.keys(encryptedStore.readAll()).length,
      filePath: config.testMode ? testSecretsFile : encryptedStore.filePath,
      keychainLockedWarning: warnedKeychainLocked,
    };
  },
};
