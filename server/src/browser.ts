import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { paths } from './config.js';
import { getSetting } from './db.js';
import { log } from './lib/log.js';
import type { Agent, BrowserStatus } from './types.js';
import { useSecretForLoginSite } from './vault.js';

/**
 * Structured Browser Automation via Chrome DevTools Protocol (CDP).
 *
 * Uses local Chrome/Brave/Chromium/Arc with `--headless=new` and a persistent
 * profile under `~/.kanobot/browser-profile` (or an external CDP endpoint via
 * `KANO_BROWSER_CDP_URL` / setting `browser.cdpUrl`), over the existing `ws`
 * dependency — zero extra browser binaries or npm packages required.
 */

const CANDIDATE_BROWSERS = [
  process.env.KANO_BROWSER_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Arc.app/Contents/MacOS/Arc',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((p): p is string => !!p);

export function findBrowserExecutable(): string | null {
  for (const p of CANDIDATE_BROWSERS) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch { /* ignore */ }
  }
  return null;
}

export function configuredCdpUrl(): string | null {
  const fromEnv = (process.env.KANO_BROWSER_CDP_URL ?? '').trim();
  if (fromEnv) return fromEnv;
  const fromSetting = getSetting<string>('browser.cdpUrl', '').trim();
  return fromSetting || null;
}

export function isValidBrowserUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const s = raw.trim();
  if (!s) return { ok: false, error: 'URL is required.' };
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);
  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? s : `https://${s}`);
  } catch {
    return { ok: false, error: `Invalid URL "${raw}".` };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, error: `Refused non-HTTP(S) URL protocol "${parsed.protocol}".` };
  }
  return { ok: true, url: parsed.toString() };
}

// ---------- Low-level CDP WebSocket client ----------
class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private closed = false;
  /** What the browser tells us without being asked (a tab closed, a page opened a dialog). */
  onEvent: ((method: string, params: any, sessionId?: string) => void) | null = null;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      let msg: any;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      } else if (typeof msg.method === 'string') this.onEvent?.(msg.method, msg.params ?? {}, msg.sessionId);
    });
    const onClose = () => {
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP connection closed'));
      }
      this.pending.clear();
    };
    ws.on('close', onClose);
    ws.on('error', onClose);
  }

  static connect(wsUrl: string, timeoutMs = 15_000): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { maxPayload: 32 * 1024 * 1024 });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`Timed out connecting to browser CDP (${timeoutMs}ms)`));
      }, timeoutMs);
      timer.unref?.();
      ws.once('open', () => { clearTimeout(timer); resolve(new CdpClient(ws)); });
      ws.once('error', (err) => { clearTimeout(timer); reject(err); });
    });
  }

  get isOpen() { return !this.closed && this.ws.readyState === WebSocket.OPEN; }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 25_000): Promise<any> {
    if (!this.isOpen) return Promise.reject(new Error('Browser CDP connection is closed'));
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Browser CDP call ${method} timed out`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(payload), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

// ---------- Browser process & per-agent session management ----------
interface AgentPage {
  targetId: string;
  sessionId: string;
  lastUsed: number;
}

let browserProc: ChildProcess | null = null;
let browserCdp: CdpClient | null = null;
let activeWsUrl: string | null = null;
/** False when connected to a browser the owner runs (KANO_BROWSER_CDP_URL), which is not ours to quit. */
let ownBrowser = false;
let starting: Promise<CdpClient> | null = null;
const agentPages = new Map<string, AgentPage>();
const openingPages = new Map<string, Promise<AgentPage>>();
/** Page scripts' alert/confirm boxes, answered so the page is not stuck, and told to the agent. */
const pageDialogs = new Map<string, string>();
/** One-off tabs in use (PDFs, watched pages). The browser is not idle while there are any. */
let oneOffTabs = 0;
let idleReaper: NodeJS.Timeout | null = null;

async function resolveExternalWsUrl(raw: string): Promise<string> {
  if (/^wss?:\/\//i.test(raw)) return raw;
  const base = raw.replace(/\/+$/, '');
  const res = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`External browser CDP at ${base} returned HTTP ${res.status}`);
  const data = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!data.webSocketDebuggerUrl) throw new Error(`External browser CDP at ${base} did not expose webSocketDebuggerUrl`);
  return data.webSocketDebuggerUrl;
}

/** Several agents may ask at once: they share one start, because a second Chrome on the same profile would quit at once. */
async function ensureBrowser(): Promise<CdpClient> {
  if (browserCdp?.isOpen) return browserCdp;
  starting ??= startBrowser().then((cdp) => { cdp.onEvent = onBrowserEvent; return cdp; }).finally(() => { starting = null; });
  return starting;
}

function onBrowserEvent(method: string, params: any, sessionId?: string) {
  const forget = (match: (p: AgentPage) => boolean) => { for (const [id, p] of agentPages) if (match(p)) agentPages.delete(id); };
  if (method === 'Target.detachedFromTarget') forget((p) => p.sessionId === params.sessionId); // the tab closed or crashed
  else if (method === 'Inspector.targetCrashed' && sessionId) forget((p) => p.sessionId === sessionId);
  else if (method === 'Page.javascriptDialogOpening' && sessionId) {
    const accept = params.type === 'alert' || params.type === 'beforeunload';
    void browserCdp?.send('Page.handleJavaScriptDialog', { accept }, sessionId).catch(() => {});
    if (params.type !== 'beforeunload') pageDialogs.set(sessionId, `The page showed ${params.type === 'alert' ? 'a message' : 'a question'}: "${String(params.message ?? '').slice(0, 400)}"${accept ? '' : ' (answered Cancel)'}`);
  }
}

/** A browser left running on our profile by a server that did not get to close it. */
async function adoptRunningBrowser(profileDir: string): Promise<{ cdp: CdpClient; wsUrl: string } | null> {
  try {
    const [port, wsPath] = fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split('\n').map((l) => l.trim());
    if (!/^\d+$/.test(port ?? '') || !wsPath?.startsWith('/devtools/browser/')) return null;
    const wsUrl = `ws://127.0.0.1:${port}${wsPath}`;
    return { cdp: await CdpClient.connect(wsUrl, 2_000), wsUrl };
  } catch { return null; }
}

