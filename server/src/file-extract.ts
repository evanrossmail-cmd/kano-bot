import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Rich file ingestion: extracts readable, structured text from PDF, DOCX, XLSX,
 * CSV/TSV, RTF, and HTML attachments using Node built-ins (zlib) plus optional
 * macOS native tools (textutil / Quartz PDFKit via python3) with zero npm deps.
 */
export interface ExtractedFile {
  ok: boolean;
  format: string;
  text: string;
  summary: string;
  truncated: boolean;
}

const DEFAULT_MAX_CHARS = 80_000;

/** Minimal, spec-compliant ZIP entry extractor (supports STORE=0 and DEFLATE=8). */
export function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate End of Central Directory record (signature 0x06054b50) scanning backwards.
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return entries;

  const cdEntries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  let pos = cdOffset;
  for (let i = 0; i < cdEntries && pos + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) continue;
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    try {
      if (method === 0) entries.set(name, Buffer.from(compressed));
      else if (method === 8) entries.set(name, zlib.inflateRawSync(compressed));
    } catch {
      // Skip malformed entry
    }
  }
  return entries;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

export function extractDocxText(buf: Buffer): string {
  const zip = readZipEntries(buf);
  const doc = zip.get('word/document.xml');
  if (!doc) return '';
  const xml = doc.toString('utf8');
  return decodeXmlEntities(
    xml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractXlsxText(buf: Buffer): { text: string; sheetCount: number; rowCount: number } {
  const zip = readZipEntries(buf);
  const sharedStrings: string[] = [];
  const ssXml = zip.get('xl/sharedStrings.xml')?.toString('utf8');
  if (ssXml) {
    const siMatches = ssXml.match(/<si\b[\s\S]*?<\/si>/g) ?? [];
    for (const si of siMatches) {
      const tParts = [...si.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlEntities(m[1]));
      sharedStrings.push(tParts.join(''));
    }
  }

  // Sheet names from workbook.xml if present
  const sheetNames: string[] = [];
  const wbXml = zip.get('xl/workbook.xml')?.toString('utf8');
  if (wbXml) {
    for (const m of wbXml.matchAll(/<sheet\b[^>]*name="([^"]+)"/g)) {
      sheetNames.push(decodeXmlEntities(m[1]));
    }
  }

  const sheetFiles = [...zip.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)/i)?.[1] ?? 0);
      const nb = Number(b.match(/sheet(\d+)/i)?.[1] ?? 0);
      return na - nb;
    });

  const sections: string[] = [];
  let totalRows = 0;

  for (let idx = 0; idx < sheetFiles.length; idx++) {
    const xml = zip.get(sheetFiles[idx])!.toString('utf8');
    const title = sheetNames[idx] ?? `Sheet ${idx + 1}`;
    const rows: string[][] = [];
    const rowMatches = xml.match(/<row\b[\s\S]*?<\/row>/g) ?? [];
    for (const rowXml of rowMatches.slice(0, 500)) {
      const cells: string[] = [];
      for (const cellMatch of rowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2];
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const cellType = typeMatch ? typeMatch[1] : '';
        if (cellType === 's') {
          const v = inner.match(/<v>(\d+)<\/v>/)?.[1];
          cells.push(v !== undefined ? (sharedStrings[Number(v)] ?? '') : '');
        } else if (cellType === 'inlineStr') {
          const tParts = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlEntities(m[1]));
          cells.push(tParts.join(''));
        } else {
          const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
          cells.push(v !== undefined ? decodeXmlEntities(v) : '');
        }
      }
      if (cells.some((c) => c.trim().length > 0)) rows.push(cells);
    }
    totalRows += rows.length;
    if (rows.length > 0) {
      const mdRows = rows.slice(0, 200).map((r) => `| ${r.map((c) => c.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ')} |`);
      if (mdRows.length >= 1) {
        const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
        mdRows.splice(1, 0, sep);
      }
      sections.push(`## ${title} (${rows.length} rows)\n${mdRows.join('\n')}`);
    }
  }

  return { text: sections.join('\n\n'), sheetCount: sheetFiles.length, rowCount: totalRows };
}

/** Parse CSV/TSV into a clean markdown preview + stats. */
export function extractCsvText(raw: string, delimiter = ','): { text: string; rowCount: number; columns: number } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"') {
        if (raw[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && raw[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((c) => c.trim().length > 0)) rows.push(row);
  }

  const columns = rows[0]?.length ?? 0;
  const preview = rows.slice(0, 200);
  const lines = preview.map((r) => `| ${r.map((c) => c.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()).join(' | ')} |`);
  if (lines.length >= 1) {
    lines.splice(1, 0, `| ${preview[0].map(() => '---').join(' | ')} |`);
  }
  return { text: lines.join('\n'), rowCount: rows.length, columns };
}

