import dns from 'node:dns/promises';
import net from 'node:net';
import { registerRedaction } from './lib/log.js';
import type { Agent } from './types.js';
import { useSecretForHost } from './vault.js';

export type SecretAuthMode = 'bearer' | 'basic' | 'header' | 'query' | 'placeholder';
export type SecretHttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface SecretHttpParams {
  secret: string;
  url: string;
  method?: SecretHttpMethod;
  authMode?: SecretAuthMode;
  authHeader?: string;
  authPrefix?: string;
  authQueryParam?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutSeconds?: number;
}

export interface SecretHttpResult {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  redirectLocation?: string;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  resolvedSecretName: string;
}

export interface SecretHttpDeps {
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<{ address: string }[]>;
}

const FORBIDDEN_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'proxy-authorization',
  'upgrade',
]);

const STRIPPED_RESPONSE_HEADERS = new Set([
  'set-cookie',
  'authorization',
  'proxy-authorization',
  'cookie',
]);

const HEADER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const MAX_READ_BYTES = 64 * 1024;
const MAX_RETURN_CHARS = 16_000;

/** Returns true if an IPv4 or IPv6 address is loopback, private, link-local, metadata, or non-public. */
export function isBlockedIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleaned) return true;

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (cleaned.startsWith('::ffff:')) {
    const rest = cleaned.slice(7);
    if (net.isIPv4(rest)) return isBlockedIpv4(rest);
    const hexParts = rest.split(':');
    if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isBlockedIpv4(dotted);
    }
    return true;
  }

  if (net.isIPv4(cleaned)) return isBlockedIpv4(cleaned);
  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    // Unique local fc00::/7 (fc.. / fd..), link-local fe80::/10 (fe8.. / fe9.. / fea.. / feb..), multicast ff00::/8
    if (/^(fc|fd|fe[89ab]|ff)/.test(cleaned)) return true;
    // Expanded loopback 0:0:0:0:0:0:0:1 or all zeros
    const groups = cleaned.split(':').map((g) => parseInt(g || '0', 16));
    if (groups.every((g) => g === 0)) return true;
    if (groups.length === 8 && groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;
    return false;
  }
  return true;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / Tailscale)
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast + reserved
  return false;
}

/** Build all encodings of the secret that must be scrubbed from any returned text. */
export function buildSecretNeedles(secret: string, username?: string | null): string[] {
  const candidates = new Set<string>();
  const add = (s: string | null | undefined) => {
    if (s && s.length >= 4) candidates.add(s);
  };
  add(secret);
  add(encodeURIComponent(secret));
  add(Buffer.from(secret, 'utf8').toString('base64'));
  if (username != null) {
    add(Buffer.from(`${username}:${secret}`, 'utf8').toString('base64'));
  } else {
    add(Buffer.from(`:${secret}`, 'utf8').toString('base64'));
  }
  try {
    const jsonEscaped = JSON.stringify(secret).slice(1, -1);
    add(jsonEscaped);
  } catch { /* ignore */ }
  // Sort longest first so partial overlaps don't leave fragments behind.
  return [...candidates].sort((a, b) => b.length - a.length);
}

export function scrubSecretText(text: string, needles: string[]): string {
  let out = text;
  for (const needle of needles) {
    if (needle && out.includes(needle)) out = out.split(needle).join('[redacted]');
  }
  return out;
}

export function validateSecretHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL. Provide a full https:// URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Blind secret HTTP requests require https:// URLs so credentials are never sent in plaintext.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Do not put credentials inside the URL. Use auth_mode instead.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || net.isIP(host) !== 0 || host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost') || host.endsWith('.internal')) {
    throw new Error(`Host "${host}" is not permitted for blind secret HTTP requests.`);
  }
  return parsed;
}

function sanitizeHeaders(raw: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim();
    if (!HEADER_NAME_RE.test(key)) throw new Error(`Invalid header name "${k}".`);
    if (FORBIDDEN_REQUEST_HEADERS.has(key.toLowerCase())) {
      throw new Error(`Header "${key}" cannot be set manually.`);
    }
    if (/[\r\n]/.test(String(v))) throw new Error(`Header "${key}" contains invalid control characters.`);
    out[key] = String(v);
  }
  return out;
}

async function readBoundedText(res: Response): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) {
    const t = await res.text();
    if (t.length > MAX_RETURN_CHARS) return { text: t.slice(0, MAX_RETURN_CHARS), truncated: true };
    return { text: t, truncated: false };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let byteTruncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > MAX_READ_BYTES) {
        const remaining = MAX_READ_BYTES - total;
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        byteTruncated = true;
        try { await reader.cancel(); } catch { /* ignore */ }
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  const merged = Buffer.concat(chunks).toString('utf8');
  if (merged.length > MAX_RETURN_CHARS) {
    return { text: merged.slice(0, MAX_RETURN_CHARS), truncated: true };
  }
  return { text: merged, truncated: byteTruncated };
}

/**
 * Execute an authenticated HTTP request on behalf of an agent using a vault secret.
 * The secret value is injected server-side, restricted to the secret's allowedHosts,
 * never follows redirects with credentials, blocks private/loopback DNS targets,
 * and scrubs all encodings of the secret from the returned headers, body, and errors.
 */
