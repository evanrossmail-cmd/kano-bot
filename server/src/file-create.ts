import zlib from 'node:zlib';
import { renderHtmlToPdf } from './browser.js';
import { now } from './db.js';
import { integrationKey } from './integrations.js';
import { dayKey } from './usage.js';
import { providerKeyFor } from './vault.js';

/**
 * Pure-Node file & media generator for Kanto agents:
 * - Multi-sheet Excel (.xlsx) with strings, numbers, booleans, and Excel formulas
 * - Word documents (.docx) with headings, paragraphs, bullets, and tables
 * - PowerPoint slide decks (.pptx) in clean widescreen 16:9
 * - Publication-grade PDF reports (.pdf) via headless Chrome CDP printToPDF
 * - Plain structured files (.csv, .md, .html, .json, .svg)
 * - Image generation via configured OpenAI / xAI / Gemini API keys
 */

// ---------- Minimal standard ZIP writer (deflate + CRC32, zero deps) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  data: Buffer | string;
}

export function buildZip(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/^\/+/, ''), 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6);  // flags
    local.writeUInt16LE(8, 8);  // deflate
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0, 12); // mod date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function xmlEsc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

// ---------- Excel (.xlsx) generator ----------
export interface XlsxSheetInput {
  name: string;
  headers?: string[];
  rows: (string | number | boolean | null | undefined)[][];
}

