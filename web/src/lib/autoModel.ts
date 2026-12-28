import type { Agent, Chat } from '@shared/types';

/** Whether Kanto chooses the model in this chat: the same rule as chatUsesAuto on the server. */
export function usesAuto(agent: Pick<Agent, 'autoModel'>, chat: Pick<Chat, 'modelOverride'>): boolean {
  const o = chat.modelOverride;
  if (o?.model || o?.mode === 'fixed') return false;
  return o?.mode === 'auto' || o?.mode === 'orchestrator' || !!agent.autoModel;
}