export async function executeSecretHttpRequest(
  agent: Pick<Agent, 'id'>,
  params: SecretHttpParams,
  deps: SecretHttpDeps = {},
): Promise<SecretHttpResult> {
  const method: SecretHttpMethod = params.method ?? 'GET';
  const authMode: SecretAuthMode = params.authMode ?? 'bearer';
  const parsedUrl = validateSecretHttpUrl(params.url);

  // Check agent grant + allowedHosts before touching DNS or the network.
  const sec = await useSecretForHost(agent, params.secret, parsedUrl.hostname);
  if (!sec.ok) throw new Error(sec.error);

  const needles = buildSecretNeedles(sec.value, sec.username);
  registerRedaction(sec.value);
  for (const n of needles) registerRedaction(n);

  // SSRF / DNS rebinding check: resolve hostname and ensure every address is public.
  const lookup = deps.lookupImpl ?? ((h: string) => dns.lookup(h, { all: true }));
  let addresses: { address: string }[];
  try {
    addresses = await lookup(parsedUrl.hostname);
  } catch (e: any) {
    throw new Error(`Could not resolve host "${parsedUrl.hostname}": ${scrubSecretText(String(e?.message ?? e), needles)}`);
  }
  const isExplicitTailnetHost = parsedUrl.hostname.toLowerCase().endsWith('.ts.net');
  const isTailscaleCgnat = (ip: string): boolean => {
    const clean = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
    const parts = clean.split('.').map(Number);
    return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
  };
  if (!addresses.length || addresses.some((a) => isBlockedIp(a.address) && !(isExplicitTailnetHost && isTailscaleCgnat(a.address)))) {
    throw new Error(`Refused request: "${parsedUrl.hostname}" resolved to a private or loopback IP address.`);
  }

  const reqHeaders = sanitizeHeaders(params.headers);
  let reqBody = params.body;
  const targetUrl = new URL(parsedUrl.toString());

  if (authMode === 'bearer') {
    reqHeaders.Authorization = `Bearer ${sec.value}`;
  } else if (authMode === 'basic') {
    const user = sec.username ?? '';
    reqHeaders.Authorization = `Basic ${Buffer.from(`${user}:${sec.value}`, 'utf8').toString('base64')}`;
  } else if (authMode === 'header') {
    const headerName = (params.authHeader ?? '').trim();
    if (!HEADER_NAME_RE.test(headerName) || FORBIDDEN_REQUEST_HEADERS.has(headerName.toLowerCase())) {
      throw new Error('auth_mode "header" requires a valid auth_header name (e.g. X-API-Key).');
    }
    const prefix = params.authPrefix ?? '';
    if (/[\r\n]/.test(prefix)) throw new Error('auth_prefix contains invalid characters.');
    reqHeaders[headerName] = `${prefix}${sec.value}`;
  } else if (authMode === 'query') {
    const qp = (params.authQueryParam ?? '').trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(qp)) {
      throw new Error('auth_mode "query" requires a valid auth_query_param name (e.g. api_key).');
    }
    targetUrl.searchParams.set(qp, sec.value);
  } else if (authMode === 'placeholder') {
    let injected = false;
    const replace = (s: string) => {
      let next = s;
      if (next.includes('{{secret}}')) {
        next = next.split('{{secret}}').join(sec.value);
        injected = true;
      }
      if (next.includes('{{username}}')) {
        next = next.split('{{username}}').join(sec.username ?? '');
      }
      return next;
    };
    for (const key of Object.keys(reqHeaders)) {
      reqHeaders[key] = replace(reqHeaders[key]);
    }
    if (typeof reqBody === 'string') {
      reqBody = replace(reqBody);
    }
    if (!injected) {
      throw new Error('auth_mode "placeholder" requires {{secret}} in at least one header or body.');
    }
  }

  if ((method === 'GET' || method === 'HEAD') && reqBody !== undefined) {
    reqBody = undefined;
  }

  const timeoutMs = Math.min(60, Math.max(1, Math.round(params.timeoutSeconds ?? 30))) * 1000;
  const fetchImpl = deps.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchImpl(targetUrl.toString(), {
      method,
      headers: reqHeaders,
      body: reqBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e: any) {
    throw new Error(`HTTP request failed: ${scrubSecretText(String(e?.message ?? e), needles)}`);
  }

  const safeHeaders: Record<string, string> = {};
  let redirectLocation: string | undefined;
  res.headers.forEach((value, key) => {
    const lk = key.toLowerCase();
    if (STRIPPED_RESPONSE_HEADERS.has(lk)) return;
    const scrubbed = scrubSecretText(value, needles);
    if (lk === 'location') redirectLocation = scrubbed;
    safeHeaders[lk] = scrubbed;
  });

  const { text, truncated } = await readBoundedText(res);
  const scrubbedBody = scrubSecretText(text, needles);
  const safeUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;

  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    statusText: res.statusText,
    url: safeUrl,
    ...(redirectLocation ? { redirectLocation } : {}),
    headers: safeHeaders,
    body: scrubbedBody,
    truncated,
    resolvedSecretName: sec.resolvedName,
  };
}
