import { randomInt } from 'node:crypto';
import path from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { replacePassphrase } from './auth.js';
import { paths } from './config.js';
import { db, now } from './db.js';
import { safeEqual, sha256, token } from './lib/ids.js';
import { createEncryptedSecretStore } from './lib/keychain.js';
import { log } from './lib/log.js';

const TEN_MINUTES = 600_000;
const makeCode = () => randomInt(100_000_000).toString().padStart(8, '0');
const mailbox = z.object({
  address: z.email().max(254),
  appPassword: z.string().regex(/^[a-zA-Z0-9]{16}$/),
});
const enrollment = mailbox.extend({ uid: z.string().min(1), revision: z.string().min(1) });
type Mailbox = z.infer<typeof mailbox>;
type Delivery = (account: Mailbox, subject: string, text: string) => Promise<void>;

// The setup tool and the service share an encrypted, owner-only file. Keep
// recovery credentials separate from agent secrets and ordinary settings.
const store = createEncryptedSecretStore(path.join(paths.data, 'recovery'));
const key = 'verified-gmail';
function readEnrollment() {
  const raw = store.get(key);
  if (!raw) return null;
  try { return enrollment.parse(JSON.parse(raw)); }
  catch { return null; }
}

const deliver: Delivery = async ({ address, appPassword }, subject, text) => {
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: address, pass: appPassword },
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 15_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  // No recipient, header, sender or URL ever comes from an HTTP request.
  await transport.sendMail({ from: { name: 'Kanto Bot', address }, to: address, subject, text });
};

/** Host setup only. Never expose enrollment or replacement as a sign-in route. */
export async function enrollRecovery(uid: string, address: string, appPassword: string,
    readCode: () => Promise<string>, send: Delivery = deliver) {
  const account = mailbox.safeParse({ address: address.trim(), appPassword: appPassword.replace(/\s/g, '') });
  if (!account.success) throw new Error('Enter a valid Gmail address and a 16-character Google app password.');
  const code = makeCode();
  const expires = now() + TEN_MINUTES;
  try {
    await send(account.data, 'Verify your Kanto Bot recovery email',
      'Enter this code in the setup terminal on your Mac: ' + code +
      '\n\nIt expires in 10 minutes. Never share it. If you did not start setup, ignore this message.');
  } catch {
    throw new Error('Gmail could not send the verification message. Check the address, app password and internet connection.');
  }
  const answer = (await readCode()).trim();
  if (now() >= expires || !safeEqual(answer, code)) throw new Error('Invalid or expired verification code. Run setup again.');
  store.set(key, JSON.stringify({ ...account.data, uid, revision: token() }));
}

export function disableRecovery() { store.delete(key); }

interface Pending {
  digest: string;
  expires: number;
  tries: number;
  revision: string;
  passHash: string;
}

function owner() {
  return db.prepare('SELECT uid, pass_hash FROM owner WHERE id=1').get() as { uid: string | null; pass_hash: string } | undefined;
}

/** One workspace, one owner. Codes live in this process only and expire on restart. */
export function recoveryApi(send: Delivery = deliver) {
  const api = new Hono();
  let pending: Pending | null = null;
  let sending = false;
  let sentAt: number[] = [];
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.req.header('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return c.json({ error: 'Expected JSON.' }, 415);
    }
    await next();
  });
  api.use('*', bodyLimit({ maxSize: 8192, onError: c => c.json({ error: 'Request too large.' }, 413) }));

  api.post('/request', async c => {
    const t = now();
    sentAt = sentAt.filter(at => at > t - 3_600_000);
    const last = sentAt.at(-1);
    const retry = sentAt.length >= 5 ? sentAt[0] + 3_600_000 : last === undefined ? t : last + 60_000;
    if (sending || t < retry) {
      const seconds = Math.max(1, Math.ceil((retry - t) / 1000));
      c.header('Retry-After', String(seconds));
      return c.json({ error: 'Please wait ' + seconds + ' seconds before requesting another code.' }, 429);
    }
    const account = readEnrollment();
    const current = owner();
    if (!account || !current || current.uid !== account.uid) {
      return c.json({ error: 'Email recovery is not set up. Run npm run setup:recovery in the Kanto folder on the Mac hosting your workspace.' }, 409);
    }
    sending = true;
    sentAt.push(t);
    const code = makeCode();
    try {
      await send(account, 'Your Kanto Bot passphrase reset code',
        'Enter this code in Kanto Bot: ' + code + '\n\nIt works once for 10 minutes. Never share it. ' +
        'If you did not request a reset, ignore this email. Your passphrase is unchanged.');
      // A failed delivery does not invalidate a previously delivered code.
      pending = { digest: sha256(code), expires: t + TEN_MINUTES, tries: 5,
        revision: account.revision, passHash: current.pass_hash };
      return c.json({ ok: true });
    } catch {
      return c.json({ error: 'Kanto could not send the email. Try again later or check Gmail setup on the host Mac.' }, 503);
    } finally { sending = false; }
  });

  api.post('/reset', async c => {
    const input = await c.req.json().catch(() => null);
    const next = input?.next;
    if (typeof next !== 'string' || next.length < 10 || next.length > 400 || !next.trim()) {
      return c.json({ error: 'Use 10 to 400 characters for the new passphrase.' }, 400);
    }
    const invalid = () => c.json({ error: 'Incorrect or expired code. Check your latest email or request a new code.' }, 400);
    const challenge = pending;
    if (!challenge || now() >= challenge.expires) { pending = null; return invalid(); }
    const code = input.code;
    if (typeof code !== 'string' || !/^[0-9]{8}$/.test(code) || !safeEqual(sha256(code), challenge.digest)) {
      if (--challenge.tries === 0) pending = null;
      return invalid();
    }
    // No await between validating and consuming the code. Also bind the
    // challenge to the enrolled mailbox and the credential at issue time.
    pending = null;
    const account = readEnrollment();
    if (!account || account.revision !== challenge.revision || account.uid !== owner()?.uid ||
        !replacePassphrase(challenge.passHash, next)) return invalid();
    void send(account, 'Your Kanto Bot passphrase changed',
      'Your passphrase was reset. All Kanto sign-in sessions have ended. If this was not you, secure your Gmail account and check the Mac hosting Kanto immediately.')
      .catch(() => log.warn('recovery', 'Could not deliver the passphrase change notification.'));
    return c.json({ ok: true });
  });
  return api;
}
