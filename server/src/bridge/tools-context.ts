import { z } from 'zod';
import { proposeInstructions, INSTRUCTIONS_LIMIT } from '../agent-context.js';
import { listApps } from '../apps.js';
import { defineTool } from './registry.js';

/** Tools for an agent's own context: proposing new instructions, and knowing which of its artifacts are pinned apps. */

defineTool({
  name: 'propose_instructions',
  description: 'Propose a complete new version of your own instructions (SOUL.md) for the owner to review. It is shown as a card; only the owner can apply it. Use it when the owner asks you to draft or update your instructions.',
  schema: z.object({
    text: z.string().trim().min(40).max(INSTRUCTIONS_LIMIT).describe('The full new instructions, not a diff'),
    summary: z.string().trim().min(1).max(400).describe('One or two sentences on what changed and why'),
  }),
  activity: () => ({ kind: 'writing', text: 'Drafting new instructions' }),
  handler(a, ctx) {
    const { draftId } = proposeInstructions(ctx.agent, ctx.chat.id, a.text, a.summary);
    return { result: { proposed: true, draftId, note: 'The owner sees the proposal as a card and decides whether to apply it. Tell them briefly what you changed; do not repeat the whole text.' } };
  },
});

defineTool({
  name: 'list_pinned_apps',
  description: 'List your artifacts the owner has pinned as apps, with the artifactId to pass as show_artifact revises when changing one.',
  schema: z.object({}),
  activity: () => ({ kind: 'working', text: 'Checking pinned apps' }),
  handler(_a, ctx) {
    return {
      result: {
        apps: listApps(ctx.agent.id).map((x) => ({ appId: x.id, title: x.title, kind: x.kind, version: x.version, artifactId: x.artifactId, canMessageYou: x.allowAsk, savedStateBytes: x.stateBytes })),
      },
    };
  },
});
