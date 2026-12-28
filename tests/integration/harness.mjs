// Shared harness for the integration and browser tests.
//
// It starts a throwaway Kanto Bot (its own KANO_HOME in a temp folder, its own
// ports) against the REAL pinned Hermes install, with agents pointed at the
// scripted test model. Nothing here touches the real ~/.kanobot data, the
// Keychain, or any outside account.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const HERMES_INSTALL = process.env.KANO_HERMES_INSTALL ?? path.join(os.homedir(), '.kanobot', 'hermes-agent');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function hermesAvailable() {
  return fs.existsSync(path.join(HERMES_INSTALL, '.hermes', 'bin', 'hermes'));
}

class StartFailed extends Error {}

export class Kanto {
  constructor(opts = {}) {
    this.port = opts.port ?? 18787;
    this.hermesPort = opts.hermesPort ?? 18642;
    this.modelPort = opts.modelPort ?? 18799;
    this.home = opts.home ?? fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-it-'));
    this.base = `http://127.0.0.1:${this.port}`;
    this.cookie = '';
    this.server = null;
    this.model = null;
    this.logFile = path.join(this.home, 'test-server.log');
    /** Extra settings for this test server only (the local-computer tests point it at the real virtual machine). */
    this.extraEnv = opts.env ?? {};
    /** Local stand-ins for the identity provider and the connection platform (tests/standins). Off unless asked for. */
    this.standinPort = opts.standins ? (opts.standinPort ?? 18910) : null;
    this.standinBase = this.standinPort ? `http://127.0.0.1:${this.standinPort}` : null;
    this.standin = null;
  }

  async startStandins() {
    if (!this.standinPort || this.standin) return;
    this.standin = spawn(process.execPath, [path.join(REPO, 'tests', 'standins', 'server.mjs')], { env: { ...process.env, STANDIN_PORT: String(this.standinPort), KANO_TEST_PARENT_PID: String(process.pid) }, stdio: 'ignore' });
    await this.waitUntil(async () => (await fetch(`${this.standinBase}/__test/state`).catch(() => null))?.ok, 10_000, 'test stand-ins to start');
  }
  async standinState() { return (await fetch(`${this.standinBase}/__test/state`)).json(); }
  async standinPost(p, body) { return (await fetch(`${this.standinBase}${p}`, { method: 'POST', body: JSON.stringify(body) })).json(); }

  env() {
    return {
      PATH: process.env.PATH, HOME: process.env.HOME, USER: process.env.USER ?? '', LANG: 'en_GB.UTF-8', TMPDIR: process.env.TMPDIR ?? '',
      KANO_HOME: this.home, KANO_HERMES_INSTALL: HERMES_INSTALL, KANO_TEST_MODE: '1', KANO_PORT: String(this.port), KANO_HERMES_PORT: String(this.hermesPort),
      KANO_SCRIPTED_MODEL_URL: `http://127.0.0.1:${this.modelPort}/v1`, KANO_PUBLIC_URL: this.base,
      // If this test process dies without cleaning up, the server notices and stops itself.
      KANO_TEST_PARENT_PID: String(process.pid),
      // The Antigravity CLI on this Mac is signed in to a real account; the tests must neither see nor use it.
      KANO_AGY_BIN: path.join(this.home, 'no-antigravity-cli'),
      ...(this.standinBase ? { KANO_TEST_OIDC_ISSUER: `${this.standinBase}/idp`, KANO_TEST_COMPOSIO_URL: this.standinBase, KANO_TEST_XAI_URL: `${this.standinBase}/xai` } : {}),
      ...this.extraEnv,
    };
  }

