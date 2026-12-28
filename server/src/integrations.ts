import { validateComposioKey } from './lib/composio-errors.js';
import { getSetting, now, setSetting } from './db.js';
import { hub } from './lib/hub.js';
import { keychain } from './lib/keychain.js';
import type { IntegrationStatus } from './types.js';

/**
 * Platform keys: the outside services this installation is built on and talks
 * to directly (not through Hermes). These are infrastructure, set once for the
 * whole install. They are not "connected apps": the apps you connect (Gmail,
 * Calendar and so on) live in connections.ts and are signed in to one by one.
 * Values live in the Keychain under integration/<NAME>; an environment variable
 * of the same name is honoured as a fallback for development.
 */
export type IntegrationId = IntegrationStatus['id'];

const DEFS: Record<IntegrationId, { name: string; purpose: string; env: string; account: string; required: boolean; docsUrl: string; recurringCost: string; extra?: string[] }> = {
  orgo: { name: 'Orgo', purpose: 'Optional cloud computer for the agents. Not needed when the computer runs on this Mac', env: 'ORGO_API_KEY', account: 'integration/ORGO_API_KEY', required: false, docsUrl: 'https://docs.orgo.ai', recurringCost: 'Billed by Orgo while a computer is running, per its plan' },
  composio: { name: 'Composio', purpose: 'Powers Connected apps: it runs each app\'s official sign-in and carries out the app actions agents ask for. One developer key covers the whole installation', env: 'COMPOSIO_API_KEY', account: 'integration/COMPOSIO_API_KEY', required: false, docsUrl: 'https://docs.composio.dev/kb/guide/dashboard-project-settings-navigation', recurringCost: 'Composio plan; free tier available' },
  xai: { name: 'xAI', purpose: 'Grok voices for calls, dictation and voice memos, and optional X research', env: 'XAI_API_KEY', account: 'integration/XAI_API_KEY', required: false, docsUrl: 'https://docs.x.ai', recurringCost: 'Billed by xAI per use (voice minutes, tokens)' },
  openai: { name: 'OpenAI', purpose: 'OpenAI voices for calls, dictation and voice memos (Realtime, gpt-4o transcription, gpt-4o-mini-tts). The same key also lets agents use OpenAI models', env: 'OPENAI_API_KEY', account: 'env/shared/OPENAI_API_KEY', required: false, docsUrl: 'https://platform.openai.com/api-keys', recurringCost: 'Billed by OpenAI per use (voice minutes, audio tokens)' },
  honcho: { name: 'Honcho', purpose: 'Optional long-term memory service', env: 'HONCHO_API_KEY', account: 'env/shared/HONCHO_API_KEY', required: false, docsUrl: 'https://docs.honcho.dev', recurringCost: 'Honcho plan, or free if self-hosted' },
  agentmail: { name: 'AgentMail', purpose: 'Optional. The key is stored and handed to Hermes for skills that use AgentMail; Kanto Bot has no AgentMail features of its own yet', env: 'AGENTMAIL_API_KEY', account: 'env/shared/AGENTMAIL_API_KEY', required: false, docsUrl: 'https://docs.agentmail.to', recurringCost: 'AgentMail plan; free tier available' },
};

const cache = new Map<string, { at: number; value: string | null }>();

export async function integrationKey(id: IntegrationId): Promise<string | null> {
  const d = DEFS[id];
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  const value = (await keychain.get(d.account)) ?? process.env[d.env] ?? null;
  cache.set(id, { at: Date.now(), value });
  return value;
}
/** Some platform keys are provider keys too (OpenAI, Honcho): one changed under Settings → Models counts here at once. */
export const forgetIntegrationKeys = () => cache.clear();
export const integrationConfigured = async (id: IntegrationId) => !!(await integrationKey(id));

export async function setIntegrationKey(id: IntegrationId, value: string | null) {
  const d = DEFS[id];
  if (id === 'composio' && value) validateComposioKey(value);
  if (id === 'openai' || id === 'agentmail') {
    // One OpenAI key for voice and for agents' OpenAI models, and an AgentMail key only Hermes uses: stored as a
    // shared provider key so Hermes sees it, exactly as if it had been added under Settings → Models.
    const vault = await import('./vault.js');
    if (value) await vault.setEnvKey(d.env, 'shared', value); else await vault.deleteEnvKey(d.env, 'shared');
  } else if (value) await keychain.set(d.account, value.trim()); else await keychain.delete(d.account);
  cache.delete(id);
  setSetting(`integration.health:${id}`, null);
  hub.emit({ type: 'changed', what: 'connections' });
}

type Checker = () => Promise<string>;
const checkers = new Map<IntegrationId, Checker>();
/** A checker makes one cheap authenticated call and returns a short description, or throws. */
export const registerHealthCheck = (id: IntegrationId, fn: Checker) => checkers.set(id, fn);

export async function checkIntegration(id: IntegrationId): Promise<IntegrationStatus> {
  if (await integrationConfigured(id)) {
    const fn = checkers.get(id);
    if (fn) {
      try { setSetting(`integration.health:${id}`, { ok: true, detail: await fn(), at: now() }); }
      catch (e: any) { setSetting(`integration.health:${id}`, { ok: false, detail: String(e?.message ?? e).slice(0, 300), at: now() }); }
    }
  }
  hub.emit({ type: 'changed', what: 'connections' });
  return (await integrationStatuses()).find((s) => s.id === id)!;
}

export async function integrationStatuses(): Promise<IntegrationStatus[]> {
  const out: IntegrationStatus[] = [];
  for (const [id, d] of Object.entries(DEFS) as [IntegrationId, (typeof DEFS)[IntegrationId]][]) {
    const configured = await integrationConfigured(id);
    const h = getSetting<{ ok: boolean; detail: string; at: number } | null>(`integration.health:${id}`, null);
    out.push({
      id, name: d.name, purpose: d.purpose, required: d.required, configured,
      health: !configured ? 'missing' : !h ? 'unchecked' : h.ok ? 'ok' : 'error',
      detail: !configured ? `No ${d.name} key has been added.` : h?.detail ?? 'Not checked yet.', checkedAt: h?.at ?? null, docsUrl: d.docsUrl, recurringCost: d.recurringCost,
    });
  }
  return out;
}
