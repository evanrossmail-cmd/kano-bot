import { log } from './lib/log.js';

/**
 * Per-turn context for the model (the time, recalled memory, which device is online, this run's own
 * instructions) travels with the user's message instead of in the agent's instructions.
 *
 * Hermes appends Kanto's instructions to the system prompt and expects them to stay byte-identical
 * across a session, so that the provider can reuse its cached prefix (the system prompt and every
 * earlier turn). Anything that changes per message there makes the whole conversation uncached on
 * every turn: slower first tokens and full price for the history. Hermes's own channel for per-turn
 * context is the `pre_llm_call` plugin hook, which adds it to the current user message, so the
 * kano-bridge plugin collects it from here when the turn starts.
 *
 * The channel is only used for a profile once its loaded plugin has proven it collects context (a
 * gateway may still run an older plugin until it restarts); until then, and if a collection is ever
 * missed, everything goes in the instructions as before.
 */
interface Staged { runId: string; profile: string; context: string; collected: boolean }

const staged = new Map<string, Staged>(); // by Hermes session id
const collecting = new Set<string>(); // profiles whose plugin has collected turn context

/** Whether this profile's plugin is known to deliver per-turn context. */
export const turnContextReady = (profile: string) => collecting.has(profile);

export function stageTurnContext(sessionId: string, runId: string, profile: string, context: string) {
  staged.set(sessionId, { runId, profile, context, collected: false });
}

/** Called by the plugin's hook as a turn starts. Proves the profile's plugin collects context. */
export function collectTurnContext(profile: string, sessionId: string): string {
  if (!collecting.has(profile)) log.info('runs', `profile ${profile}: per-turn context now travels with each message (prompt cache stays warm)`);
  collecting.add(profile);
  const s = staged.get(sessionId);
  if (!s || s.profile !== profile) return '';
  s.collected = true;
  return s.context;
}

/**
 * A run ended. Context that Hermes started a turn with but never collected means the channel failed:
 * stop using it for that profile (it is used again as soon as the plugin collects context once more).
 */
export function settleTurnContext(sessionId: string, runId: string, startedInHermes: boolean) {
  const s = staged.get(sessionId);
  if (!s || s.runId !== runId) return;
  staged.delete(sessionId);
  if (startedInHermes && !s.collected && collecting.delete(s.profile)) {
    log.warn('runs', `profile ${s.profile}: per-turn context for run ${runId} was not collected; sending it in the instructions again`);
  }
}
