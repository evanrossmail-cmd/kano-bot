import { getSetting } from './db.js';
import { keychain } from './lib/keychain.js';

/**
 * Honcho v3 REST client (api.honcho.dev, or a self-hosted base URL).
 *
 * Kanto uses the same workspace and peer ids that the official Hermes Honcho
 * plugin is configured with, so both write into one memory:
 *   workspace  "kanobot" (configurable)
 *   owner peer "owner"   the person
 *   AI peers   one per agent, named after its Hermes profile
 *
 * A fact everyone may know is a conclusion the owner peer holds about itself.
 * A fact private to one agent is a conclusion that agent's peer holds about the
 * owner. Deleting a fact deletes that conclusion by id.
 */
export const HONCHO_KEY_ACCOUNT = 'env/shared/HONCHO_API_KEY';
export const OWNER_PEER = 'owner';

export class HonchoError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const honchoSettings = () => ({
  enabled: getSetting('honcho.enabled', false),
  baseUrl: getSetting('honcho.baseUrl', 'https://api.honcho.dev').replace(/\/$/, ''),
  workspace: getSetting('honcho.workspace', 'kanobot'),
});

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const s = honchoSettings();
  const key = await keychain.get(HONCHO_KEY_ACCOUNT);
  const selfHosted = !/api\.honcho\.dev$/.test(new URL(s.baseUrl).host);
  if (!key && !selfHosted) throw new HonchoError(0, 'No Honcho API key is stored.');
  let res: Response;
  try {
    res = await fetch(`${s.baseUrl}${path}`, {
      method,
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e: any) {
    throw new HonchoError(0, `Honcho is not reachable (${e?.cause?.code ?? e?.name ?? 'network error'}).`);
  }
  const text = await res.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  if (!res.ok) throw new HonchoError(res.status, `Honcho ${method} ${path.replace(/\?.*/, '')}: ${res.status} ${typeof json?.detail === 'string' ? json.detail : res.statusText}`);
  return json as T;
}

const ws = () => encodeURIComponent(honchoSettings().workspace);

export const honcho = {
  /** Creates the workspace and peers if they do not exist yet (these endpoints are get-or-create). */
  async ensure(aiPeers: string[]) {
    await call('POST', '/v3/workspaces', { id: honchoSettings().workspace });
    for (const id of [OWNER_PEER, ...aiPeers]) await call('POST', `/v3/workspaces/${ws()}/peers`, { id });
  },
  async ping() { await call('POST', '/v3/workspaces', { id: honchoSettings().workspace }); },
  async createConclusion(content: string, observer: string, observed: string): Promise<string> {
    const r = await call<any>('POST', `/v3/workspaces/${ws()}/conclusions`, { conclusions: [{ content, observer_id: observer, observed_id: observed }] });
    const list = Array.isArray(r) ? r : r?.conclusions ?? r?.items ?? [];
    const id = list[0]?.id;
    if (!id) throw new HonchoError(0, 'Honcho accepted the fact but returned no id.');
    return String(id);
  },
  async deleteConclusion(id: string) {
    try { await call('DELETE', `/v3/workspaces/${ws()}/conclusions/${encodeURIComponent(id)}`); }
    catch (e) { if (!(e instanceof HonchoError && e.status === 404)) throw e; }
  },
  /** What Honcho itself has concluded (from conversations), for display. Read-only here. */
  async listConclusions(observer: string, observed: string, size = 50): Promise<{ id: string; content: string; level: string; createdAt: string | null }[]> {
    const r = await call<any>('POST', `/v3/workspaces/${ws()}/conclusions/list?size=${size}`, { filters: { observer_id: observer, observed_id: observed } });
    return (r?.items ?? []).map((c: any) => ({ id: String(c.id), content: String(c.content), level: String(c.level ?? 'explicit'), createdAt: c.created_at ?? null }));
  },
};
