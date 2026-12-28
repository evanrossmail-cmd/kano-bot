import { getAgent } from './agents.js';
import { composeInput } from './attachments.js';
import { clip } from './activity.js';
import { addChatNote } from './notes.js';
import { onRunFinished, startRun } from './runs.js';
import { getChat } from './chats.js';
import type { Agent, Chat, RunRecord } from './types.js';

/**
 * Sending a message into a chat.
 *
 * A normal chat has one agent, so the message becomes one Hermes run. A group
 * chat has several agents, each with its own Hermes session: a message goes to
 * the agents you @mention, or to the chat's lead agent when nobody is mentioned.
 * Agents that were not addressed are told what was said at the start of their
 * next turn, so the shared conversation stays coherent without a second
 * transcript store.
 */
export function membersOf(chat: Chat): Agent[] {
  const ids = chat.kind === 'group' ? [chat.agentId, ...chat.memberIds] : chat.kind === 'team' ? [chat.agentId, chat.peerAgentId ?? ''] : [chat.agentId];
  return [...new Set(ids)].map((id) => getAgent(id)).filter((a): a is Agent => !!a);
}

const WORD = /[\p{L}\p{N}_]/u;

/**
 * Agents named with @ in the text, by full or first name. The longest name that fits wins, so "@Ada Lovelace" is not
 * also read as "@Ada". An @ inside a word (an email address) or a name that runs on ("@Kantobot") is not a mention.
 */
export function mentioned(text: string, members: Agent[]): Agent[] {
  const lower = text.toLowerCase();
  const full = members.map((m) => ({ name: m.name.toLowerCase(), who: [m] }));
  const first = members.map((m) => m.name.toLowerCase().split(/\s+/)[0]).map((name) => ({ name, who: members.filter((m) => m.name.toLowerCase().split(/\s+/)[0] === name) }));
  const everyone = ['all', 'everyone'].map((name) => ({ name, who: members }));
  // A full name comes before a first name of the same length: "@Ada" is the agent called Ada, not every Ada.
  const names = [...full, ...first, ...everyone].filter((n) => n.name).sort((x, y) => y.name.length - x.name.length);
  const hit = new Set<Agent>();
  for (let at = lower.indexOf('@'); at >= 0; at = lower.indexOf('@', at + 1)) {
    if (at > 0 && WORD.test(lower[at - 1])) continue;
    const found = names.find((n) => lower.startsWith(n.name, at + 1) && !WORD.test(lower[at + 1 + n.name.length] ?? ''));
    for (const agent of found?.who ?? []) hit.add(agent);
  }
  return members.filter((m) => hit.has(m));
}

export function sendMessage(chat: Chat, text: string, attachmentIds: string[], opts: { agentId?: string; originDevice?: string } = {}): RunRecord[] {
  if (chat.kind === 'team') throw new Error("This conversation is between the two agents. Message an agent in its own chat.");
  const { input, attachments } = composeInput(text, attachmentIds);
  const plain = typeof input === 'string' ? input : text;
  const parts = typeof input === 'string' ? undefined : input;
  const members = membersOf(chat);
  let targets: Agent[];
  if (chat.kind === 'group') {
    const m = mentioned(text, members);
    targets = m.length ? m : members.filter((a) => a.id === chat.agentId);
  } else targets = members.slice(0, 1);
  if (!targets.length) throw new Error('This chat has no agent to answer.');

  const runs: RunRecord[] = [];
  targets.forEach((agent, i) => {
    runs.push(startRun({ agentId: agent.id, chatId: chat.id, input: plain, inputParts: parts, origin: 'chat', display: text, attachments, showInput: i === 0, originDevice: opts.originDevice }));
  });
  if (chat.kind === 'group') {
    const names = targets.map((t) => t.name).join(', ');
    for (const other of members) if (!targets.includes(other)) addChatNote(chat.id, other.id, `The owner said to ${names}: "${clip(text.replace(/\s+/g, ' '), 300)}"`);
  }
  return runs;
}

/** In shared chats, each agent's finished reply is passed to the other participants as context for their next turn. */
export function initGroups() {
  onRunFinished.push((run) => {
    if (run.status !== 'completed' || !run.output) return;
    const chat = getChat(run.chat_id);
    if (!chat || chat.kind !== 'group') return;
    const author = getAgent(run.agent_id);
    if (!author) return;
    for (const other of membersOf(chat)) if (other.id !== author.id) addChatNote(chat.id, other.id, `${author.name} replied: "${clip(String(run.output).replace(/\s+/g, ' '), 340)}"`);
  });
}
