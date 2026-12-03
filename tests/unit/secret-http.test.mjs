import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanobot-secret-http-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const { db, now } = await import('../../server/src/db.ts');
const vault = await import('../../server/src/vault.ts');
const secretHttp = await import('../../server/src/secret-http.ts');
const policy = await import('../../server/src/policy.ts');
await import('../../server/src/bridge/tools-secrets.ts');
const registry = await import('../../server/src/bridge/registry.ts');

function seedAgent(id, profile) {
  const ts = now();
  db.prepare(
    `INSERT INTO agents(id,profile,name,role,description,avatar_shape,avatar_color,is_main,pinned,sort,provider,model,effort,exec_target,voice,voice_speed,voice_language,status,bridge_token_hash,created_at,updated_at)
     VALUES (?,?,?,?,?,'orb','ink',0,0,1,'custom','test','low','none','alloy',1.0,'en','ready','hash',?,?)`,
  ).run(id, profile, profile, 'tester', '', ts, ts);
  return { id, profile, name: profile };
}

const agentA = seedAgent('agent_a', 'kanoa');
const agentB = seedAgent('agent_b', 'kanob');

test('normalizeAllowedHosts & hostMatchesPattern enforce strict domain rules', () => {
  assert.deepEqual(
    vault.normalizeAllowedHosts('https://api.github.com/v3, *.linear.app; api.github.com'),
    ['api.github.com', '*.linear.app'],
  );

  assert.throws(() => vault.normalizeAllowedHosts('*'), /Invalid allowed host/);
  assert.throws(() => vault.normalizeAllowedHosts('*.com'), /Invalid allowed host/);
  assert.throws(() => vault.normalizeAllowedHosts('*.co.uk'), /too broad/);
  assert.throws(() => vault.normalizeAllowedHosts('127.0.0.1'), /IP addresses are not allowed/);
  assert.throws(() => vault.normalizeAllowedHosts('localhost'), /Invalid allowed host|Local/);
  assert.throws(() => vault.normalizeAllowedHosts('router.local'), /Local\/internal/);

  assert.equal(vault.hostMatchesPattern('api.linear.app', '*.linear.app'), true);
  assert.equal(vault.hostMatchesPattern('v2.api.linear.app', '*.linear.app'), true);
  assert.equal(vault.hostMatchesPattern('linear.app', '*.linear.app'), false);
  assert.equal(vault.hostMatchesPattern('evil-linear.app', '*.linear.app'), false);
});

test('isBlockedIp blocks private, loopback, link-local, metadata, and CGNAT addresses', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.2', '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(secretHttp.isBlockedIp(ip), true, `expected ${ip} to be blocked`);
  }
  for (const ip of ['1.1.1.1', '140.82.121.6', '8.8.8.8', '2606:4700:4700::1111']) {
    assert.equal(secretHttp.isBlockedIp(ip), false, `expected ${ip} to be allowed`);
  }
});

test('executeSecretHttpRequest enforces grants, allowedHosts, HTTPS, and DNS SSRF checks', async () => {
  const tokenVal = 'ghp_SuperSecretTokenValue987654321';
  const noHostSec = await vault.createSecret({
    name: 'Desktop Only Login',
    service: 'Example',
    kind: 'password',
    value: 'pw_desktop_only_1234',
    agentIds: [agentA.id],
  });
  assert.deepEqual(noHostSec.allowedHosts, []);

  await vault.createSecret({
    name: 'GitHub Token',
    service: 'GitHub',
    kind: 'token',
    username: 'octocat',
    allowedHosts: ['api.github.com', '*.example-api.dev'],
    value: tokenVal,
    agentIds: [agentA.id],
  });

  const publicDns = async () => [{ address: '140.82.121.6' }];
  const fakeFetch = async () => new Response('ok', { status: 200 });

  // Unpermitted agent B
  await assert.rejects(
    () => secretHttp.executeSecretHttpRequest(agentB, { secret: 'GitHub Token', url: 'https://api.github.com/user' }, { lookupImpl: publicDns, fetchImpl: fakeFetch }),
    /have not been granted/,
  );

  // Secret without allowedHosts configured
  await assert.rejects(
    () => secretHttp.executeSecretHttpRequest(agentA, { secret: 'Desktop Only Login', url: 'https://api.github.com/user' }, { lookupImpl: publicDns, fetchImpl: fakeFetch }),
    /no allowed API hosts configured/,
  );

  // Host not in allowedHosts (exfiltration attempt)
  await assert.rejects(
    () => secretHttp.executeSecretHttpRequest(agentA, { secret: 'GitHub Token', url: 'https://evil.example.org/steal' }, { lookupImpl: publicDns, fetchImpl: fakeFetch }),
    /not allowed for secret/,
  );

  // Plaintext HTTP rejected
  await assert.rejects(
    () => secretHttp.executeSecretHttpRequest(agentA, { secret: 'GitHub Token', url: 'http://api.github.com/user' }, { lookupImpl: publicDns, fetchImpl: fakeFetch }),
    /require https:\/\//,
  );

  // DNS rebinding / SSRF to private IP rejected
  await assert.rejects(
    () => secretHttp.executeSecretHttpRequest(agentA, { secret: 'GitHub Token', url: 'https://api.github.com/user' }, { lookupImpl: async () => [{ address: '169.254.169.254' }], fetchImpl: fakeFetch }),
    /private or loopback IP/,
  );
});

