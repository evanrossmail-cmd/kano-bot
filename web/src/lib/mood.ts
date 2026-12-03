import type { Agent, LiveState } from '@shared/types';
import { agentLive } from '../store';

/** One short line for lists: what the agent is doing, or nothing when idle. */
export function activityLine(agent: Agent, live: Record<string, LiveState>): string | null {
  const l = agentLive(live, agent.id);
  if (!l?.state) return null;
  if (l.state === 'waiting') return l.activity?.text ?? 'Waiting for you';
  if (l.state === 'queued') return 'Queued';
  if (l.state === 'paused') return 'Paused';
  return l.activity?.text ?? 'Thinking';
}