async function startBrowser(): Promise<CdpClient> {
  agentPages.clear();
  pageDialogs.clear();

  const ext = configuredCdpUrl();
  if (ext) {
    const wsUrl = await resolveExternalWsUrl(ext);
    browserCdp = await CdpClient.connect(wsUrl);
    activeWsUrl = wsUrl;
    ownBrowser = false;
    ensureIdleReaper();
    return browserCdp;
  }

  const exe = findBrowserExecutable();
  if (!exe) {
    throw new Error('No Chromium-based browser (Chrome, Brave, Chromium, Edge, or Arc) was found on this machine. Install Chrome or set KANO_BROWSER_CDP_URL.');
  }
  const profileDir = path.join(paths.home, 'browser-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const running = await adoptRunningBrowser(profileDir);
  if (running) {
    browserCdp = running.cdp;
    activeWsUrl = running.wsUrl;
    ownBrowser = true;
    ensureIdleReaper();
    return browserCdp;
  }

  const wsUrl = await new Promise<string>((resolve, reject) => {
    const proc = spawn(exe, [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-extensions',
      '--window-size=1280,840',
      'about:blank',
    ], { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
    browserProc = proc;
    let settled = false;
    let stderrBuf = '';
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { proc.kill('SIGTERM'); } catch { /* ignore */ }
        reject(new Error(`Browser failed to expose CDP debugger within 15s.${stderrBuf ? ` ${stderrBuf.slice(-240)}` : ''}`));
      }
    }, 15_000);
    timer.unref?.();

    proc.stderr!.setEncoding('utf8');
    proc.stderr!.on('data', (chunk: string) => {
      if (settled) return; // Chrome keeps logging for as long as it runs
      stderrBuf += chunk;
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.once('error', (err) => {
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    });
    proc.once('exit', (code) => {
      if (browserProc === proc) browserProc = null; // an old browser's exit says nothing about its replacement
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Browser exited (${code}) before starting CDP: ${stderrBuf.slice(-240)}`));
      }
    });
  });

  browserCdp = await CdpClient.connect(wsUrl);
  activeWsUrl = wsUrl;
  ownBrowser = true;
  ensureIdleReaper();
  log.info('browser', `started structured headless Chrome (${path.basename(exe)})`);
  return browserCdp;
}

function ensureIdleReaper() {
  if (idleReaper) return;
  idleReaper = setInterval(() => {
    const cutoff = Date.now() - 10 * 60_000;
    for (const [aid, page] of agentPages.entries()) {
      if (page.lastUsed < cutoff) {
        void browserClose(aid);
      }
    }
    if (agentPages.size === 0 && openingPages.size === 0 && oneOffTabs === 0 && !starting && browserCdp && ownBrowser) {
      shutdownBrowser();
    }
  }, 60_000);
  idleReaper.unref?.();
}

async function ensureAgentPage(agentId: string): Promise<{ cdp: CdpClient; page: AgentPage }> {
  const cdp = await ensureBrowser();
  const existing = agentPages.get(agentId);
  if (existing) {
    existing.lastUsed = Date.now();
    return { cdp, page: existing };
  }
  // Two calls at once from one agent share its tab instead of opening one each.
  let opening = openingPages.get(agentId);
  if (!opening) {
    opening = openAgentPage(cdp).then((page) => { agentPages.set(agentId, page); return page; }).finally(() => openingPages.delete(agentId));
    openingPages.set(agentId, opening);
  }
  return { cdp, page: await opening };
}

async function openAgentPage(cdp: CdpClient): Promise<AgentPage> {
  const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const targetId = String(created.targetId);
  const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const sessionId = String(attached.sessionId);
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false }, sessionId).catch(() => {});
  return { targetId, sessionId, lastUsed: Date.now() };
}

/** Go to a page. A site that cannot be reached is an error, not a page of text saying so. */
async function navigate(cdp: CdpClient, sessionId: string, url: string, maxMs?: number) {
  const res = await cdp.send('Page.navigate', { url }, sessionId);
  if (res?.errorText && res.errorText !== 'net::ERR_ABORTED') throw new Error(`Could not open ${url}: ${res.errorText}.`);
  await waitForLoad(cdp, sessionId, maxMs);
}

/** Run something in a tab of its own, and close the tab afterwards. */
async function withOneOffTab<T>(fn: (cdp: CdpClient, sessionId: string) => Promise<T>): Promise<T> {
  oneOffTabs++;
  try {
    const cdp = await ensureBrowser();
    const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const targetId = String(created.targetId);
    try {
      const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      const sessionId = String(attached.sessionId);
      await cdp.send('Page.enable', {}, sessionId);
      return await fn(cdp, sessionId);
    } finally {
      await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  } finally { oneOffTabs--; }
}

async function evalJson<T = any>(cdp: CdpClient, sessionId: string, expression: string): Promise<T> {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  }, sessionId);
  if (res?.exceptionDetails) {
    const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Browser script error';
    throw new Error(String(msg).slice(0, 400));
  }
  return res?.result?.value as T;
}

// ---------- Keys ----------
const SPECIAL_KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  Home: { code: 'Home', keyCode: 36 },
  End: { code: 'End', keyCode: 35 },
  PageUp: { code: 'PageUp', keyCode: 33 },
  PageDown: { code: 'PageDown', keyCode: 34 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Space: { code: 'Space', keyCode: 32, text: ' ' },
};
const KEY_ALIASES: Record<string, string> = { return: 'Enter', esc: 'Escape', ' ': 'Space', spacebar: 'Space', del: 'Delete', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
const KEY_MODIFIERS: Record<string, number> = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

/** Press one key, e.g. "Enter", "a" or "Shift+Tab". Keys that type something need their text, or the page never acts on them (Enter would not send a form). */
async function pressKey(cdp: CdpClient, sessionId: string, raw: string): Promise<string> {
  const parts = raw === '+' || raw === ' ' ? [raw] : raw.split('+').map((p) => p.trim()).filter(Boolean);
  const last = parts.pop() ?? 'Enter';
  const modifiers = parts.reduce((m, p) => m | (KEY_MODIFIERS[p.toLowerCase()] ?? 0), 0);
  const name = KEY_ALIASES[last.toLowerCase()] ?? Object.keys(SPECIAL_KEYS).find((k) => k.toLowerCase() === last.toLowerCase()) ?? last;
  const info = SPECIAL_KEYS[name];
  const char = !info && [...name].length === 1 ? name : undefined;
  const text = modifiers & ~8 ? undefined : info?.text ?? char;
  const keyCode = info?.keyCode ?? (char ? char.toUpperCase().charCodeAt(0) : 0);
  const event = {
    key: name === 'Space' ? ' ' : name,
    code: info?.code ?? (char && /[a-z]/i.test(char) ? `Key${char.toUpperCase()}` : char && /\d/.test(char) ? `Digit${char}` : name),
    windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers,
  };
  await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, ...(text ? { text, unmodifiedText: text } : {}) }, sessionId);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event }, sessionId);
  return [...parts, name].join('+');
}

// ---------- Snapshot & DOM interaction scripts ----------
export interface BrowserElementRef {
  ref: string;
  tag: string;
  role: string;
  type?: string;
  label: string;
  value?: string;
  placeholder?: string;
  href?: string;
  disabled?: boolean;
  checked?: boolean;
  /** The choices of a drop-down list. */
  options?: string[];
}

export interface BrowserSnapshot {
  url: string;
  title: string;
  textExcerpt: string;
  elements: BrowserElementRef[];
  /** A message box the page showed, and how it was answered. */
  dialog?: string;
}

const SNAPSHOT_JS = `(() => {
  const isVisible = (el) => {
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const labelFor = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    const id = el.getAttribute('id');
    if (id) {
      const lbl = document.querySelector('label[for="' + CSS.escape(id) + '"]');
      if (lbl && lbl.innerText) return lbl.innerText.trim();
    }
    const parentLabel = el.closest('label');
    if (parentLabel && parentLabel.innerText) return parentLabel.innerText.trim();
    return (el.innerText || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name') || '').trim();
  };
  const selector = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [contenteditable="true"]';
  // Refs from an earlier look must not point at two things.
  for (const old of document.querySelectorAll('[data-kano-ref]')) old.removeAttribute('data-kano-ref');
  const nodes = Array.from(document.querySelectorAll(selector));
  const elements = [];
  let idx = 1;
  for (const el of nodes) {
    if (idx > 90) break;
    if (!isVisible(el)) continue;
    const ref = 'e' + idx++;
    el.setAttribute('data-kano-ref', ref);
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : undefined;
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'textarea' ? 'textbox' : tag === 'select' ? 'combobox' : type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : tag === 'input' ? 'textbox' : tag);
    const isPassword = type === 'password';
    const rawVal = (tag === 'input' || tag === 'textarea' || tag === 'select') ? String(el.value || '') : '';
    const item = {
      ref,
      tag,
      role,
      label: labelFor(el).replace(/\\s+/g, ' ').slice(0, 120),
    };
    if (type) item.type = type;
    if (rawVal) item.value = isPassword ? '••••••••' : rawVal.slice(0, 120);
    if (type === 'checkbox' || type === 'radio') item.checked = !!el.checked;
    if (tag === 'select') item.options = Array.from(el.options).slice(0, 40).map((o) => (o.text || o.value).trim().slice(0, 80));
    const ph = el.getAttribute('placeholder');
    if (ph) item.placeholder = ph.slice(0, 80);
    if (tag === 'a') {
      const href = el.getAttribute('href');
      if (href) item.href = href.slice(0, 200);
    }
    if (el.disabled) item.disabled = true;
    elements.push(item);
  }
  const textExcerpt = String(document.body?.innerText || '').replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 6000);
  return { url: location.href, title: document.title || '', textExcerpt, elements };
})()`;

async function waitForLoad(cdp: CdpClient, sessionId: string, maxMs = 8_000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const ready = await evalJson<string>(cdp, sessionId, 'document.readyState').catch(() => 'loading');
    if (ready === 'complete' || ready === 'interactive') {
      await new Promise((r) => setTimeout(r, 350));
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

export async function browserOpen(agentId: string, rawUrl: string): Promise<BrowserSnapshot> {
  const checked = isValidBrowserUrl(rawUrl);
  if (!checked.ok) throw new Error(checked.error);
  const { cdp, page } = await ensureAgentPage(agentId);
  await navigate(cdp, page.sessionId, checked.url);
  return takeSnapshot(cdp, page.sessionId);
}

async function takeSnapshot(cdp: CdpClient, sessionId: string): Promise<BrowserSnapshot> {
  const snap = await evalJson<BrowserSnapshot>(cdp, sessionId, SNAPSHOT_JS);
  const dialog = pageDialogs.get(sessionId);
  pageDialogs.delete(sessionId);
  return dialog ? { ...snap, dialog } : snap;
}

export async function browserSnapshot(agentId: string): Promise<BrowserSnapshot> {
  const { cdp, page } = await ensureAgentPage(agentId);
  return takeSnapshot(cdp, page.sessionId);
}

export async function browserClick(agentId: string, target: { ref?: string; selector?: string }): Promise<{ clicked: boolean; snapshot: BrowserSnapshot }> {
  const { cdp, page } = await ensureAgentPage(agentId);
  const sel = target.ref ? `[data-kano-ref=${JSON.stringify(target.ref)}]` : (target.selector ?? '');
  if (!sel) throw new Error('Specify either ref (e.g. "e4") or selector.');
  const clicked = await evalJson<boolean>(cdp, page.sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.focus?.();
    // A link meant for a new tab opens here: this session only sees its own tab.
    const link = el.closest('a[target]');
    if (link && link.target !== '_self') link.target = '_self';
    el.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Element not found for ${target.ref ? `ref "${target.ref}"` : `selector "${target.selector}"`}. Call browser_snapshot to refresh refs.`);
  await new Promise((r) => setTimeout(r, 500));
  await waitForLoad(cdp, page.sessionId, 3_500);
  const snapshot = await takeSnapshot(cdp, page.sessionId);
  return { clicked: true, snapshot };
}

async function fillElementValue(cdp: CdpClient, sessionId: string, sel: string, value: string, submit = false): Promise<boolean> {
  return await evalJson<boolean>(cdp, sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.focus?.();
    const val = ${JSON.stringify(value)};
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (el.isContentEditable) {
      el.textContent = val;
    } else if (el.tagName === 'SELECT') {
      const want = val.trim().toLowerCase();
      const all = Array.from(el.options);
      const opt = all.find((o) => o.value === val) || all.find((o) => o.text.trim().toLowerCase() === want) || all.find((o) => want && o.text.toLowerCase().includes(want));
      if (!opt) throw new Error('No option "' + val + '". Options: ' + all.slice(0, 30).map((o) => o.text.trim()).join(', '));
      el.value = opt.value;
      opt.selected = true;
    } else if (type === 'checkbox' || type === 'radio') {
      const on = !/^(false|0|no|off|unchecked)?$/i.test(val.trim());
      if (el.checked !== on) el.click();
      return true;
    } else {
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (${JSON.stringify(submit)}) {
      const form = el.closest('form');
      if (form) form.requestSubmit ? form.requestSubmit() : form.submit();
      else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    }
    return true;
  })()`);
}

export async function browserFill(agentId: string, opts: { ref?: string; selector?: string; value: string; submit?: boolean }): Promise<{ filled: boolean; snapshot: BrowserSnapshot }> {
  const { cdp, page } = await ensureAgentPage(agentId);
  const sel = opts.ref ? `[data-kano-ref=${JSON.stringify(opts.ref)}]` : (opts.selector ?? '');
  if (!sel) throw new Error('Specify either ref (e.g. "e2") or selector.');
  const ok = await fillElementValue(cdp, page.sessionId, sel, opts.value, !!opts.submit);
  if (!ok) throw new Error(`Element not found for ${opts.ref ? `ref "${opts.ref}"` : `selector "${opts.selector}"`}. Call browser_snapshot to refresh refs.`);
  if (opts.submit) {
    await new Promise((r) => setTimeout(r, 600));
    await waitForLoad(cdp, page.sessionId, 4_000);
  }
  const snapshot = await takeSnapshot(cdp, page.sessionId);
  return { filled: true, snapshot };
}

/**
 * Blindly fill a Vault secret (username and/or password) into the current page,
 * enforcing domain matching against the current page URL. Secret values are
 * never returned to the agent or logged.
 */
export async function browserFillSecret(
  agent: Pick<Agent, 'id'>,
  opts: { secretName: string; ref?: string; selector?: string; field?: 'password' | 'username'; submit?: boolean },
): Promise<{ filled: true; secret: string; field: 'password' | 'username'; host: string }> {
  const { cdp, page } = await ensureAgentPage(agent.id);
  const currentUrl = await evalJson<string>(cdp, page.sessionId, 'location.href');
  if (!currentUrl || currentUrl === 'about:blank') {
    throw new Error('Open the login page with browser_open first before filling a Vault secret.');
  }
  const sec = await useSecretForLoginSite(agent, opts.secretName, currentUrl);
  if (!sec.ok) throw new Error(sec.error);

  const field = opts.field ?? 'password';
  const valueToFill = field === 'username' ? (sec.username ?? '') : sec.value;
  if (!valueToFill) {
    throw new Error(field === 'username' ? `Vault secret "${sec.resolvedName}" has no username saved.` : `Vault secret "${sec.resolvedName}" has no value.`);
  }
  const sel = opts.ref
    ? `[data-kano-ref=${JSON.stringify(opts.ref)}]`
    : (opts.selector ?? (field === 'password' ? 'input[type="password"]' : 'input[type="email"], input[type="text"], input[name*="user" i], input[name*="email" i]'));
  const ok = await fillElementValue(cdp, page.sessionId, sel, valueToFill, !!opts.submit);
  if (!ok) throw new Error(`Could not find ${field} input field on this page. Run browser_snapshot and pass its ref.`);
  let host = '';
  try { host = new URL(currentUrl).hostname; } catch { host = currentUrl; }
  return { filled: true, secret: sec.resolvedName, field, host };
}

export async function browserPressKey(agentId: string, key: string): Promise<{ pressed: string; snapshot: BrowserSnapshot }> {
  const { cdp, page } = await ensureAgentPage(agentId);
  const k = await pressKey(cdp, page.sessionId, key.trim() || 'Enter');
  await new Promise((r) => setTimeout(r, 400));
  await waitForLoad(cdp, page.sessionId, 3_500); // Enter may have sent a form
  const snapshot = await takeSnapshot(cdp, page.sessionId);
  return { pressed: k, snapshot };
}

export async function browserExtract(agentId: string, selector?: string, maxChars = 16_000): Promise<{ url: string; title: string; content: string }> {
  const { cdp, page } = await ensureAgentPage(agentId);
  const limit = Math.max(500, Math.min(32_000, maxChars));
  return await evalJson(cdp, page.sessionId, `(() => {
    const root = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.querySelector("main, article, [role=main]") || document.body'};
    const text = String(root?.innerText || document.body?.innerText || '').replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
    return { url: location.href, title: document.title || '', content: text.slice(0, ${limit}) };
  })()`);
}

export async function browserScreenshot(agentId: string, fullPage = false): Promise<{ url: string; title: string; dataUrl: string }> {
  const { cdp, page } = await ensureAgentPage(agentId);
  const meta = await evalJson<{ url: string; title: string }>(cdp, page.sessionId, '({ url: location.href, title: document.title || "" })');
  const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: fullPage }, page.sessionId);
  return { ...meta, dataUrl: `data:image/jpeg;base64,${shot.data}` };
}

export async function browserClose(agentId: string): Promise<{ closed: boolean }> {
  const page = agentPages.get(agentId);
  if (!page) return { closed: false };
  agentPages.delete(agentId);
  if (browserCdp?.isOpen) {
    await browserCdp.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
  }
  return { closed: true };
}

export async function renderHtmlToPdf(html: string): Promise<Buffer> {
  return withOneOffTab(async (cdp, sessionId) => {
    const frameTree = await cdp.send('Page.getFrameTree', {}, sessionId);
    const frameId = String(frameTree?.frameTree?.frame?.id ?? '');
    await cdp.send('Page.setDocumentContent', { frameId, html }, sessionId);
    await new Promise((r) => setTimeout(r, 250));
    const printed = await cdp.send('Page.printToPDF', {
      printBackground: true,
      preferCSSPageSize: true,
      marginTop: 0.55,
      marginBottom: 0.55,
      marginLeft: 0.55,
      marginRight: 0.55,
    }, sessionId, 30_000);
    return Buffer.from(String(printed.data || ''), 'base64');
  });
}

export async function fetchRenderedText(rawUrl: string, selector?: string, maxChars = 16_000): Promise<{ url: string; title: string; content: string }> {
  const checked = isValidBrowserUrl(rawUrl);
  if (!checked.ok) throw new Error(checked.error);
  return withOneOffTab(async (cdp, sessionId) => {
    await navigate(cdp, sessionId, checked.url, 12_000);
    const limit = Math.max(500, Math.min(32_000, maxChars));
    return await evalJson(cdp, sessionId, `(() => {
      const root = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.querySelector("main, article, [role=main]") || document.body'};
      const text = String(root?.innerText || document.body?.innerText || '').replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
      return { url: location.href, title: document.title || '', content: text.slice(0, ${limit}) };
    })()`);
  });
}

export function browserStatus(): BrowserStatus {
  const exe = findBrowserExecutable();
  const cdpUrl = configuredCdpUrl() ?? activeWsUrl;
  return {
    available: !!(exe || configuredCdpUrl()),
    executablePath: exe,
    activeSessions: agentPages.size,
    cdpUrl,
  };
}

// ---------- Persistent "Sign in once" Interactive Live Browser ----------

const OWNER_LIVE_ID = '__owner_live__';
const LIVE_W = 1280;
const LIVE_H = 800;

export interface LiveBrowserFrame {
  active: boolean;
  url: string;
  title: string;
  width: number;
  height: number;
  dataUrl: string | null;
}

export interface SavedBrowserSite {
  domain: string;
  cookies: number;
}

async function captureLiveFrame(cdp: CdpClient, sessionId: string): Promise<LiveBrowserFrame> {
  const meta = await evalJson<{ url: string; title: string }>(cdp, sessionId, '({ url: location.href, title: document.title || "" })').catch(() => ({ url: '', title: '' }));
  const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }, sessionId);
  return {
    active: true,
    url: meta.url,
    title: meta.title,
    width: LIVE_W,
    height: LIVE_H,
    dataUrl: `data:image/jpeg;base64,${shot.data}`,
  };
}

export async function liveBrowserOpen(rawUrl?: string): Promise<LiveBrowserFrame> {
  const { cdp, page } = await ensureAgentPage(OWNER_LIVE_ID);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: LIVE_W, height: LIVE_H, deviceScaleFactor: 1, mobile: false }, page.sessionId).catch(() => {});
  if (rawUrl && rawUrl.trim()) {
    const checked = isValidBrowserUrl(rawUrl);
    if (!checked.ok) throw new Error(checked.error);
    await navigate(cdp, page.sessionId, checked.url, 12_000);
  }
  return captureLiveFrame(cdp, page.sessionId);
}

export async function liveBrowserFrame(): Promise<LiveBrowserFrame> {
  if (!agentPages.has(OWNER_LIVE_ID) || !browserCdp?.isOpen) {
    return { active: false, url: '', title: '', width: LIVE_W, height: LIVE_H, dataUrl: null };
  }
  const { cdp, page } = await ensureAgentPage(OWNER_LIVE_ID);
  return captureLiveFrame(cdp, page.sessionId);
}

export type LiveBrowserInputEvent =
  | { type: 'click'; x: number; y: number; button?: 'left' | 'right' }
  | { type: 'wheel'; x: number; y: number; deltaX?: number; deltaY?: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string }
  | { type: 'back' | 'forward' | 'reload' };

export async function liveBrowserInput(ev: LiveBrowserInputEvent): Promise<LiveBrowserFrame> {
  const { cdp, page } = await ensureAgentPage(OWNER_LIVE_ID);
  if (ev.type === 'click') {
    const x = Math.max(0, Math.min(LIVE_W, Math.round(ev.x)));
    const y = Math.max(0, Math.min(LIVE_H, Math.round(ev.y)));
    const button = ev.button === 'right' ? 'right' : 'left';
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }, page.sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 }, page.sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 }, page.sessionId);
    await new Promise((r) => setTimeout(r, 220));
  } else if (ev.type === 'wheel') {
    const x = Math.max(0, Math.min(LIVE_W, Math.round(ev.x)));
    const y = Math.max(0, Math.min(LIVE_H, Math.round(ev.y)));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: Math.round(ev.deltaX ?? 0), deltaY: Math.round(ev.deltaY ?? 0) }, page.sessionId);
    await new Promise((r) => setTimeout(r, 140));
  } else if (ev.type === 'text') {
    const txt = String(ev.text ?? '').slice(0, 1000);
    if (txt) await cdp.send('Input.insertText', { text: txt }, page.sessionId);
    await new Promise((r) => setTimeout(r, 120));
  } else if (ev.type === 'key') {
    await pressKey(cdp, page.sessionId, String(ev.key ?? 'Enter'));
    await new Promise((r) => setTimeout(r, 260));
  } else if (ev.type === 'back') {
    await evalJson(cdp, page.sessionId, 'history.back()').catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
  } else if (ev.type === 'forward') {
    await evalJson(cdp, page.sessionId, 'history.forward()').catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
  } else if (ev.type === 'reload') {
    await cdp.send('Page.reload', {}, page.sessionId);
    await waitForLoad(cdp, page.sessionId, 10_000);
  }
  return captureLiveFrame(cdp, page.sessionId);
}

export async function liveBrowserClose(): Promise<{ closed: boolean }> {
  return browserClose(OWNER_LIVE_ID);
}

export async function listBrowserSavedSites(): Promise<SavedBrowserSite[]> {
  if (!findBrowserExecutable() && !configuredCdpUrl()) return [];
  const { cdp, page } = await ensureAgentPage(OWNER_LIVE_ID);
  const res = await cdp.send('Network.getAllCookies', {}, page.sessionId).catch(() => ({ cookies: [] }));
  const counts = new Map<string, number>();
  for (const ck of (res?.cookies ?? []) as Array<{ domain?: string }>) {
    const dom = String(ck.domain ?? '').replace(/^\./, '').toLowerCase();
    if (!dom || dom === 'localhost' || dom === '127.0.0.1') continue;
    counts.set(dom, (counts.get(dom) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([domain, cookies]) => ({ domain, cookies }))
    .sort((a, b) => b.cookies - a.cookies || a.domain.localeCompare(b.domain))
    .slice(0, 60);
}

export async function clearBrowserSiteCookies(domain: string): Promise<{ cleared: number }> {
  const target = domain.trim().replace(/^\./, '').toLowerCase();
  if (!target) return { cleared: 0 };
  const { cdp, page } = await ensureAgentPage(OWNER_LIVE_ID);
  const res = await cdp.send('Network.getAllCookies', {}, page.sessionId).catch(() => ({ cookies: [] }));
  let cleared = 0;
  for (const ck of (res?.cookies ?? []) as Array<{ name?: string; domain?: string; path?: string }>) {
    const dom = String(ck.domain ?? '').replace(/^\./, '').toLowerCase();
    if (dom === target || dom.endsWith(`.${target}`)) {
      await cdp.send('Network.deleteCookies', { name: ck.name, domain: ck.domain, path: ck.path }, page.sessionId).catch(() => {});
      cleared++;
    }
  }
  return { cleared };
}

export function shutdownBrowser() {
  if (idleReaper) { clearInterval(idleReaper); idleReaper = null; }
  agentPages.clear();
  pageDialogs.clear();
  if (browserCdp) {
    // An adopted browser has no process here to stop, so it is asked to quit.
    if (ownBrowser && !browserProc && browserCdp.isOpen) void browserCdp.send('Browser.close').catch(() => {});
    browserCdp.close();
    browserCdp = null;
  }
  if (browserProc && !browserProc.killed) {
    try { browserProc.kill('SIGTERM'); } catch { /* ignore */ }
  }
  browserProc = null;
  activeWsUrl = null;
}
