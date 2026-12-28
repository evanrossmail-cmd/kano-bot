// Test stand-ins for two outside services, so Kanto Bot's sign-in and app-connection
// flows can be exercised end to end on this Mac without real accounts.
//
//   Identity provider   a small OpenID Connect provider standing in for Google
//   Connection platform the handful of platform endpoints Kanto Bot calls, standing in for Composio
//
// They speak the same wire formats as the real services (discovery, PKCE, signed ID
// tokens; the session, link and connected-account endpoints), which is what lets
// Kanto Bot's real code run against them unchanged. They prove Kanto Bot's side of
// each flow. They do not prove anything about the real services. Kanto Bot only
// talks to them in test mode (KANO_TEST_OIDC_ISSUER, KANO_TEST_COMPOSIO_URL).
import crypto from 'node:crypto';
import http from 'node:http';

const PORT = Number(process.env.STANDIN_PORT ?? 18910);
const BASE = `http://127.0.0.1:${PORT}`;
const b64u = (b) => Buffer.from(b).toString('base64url');
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const page = (res, title, body) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;max-width:460px;margin:80px auto;padding:0 20px;color:#222"><p style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#a33">Test stand-in, not a real service</p>${body}</body>`); };
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => r(b)); });

// ---------------- identity provider ----------------
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'standin-1';
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, use: 'sig', alg: 'RS256' };
const CLIENT = { id: 'standin-client.apps.example', secret: 'standin-client-secret-value' };
let person = { sub: 'person-1', email: 'alex@example.com', name: 'Alex Example', email_verified: true };
const codes = new Map();

function idToken(claims) {
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }));
  const body = b64u(JSON.stringify(claims));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey);
  return `${head}.${body}.${b64u(sig)}`;
}

// ---------------- connection platform ----------------
const KEY = 'standin-platform-key';
const TOOLKITS = [
  { slug: 'gmail', name: 'Gmail', auth_schemes: ['OAUTH2'], composio_managed_auth_schemes: ['OAUTH2'], no_auth: false, meta: { description: 'Read, search and send email.', categories: [{ name: 'Email' }] } },
  { slug: 'googlecalendar', name: 'Google Calendar', auth_schemes: ['OAUTH2'], composio_managed_auth_schemes: ['OAUTH2'], no_auth: false, meta: { description: 'See and manage calendar events.', categories: [{ name: 'Productivity' }] } },
  { slug: 'notion', name: 'Notion', auth_schemes: ['OAUTH2'], composio_managed_auth_schemes: ['OAUTH2'], no_auth: false, meta: { description: 'Pages and databases.', categories: [{ name: 'Productivity' }] } },
  { slug: 'github', name: 'GitHub', auth_schemes: ['OAUTH2'], composio_managed_auth_schemes: ['OAUTH2'], no_auth: false, meta: { description: 'Repositories, issues and pull requests.', categories: [{ name: 'Developer tools' }] } },
  { slug: 'twitter', name: 'X (Twitter)', auth_schemes: ['OAUTH2'], composio_managed_auth_schemes: [], no_auth: false, meta: { description: 'Posts and profiles.', categories: [{ name: 'Social' }] } },
];
const sessions = new Map(); // id -> user id
const accounts = new Map(); // id -> { id, user_id, toolkit, status, callback, created_at }
const links = new Map(); // link id -> account id
const executed = [];
let n = 0;

const acctOut = (a) => ({
  id: a.id, status: a.status, user_id: a.user_id, toolkit: { slug: a.toolkit }, auth_config: { id: `ac_${a.toolkit}`, is_composio_managed: true, is_disabled: false, auth_scheme: 'OAUTH2' },
  is_disabled: false, created_at: a.created_at, updated_at: a.created_at, data: { scope: 'read write' }, state: { authScheme: 'OAUTH2', val: { status: a.status } }, status_reason: null, test_request_endpoint: '',
});
const sessionOut = (id) => ({ session_id: id, mcp: { type: 'http', url: `${BASE}/mcp/${id}` }, tool_router_tools: [], config: { user_id: sessions.get(id) } });

