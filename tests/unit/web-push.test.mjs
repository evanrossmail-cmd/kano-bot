import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-webpush-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';
const { db } = await import('../../server/src/db.ts');
const push = await import('../../server/src/web-push.ts');
const { notify, getApnsStatus, saveApnsConfig, setNotificationPreferences } = await import('../../server/src/notifications.ts');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const signIn = (hash, expires = Date.now() + 60_000) =>
  db.prepare('INSERT INTO auth_sessions(token_hash,label,created_at,last_seen_at,expires_at) VALUES (?,?,?,?,?)').run(hash, '', 1, 1, expires);

function decrypt(body, ec, auth) {
  const salt = body.subarray(0, 16), n = body[20], theirs = body.subarray(21, 21 + n), data = body.subarray(21 + n);
  const hkdf = (s, salt_, info, len) => Buffer.from(crypto.hkdfSync('sha256', s, salt_, info, len));
  const ikm = hkdf(ec.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ec.getPublicKey(), theirs]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2);
  return plain.subarray(0, -1).toString();
}

test('encryption matches the worked example in RFC 8291', () => {
  const out = push.encryptPush('When I grow up, I want to be a watermelon',
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg',
    { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url') });
  assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('a notice reaches a signed-in browser, readable only there, and stops with its sign-in', async () => {
  const seen = [];
  let status = 201;
  const service = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d)).on('end', () => { seen.push({ headers: req.headers, body: Buffer.concat(parts) }); res.writeHead(status).end(); });
  });
  await new Promise((r) => service.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${service.address().port}`;
  const until = async (n) => { for (let i = 0; seen.length < n && i < 100; i++) await new Promise((r) => setTimeout(r, 20)); assert.equal(seen.length, n); };
  try {
    const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
    const auth = crypto.randomBytes(16);
    const sub = { endpoint: origin + '/one', p256dh: ec.getPublicKey().toString('base64url'), auth: auth.toString('base64url') };
    signIn('phone');
    push.saveWebPush({ ...sub, session: 'phone', label: 'iPhone' });
    push.saveWebPush({ ...sub, session: 'phone', label: 'iPhone' });
    assert.equal(push.listWebPush().length, 1);

    const n = notify({ kind: 'routine', title: 'Morning', text: 'Two meetings today' });
    await until(1);
    assert.ok(!seen[0].body.includes('Two meetings'));
    const got = JSON.parse(decrypt(seen[0].body, ec, auth));
    assert.deepEqual([got.id, got.title, got.text, got.badge], [n.id, 'Morning', 'Two meetings today', 1]);

    const [, jwt, k] = seen[0].headers.authorization.match(/^vapid t=(.+), k=(.+)$/);
    assert.equal(k, await push.webPushKey());
    const [h, c, s] = jwt.split('.');
    const pub = Buffer.from(k, 'base64url');
    const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
    assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
    assert.equal(JSON.parse(Buffer.from(c, 'base64url')).aud, origin);

    setNotificationPreferences({ onRoutine: false });
    notify({ kind: 'routine', text: 'Switched off' });
    setNotificationPreferences({ onRoutine: true });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(seen.length, 1);

    db.prepare('DELETE FROM auth_sessions').run();
    notify({ kind: 'agent', text: 'Signed out' });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(seen.length, 1);

    signIn('phone');
    push.saveWebPush({ ...sub, session: 'phone' });
    status = 410;
    notify({ kind: 'agent', text: 'Gone' });
    await until(2);
    for (let i = 0; push.listWebPush().length && i < 50; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(push.listWebPush().length, 0);
  } finally { service.closeAllConnections(); service.close(); }
});

test('only real push services are accepted', () => {
  const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
  const rest = { p256dh: ec.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url'), session: 'phone' };
  for (const endpoint of ['https://web.push.apple.com/abc', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/x']) push.saveWebPush({ ...rest, endpoint });
  for (const endpoint of ['https://example.com/x', 'http://web.push.apple.com/x', 'https://push.apple.com.evil.test/x', 'https://192.168.1.1/x', 'nonsense']) {
    assert.throws(() => push.saveWebPush({ ...rest, endpoint }), /does not know/);
  }
  assert.throws(() => push.saveWebPush({ ...rest, endpoint: 'https://web.push.apple.com/abc', p256dh: 'abc' }), /incomplete/);
});

test('an Apple key file, which has several lines, can be saved', async () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  await saveApnsConfig({ teamId: 'TEAM', keyId: 'KEY', p8Key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  assert.equal((await getApnsStatus()).configured, true);
});