export function createXlsxBuffer(sheets: XlsxSheetInput[]): Buffer {
  const safeSheets = (sheets.length ? sheets : [{ name: 'Sheet1', rows: [] }]).slice(0, 20).map((s, idx) => ({
    name: (s.name || `Sheet${idx + 1}`).replace(/[:\\/?*[\]]/g, '_').slice(0, 31) || `Sheet${idx + 1}`,
    headers: s.headers,
    rows: s.rows ?? [],
  }));

  const sharedStrings: string[] = [];
  const sharedMap = new Map<string, number>();
  const intern = (str: string): number => {
    const hit = sharedMap.get(str);
    if (hit !== undefined) return hit;
    const id = sharedStrings.length;
    sharedStrings.push(str);
    sharedMap.set(str, id);
    return id;
  };

  const entries: ZipEntryInput[] = [];
  const contentTypeOverrides: string[] = [];
  const wbSheetsXml: string[] = [];
  const wbRelsXml: string[] = [];

  safeSheets.forEach((sheet, idx) => {
    const sheetNum = idx + 1;
    const rId = `rId${sheetNum}`;
    contentTypeOverrides.push(`<Override PartName="/xl/worksheets/sheet${sheetNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    wbSheetsXml.push(`<sheet name="${xmlEsc(sheet.name)}" sheetId="${sheetNum}" r:id="${rId}"/>`);
    wbRelsXml.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNum}.xml"/>`);

    const allRows: (string | number | boolean | null | undefined)[][] = [];
    if (sheet.headers?.length) allRows.push(sheet.headers);
    for (const r of sheet.rows) allRows.push(r);

    const rowsXml = allRows.map((row, rIdx) => {
      const rowNum = rIdx + 1;
      const isHeader = Boolean(sheet.headers?.length && rIdx === 0);
      const cellsXml = row.map((val, cIdx) => {
        if (val === null || val === undefined || val === '') return '';
        const ref = `${colLetter(cIdx)}${rowNum}`;
        const styleAttr = isHeader ? ' s="1"' : '';
        if (typeof val === 'number' && Number.isFinite(val)) {
          return `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
        }
        if (typeof val === 'boolean') {
          return `<c r="${ref}" t="b"${styleAttr}><v>${val ? 1 : 0}</v></c>`;
        }
        const s = String(val);
        if (s.startsWith('=') && s.length > 1) {
          return `<c r="${ref}"${styleAttr}><f>${xmlEsc(s.slice(1))}</f></c>`;
        }
        const sid = intern(s);
        return `<c r="${ref}" t="s"${styleAttr}><v>${sid}</v></c>`;
      }).filter(Boolean).join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    }).join('');

    entries.push({
      name: `xl/worksheets/sheet${sheetNum}.xml`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    });
  });

  const sstXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">`
    + sharedStrings.map((s) => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`).join('')
    + `</sst>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
    + `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>`
    + `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>`
    + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
    + `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>`
    + `</styleSheet>`;

  entries.push(
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
        + `<Default Extension="xml" ContentType="application/xml"/>`
        + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
        + `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>`
        + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
        + contentTypeOverrides.join('')
        + `</Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
        + `</Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
        + `<sheets>${wbSheetsXml.join('')}</sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + wbRelsXml.join('')
        + `<Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`
        + `<Relationship Id="rId${safeSheets.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
        + `</Relationships>`,
    },
    { name: 'xl/sharedStrings.xml', data: sstXml },
    { name: 'xl/styles.xml', data: stylesXml },
  );

  return buildZip(entries);
}

// ---------- Word (.docx) generator from Markdown ----------
function docxParagraph(text: string, opts: { bold?: boolean; sizeHalfPt?: number; spaceAfter?: number; bullet?: boolean } = {}): string {
  const sz = opts.sizeHalfPt ?? 22;
  const after = opts.spaceAfter ?? 120;
  const prefix = opts.bullet ? '•  ' : '';
  const rPr = `<w:rPr>${opts.bold ? '<w:b/>' : ''}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr>`;
  const pPr = `<w:pPr><w:spacing w:after="${after}"/>${opts.bullet ? '<w:ind w:left="360"/>' : ''}</w:pPr>`;
  return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(prefix + text)}</w:t></w:r></w:p>`;
}

export function createDocxBuffer(title: string, markdown: string): Buffer {
  const bodyParts: string[] = [];
  if (title.trim()) {
    bodyParts.push(docxParagraph(title.trim(), { bold: true, sizeHalfPt: 36, spaceAfter: 200 }));
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) { i++; continue; }

    // Markdown table block
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1]!.trim())) {
      const tableRows: string[][] = [];
      tableRows.push(trimmed.slice(1, -1).split('|').map((c) => c.trim()));
      i += 2;
      while (i < lines.length && lines[i]!.trim().startsWith('|') && lines[i]!.trim().endsWith('|')) {
        tableRows.push(lines[i]!.trim().slice(1, -1).split('|').map((c) => c.trim()));
        i++;
      }
      const trXml = tableRows.map((cells, rIdx) => {
        const tcXml = cells.map((cell) =>
          `<w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="4" w:color="CCCCCC"/><w:bottom w:val="single" w:sz="4" w:color="CCCCCC"/><w:left w:val="single" w:sz="4" w:color="CCCCCC"/><w:right w:val="single" w:sz="4" w:color="CCCCCC"/></w:tcBorders></w:tcPr>`
          + docxParagraph(cell.replace(/\*\*(.*?)\*\*/g, '$1'), { bold: rIdx === 0, sizeHalfPt: 20, spaceAfter: 40 })
          + `</w:tc>`
        ).join('');
        return `<w:tr>${tcXml}</w:tr>`;
      }).join('');
      bodyParts.push(`<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr>${trXml}</w:tbl>`);
      continue;
    }

    const h = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      const level = h[1]!.length;
      const sz = level === 1 ? 32 : level === 2 ? 28 : 24;
      bodyParts.push(docxParagraph(h[2]!.replace(/\*\*(.*?)\*\*/g, '$1'), { bold: true, sizeHalfPt: sz, spaceAfter: 140 }));
      i++;
      continue;
    }

    const bullet = trimmed.match(/^[-*+]\s+(.+)$/);
    if (bullet) {
      bodyParts.push(docxParagraph(bullet[1]!.replace(/\*\*(.*?)\*\*/g, '$1'), { bullet: true, spaceAfter: 80 }));
      i++;
      continue;
    }

    bodyParts.push(docxParagraph(trimmed.replace(/\*\*(.*?)\*\*/g, '$1'), { spaceAfter: 120 }));
    i++;
  }

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + `<w:body>${bodyParts.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`;

  return buildZip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
        + `<Default Extension="xml" ContentType="application/xml"/>`
        + `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`
        + `</Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>`
        + `</Relationships>`,
    },
    { name: 'word/document.xml', data: docXml },
  ]);
}

// ---------- PowerPoint (.pptx) widescreen 16:9 generator ----------
export interface PptxSlideInput {
  title: string;
  subtitle?: string;
  bullets?: string[];
}

export function createPptxBuffer(deckTitle: string, slides: PptxSlideInput[]): Buffer {
  const list = (slides.length ? slides : [{ title: deckTitle || 'Presentation', bullets: [] }]).slice(0, 40);
  const entries: ZipEntryInput[] = [];
  const slideIdsXml: string[] = [];
  const presRelsXml: string[] = [];
  const ctOverrides: string[] = [];

  list.forEach((s, idx) => {
    const n = idx + 1;
    const rId = `rId${n}`;
    slideIdsXml.push(`<p:sldId id="${255 + n}" r:id="${rId}"/>`);
    presRelsXml.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`);
    ctOverrides.push(`<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);

    const bulletLines = (s.bullets ?? []).slice(0, 12).map((b) =>
      `<a:p><a:pPr marL="228600" indent="-228600"><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="en-US" sz="2000" dirty="0"><a:solidFill><a:srgbClr val="222222"/></a:solidFill></a:rPr><a:t>${xmlEsc(b)}</a:t></a:r></a:p>`
    ).join('');

    const subtitleBlock = s.subtitle
      ? `<a:p><a:r><a:rPr lang="en-US" sz="1800" dirty="0"><a:solidFill><a:srgbClr val="666666"/></a:solidFill></a:rPr><a:t>${xmlEsc(s.subtitle)}</a:t></a:r></a:p>`
      : '';

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
      + `<p:cSld><p:spTree>`
      + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
      + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
      + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`
      + `<p:spPr><a:xfrm><a:off x="685800" y="548640"/><a:ext cx="10820400" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`
      + `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3600" b="1" dirty="0"><a:solidFill><a:srgbClr val="111111"/></a:solidFill></a:rPr><a:t>${xmlEsc(s.title)}</a:t></a:r></a:p>${subtitleBlock}</p:txBody></p:sp>`
      + `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`
      + `<p:spPr><a:xfrm><a:off x="685800" y="1905000"/><a:ext cx="10820400" cy="4343400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`
      + `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${bulletLines || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody></p:sp>`
      + `</p:spTree></p:cSld></p:sld>`;

    entries.push({ name: `ppt/slides/slide${n}.xml`, data: slideXml });
  });

  entries.push(
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
        + `<Default Extension="xml" ContentType="application/xml"/>`
        + `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`
        + ctOverrides.join('')
        + `</Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>`
        + `</Relationships>`,
    },
    {
      name: 'ppt/presentation.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
        + `<p:sldIdLst>${slideIdsXml.join('')}</p:sldIdLst>`
        + `<p:sldSz cx="12192000" cy="6858000"/>`
        + `<p:notesSz cx="6858000" cy="9144000"/>`
        + `</p:presentation>`,
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRelsXml.join('')}</Relationships>`,
    },
  );

  return buildZip(entries);
}

// ---------- Markdown -> Clean Editorial HTML -> PDF via Chrome CDP ----------
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inlineMd(s: string): string {
  let out = escapeHtml(s);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  return out;
}

export function markdownToPrintHtml(title: string, content: string): string {
  const looksLikeHtml = /<(html|body|div|section|article|table|h1|p)\b/i.test(content);
  let bodyHtml = '';
  if (looksLikeHtml) {
    bodyHtml = content;
  } else {
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const blocks: string[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (!trimmed) { i++; continue; }
      if (trimmed.startsWith('```')) {
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
          codeLines.push(lines[i]!);
          i++;
        }
        i++;
        blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        continue;
      }
      if (trimmed.startsWith('|') && trimmed.endsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1]!.trim())) {
        const header = trimmed.slice(1, -1).split('|').map((c) => `<th>${inlineMd(c.trim())}</th>`).join('');
        i += 2;
        const rows: string[] = [];
        while (i < lines.length && lines[i]!.trim().startsWith('|') && lines[i]!.trim().endsWith('|')) {
          rows.push('<tr>' + lines[i]!.trim().slice(1, -1).split('|').map((c) => `<td>${inlineMd(c.trim())}</td>`).join('') + '</tr>');
          i++;
        }
        blocks.push(`<table><thead><tr>${header}</tr></thead><tbody>${rows.join('')}</tbody></table>`);
        continue;
      }
      const h = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (h) {
        const lvl = h[1]!.length;
        blocks.push(`<h${lvl}>${inlineMd(h[2]!)}</h${lvl}>`);
        i++;
        continue;
      }
      if (/^[-*+]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i]!.trim())) {
          items.push(`<li>${inlineMd(lines[i]!.trim().replace(/^[-*+]\s+/, ''))}</li>`);
          i++;
        }
        blocks.push(`<ul>${items.join('')}</ul>`);
        continue;
      }
      blocks.push(`<p>${inlineMd(trimmed)}</p>`);
      i++;
    }
    bodyHtml = blocks.join('\n');
  }

  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    @page { size: letter; margin: 0.65in; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Inter", "Helvetica Neue", sans-serif; color: #111; line-height: 1.55; font-size: 11pt; }
    header.doc-head { border-bottom: 2px solid #111; padding-bottom: 10px; margin-bottom: 20px; }
    header.doc-head h1 { margin: 0; font-size: 20pt; letter-spacing: -0.02em; }
    header.doc-head .meta { font-family: ui-monospace, Menlo, monospace; font-size: 8.5pt; color: #555; margin-top: 4px; }
    h1, h2, h3, h4 { color: #111; margin: 18px 0 8px; page-break-after: avoid; }
    h2 { font-size: 14pt; border-bottom: 1px solid #ddd; padding-bottom: 4px; }
    h3 { font-size: 12pt; }
    p { margin: 0 0 10px; }
    ul { margin: 0 0 12px; padding-left: 20px; }
    li { margin-bottom: 4px; }
    code { font-family: ui-monospace, Menlo, monospace; font-size: 9.5pt; background: #f3f3f3; padding: 1px 4px; }
    pre { background: #f5f5f5; border: 1px solid #ddd; padding: 10px 12px; overflow-x: auto; font-size: 9pt; page-break-inside: avoid; }
    pre code { background: none; padding: 0; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 9.5pt; page-break-inside: avoid; }
    th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; }
    th { background: #f0f0f0; font-weight: 600; }
    a { color: #111; }
  </style></head><body>`
    + (title && !looksLikeHtml ? `<header class="doc-head"><h1>${escapeHtml(title)}</h1><div class="meta">Generated by Kanto Bot · ${dayKey(now())}</div></header>` : '')
    + bodyHtml
    + `</body></html>`;
}

export async function createPdfBuffer(title: string, content: string): Promise<Buffer> {
  const html = markdownToPrintHtml(title, content);
  return await renderHtmlToPdf(html);
}

// ---------- Image Generation (OpenAI / xAI / Gemini) ----------
export type ImageProvider = 'openai' | 'xai' | 'gemini';
interface ImageResult { buffer: Buffer; mime: string; ext: string; provider: ImageProvider; model: string }
type ImageSize = '1024x1024' | '1536x1024' | '1024x1536';

const ASPECT: Record<ImageSize, string> = { '1024x1024': '1:1', '1536x1024': '3:2', '1024x1536': '2:3' };
const IMAGE_NAMES: Record<ImageProvider, string> = { openai: 'OpenAI', xai: 'xAI', gemini: 'Gemini' };

/** The API key to make images with: saved in Settings (for this agent, shared, or as a platform key), or from the environment. */
async function imageKey(provider: ImageProvider, profile: string): Promise<string | null> {
  if (provider === 'openai') return providerKeyFor(profile, 'OPENAI_API_KEY');
  if (provider === 'xai') return (await providerKeyFor(profile, 'XAI_API_KEY')) ?? await integrationKey('xai');
  return (await providerKeyFor(profile, 'GEMINI_API_KEY')) ?? await providerKeyFor(profile, 'GOOGLE_API_KEY');
}

function toImage(b64: string, mime: string, provider: ImageProvider, model: string): ImageResult {
  const type = /^image\/(png|jpeg|webp)$/.test(mime) ? mime : 'image/png';
  return { buffer: Buffer.from(b64, 'base64'), mime: type, ext: type === 'image/jpeg' ? 'jpg' : type.slice(6), provider, model };
}

async function requestImage(provider: ImageProvider, key: string, prompt: string, size: ImageSize): Promise<ImageResult> {
  const post = async (url: string, headers: Record<string, string>, payload: unknown): Promise<any> => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload), signal: AbortSignal.timeout(180_000) });
    if (!res.ok) throw new Error(`${res.status}: ${(await res.text()).slice(0, 240)}`);
    return res.json();
  };
  if (provider === 'openai') {
    const model = 'gpt-image-2.6-flare';
    const r = await post('https://api.openai.com/v1/images/generations', { authorization: `Bearer ${key}` }, { model, prompt, size, n: 1 });
    if (r?.data?.[0]?.b64_json) return toImage(r.data[0].b64_json, 'image/png', provider, model);
  } else if (provider === 'xai') {
    const model = 'grok-imagine-image-2.0';
    const r = await post('https://api.x.ai/v1/images/generations', { authorization: `Bearer ${key}` }, { model, prompt, response_format: 'b64_json', aspect_ratio: ASPECT[size], n: 1 });
    const item = r?.data?.[0];
    if (item?.b64_json) return toImage(item.b64_json, item.mime_type ?? 'image/jpeg', provider, model);
  } else {
    const model = 'gemini-nano-banana-3';
    const r = await post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': key },
      { contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: ASPECT[size] } } });
    const part = (r?.candidates?.[0]?.content?.parts ?? []).find((x: any) => x?.inlineData?.data)?.inlineData;
    if (part) return toImage(part.data, part.mimeType ?? 'image/png', provider, model);
  }
  throw new Error('it answered without a picture');
}

export async function generateImageBuffer(opts: { prompt: string; size?: ImageSize; provider?: 'auto' | ImageProvider; profile: string }): Promise<ImageResult> {
  const want = opts.provider ?? 'auto';
  const failed: string[] = [];
  for (const provider of want === 'auto' ? ['openai', 'xai', 'gemini'] as const : [want]) {
    const key = await imageKey(provider, opts.profile);
    if (!key) continue;
    try { return await requestImage(provider, key, opts.prompt, opts.size ?? '1024x1024'); }
    catch (e: any) { failed.push(`${IMAGE_NAMES[provider]} could not make the image (${String(e?.message ?? e)})`); }
  }
  if (failed.length) throw new Error(`${failed.join('. ')}.`);
  throw new Error(`No ${want === 'auto' ? 'OpenAI, xAI or Gemini' : IMAGE_NAMES[want]} API key has been added. Add one under Settings → Models & AI.`);
}
