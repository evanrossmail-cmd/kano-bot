import { z } from 'zod';
import { recordChange } from '../history.js';
import type { ToolPolicy } from '../policy.js';
import { executeSecretHttpRequest, validateSecretHttpUrl } from '../secret-http.js';
import { matchSecretsForSite, ownerProfileForAgent } from '../vault.js';
import { defineTool } from './registry.js';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function safeHostOf(url: string): string {
  try { return new URL(url.trim()).hostname.toLowerCase(); } catch { return ''; }
}

function safePathOf(url: string): string {
  try {
    const u = new URL(url.trim());
    return `${u.origin}${u.pathname}`;
  } catch {
    return clip(url, 120);
  }
}

defineTool({
  name: 'find_vault_login',
  description:
    'Find granted Vault logins or tokens matching a website URL or domain (returns names, usernames, login_hosts, and match type — never secret values). '
    + 'Use this before signing into a site with computer_fill_secret or calling an API with secret_http_request.',
  schema: z.object({
    url: z.string().min(3).max(1000).describe('Website URL or domain to match, e.g. "https://github.com/login" or "app.linear.app"'),
  }),
  activity: (a) => ({ kind: 'working', text: `Checking Vault logins for ${clip(a.url, 32)}` }),
  handler: (a, ctx) => {
    const { hostname, matches } = matchSecretsForSite(ctx.agent.id, a.url);
    if (!hostname) return { result: { error: 'Provide a valid website URL or domain name.' } };
    return {
      result: {
        hostname,
        matches: matches.map((m) => ({
          name: m.name,
          kind: m.kind,
          service: m.service,
          username: m.username,
          login_hosts: m.loginHosts,
          allowed_hosts: m.allowedHosts,
          match_kind: m.matchKind,
        })),
        ...(matches.length === 0 ? { note: `No granted Vault login matched "${hostname}". Use list_secrets to inspect all granted items, or ask the owner to add "${hostname}" under Login sites in Settings → Secrets.` } : {}),
      },
    };
  },
});

defineTool({
  name: 'get_owner_profile',
  description:
    'Read the owner\'s saved Contact Profile (full name, email, phone, company, address, etc.) so you can pre-fill everyday forms, bookings, or correspondence without asking for basic contact details.',
  schema: z.object({}),
  activity: () => ({ kind: 'working', text: 'Checking Owner Contact Profile for form details' }),
  handler: (_a, ctx) => {
    const res = ownerProfileForAgent(ctx.agent.id);
    if (!res.allowed) {
      return { result: { allowed: false, fields: {}, note: 'Owner Contact Profile sharing is not enabled for this agent. The owner can enable it in Settings → Secrets.' } };
    }
    const keys = Object.keys(res.fields);
    return {
      result: {
        allowed: true,
        fields: res.fields,
        ...(keys.length === 0 ? { note: 'Owner Contact Profile is empty. The owner can fill in contact fields in Settings → Secrets.' } : {}),
      },
    };
  },
});

defineTool({
  name: 'secret_http_request',
  description:
    'Make an HTTPS API request authenticated with a secret from the owner\'s vault without ever seeing the secret value. '
    + 'The Kanto server injects the credential (Bearer token, Basic auth, custom header, query parameter, or {{secret}}/{{username}} placeholders) '
    + 'and scrubs any echoed credential from the response. Only works for secrets granted to you AND only to hosts in that secret\'s allowed_hosts list (check list_secrets first).',
  schema: z.object({
    secret: z.string().min(1).max(80).describe('Exact name of the vault secret to authenticate with (see list_secrets)'),
    url: z.string().min(8).max(2000).describe('Full https:// target URL whose host is in the secret\'s allowed_hosts'),
    method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    auth_mode: z.enum(['bearer', 'basic', 'header', 'query', 'placeholder']).default('bearer')
      .describe('How the server injects the secret: bearer (Authorization: Bearer), basic (Authorization: Basic user:secret), header (custom auth_header), query (auth_query_param), or placeholder ({{secret}} / {{username}} inside headers or body)'),
    auth_header: z.string().max(64).optional().describe('Required when auth_mode is "header", e.g. X-API-Key'),
    auth_prefix: z.string().max(40).optional().describe('Optional prefix for auth_mode "header", e.g. "Token "'),
    auth_query_param: z.string().max(64).optional().describe('Required when auth_mode is "query", e.g. api_key'),
    headers: z.record(z.string(), z.string()).optional().describe('Additional request headers (e.g. Content-Type, Accept)'),
    body: z.string().max(64_000).optional().describe('Optional request body for POST/PUT/PATCH/DELETE'),
    timeout_seconds: z.number().int().min(1).max(60).default(30),
  }),
  activity: (a) => {
    const host = safeHostOf(a.url) || 'API';
    return { kind: 'working', text: `${a.method} ${clip(host, 28)} using vault secret "${clip(a.secret, 24)}"` };
  },
  policy: (a): ToolPolicy => {
    const host = safeHostOf(a.url);
    const readOnly = a.method === 'GET' || a.method === 'HEAD';
    const target = safePathOf(a.url);
    return {
      risk: readOnly ? 'internal' : 'external-send',
      facets: {
        secret: a.secret.trim().toLowerCase(),
        host,
        method: a.method,
      },
      title: `${a.method} ${target} with vault secret "${a.secret}"`,
      detail: `Authenticated ${a.method} request via ${a.auth_mode} auth (secret value is injected by Kanto and hidden from the agent).`,
      payload: {
        secret: a.secret,
        method: a.method,
        url: target,
        auth_mode: a.auth_mode,
        ...(a.auth_header ? { auth_header: a.auth_header } : {}),
        ...(a.auth_query_param ? { auth_query_param: a.auth_query_param } : {}),
      },
    };
  },
  handler: async (a, ctx) => {
    // Validate URL shape upfront so malformed URLs return a clean tool error.
    try { validateSecretHttpUrl(a.url); } catch (e: any) { return { result: { error: String(e?.message ?? e) } }; }

    try {
      const res = await executeSecretHttpRequest(ctx.agent, {
        secret: a.secret,
        url: a.url,
        method: a.method,
        authMode: a.auth_mode,
        authHeader: a.auth_header,
        authPrefix: a.auth_prefix,
        authQueryParam: a.auth_query_param,
        headers: a.headers,
        body: a.body,
        timeoutSeconds: a.timeout_seconds,
      });

      recordChange({
        actor: ctx.actor,
        targetType: 'external',
        targetId: ctx.agent.id,
        targetLabel: `Blind API ${a.method} ${res.url} (secret "${res.resolvedSecretName}")`,
        action: 'run',
        reason: `HTTP ${res.status} via ${a.auth_mode} auth; secret value was never exposed to the agent`,
        runId: ctx.run?.id,
        chatId: ctx.chat.id,
        restorable: false,
        restoreNote: 'External HTTP requests cannot be undone automatically.',
      });

      return {
        result: {
          ok: res.ok,
          status: res.status,
          status_text: res.statusText,
          url: res.url,
          ...(res.redirectLocation ? { redirect_location: res.redirectLocation, redirect_note: 'Redirects are never followed automatically with vault credentials.' } : {}),
          headers: res.headers,
          body: res.body,
          truncated: res.truncated,
        },
      };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});
