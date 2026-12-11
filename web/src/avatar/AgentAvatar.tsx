import { useEffect, useState } from 'react';
import type { Agent } from '@shared/types';
import { agentLive, useStore } from '../store';
import { useVoice } from '../voice/call';
import { Avatar, isWorking } from './Avatar';
import { avatarState } from './state';

export function useAgentMood(agent: Agent) {
  const live = useStore((s) => agentLive(s.live, agent.id));
  const online = useStore((s) => s.connected);
  const paused = useStore((s) => s.pause.paused);
  const result = useStore((s) => s.reactions[agent.id]);
  const voice = useVoice((v) => (v.agentId === agent.id && v.status === 'live' ? v : undefined));
  const [, tick] = useState(0);
  useEffect(() => {
    if (result?.mood !== 'success') return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, result.at + 1800 - Date.now()));
    return () => clearTimeout(timer);
  }, [result]);
  return avatarState(agent, live, online, paused, voice, result);
}

/** Sidebar avatars animate (working or hovered); large showcase portraits turn gently in 3D on hover only; header/small avatars stay still. */
export function AgentAvatar({ agent, size, main, grounded, location = 'small', animate = false }: { agent: Agent; size: number; main?: boolean; grounded?: boolean; location?: 'small' | 'panel' | 'empty' | 'header'; animate?: boolean }) {
  const mood = useAgentMood(agent);
  const motion = animate ? 'full' : (location === 'panel' || location === 'empty') ? 'hover' : 'none';
  return <Avatar shape={agent.avatarShape} color={agent.avatarColor} size={size} main={main} grounded={grounded} mood={location === 'header' && !isWorking(mood) ? 'idle' : mood}
    motion={motion} title={`${agent.name}: ${mood === 'offline' ? 'unavailable' : mood === 'waiting' ? 'waiting for approval' : mood}`} />;
}