/** Pure-JS PDF text stream extractor (handles uncompressed & FlateDecode text operators). */
export function extractPdfTextPureJs(buf: Buffer): string {
  const raw = buf.toString('latin1');
  const chunks: string[] = [];

  const extractFromContent = (content: string) => {
    // Match BT ... ET blocks or literal strings before Tj / TJ
    for (const m of content.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
      chunks.push(unescapePdfString(m[1]));
    }
    for (const m of content.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      const parts: string[] = [];
      for (const s of m[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
        parts.push(unescapePdfString(s[1]));
      }
      if (parts.length) chunks.push(parts.join(''));
    }
  };

  // Scan stream ... endstream blocks
  let idx = 0;
  while (idx < raw.length) {
    const sPos = raw.indexOf('stream', idx);
    if (sPos < 0) break;
    const ePos = raw.indexOf('endstream', sPos + 6);
    if (ePos < 0) break;
    let start = sPos + 6;
    if (raw[start] === '\r' && raw[start + 1] === '\n') start += 2;
    else if (raw[start] === '\n' || raw[start] === '\r') start += 1;
    const streamBuf = buf.subarray(start, ePos);
    const headerWindow = raw.slice(Math.max(0, sPos - 240), sPos);
    let decoded: string | null = null;
    if (/\/FlateDecode\b/.test(headerWindow)) {
      try {
        decoded = zlib.inflateSync(streamBuf).toString('latin1');
      } catch {
        try { decoded = zlib.inflateRawSync(streamBuf).toString('latin1'); } catch { decoded = null; }
      }
    } else {
      decoded = streamBuf.toString('latin1');
    }
    if (decoded && (decoded.includes('Tj') || decoded.includes('TJ'))) {
      extractFromContent(decoded);
    }
    idx = ePos + 9;
  }

  return chunks
    .join('\n')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function unescapePdfString(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function tryMacPdfExtract(filePath: string): string | null {
  if (process.platform !== 'darwin') return null;
  // Prefer macOS Quartz PDFKit via python3 if PyObjC is installed, else mdls text content
  try {
    const out = execFileSync('/usr/bin/python3', [
      '-c',
      'import sys; import Quartz; doc = Quartz.PDFDocument.alloc().initWithURL_(Quartz.NSURL.fileURLWithPath_(sys.argv[1])); print(doc.string() if doc else "")',
      filePath,
    ], { timeout: 6000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim();
    if (out.length > 0) return out;
  } catch { /* fallback below */ }
  return null;
}

function tryMacTextutil(filePath: string): string | null {
  if (process.platform !== 'darwin') return null;
  try {
    return execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', filePath], {
      timeout: 6000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString('utf8').trim();
  } catch {
    return null;
  }
}

export function extractFileContent(filePath: string, fileName: string, mime: string, maxChars = DEFAULT_MAX_CHARS): ExtractedFile {
  const ext = path.extname(fileName).toLowerCase();
  const clip = (text: string, format: string, summary: string): ExtractedFile => {
    const truncated = text.length > maxChars;
    return {
      ok: text.length > 0,
      format,
      text: truncated ? `${text.slice(0, maxChars)}\n\n[Truncated at ${maxChars} characters — use inspect_attachment for more.]` : text,
      summary,
      truncated,
    };
  };

  try {
    if (ext === '.docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const buf = fs.readFileSync(filePath);
      const text = extractDocxText(buf) || tryMacTextutil(filePath) || '';
      return clip(text, 'docx', `Word document (${text.length} chars extracted)`);
    }

    if (ext === '.xlsx' || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
      const buf = fs.readFileSync(filePath);
      const parsed = extractXlsxText(buf);
      return clip(parsed.text, 'xlsx', `Excel workbook (${parsed.sheetCount} sheet(s), ${parsed.rowCount} rows)`);
    }

    if (ext === '.csv' || ext === '.tsv' || mime === 'text/csv' || mime === 'text/tab-separated-values') {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = extractCsvText(raw, ext === '.tsv' || mime === 'text/tab-separated-values' ? '\t' : ',');
      return clip(parsed.text, ext === '.tsv' ? 'tsv' : 'csv', `Table (${parsed.rowCount} rows × ${parsed.columns} cols)`);
    }

    if (ext === '.pdf' || mime === 'application/pdf') {
      const native = tryMacPdfExtract(filePath);
      const text = native && native.length > 0 ? native : extractPdfTextPureJs(fs.readFileSync(filePath));
      return clip(text, 'pdf', text ? `PDF document (${text.length} chars extracted)` : 'PDF document (scanned/image-only or encrypted; no embedded text found)');
    }

    if (ext === '.rtf' || ext === '.doc' || ext === '.odt') {
      const text = tryMacTextutil(filePath) ?? '';
      return clip(text, ext.slice(1), `${ext.slice(1).toUpperCase()} document (${text.length} chars extracted)`);
    }

    // Plain text / code / markdown / JSON
    const raw = fs.readFileSync(filePath, 'utf8');
    return clip(raw, ext ? ext.slice(1) : 'text', `Text file (${raw.length} chars)`);
  } catch (e: any) {
    return { ok: false, format: ext.slice(1) || 'unknown', text: '', summary: `Could not extract text: ${e?.message ?? e}`, truncated: false };
  }
}
