import fs from 'node:fs';
import path from 'node:path';
import { paths } from './config.js';
import { db, now } from './db.js';
import { extractFileContent } from './file-extract.js';
import { newId } from './lib/ids.js';
import type { Attachment } from './types.js';

/** Files the owner attaches to a message. Stored under the Kanto data folder, outside any agent workspace. */
const MAX_BYTES = 20 * 1024 * 1024;
const TEXT_INLINE_LIMIT = 120_000;
const IMAGE_INLINE_LIMIT = 5 * 1024 * 1024;
const TEXTY = /^(text\/|application\/(json|xml|yaml|x-yaml|javascript|typescript|csv|x-sh|toml|sql))/;
const RICH_DOC = /\.(pdf|docx|xlsx|rtf|doc|odt|tsv)$/i;

export async function saveAttachment(chatId: string, file: File): Promise<Attachment> {
  if (file.size > MAX_BYTES) throw new Error('Attachments can be up to 20 MB.');
  const id = newId('att');
  const name = (file.name || 'file').replace(/[\\/\0]/g, '_').slice(0, 160);
  const dest = path.join(paths.files, id);
  await fs.promises.writeFile(dest, Buffer.from(await file.arrayBuffer()), { mode: 0o600 });
  const mime = file.type || guessMime(name);
  db.prepare('INSERT INTO attachments(id,chat_id,name,mime,size,path,created_at) VALUES (?,?,?,?,?,?,?)').run(id, chatId, name, mime, file.size, dest, now());
  return { id, name, mime, size: file.size };
}

export function guessMime(name: string): string {
  const ext = path.extname(name).toLowerCase();
  const map: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
    '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
    '.csv': 'text/csv', '.tsv': 'text/tab-separated-values', '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
    '.ts': 'application/typescript', '.yaml': 'application/yaml', '.yml': 'application/yaml',
    '.xml': 'application/xml', '.zip': 'application/zip', '.tar': 'application/x-tar', '.gz': 'application/gzip',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.svg': 'image/svg+xml',
    '.rtf': 'application/rtf',
  };
  return map[ext] ?? 'application/octet-stream';
}

export function saveAttachmentBuffer(chatId: string, rawName: string, buf: Buffer, mime?: string): Attachment {
  if (buf.length > MAX_BYTES) throw new Error('Attachments can be up to 20 MB.');
  const id = newId('att');
  const name = (rawName || 'file').replace(/[\\/\0]/g, '_').slice(0, 160);
  const dest = path.join(paths.files, id);
  fs.writeFileSync(dest, buf, { mode: 0o600 });
  const contentType = mime || guessMime(name);
  db.prepare('INSERT INTO attachments(id,chat_id,name,mime,size,path,created_at) VALUES (?,?,?,?,?,?,?)').run(id, chatId, name, contentType, buf.length, dest, now());
  return { id, name, mime: contentType, size: buf.length };
}

export function getAttachment(id: string): (Attachment & { path: string }) | null {
  const r = db.prepare('SELECT * FROM attachments WHERE id=?').get(id) as any;
  return r ? { id: r.id, name: r.name, mime: r.mime, size: r.size, path: r.path } : null;
}

/**
 * Turn a message plus attachments into what Hermes receives. Text files and
 * structured documents (PDF, DOCX, XLSX, CSV/TSV, RTF) are extracted and inlined;
 * images are passed as image parts; other binaries can be inspected or transferred.
 */
export function composeInput(text: string, ids: string[]): { input: string | unknown[]; attachments: Attachment[] } {
  const atts = ids.map(getAttachment).filter((a): a is NonNullable<ReturnType<typeof getAttachment>> => !!a).slice(0, 8);
  if (!atts.length) return { input: text, attachments: [] };
  let body = text;
  const images: { type: 'image_url'; image_url: { url: string } }[] = [];
  for (const a of atts) {
    const isRichDoc = RICH_DOC.test(a.name)
      || a.mime === 'application/pdf'
      || a.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      || a.mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const isCsv = /\.(csv|tsv)$/i.test(a.name) || a.mime === 'text/csv';
    const isText = !isRichDoc && (TEXTY.test(a.mime) || /\.(md|txt|json|ya?ml|ts|tsx|js|py|html|css|log|sql|toml|sh)$/i.test(a.name));

    if ((isRichDoc || isCsv) && a.size <= MAX_BYTES) {
      const extracted = extractFileContent(a.path, a.name, a.mime, 40_000);
      if (extracted.ok) {
        body += `\n\n[Attached ${extracted.format.toUpperCase()}: ${a.name} (attachment:${a.id}) — ${extracted.summary}]\n${extracted.text}`;
      } else {
        body += `\n\n[Attached file: ${a.name} (attachment:${a.id}, ${a.mime}, ${Math.round(a.size / 1024)} KB) — ${extracted.summary}. You can inspect it with inspect_attachment or transfer it with device_transfer_file.]`;
      }
    } else if (isText && a.size <= TEXT_INLINE_LIMIT) {
      body += `\n\n[Attached file: ${a.name} (attachment:${a.id})]\n\`\`\`\n${fs.readFileSync(a.path, 'utf8')}\n\`\`\``;
    } else if (a.mime.startsWith('image/') && a.size <= IMAGE_INLINE_LIMIT) {
      images.push({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${fs.readFileSync(a.path).toString('base64')}` } });
      body += `\n\n[Attached image: ${a.name} (attachment:${a.id})]`;
    } else {
      body += `\n\n[Attached file: ${a.name} (attachment:${a.id}, ${a.mime}, ${Math.round(a.size / 1024)} KB). Its raw contents were not inlined; you can inspect it with inspect_attachment or copy it with device_transfer_file using source="attachment:${a.id}".]`;
    }
  }
  const attachments = atts.map(({ path: _p, ...rest }) => rest);
  return images.length ? { input: [{ role: 'user', content: [{ type: 'text', text: body }, ...images] }], attachments } : { input: body, attachments };
}
