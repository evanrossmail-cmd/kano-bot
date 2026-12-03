import { getAgentRow, listAgents, provisionAgent } from './agents.js';
import { db, getSetting, now, setSetting } from './db.js';
import { profileChanged } from './hermes/gateway.js';
import { touchProfileEnv } from './hermes/profiles.js';
import { OWNER, recordChange } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { keychain } from './lib/keychain.js';
import type { Agent, SecretRef } from './types.js';

/**
 * The vault. Kano's database holds only references: a name, what it is for, who
 * may use it, and the Keychain account that holds the value. Values are in the
 * macOS Keychain and are read at the moment of use, by the tool that needs them.
 *
 * Two kinds of thing live here:
 *   - Secrets for tools (site logins and the like). An agent can use one only
 *     if it has been granted that secret; the value is typed into the page by
 *     the server and never returned to the model, so it does not appear in
 *     prompts, transcripts, memory or logs.
 *   - Provider keys for Hermes (e.g. ANTHROPIC_API_KEY). Hermes fetches these
 *     itself through scripts/kano-secret-helper.sh when it loads a profile.
 */
const changed = () => hub.emit({ type: 'changed', what: 'vault' });
const grants = (id: string) => db.prepare('SELECT agent_id, tool FROM secret_grants WHERE secret_id=?').all(id) as { agent_id: string; tool: string }[];

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Normalize a list (or comma/newline string) of allowed API host patterns for blind HTTP requests.
 * Accepts exact domains (`api.github.com`) and subdomain wildcards (`*.linear.app`).
 * Rejects bare wildcards, single-label/TLD wildcards (`*.com`), loopback/local hosts, and IP literals.
 */
export function normalizeAllowedHosts(input: unknown): string[] {
  const rawItems: string[] = Array.isArray(input)
    ? input.filter((x): x is string => typeof x === 'string')
    : typeof input === 'string'
      ? input.split(/[\s,;]+/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawItems) {
    let s = raw.trim().toLowerCase();
    if (!s) continue;
    // Strip scheme, path, query, fragment, and optional port if user pasted a URL.
    if (/^https?:\/\//.test(s)) {
      try { s = new URL(s).hostname.toLowerCase(); } catch { throw new Error(`Invalid allowed host "${raw}".`); }
    } else {
      s = s.split('/')[0].split('?')[0].split('#')[0].replace(/:\d+$/, '');
    }
    s = s.replace(/\.$/, '');
    const wildcard = s.startsWith('*.');
    const domain = wildcard ? s.slice(2) : s;
    const labels = domain.split('.');
    if (labels.length < 2 || labels.some((l) => !HOST_LABEL_RE.test(l))) {
      throw new Error(`Invalid allowed host "${raw}". Use a domain like api.github.com or *.example.com.`);
    }
    if (labels.every((l) => /^\d+$/.test(l))) {
      throw new Error(`IP addresses are not allowed in allowed hosts ("${raw}"). Use a domain name.`);
    }
    const tld = labels[labels.length - 1];
    if (tld === 'local' || tld === 'localhost' || tld === 'internal' || domain === 'localhost') {
      throw new Error(`Local/internal hostnames are not allowed ("${raw}").`);
    }
    // Prevent overly broad wildcards like *.co.uk or *.com (require at least 2 labels after *. and non-2-char-2nd-level+2-char-tld).
    if (wildcard && labels.length === 2 && labels[0].length <= 3 && tld.length <= 2) {
      throw new Error(`Wildcard "${raw}" is too broad. Specify your domain (e.g. *.example.co.uk).`);
    }
    const normalized = wildcard ? `*.${domain}` : domain;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
    if (out.length >= 20) break;
  }
  return out;
}

export function hostMatchesPattern(hostname: string, pattern: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  const p = pattern.trim().toLowerCase().replace(/\.$/, '');
  if (!h || !p) return false;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1); // ".example.com"
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  return h === p;
}

export function isHostAllowed(hostname: string, allowedHosts: string[]): boolean {
  return allowedHosts.some((p) => hostMatchesPattern(hostname, p));
}

