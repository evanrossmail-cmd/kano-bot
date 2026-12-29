import {
  ANTIGRAVITY_SLUG, forgetAntigravityConversations, getAntigravityConversationId, getAntigravityMcpNoted, getAntigravityPersona,
  normalizeAgyToolName, runAntigravityTurn, setAntigravityConversationId, setAntigravityMcpNoted, setAntigravityPersona, syncAntigravityMcpConfig,
  type RunAntigravityOptions,
} from './antigravity.js';
import { CLAUDE_CODE_SLUG, normalizeClaudeToolName, runClaudeTurn, syncClaudeMcpConfig } from './claude-code.js';
import { deleteSettingsByPrefix, getSetting, setSetting } from './db.js';

/** A maker's own command-line program that answers in place of Hermes, using the sign-in it has. */
export interface CliRuntime {
  slug: string;
  /** Marks this runtime's tool calls. */
  tag: string;
  /** Connects Kanto's tools; the name they are known by, or null when they could not be. */
  connectTools(profile: string, cwd: string): string | null;
  toolName(name: string, server: string | null): string;
  /** What is remembered per chat and agent: its conversation, whether it was told of Kanto's tools, and the persona it has. */
  conversation: Memo<string | null>;
  toolsNoted: Memo<boolean>;
  persona: Memo<string>;
  run(o: RunAntigravityOptions & { profile: string; images: string[] }): ReturnType<typeof runAntigravityTurn>;
}
interface Memo<T> { get(chatId: string, agentId: string): T; set(chatId: string, agentId: string, value: T): void }
const memo = <T>(key: string, none: T): Memo<T> => ({
  get: (chatId, agentId) => getSetting<T>(`${key}:${chatId}:${agentId}`, none),
  set: (chatId, agentId, value) => setSetting(`${key}:${chatId}:${agentId}`, value),
});

const RUNTIMES: Record<string, CliRuntime> = {
  [ANTIGRAVITY_SLUG]: {
    slug: ANTIGRAVITY_SLUG, tag: 'agy',
    connectTools: (profile, cwd) => syncAntigravityMcpConfig(profile, { cwd }),
    toolName: normalizeAgyToolName,
    conversation: { get: getAntigravityConversationId, set: setAntigravityConversationId },
    toolsNoted: { get: getAntigravityMcpNoted, set: setAntigravityMcpNoted },
    persona: { get: getAntigravityPersona, set: setAntigravityPersona },
    run: runAntigravityTurn,
  },
  [CLAUDE_CODE_SLUG]: {
    slug: CLAUDE_CODE_SLUG, tag: 'claude',
    connectTools: (profile) => syncClaudeMcpConfig(profile),
    toolName: normalizeClaudeToolName,
    conversation: memo<string | null>('claudeConv', null),
    toolsNoted: memo('claudeMcpNoted', false),
    persona: memo('claudePersona', ''),
    run: (o) => runClaudeTurn({ ...o, profile: o.mcpServerName ? o.profile : null }),
  },
};

export const cliRuntime = (provider: string | null | undefined): CliRuntime | null => (provider && Object.hasOwn(RUNTIMES, provider) ? RUNTIMES[provider] : null);

/** The next message in this chat starts a new conversation, for every agent in it. */
export function forgetCliConversations(chatId: string) {
  forgetAntigravityConversations(chatId);
  for (const key of ['claudeConv', 'claudeMcpNoted', 'claudePersona']) deleteSettingsByPrefix(`${key}:${chatId}:`);
}
