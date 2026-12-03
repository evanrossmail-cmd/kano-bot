import { getSetting, setSetting } from './db.js';

/**
 * Things that happened outside a run that the agent should know at the start of
 * its next turn in a chat (the owner sent a draft, took over the computer, ...).
 * They are prepended to the next message Hermes receives for that session.
 */
const key = (chatId: string, agentId: string) => `notes:${chatId}:${agentId}`;
export function addChatNote(chatId: string, agentId: string, text: string) {
  const list = getSetting<string[]>(key(chatId, agentId), []);
  list.push(text.slice(0, 400));
  setSetting(key(chatId, agentId), list.slice(-8));
}
export function takeChatNotes(chatId: string, agentId: string): string[] {
  const list = getSetting<string[]>(key(chatId, agentId), []);
  if (list.length) setSetting(key(chatId, agentId), []);
  return list;
}
