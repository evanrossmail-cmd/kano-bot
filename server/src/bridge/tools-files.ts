import { z } from 'zod';
import { clip } from '../activity.js';
import { guessMime, saveAttachmentBuffer } from '../attachments.js';
import { paidUseAllowed } from '../auto-model.js';
import { appendRow } from '../chats.js';
import {
  createDocxBuffer,
  createPdfBuffer,
  createPptxBuffer,
  createXlsxBuffer,
  generateImageBuffer,
} from '../file-create.js';
import { defineTool } from './registry.js';

function sanitizeFilename(raw: string, ext: string): string {
  const cleaned = raw.trim().replace(/[\\/\0:*?"<>|]/g, '_').replace(/\s+/g, '-') || 'document';
  return cleaned.toLowerCase().endsWith(`.${ext}`) ? cleaned : `${cleaned}.${ext}`;
}

defineTool({
  name: 'export_file',
  description:
    'Create a real downloadable file (PDF report, multi-sheet Excel .xlsx with optional formulas, Word .docx, PowerPoint .pptx, CSV, Markdown, HTML, JSON, or SVG) and attach it directly into the chat.',
  schema: z.object({
    format: z.enum(['pdf', 'xlsx', 'docx', 'pptx', 'csv', 'md', 'html', 'json', 'svg']),
    filename: z.string().min(1).describe('Base filename (extension added automatically if omitted)'),
    title: z.string().optional().describe('Document or deck title'),
    content: z.string().optional().describe('Markdown, HTML, CSV, JSON, or SVG content (used for pdf, docx, csv, md, html, json, svg)'),
    sheets: z.array(z.object({
      name: z.string().min(1),
      headers: z.array(z.string()).optional(),
      rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
    })).optional().describe('Workbook sheets for xlsx format. String values starting with "=" become real Excel formulas (e.g. "=SUM(B2:B10)").'),
    slides: z.array(z.object({
      title: z.string().min(1),
      subtitle: z.string().optional(),
      bullets: z.array(z.string()).optional(),
    })).optional().describe('Slide list for pptx format'),
    post_to_chat: z.boolean().optional().describe('Attach the file directly in the conversation (default true)'),
  }),
  activity: (a) => ({ kind: 'working', text: `Creating ${a.format.toUpperCase()} file ${clip(a.filename, 36)}` }),
  async handler(a, ctx) {
    const filename = sanitizeFilename(a.filename, a.format);
    let buf: Buffer;

    if (a.format === 'xlsx') {
      if (!a.sheets?.length) throw new Error('xlsx format requires a non-empty sheets array.');
      buf = createXlsxBuffer(a.sheets);
    } else if (a.format === 'docx') {
      buf = createDocxBuffer(a.title ?? a.filename, a.content ?? '');
    } else if (a.format === 'pptx') {
      if (!a.slides?.length) throw new Error('pptx format requires a non-empty slides array.');
      buf = createPptxBuffer(a.title ?? a.filename, a.slides);
    } else if (a.format === 'pdf') {
      buf = await createPdfBuffer(a.title ?? a.filename, a.content ?? '');
    } else {
      buf = Buffer.from(a.content ?? '', 'utf8');
    }

    const mime = guessMime(filename);
    const attachment = saveAttachmentBuffer(ctx.chat.id, filename, buf, mime);

    if (a.post_to_chat !== false) {
      appendRow(ctx.chat.id, 'message', {
        type: 'message',
        role: 'assistant',
        from: { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name },
        text: a.title ? `Created **${a.title}** (\`${filename}\`).` : `Created \`${filename}\`.`,
        attachments: [attachment],
      }, { unread: true });
    }

    return {
      result: {
        created: true,
        attachment,
        url: `/api/attachments/${attachment.id}`,
      },
    };
  },
});

defineTool({
  name: 'generate_image',
  description:
    'Generate an image (diagram, illustration, mockup, photo) using the owner\'s configured OpenAI, xAI, or Gemini image model and attach it directly in the chat.',
  schema: z.object({
    prompt: z.string().min(3).max(2000).describe('Detailed description of the image to generate'),
    filename: z.string().optional().describe('Optional filename slug (without extension)'),
    size: z.enum(['1024x1024', '1536x1024', '1024x1536']).optional(),
    provider: z.enum(['auto', 'openai', 'xai', 'gemini']).optional(),
  }),
  policy: (a) => ({
    risk: 'internal',
    facets: { provider: a.provider ?? 'auto' },
    title: 'Generate image',
    detail: clip(a.prompt, 200),
    payload: { prompt: a.prompt, size: a.size ?? '1024x1024', provider: a.provider ?? 'auto' },
  }),
  activity: (a) => ({ kind: 'working', text: `Generating image: ${clip(a.prompt, 36)}` }),
  async handler(a, ctx) {
    if (!(await paidUseAllowed(ctx.agent))) {
      return { result: { error: 'Making images is billed per use to an API key, and the owner has that switched off (or today\'s limit is reached). They can turn on "Pay per use when subscriptions run out" under Settings → Models & AI. Tell them; do not look for another way.' } };
    }
    const out = await generateImageBuffer({
      prompt: a.prompt,
      size: a.size,
      provider: a.provider,
      profile: ctx.agent.profile,
    });
    const filename = sanitizeFilename(a.filename || 'generated-image', out.ext);
    const attachment = saveAttachmentBuffer(ctx.chat.id, filename, out.buffer, out.mime);

    appendRow(ctx.chat.id, 'message', {
      type: 'message',
      role: 'assistant',
      from: { kind: 'agent', id: ctx.agent.id, name: ctx.agent.name },
      text: '',
      attachments: [attachment],
    }, { unread: true });

    return {
      result: {
        generated: true,
        provider: out.provider,
        model: out.model,
        attachment,
        url: `/api/attachments/${attachment.id}`,
      },
    };
  },
});
