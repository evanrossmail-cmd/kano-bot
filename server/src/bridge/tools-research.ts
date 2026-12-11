import { z } from 'zod';
import { clip } from '../activity.js';
import { startDeepResearch } from '../research.js';
import { defineTool } from './registry.js';

defineTool({
  name: 'deep_research',
  description:
    'Launch an autonomous multi-angle Deep Research run that fans out parallel research threads, cross-checks sources, saves a source-cited Markdown brief into the Second Brain Knowledge Vault (Research/), and optionally attaches a clean PDF report.',
  schema: z.object({
    topic: z.string().min(3).max(400).describe('The research question or topic'),
    depth: z.enum(['standard', 'deep']).optional().describe('standard (3 angles) or deep (5 angles)'),
    export_pdf: z.boolean().optional().describe('Also generate and attach a formatted PDF report'),
  }),
  activity: (a) => ({ kind: 'researching', text: `Deep research: ${clip(a.topic, 36)}` }),
  handler(a, ctx) {
    const run = startDeepResearch(ctx.chat, ctx.agent, a.topic, {
      depth: a.depth ?? 'standard',
      exportPdf: Boolean(a.export_pdf),
    });
    return {
      result: {
        started: true,
        researchRunId: run.id,
        topic: run.topic,
        message: 'Deep research started in parallel. Progress appears in the chat bar, and the finished cited brief will be posted in chat and saved to Research/ in the Knowledge Vault.',
      },
    };
  },
});