  /** A leftover server from an interrupted run would silently answer in place of the new one, so refuse to start over it. */
  async assertPortsFree() {
    for (const [what, url] of [['Kanto test server', `${this.base}/api/health`], ['Hermes test gateway', `http://127.0.0.1:${this.hermesPort}/health`], ['scripted model', `http://127.0.0.1:${this.modelPort}/health`]]) {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500) }).catch(() => null);
      if (r) throw new Error(`Something is already listening where the ${what} should start (${url}). A previous test run was probably interrupted; stop that process and try again.`);
    }
  }

  async startModel() {
    if (this.model) return;
    this.model = spawn(process.execPath, [path.join(REPO, 'tests', 'scripted-model', 'server.mjs')], { env: { ...process.env, SCRIPTED_MODEL_PORT: String(this.modelPort), KANO_TEST_PARENT_PID: String(process.pid) }, stdio: 'ignore' });
    await this.waitUntil(async () => (await fetch(`http://127.0.0.1:${this.modelPort}/health`).catch(() => null))?.ok, 10_000, 'scripted model to start');
  }

  async start() {
    if (!this.model) await this.assertPortsFree();
    await this.startModel();
    await this.startStandins();
    const out = fs.openSync(this.logFile, 'a');
    const built = path.join(REPO, 'server', 'dist', 'index.js');
    const useBuilt = process.env.KANO_TEST_USE_BUILD === '1' && fs.existsSync(built);
    const args = useBuilt ? [built] : ['--import', 'tsx', path.join(REPO, 'server', 'src', 'index.ts')];
    const proc = spawn(process.execPath, args, { cwd: path.join(REPO, 'server'), env: this.env(), stdio: ['ignore', out, out] });
    this.server = proc;
    let exited = null;
    proc.on('exit', (code) => { exited = code ?? -1; if (this.server === proc) this.server = null; });
    await this.waitUntil(async () => {
      if (exited !== null) throw new StartFailed(`The Kanto server exited (code ${exited}) while starting:\n${fs.readFileSync(this.logFile, 'utf8').slice(-1500)}`);
      const r = await fetch(`${this.base}/api/health`).catch(() => null);
      return r && (await r.json()).ok === true;
    }, 150_000, 'Kanto server and Hermes gateway to become healthy');
  }

  async stop() {
    const proc = this.server;
    if (!proc) return;
    await new Promise((resolve) => {
      const force = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } }, 30_000);
      // A timer left running keeps the finished test process alive for its full 30 seconds.
      proc.once('exit', () => { clearTimeout(force); resolve(); });
      proc.kill('SIGTERM');
    });
    this.server = null;
    await sleep(500);
  }

  async restart() { await this.stop(); await this.start(); }

  async destroy({ keep = false } = {}) {
    await this.stop();
    if (this.model) { this.model.kill('SIGTERM'); this.model = null; }
    if (this.standin) { this.standin.kill('SIGTERM'); this.standin = null; }
    if (!keep) fs.rmSync(this.home, { recursive: true, force: true });
  }

  async api(method, p, body, extra = {}) {
    const headers = { origin: this.base, ...(this.cookie ? { cookie: this.cookie } : {}), ...(body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...(extra.headers ?? {}) };
    const res = await fetch(`${this.base}/api${p}`, { method, headers, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(extra.timeoutMs ?? 60_000) });
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) if (c.startsWith('kano_session=')) this.cookie = c.split(';')[0];
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, json, headers: res.headers };
  }
  async get(p) { const r = await this.api('GET', p); if (r.status >= 400) throw new Error(`GET ${p} -> ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`); return r.json; }
  async post(p, body = {}) { const r = await this.api('POST', p, body); if (r.status >= 400) throw new Error(`POST ${p} -> ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`); return r.json; }
  async put(p, body = {}) { const r = await this.api('PUT', p, body); if (r.status >= 400) throw new Error(`PUT ${p} -> ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`); return r.json; }
  async patch(p, body = {}) { const r = await this.api('PATCH', p, body); if (r.status >= 400) throw new Error(`PATCH ${p} -> ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`); return r.json; }
  async del(p) { const r = await this.api('DELETE', p); if (r.status >= 400) throw new Error(`DELETE ${p} -> ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`); return r.json; }

  async waitUntil(fn, timeoutMs, what) {
    const t0 = Date.now();
    let last;
    while (Date.now() - t0 < timeoutMs) {
      try { last = await fn(); if (last) return last; } catch (e) { if (e instanceof StartFailed) throw e; last = e; }
      await sleep(250);
    }
    throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
  }

  async setup(name = 'Tester', passphrase = 'correct horse battery staple') {
    const r = await this.api('POST', '/auth/setup', { name, passphrase });
    if (r.status !== 200) throw new Error(`setup failed: ${r.status} ${JSON.stringify(r.json)}`);
    this.passphrase = passphrase;
    return this.get('/bootstrap');
  }

  rows(chatId) { return this.get(`/chats/${chatId}?limit=400`).then((d) => d.rows); }

  /** Send a message and wait until every run it started has finished. Returns the runs and the rows added. */
  async say(chatId, text, opts = {}) {
    const before = (await this.rows(chatId)).length ? Math.max(...(await this.rows(chatId)).map((r) => r.seq)) : 0;
    const { runs } = await this.post(`/chats/${chatId}/messages`, { text, ...(opts.attachmentIds ? { attachmentIds: opts.attachmentIds } : {}) });
    if (opts.wait === false) return { runs, rows: [] };
    const done = await this.waitRuns(runs.map((r) => r.id), opts.timeoutMs ?? 90_000);
    const rows = (await this.rows(chatId)).filter((r) => r.seq > before);
    return { runs: done, rows };
  }
  async waitRuns(ids, timeoutMs = 90_000) {
    return this.waitUntil(async () => {
      const runs = await Promise.all(ids.map((id) => this.get(`/runs/${id}`)));
      return runs.every((r) => !['queued', 'running', 'waiting'].includes(r.status)) ? runs : null;
    }, timeoutMs, `runs ${ids.join(', ')} to finish`);
  }
  waitRunState(id, states, timeoutMs = 60_000) {
    return this.waitUntil(async () => { const r = await this.get(`/runs/${id}`); return states.includes(r.status) ? r : null; }, timeoutMs, `run ${id} to be ${states.join('/')}`);
  }
}

export const lastText = (rows) => [...rows].reverse().find((r) => r.body.type === 'message' && r.body.role === 'assistant' && !r.body.interim)?.body.text ?? '';
export const toolRows = (rows, name) => rows.filter((r) => r.body.type === 'tool' && (!name || r.body.name === name));
export const cards = (rows, kind) => rows.filter((r) => r.body.type === 'card' && r.body.card === kind).map((r) => r.body);

/** Every file under a folder whose bytes contain the needle. Used to prove a secret was not written anywhere it should not be. */
export function filesContaining(root, needle) {
  const hits = [];
  const buf = Buffer.from(needle);
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (!['node_modules', '.git', 'tools', 'hermes-agent'].includes(e.name)) walk(p); continue; }
      try { if (fs.statSync(p).size < 80_000_000 && fs.readFileSync(p).includes(buf)) hits.push(path.relative(root, p)); } catch { /* unreadable */ }
    }
  };
  walk(root);
  return hits;
}