test('executeSecretHttpRequest supports all auth modes, blocks redirects, and scrubs echoed secrets', async () => {
  const tokenVal = 'tok_VerySecretApiKey+Slash/Equals==';
  const user = 'evan@example.com';
  await vault.createSecret({
    name: 'Acme API',
    service: 'Acme',
    kind: 'api_key',
    username: user,
    allowedHosts: ['api.acme.test'],
    value: tokenVal,
    agentIds: [agentA.id],
  });

  const publicDns = async () => [{ address: '93.184.216.34' }];
  const basicB64 = Buffer.from(`${user}:${tokenVal}`).toString('base64');

  // 1. Bearer auth + echo scrubbing + stripping Set-Cookie
  let captured = null;
  const res1 = await secretHttp.executeSecretHttpRequest(
    agentA,
    { secret: 'Acme API', url: 'https://api.acme.test/v1/echo', method: 'GET', authMode: 'bearer' },
    {
      lookupImpl: publicDns,
      fetchImpl: async (url, init) => {
        captured = { url, init };
        return new Response(
          JSON.stringify({
            raw: tokenVal,
            encoded: encodeURIComponent(tokenVal),
            b64: Buffer.from(tokenVal).toString('base64'),
            safe: 'hello',
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'x-echo': `Bearer ${tokenVal}`,
              'set-cookie': 'session=supersecretcookie',
            },
          },
        );
      },
    },
  );
  assert.equal(captured.init.redirect, 'manual');
  assert.equal(captured.init.headers.Authorization, `Bearer ${tokenVal}`);
  assert.equal(res1.ok, true);
  assert.equal(res1.body.includes(tokenVal), false);
  assert.equal(res1.body.includes(encodeURIComponent(tokenVal)), false);
  assert.equal(res1.body.includes(Buffer.from(tokenVal).toString('base64')), false);
  assert.equal(res1.body.includes('hello'), true);
  assert.equal(res1.headers['x-echo'], 'Bearer [redacted]');
  assert.equal('set-cookie' in res1.headers, false);

  // 2. Basic auth + scrubbing basic base64 token
  const res2 = await secretHttp.executeSecretHttpRequest(
    agentA,
    { secret: 'Acme API', url: 'https://api.acme.test/v1/basic', authMode: 'basic' },
    {
      lookupImpl: publicDns,
      fetchImpl: async (_url, init) => {
        assert.equal(init.headers.Authorization, `Basic ${basicB64}`);
        return new Response(`echo Basic ${basicB64}`, { status: 200 });
      },
    },
  );
  assert.equal(res2.body.includes(basicB64), false);
  assert.equal(res2.body, 'echo Basic [redacted]');

  // 3. Custom header + query + placeholder + manual redirect reporting
  const res3 = await secretHttp.executeSecretHttpRequest(
    agentA,
    {
      secret: 'Acme API',
      url: 'https://api.acme.test/v1/redirect',
      method: 'POST',
      authMode: 'header',
      authHeader: 'X-API-Key',
      authPrefix: 'Key ',
      body: '{"ok":true}',
    },
    {
      lookupImpl: publicDns,
      fetchImpl: async (_url, init) => {
        assert.equal(init.headers['X-API-Key'], `Key ${tokenVal}`);
        return new Response('', { status: 302, headers: { location: `https://other.test/?leak=${encodeURIComponent(tokenVal)}` } });
      },
    },
  );
  assert.equal(res3.status, 302);
  assert.equal(res3.redirectLocation, 'https://other.test/?leak=[redacted]');

  const res4 = await secretHttp.executeSecretHttpRequest(
    agentA,
    { secret: 'Acme API', url: 'https://api.acme.test/v1/items', authMode: 'query', authQueryParam: 'api_key' },
    {
      lookupImpl: publicDns,
      fetchImpl: async (url) => {
        assert.equal(new URL(String(url)).searchParams.get('api_key'), tokenVal);
        return new Response('{"items":[]}', { status: 200 });
      },
    },
  );
  assert.equal(res4.url, 'https://api.acme.test/v1/items'); // query string stripped from returned URL

  const res5 = await secretHttp.executeSecretHttpRequest(
    agentA,
    {
      secret: 'Acme API',
      url: 'https://api.acme.test/oauth/token',
      method: 'POST',
      authMode: 'placeholder',
      headers: { 'Content-Type': 'application/json' },
      body: '{"user":"{{username}}","client_secret":"{{secret}}"}',
    },
    {
      lookupImpl: publicDns,
      fetchImpl: async (_url, init) => {
        assert.equal(init.body, `{"user":"${user}","client_secret":"${tokenVal}"}`);
        return new Response('{"access":"ok"}', { status: 200 });
      },
    },
  );
  assert.equal(res5.ok, true);
});

test('secret_http_request tool is registered, categorized under apps, and scales risk by HTTP method', async () => {
  const tool = registry.getTool('secret_http_request');
  assert.ok(tool, 'expected secret_http_request to be registered');
  assert.equal(policy.toolCategory('secret_http_request'), 'apps');

  const getPol = await tool.policy({ secret: 'Acme API', url: 'https://api.acme.test/v1/items', method: 'GET', auth_mode: 'bearer', timeout_seconds: 30 }, {});
  assert.equal(getPol.risk, 'internal');
  assert.equal(getPol.facets.host, 'api.acme.test');
  assert.equal(getPol.facets.secret, 'acme api');

  const postPol = await tool.policy({ secret: 'Acme API', url: 'https://api.acme.test/v1/items', method: 'POST', auth_mode: 'bearer', timeout_seconds: 30 }, {});
  assert.equal(postPol.risk, 'external-send');
});
