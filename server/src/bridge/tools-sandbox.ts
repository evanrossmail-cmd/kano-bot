import { z } from 'zod';
import { appendRow } from '../chats.js';
import { listSandboxFiles, resetSandbox, runSandboxCode } from '../sandbox.js';
import { defineTool } from './registry.js';

defineTool({
  name: 'sandbox_exec',
  description:
    'Run Python 3 or Node.js (ESM) code inside this chat\'s persistent analysis sandbox. Files stay available across turns in working directory (files/ for staged chat attachments, outputs/ for generated charts/CSVs/XLSX/PDFs which are automatically attached in chat, and state.json via env KANO_STATE_FILE).',
  schema: z.object({
    runtime: z.enum(['python', 'node']).describe('Execution runtime (python or node)'),
    code: z.string().min(1).max(64_000).describe('Source code to run. Write any charts or export files into ./outputs/<name> to auto-attach them in chat.'),
    attachment_ids: z.array(z.string()).optional().describe('Optional chat attachment IDs (e.g. ["att_..."]) to copy into ./files/ before running'),
    timeout_sec: z.number().int().min(2).max(120).optional().describe('Timeout in seconds (default 45)'),
    post_outputs: z.boolean().optional().describe('Automatically post newly created ./outputs/ files into the chat (default true)'),
  }),
  policy: (a) => ({
    risk: 'internal',
    facets: { runtime: a.runtime },
    title: `Run ${a.runtime} code in chat sandbox`,
    detail: a.code.slice(0, 260),
    payload: { runtime: a.runtime, codeLength: a.code.length, attachmentIds: a.attachment_ids ?? [] },
  }),
  activity: (a) => ({ kind: 'working', text: `Running ${a.runtime} in data sandbox` }),
  async handler(a, ctx) {
    const res = await runSandboxCode({
      chatId: ctx.chat.id,
      runtime: a.runtime,
      code: a.code,
      attachmentIds: a.attachment_ids,
      timeoutSec: a.timeout_sec,
    });

    if (res.newAttachments.length > 0 && a.post_outputs !== false) {
      const names = res.newAttachments.map((x) => `\`${x.name}\``).join(', ');
      appendRow(ctx.chat.id, 'message', {
        type: 'message',
        role: 'assistant',
        from: { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name },
        text: res.newAttachments.every((x) => x.mime.startsWith('image/')) ? '' : `Generated ${names}.`,
        attachments: res.newAttachments,
      }, { unread: true });
    }

    return { result: res };
  },
});

defineTool({
  name: 'sandbox_list_files',
  description: 'List staged input files (files/) and generated outputs (outputs/) currently persisted in this chat\'s sandbox.',
  schema: z.object({}),
  activity: () => ({ kind: 'researching', text: 'Listing sandbox files' }),
  handler(_a, ctx) {
    return { result: listSandboxFiles(ctx.chat.id) };
  },
});

defineTool({
  name: 'sandbox_reset',
  description: 'Clear all files, outputs, and saved state in this chat\'s persistent sandbox.',
  schema: z.object({}),
  policy: () => ({
    risk: 'internal',
    title: 'Reset chat sandbox',
    detail: 'Delete staged files, outputs, and state.json for this chat\'s sandbox.',
    payload: { reset: true },
  }),
  activity: () => ({ kind: 'working', text: 'Resetting chat sandbox' }),
  handler(_a, ctx) {
    return { result: resetSandbox(ctx.chat.id) };
  },
});
