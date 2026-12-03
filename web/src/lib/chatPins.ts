import type { Chat } from '@shared/types';
import { api, errorText } from './api';
import { useStore } from '../store';

export async function changePin(chat: Chat, action: 'pin'|'unpin'|'up'|'down'|'move', target?: string) {
  try {
    await api.post(`/chats/${chat.id}/pin`, {action, target});
  } catch (error) {
    useStore.getState().notify(errorText(error), 'error');
  }
}

export function pinMenuItem(chat: Chat) {
  const pinned = chat.pinPosition != null;
  return {
    label: pinned ? 'Unpin conversation' : 'Pin conversation',
    onSelect: () => void changePin(chat, pinned ? 'unpin' : 'pin'),
  };
}
