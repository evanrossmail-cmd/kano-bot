import { z } from 'zod';
import { clip } from '../activity.js';
import { createPlaybook, listPlaybooks, startPlaybookRun } from '../playbooks.js';
import { defineTool } from './registry.js';

const stepSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: z.enum(['agent', 'condition', 'approval', 'notify', 'save_vault']),
  prompt: z.string().optional(),
  agentId: z.string().optional(),
  sourceStepId: z.string().optional(),
  operator: z.enum(['contains', 'not_contains', 'matches_regex', 'non_empty']).optional(),
  matchValue: z.string().optional(),
  message: z.string().optional(),
  priority: z.enum(['low', 'normal', 'high']).optional(),
  vaultPath: z.string().optional(),
  content: z.string().optional(),
});

defineTool({
  name: 'list_playbooks',
  description: 'List saved multi-step Playbooks (reusable agent + condition + approval + notify + vault workflows).',
  schema: z.object({}),
  activity: () => ({ kind: 'working', text: 'Checking saved playbooks' }),
  handler: () => {
    const playbooks = listPlaybooks();
    return {
      result: {
        count: playbooks.length,
        playbooks: playbooks.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          enabled: p.enabled,
          steps: p.steps.map((s) => ({ id: s.id, title: s.title, kind: s.kind })),
          runCount: p.runCount,
          lastStatus: p.lastStatus,
        })),
      },
    };
  },
});

defineTool({
  name: 'create_playbook',
  description: 'Create a reusable multi-step Playbook combining agent prompts, conditional gates, owner approval gates, notifications, and Knowledge Vault saves.',
  schema: z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    steps: z.array(stepSchema).min(1).max(20),
  }),
  policy: (a) => ({
    risk: 'internal',
    title: `Create playbook "${clip(a.name, 48)}"`,
    detail: `${a.steps.length} step(s): ${a.steps.map((s) => `${s.title} (${s.kind})`).join(' → ')}`,
    payload: { name: a.name, stepCount: a.steps.length },
  }),
  activity: (a) => ({ kind: 'writing', text: `Creating playbook "${clip(a.name, 36)}"` }),
  handler(a, ctx) {
    const pb = createPlaybook({ name: a.name, description: a.description, agentId: ctx.agent.id, steps: a.steps }, ctx.actor);
    return { result: { id: pb.id, name: pb.name, stepCount: pb.steps.length } };
  },
});

defineTool({
  name: 'run_playbook',
  description: 'Start running a saved multi-step Playbook by name or id with optional input text.',
  schema: z.object({
    playbook: z.string().min(1).describe('Playbook name or id'),
    input: z.string().optional().describe('Input string available as {{input}} inside playbook steps'),
  }),
  policy: (a) => ({
    risk: 'internal',
    title: `Run playbook "${clip(a.playbook, 48)}"`,
    detail: a.input ? `Input: ${clip(a.input, 200)}` : 'No input text',
    payload: a,
  }),
  activity: (a) => ({ kind: 'working', text: `Running playbook "${clip(a.playbook, 36)}"` }),
  handler(a, ctx) {
    const run = startPlaybookRun(a.playbook, { input: a.input ?? '', chatId: ctx.chat.id });
    return { result: { runId: run.id, playbook: run.playbookName, status: run.status, steps: run.stepResults.length } };
  },
});
