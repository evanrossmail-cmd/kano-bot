import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';

const home = mkdtempSync(join(tmpdir(), 'kano-recovery-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
delete process.env.KANO_DB_PATH;
const auth = await import('../../server/src/auth.ts');
const { db } = await import('../../server/src/db.ts');
const { ownerUid } = await import('../../server/src/identity.ts');
const { recoveryApi, enrollRecovery, disableRecovery } = await import('../../server/src/recovery.ts');
after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });

const password = 'first test passphrase';
const next = 'second test passphrase';
const address = 'verified@example.invalid';
const appPassword = 'abcdefghijklmnop';
auth.createOwner('Alex', password);
const uid = ownerUid();
const deliveredCode = text => text.match(/\b[0-9]{8}\b/)?.[0];
const wrong = code => (code === '00000000' ? '00000001' : '00000000');

async function setup(inbox = address, owner = uid) {
  let verification;
  await enrollRecovery(owner, inbox, 'abcd efgh ijkl mnop', async () => verification,
    async (account, _, text) => {
      assert.equal(account.address, inbox);
      assert.equal(account.appPassword, appPassword);
      verification = deliveredCode(text);
    });
}

function fixture(send) {
  const mail = [];
  const app = new Hono();
  app.use('*', auth.sameOriginGuard);
  app.route('/api/auth/recovery', recoveryApi(send || (async (account, subject, text) => {
    mail.push({ address: account.address, subject, text, code: deliveredCode(text) });
  })));
  app.get('/session', c => { auth.createSession(c); return c.json({}); });
  const post = (action, body, headers) => app.request('https://example.test/api/auth/recovery/' + action, {
    method: 'POST', body: JSON.stringify(body ?? {}),
    headers: { host: 'example.test', 'content-type': 'application/json', ...headers },
  });
  return {
    mail, post, request: body => post('request', body),
    reset: (code, pass = next) => post('reset', { code, next: pass }),
    session: async () => (await app.request('/session')).headers.get('set-cookie').split(';')[0],
  };
}

test('recovery requires host verification and does not accept web enrollment', async () => {
  const f = fixture();
  assert.equal((await f.request({ address })).status, 409);
  assert.equal((await f.post('enroll', { address, appPassword })).status, 404);
  assert.equal((await f.post('request', {}, { origin: 'https://other.test' })).status, 403);
  assert.equal((await f.post('request', {}, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await f.post('reset', { code: 'a'.repeat(9000) })).status, 413);
  await assert.rejects(enrollRecovery(uid, address, appPassword, async () => 'wrong', async () => {}), /expired/);
  assert.equal((await f.request()).status, 409);
  await setup(address, 'different-owner');
  assert.equal((await f.request()).status, 409);
  assert.equal(f.mail.length, 0);
  await setup();
  const file = join(home, 'data/recovery/secrets.enc');
  const raw = readFileSync(file, 'utf8');
  assert.ok(!raw.includes(address) && !raw.includes(appPassword));
  assert.equal(statSync(file).mode & 0o077, 0);
  assert.equal(statSync(join(home, 'data/recovery/.secrets.key')).mode & 0o077, 0);
});

test('one successful redemption revokes sessions, including live clients, without signing in', async () => {
  await setup();
  const f = fixture();
  const cookies = await Promise.all([f.session(), f.session()]);
  assert.ok(cookies.every(auth.ownerFromCookieHeader));
  const response = await f.request({ email: 'someone@example.invalid', address: 'someone@example.invalid' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { ok: true });
  const [{ code, address: to }] = f.mail;
  assert.equal(to, address);
  assert.match(code, /^\d{8}$/);
  assert.equal((await f.reset(wrong(code))).status, 400);
  for (const pass of ['short', ' '.repeat(10), 'a'.repeat(401)]) assert.equal((await f.reset(code, pass)).status, 400);
  assert.ok(cookies.every(auth.ownerFromCookieHeader));
  let closed = 0;
  const remove = auth.onPassphraseChange(() => closed++);
  const pair = await Promise.all([f.reset(code), f.reset(code)]);
  remove();
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 400]);
  assert.ok(pair.every(r => !r.headers.has('set-cookie')));
  assert.equal(closed, 1);
  assert.ok(!cookies.some(auth.ownerFromCookieHeader));
  assert.equal(auth.checkPassphrase(password).ok, false);
  assert.equal(auth.checkPassphrase(next).ok, true);
  assert.equal(ownerUid(), uid);
  assert.equal(auth.ownerName(), 'Alex');
  assert.equal(f.mail.length, 2);
  assert.ok(!f.mail[1].text.includes(next) && !f.mail[1].text.includes(code));
  assert.equal((await f.reset(code)).status, 400);
});

test('expiry, five guesses, resend cooldown and five requests per hour are enforced', async t => {
  await setup();
  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  const f = fixture();
  await f.request();
  const wait = await f.request();
  assert.equal(wait.status, 429);
  assert.equal(wait.headers.get('retry-after'), '60');
  const code = f.mail[0].code;
  for (let i = 0; i < 5; i++) assert.equal((await f.reset(wrong(code))).status, 400);
  assert.equal((await f.reset(code)).status, 400);
  time += 60_000;
  await f.request();
  time += 600_000;
  assert.equal((await f.reset(f.mail.at(-1).code)).status, 400);
  for (let i = 0; i < 3; i++) {
    assert.equal((await f.request()).status, 200);
    time += 60_000;
  }
  assert.equal((await f.request()).status, 429);
  assert.equal(f.mail.length, 5);
  time += 3_600_000;
  assert.equal((await f.request()).status, 200);
});

test('credential changes, re-enrollment, disabling and restarting invalidate issued codes', async () => {
  await setup();
  const before = 'independent change';
  const after = 'changed independently';
  auth.replacePassphrase(db.prepare('SELECT pass_hash FROM owner').get().pass_hash, before);
  for (const action of [
    async () => auth.changePassphrase(before, after),
    async () => setup('replacement@example.invalid'),
    async () => disableRecovery(),
  ]) {
    const f = fixture();
    await f.request();
    const { code } = f.mail[0];
    assert.equal((await fixture().reset(code)).status, 400);
    await action();
    assert.equal((await f.reset(code)).status, 400);
    assert.ok(auth.checkPassphrase(after).ok);
  }
  assert.equal((await fixture().request()).status, 409);
});

test('overlapping sends are blocked and a failed resend preserves the delivered code', async t => {
  await setup();
  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  let release, code;
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture(async (_, subject, text) => {
    if (!deliveredCode(text)) return;
    if (code) throw Error(address + ' ' + appPassword);
    code = deliveredCode(text);
    await gate;
  });
  const original = f.request();
  await new Promise(resolve => setImmediate(resolve));
  time += 61_000;
  assert.equal((await f.request()).status, 429);
  release();
  assert.equal((await original).status, 200);
  const failure = await f.request();
  assert.equal(failure.status, 503);
  const message = await failure.text();
  assert.ok(!message.includes(address) && !message.includes(appPassword));
  assert.equal((await f.reset(code)).status, 200);
});
