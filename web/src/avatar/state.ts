import type { Agent, LiveState } from '@shared/types';
import type { AvatarMood } from './Avatar';

export interface Reaction { mood: 'success' | 'error'; at: number; chatId: string }
export interface VoiceActivity { speaking: boolean; listening: boolean; thinking: boolean }

/** Priority is intentional: unavailable > voice > approval/tool > result > idle.
 * Results are transient events, never inferred from an old message or page load. */
export function avatarState(agent: Agent, live: LiveState | null, online: boolean, paused: boolean, voice?: VoiceActivity, result?: Reaction, now = Date.now()): AvatarMood {
  if (!online || agent.status === 'needs_model' || agent.status === 'provisioning') return 'offline';
  if (agent.status === 'error') return 'error';
  if (voice?.speaking) return 'speaking';
  if (voice?.listening) return 'listening';
  if (live?.state === 'waiting') return 'waiting';
  if (live?.activity?.text === 'Reconnecting to Hermes') return 'offline';
  if (live?.state === 'running') return live.activity?.kind === 'speaking' ? 'working' : live.activity?.kind ?? 'thinking';
  if (live?.state === 'queued') return paused ? 'paused' : 'queued';
  if (live?.state === 'paused' || paused) return 'paused';
  if (voice?.thinking) return 'thinking';
  if (result?.mood === 'error') return 'error';
  if (result?.mood === 'success' && now - result.at < 1800) return 'success';
  return 'idle'; // Inactivity is not sleep or loss of availability.
}

export function reactionFrom(previous: LiveState | undefined, next: LiveState, at: number): Reaction | undefined {
  if (!previous || !['running', 'waiting'].includes(previous.state ?? '')) return;
  if (next.state === 'completed') return { mood: 'success', at, chatId: next.chatId };
  if (next.state === 'failed' || next.state === 'interrupted') return { mood: 'error', at, chatId: next.chatId };
}