function parseAllowedHostsColumn(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const toRef = (r: any, g?: { agent_id: string; tool: string }[]): SecretRef => {
  const list = g ?? grants(r.id);
  return {
    id: r.id, name: r.name, service: r.service, kind: r.kind, username: r.username,
    allowedHosts: parseAllowedHostsColumn(r.allowed_hosts),
    agentIds: [...new Set(list.map((x) => x.agent_id))], tools: [...new Set(list.map((x) => x.tool))],
    createdAt: r.created_at, lastUsedAt: r.last_used_at,
  };
};
export const listSecrets = (): SecretRef[] => {
  const rows = db.prepare('SELECT * FROM secrets ORDER BY name').all() as any[];
  if (!rows.length) return [];
  const bySecret = new Map<string, { agent_id: string; tool: string }[]>();
  for (const g of db.prepare('SELECT secret_id, agent_id, tool FROM secret_grants').all() as { secret_id: string; agent_id: string; tool: string }[]) {
    let list = bySecret.get(g.secret_id);
    if (!list) { list = []; bySecret.set(g.secret_id, list); }
    list.push({ agent_id: g.agent_id, tool: g.tool });
  }
  return rows.map((r) => toRef(r, bySecret.get(r.id) ?? []));
};

export async function createSecret(s: { name: string; service?: string; kind?: SecretRef['kind']; username?: string | null; allowedHosts?: string[] | string; value: string; agentIds?: string[] }): Promise<SecretRef> {
  const name = s.name.trim().slice(0, 80);
  if (!name) throw new Error('Give the secret a name.');
  if (!s.value) throw new Error('The secret has no value.');
  if (db.prepare('SELECT 1 FROM secrets WHERE lower(name)=lower(?)').get(name)) throw new Error('A secret with that name already exists.');
  const allowedHosts = normalizeAllowedHosts(s.allowedHosts);
  const id = newId('sec');
  const account = `vault/${id}`;
  await keychain.set(account, s.value);
  db.prepare('INSERT INTO secrets(id,name,service,kind,username,allowed_hosts,keychain_account,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, name, (s.service ?? '').slice(0, 120), s.kind ?? 'password', s.username?.slice(0, 200) ?? null, JSON.stringify(allowedHosts), account, now());
  setSecretGrants(id, s.agentIds ?? []);
  recordChange({ actor: OWNER, targetType: 'rule', targetId: id, targetLabel: `Vault: ${name}`, action: 'create', reason: 'Secret added (value stored in the Keychain)', restorable: false, restoreNote: 'Remove it from the vault to revoke it.' });
  changed();
  return toRef(db.prepare('SELECT * FROM secrets WHERE id=?').get(id));
}

export async function updateSecret(id: string, p: { name?: string; service?: string; username?: string | null; allowedHosts?: string[] | string; value?: string }): Promise<SecretRef | null> {
  const r = db.prepare('SELECT * FROM secrets WHERE id=?').get(id) as any;
  if (!r) return null;
  const nextHosts = p.allowedHosts !== undefined ? JSON.stringify(normalizeAllowedHosts(p.allowedHosts)) : (r.allowed_hosts ?? '[]');
  if (p.value) await keychain.set(r.keychain_account, p.value);
  db.prepare('UPDATE secrets SET name=?, service=?, username=?, allowed_hosts=? WHERE id=?')
    .run(p.name?.trim().slice(0, 80) || r.name, p.service !== undefined ? p.service.slice(0, 120) : r.service, p.username !== undefined ? p.username : r.username, nextHosts, id);
  changed();
  return toRef(db.prepare('SELECT * FROM secrets WHERE id=?').get(id));
}

export function setSecretGrants(id: string, agentIds: string[]) {
  db.transaction(() => {
    db.prepare('DELETE FROM secret_grants WHERE secret_id=?').run(id);
    for (const a of new Set(agentIds)) if (getAgentRow(a)) db.prepare("INSERT INTO secret_grants(secret_id,agent_id,tool) VALUES (?,?,'*')").run(id, a);
  })();
  changed();
}

/** Revoke: the Keychain item and every grant are removed. */
export async function deleteSecret(id: string) {
  const r = db.prepare('SELECT * FROM secrets WHERE id=?').get(id) as any;
  if (!r) return;
  await keychain.delete(r.keychain_account);
  db.prepare('DELETE FROM secrets WHERE id=?').run(id);
  recordChange({ actor: OWNER, targetType: 'rule', targetId: id, targetLabel: `Vault: ${r.name}`, action: 'delete', reason: 'Secret revoked and erased from the Keychain', restorable: false, restoreNote: 'A revoked secret cannot be recovered. Add it again if needed.' });
  changed();
}

export const secretsFor = (agentId: string): { name: string; service: string; kind: SecretRef['kind']; username: string | null; allowedHosts: string[] }[] =>
  (db.prepare('SELECT s.name, s.service, s.kind, s.username, s.allowed_hosts FROM secrets s JOIN secret_grants g ON g.secret_id=s.id WHERE g.agent_id=? ORDER BY s.name').all(agentId) as any[])
    .map((r) => ({ name: r.name, service: r.service, kind: r.kind, username: r.username, allowedHosts: parseAllowedHostsColumn(r.allowed_hosts) }));

/** Read a granted secret for immediate use by a server-side tool. Never pass the result to a model. */
export async function useSecret(agent: Pick<Agent, 'id'>, name: string): Promise<{ ok: true; value: string; username: string | null; allowedHosts: string[]; resolvedName: string } | { ok: false; error: string }> {
  const r = db.prepare('SELECT * FROM secrets WHERE lower(name)=lower(?)').get(name.trim()) as any;
  if (!r) return { ok: false, error: `There is no secret called "${name}" in the vault.` };
  if (!db.prepare('SELECT 1 FROM secret_grants WHERE secret_id=? AND agent_id=?').get(r.id, agent.id)) return { ok: false, error: `You have not been granted the secret "${r.name}". The owner can grant it in Settings → Secrets.` };
  const value = await keychain.get(r.keychain_account);
  if (value == null) return { ok: false, error: `The secret "${r.name}" is missing from the Keychain. The owner needs to enter it again.` };
  db.prepare('UPDATE secrets SET last_used_at=? WHERE id=?').run(now(), r.id);
  changed();
  return { ok: true, value, username: r.username, allowedHosts: parseAllowedHostsColumn(r.allowed_hosts), resolvedName: r.name };
}

/** Read a granted secret ONLY if the target hostname matches its configured allowedHosts. */
export async function useSecretForHost(agent: Pick<Agent, 'id'>, name: string, hostname: string): Promise<{ ok: true; value: string; username: string | null; resolvedName: string } | { ok: false; error: string }> {
  const r = db.prepare('SELECT * FROM secrets WHERE lower(name)=lower(?)').get(name.trim()) as any;
  if (!r) return { ok: false, error: `There is no secret called "${name}" in the vault.` };
  if (!db.prepare('SELECT 1 FROM secret_grants WHERE secret_id=? AND agent_id=?').get(r.id, agent.id)) {
    return { ok: false, error: `You have not been granted the secret "${r.name}". The owner can grant it in Settings → Secrets.` };
  }
  const allowedHosts = parseAllowedHostsColumn(r.allowed_hosts);
  if (allowedHosts.length === 0) {
    return { ok: false, error: `The secret "${r.name}" has no allowed API hosts configured. Ask the owner to add allowed hosts (e.g. ${hostname}) in Settings → Secrets before using it in HTTP requests.` };
  }
  if (!isHostAllowed(hostname, allowedHosts)) {
    return { ok: false, error: `Host "${hostname}" is not allowed for secret "${r.name}" (allowed: ${allowedHosts.join(', ')}).` };
  }
  const value = await keychain.get(r.keychain_account);
  if (value == null) return { ok: false, error: `The secret "${r.name}" is missing from the Keychain. The owner needs to enter it again.` };
  db.prepare('UPDATE secrets SET last_used_at=? WHERE id=?').run(now(), r.id);
  changed();
  return { ok: true, value, username: r.username, resolvedName: r.name };
}

// ---------- provider keys for Hermes ----------
export interface EnvKey { name: string; scope: 'shared' | string; present: boolean }
const envList = () => getSetting<{ name: string; scope: string }[]>('vault.envKeys', []);
const envAccount = (name: string, scope: string) => `env/${scope}/${name}`;

export async function listEnvKeys(): Promise<EnvKey[]> {
  const out: EnvKey[] = [];
  for (const k of envList()) out.push({ ...k, present: await keychain.has(envAccount(k.name, k.scope)) });
  return out;
}
/** Environment variable names a profile may receive: shared keys plus its own. Written to the profile's kano-secrets.list. */
export function secretEnvFor(profile: string): string[] {
  const names = new Set(envList().filter((k) => k.scope === 'shared' || k.scope === profile).map((k) => k.name));
  if (getSetting('honcho.enabled', false)) names.add('HONCHO_API_KEY');
  return [...names];
}

async function reloadProfiles(scope: string) {
  for (const a of listAgents()) {
    if (scope !== 'shared' && a.profile !== scope) continue;
    await provisionAgent(a.id);   // rewrites the allow-list of names
    touchProfileEnv(a.profile);   // makes Hermes re-read this profile's credentials
    void profileChanged(a.profile);
  }
}

export async function setEnvKey(name: string, scope: string, value: string) {
  if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(name)) throw new Error('Key names look like OPENAI_API_KEY: capitals, digits and underscores.');
  if (/^(KANO_|API_SERVER_|HERMES_)/.test(name)) throw new Error('That name is reserved.');
  if (scope !== 'shared' && !listAgents().some((a) => a.profile === scope)) throw new Error('Unknown agent.');
  await keychain.set(envAccount(name, scope), value.trim());
  const list = envList().filter((k) => !(k.name === name && k.scope === scope));
  list.push({ name, scope });
  setSetting('vault.envKeys', list);
  recordChange({ actor: OWNER, targetType: 'rule', targetId: `${scope}/${name}`, targetLabel: `Provider key ${name}${scope === 'shared' ? '' : ` (${scope} only)`}`, action: 'create', reason: 'Stored in the Keychain', restorable: false, restoreNote: 'Remove the key in Settings → Models to revoke it.' });
  await reloadProfiles(scope);
  changed();
}
export async function deleteEnvKey(name: string, scope: string) {
  await keychain.delete(envAccount(name, scope));
  setSetting('vault.envKeys', envList().filter((k) => !(k.name === name && k.scope === scope)));
  await reloadProfiles(scope);
  changed();
}

/**
 * Best-effort migration of any existing macOS Keychain items (platform keys,
 * Google Sign-in secret, Vault secrets, and Hermes provider env keys) into
 * Kano's headless-safe encrypted store (`~/.kanobot/data/secrets.enc`).
 * Safe to run on every boot: reading via `keychain.get()` is a no-op once stored.
 */
export async function migrateSecretsFromKeychain(): Promise<number> {
  const accounts = new Set<string>([
    'integration/ORGO_API_KEY',
    'integration/COMPOSIO_API_KEY',
    'integration/XAI_API_KEY',
    'env/shared/HONCHO_API_KEY',
    'env/shared/AGENTMAIL_API_KEY',
    'signin/GOOGLE_CLIENT_SECRET',
  ]);
  for (const k of envList()) accounts.add(envAccount(k.name, k.scope));
  for (const r of db.prepare('SELECT keychain_account FROM secrets').all() as { keychain_account: string }[]) {
    if (r.keychain_account) accounts.add(r.keychain_account);
  }
  let present = 0;
  for (const acc of accounts) {
    try {
      const val = await keychain.get(acc);
      if (val != null) present++;
    } catch { /* ignore individual read errors */ }
  }
  return present;
}