const spoken = []; // what Kanto asked the speech stand-in to say
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE);
  const p = url.pathname;
  try {
    // ----- speech (stands in for xAI text-to-speech, used by voice memos) -----
    if (p === '/xai/tts/voices') return json(res, 200, { voices: [{ voice_id: 'eve', name: 'Eve' }] });
    if (p === '/xai/tts' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      spoken.push({ text: body.text, voice: body.voice_id, auth: req.headers.authorization ?? '' });
      // A real, tiny MPEG audio frame header followed by silence; enough for players to accept it.
      const frame = Buffer.concat([Buffer.from([0xff, 0xf3, 0x14, 0xc4]), Buffer.alloc(140)]);
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return res.end(Buffer.concat(Array(20).fill(frame)));
    }
    // ----- identity provider -----
    if (p === '/idp/.well-known/openid-configuration') {
      return json(res, 200, { issuer: `${BASE}/idp`, authorization_endpoint: `${BASE}/idp/authorize`, token_endpoint: `${BASE}/idp/token`, jwks_uri: `${BASE}/idp/jwks`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'], scopes_supported: ['openid', 'email', 'profile'] });
    }
    if (p === '/idp/jwks') return json(res, 200, { keys: [jwk] });
    if (p === '/idp/authorize') {
      const q = url.searchParams;
      if (q.get('client_id') !== CLIENT.id || q.get('response_type') !== 'code' || !q.get('code_challenge')) return page(res, 'Sign in', '<h1>Bad request</h1>');
      const back = (extra) => { const u = new URL(q.get('redirect_uri')); u.searchParams.set('state', q.get('state') ?? ''); for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v); return u.href; };
      const code = b64u(crypto.randomBytes(18));
      codes.set(code, { challenge: q.get('code_challenge'), nonce: q.get('nonce'), redirect: q.get('redirect_uri'), scope: q.get('scope') ?? '', person: { ...person } });
      return page(res, 'Sign in', `<h1>Sign in as ${person.name}</h1><p>${person.email}</p><p>Kanto Bot is asking for: <b id="scope">${q.get('scope')}</b></p><p><a id="allow" href="${back({ code })}">Continue</a> &nbsp; <a id="cancel" href="${back({ error: 'access_denied' })}">Cancel</a></p>`);
    }
    if (p === '/idp/token' && req.method === 'POST') {
      const f = new URLSearchParams(await readBody(req));
      const basic = (req.headers.authorization ?? '').startsWith('Basic ') ? Buffer.from(req.headers.authorization.slice(6), 'base64').toString().split(':').map(decodeURIComponent) : null;
      const [cid, secret] = basic ?? [f.get('client_id'), f.get('client_secret')];
      const c = codes.get(f.get('code') ?? '');
      codes.delete(f.get('code') ?? '');
      if (cid !== CLIENT.id || secret !== CLIENT.secret) return json(res, 401, { error: 'invalid_client' });
      if (!c || c.redirect !== f.get('redirect_uri') || b64u(crypto.createHash('sha256').update(f.get('code_verifier') ?? '').digest()) !== c.challenge) return json(res, 400, { error: 'invalid_grant' });
      const t = Math.floor(Date.now() / 1000);
      return json(res, 200, { access_token: b64u(crypto.randomBytes(12)), token_type: 'Bearer', expires_in: 300, scope: c.scope, id_token: idToken({ iss: `${BASE}/idp`, aud: CLIENT.id, iat: t, exp: t + 300, nonce: c.nonce, ...c.person }) });
    }

    // ----- connection platform: the hosted sign-in page a Connect Link opens -----
    const link = p.match(/^\/link\/([\w-]+)(\/(allow|cancel))?$/);
    if (link) {
      const a = accounts.get(links.get(link[1]) ?? '');
      if (!a) return page(res, 'Connect', '<h1>This link is not valid</h1>');
      const tk = TOOLKITS.find((t) => t.slug === a.toolkit);
      if (!link[3]) return page(res, `Connect ${tk.name}`, `<h1>Connect ${tk.name}</h1><p>This stands in for ${tk.name}'s own sign-in page.</p><p><a id="allow" href="/link/${link[1]}/allow">Allow</a> &nbsp; <a id="cancel" href="/link/${link[1]}/cancel">Cancel</a></p>`);
      const ok = link[3] === 'allow';
      a.status = ok ? 'ACTIVE' : 'FAILED';
      const u = new URL(a.callback);
      u.searchParams.set('status', ok ? 'success' : 'failed');
      u.searchParams.set('connected_account_id', a.id);
      res.writeHead(302, { location: u.href });
      return res.end();
    }

    // ----- test controls -----
    if (p === '/__test/person' && req.method === 'POST') { person = { ...person, ...JSON.parse(await readBody(req)) }; return json(res, 200, person); }
    if (p === '/__test/foreign-account' && req.method === 'POST') {
      const b = JSON.parse(await readBody(req));
      const a = { id: `ca_foreign_${++n}`, user_id: 'someone-else', toolkit: b.toolkit, status: 'ACTIVE', callback: '', created_at: new Date().toISOString() };
      accounts.set(a.id, a);
      return json(res, 200, { id: a.id });
    }
    if (p === '/__test/state') return json(res, 200, { accounts: [...accounts.values()], sessions: [...sessions], executed, client: CLIENT, key: KEY, spoken });

    // ----- connection platform: API -----
    if (p.startsWith('/api/v3')) {
      if (req.headers['x-api-key'] !== KEY) return json(res, 401, { error: { message: 'invalid api key' } });
      const path = p.replace(/^\/api\/v3(\.1)?/, '');
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? JSON.parse((await readBody(req)) || '{}') : {};
      if (path === '/toolkits') {
        return json(res, 200, { items: TOOLKITS, next_cursor: null, total_pages: 1, current_page: 1, total_items: TOOLKITS.length });
      }
      if (path === '/tool_router/session' && req.method === 'POST') {
        const id = `trs_${++n}`;
        sessions.set(id, body.user_id);
        return json(res, 201, sessionOut(id));
      }
      const sess = path.match(/^\/tool_router\/session\/([\w-]+)(\/(link|execute))?$/);
      if (sess) {
        if (!sessions.has(sess[1])) return json(res, 404, { error: { message: 'session not found' } });
        if (!sess[3]) return json(res, 200, sessionOut(sess[1]));
        if (sess[3] === 'link') {
          const tk = TOOLKITS.find((t) => t.slug === body.toolkit);
          if (!tk) return json(res, 404, { error: { message: 'toolkit not found' } });
          if (!tk.composio_managed_auth_schemes.length) return json(res, 400, { error: { message: `No managed auth for ${tk.slug}; an auth config is required` } });
          const a = { id: `ca_${++n}`, user_id: sessions.get(sess[1]), toolkit: tk.slug, status: 'INITIATED', callback: body.callback_url, created_at: new Date().toISOString() };
          accounts.set(a.id, a);
          const ln = `ln_${++n}`;
          links.set(ln, a.id);
          return json(res, 201, { link_token: ln, redirect_url: `${BASE}/link/${ln}`, connected_account_id: a.id, expires_at: new Date(Date.now() + 600_000).toISOString() });
        }
        const user = sessions.get(sess[1]);
        const tk = String(body.tool_slug ?? '').split('_')[0].toLowerCase();
        const has = [...accounts.values()].some((a) => a.user_id === user && a.toolkit === tk && a.status === 'ACTIVE');
        executed.push({ user, tool: body.tool_slug, arguments: body.arguments, allowed: has });
        return json(res, 200, has ? { result_type: 'completed', data: { ok: true, tool: body.tool_slug, echo: body.arguments }, error: null, log_id: `log_${++n}` } : { result_type: 'failed', data: null, error: `No active connection for ${tk}`, log_id: `log_${++n}` });
      }
      if (path === '/connected_accounts' && req.method === 'GET') {
        const users = url.searchParams.getAll('user_ids').flatMap((v) => v.split(','));
        const items = [...accounts.values()].filter((a) => !users.length || users.includes(a.user_id)).map(acctOut);
        return json(res, 200, { items, next_cursor: null, total_pages: 1, current_page: 1, total_items: items.length });
      }
      const one = path.match(/^\/connected_accounts\/([\w-]+)$/);
      if (one && req.method === 'GET') { const a = accounts.get(one[1]); return a ? json(res, 200, acctOut(a)) : json(res, 404, { error: { message: 'not found' } }); }
      if (one && req.method === 'DELETE') { accounts.delete(one[1]); return json(res, 200, { success: true }); }
      if (path === '/tools') return json(res, 200, { items: [{ slug: `${String(url.searchParams.get('toolkit_slug')).toUpperCase()}_FETCH_ITEMS`, name: 'Fetch items', description: 'Read items.' }], next_cursor: null, total_pages: 1 });
      return json(res, 404, { error: { message: `no stand-in for ${req.method} ${path}` } });
    }
    json(res, 404, { error: 'not found' });
  } catch (e) { json(res, 500, { error: String(e?.message ?? e) }); }
});
server.listen(PORT, '127.0.0.1');

// Stop with the test process that started it.
const parent = Number(process.env.KANO_TEST_PARENT_PID ?? 0);
if (parent) setInterval(() => { try { process.kill(parent, 0); } catch { process.exit(0); } }, 2000).unref();
