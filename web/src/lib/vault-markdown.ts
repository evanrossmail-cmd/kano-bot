/**
 * Obsidian-compatible Markdown preprocessing for Second Brain Knowledge Vault previews
 * (shared by the Web UI and macOS native WKWebView Markdown renderer).
 */

const FRONTMATTER_RE = /^---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/** Strip leading YAML frontmatter without disturbing Markdown horizontal rules. */
export function stripFrontmatter(md: string): string {
  const m = md.match(FRONTMATTER_RE);
  if (!m) return md;
  return md.slice(m[0].length).replace(/^\r?\n+/, '');
}

function escapeMdLabel(label: string): string {
  return label.replace(/([\\[\]])/g, '\\$1');
}

function transformInlineObsidian(text: string, attachmentBase: string): string {
  // Rewrite Obsidian embeds: ![[file.png]] or ![[file.png|Alt]] or ![[Note]]
  let out = text.replace(/!\[\[([^\]\r\n]+)\]\]/g, (_full, inner: string) => {
    const [rawTarget, rawAlias] = inner.split('|');
    const target = (rawTarget ?? '').trim();
    if (!target) return _full;
    const cleanTarget = target.split('#')[0].trim();
    const baseName = cleanTarget.split('/').pop() ?? cleanTarget;
    if (IMAGE_EXT_RE.test(baseName)) {
      const alias = rawAlias?.trim();
      // Ignore numeric Obsidian resize hints like ![[img.png|400]] as alt text
      const alt = alias && !/^\d+(?:x\d+)?$/i.test(alias) ? alias : baseName;
      const url = `${attachmentBase.replace(/\/+$/, '')}/${encodeURIComponent(baseName)}`;
      return `![${escapeMdLabel(alt)}](${url})`;
    }
    const label = rawAlias?.trim() || target;
    return `[${escapeMdLabel(label)}](kano-wikilink://open/${encodeURIComponent(target)})`;
  });

  // Rewrite standard Obsidian wikilinks: [[Target]] or [[Target|Alias]] or [[Target#Heading]]
  out = out.replace(/(?<!!)\[\[([^\]\r\n]+)\]\]/g, (_full, inner: string) => {
    const [rawTarget, rawAlias] = inner.split('|');
    const target = (rawTarget ?? '').trim();
    if (!target) return _full;
    const display = rawAlias?.trim() || target.replace(/\.md$/i, '');
    return `[${escapeMdLabel(display)}](kano-wikilink://open/${encodeURIComponent(target)})`;
  });

  // On native macOS WKWebView (custom kano-vault:// scheme), rewrite relative vault attachment URLs
  if (attachmentBase && !attachmentBase.startsWith('/')) {
    const base = attachmentBase.replace(/\/+$/, '');
    out = out.replace(
      /(!\[[^\]]*\]\()\/api\/brain\/vault\/attachments\/([^)\s]+)(\))/g,
      (_m, pre: string, name: string, post: string) => `${pre}${base}/${name}${post}`,
    );
  }

  return out;
}

/**
 * Prepare an Obsidian vault note for Markdown preview:
 * strips YAML frontmatter and converts [[WikiLinks]] and ![[Attachments]] outside code blocks.
 */
export function preprocessObsidianMarkdown(
  md: string,
  opts: { attachmentBase?: string } = {},
): string {
  const body = stripFrontmatter(md);
  if (!body.trim()) return '';
  const attachmentBase = opts.attachmentBase ?? '/api/brain/vault/attachments';

  // Split by fenced code blocks (``` or ~~~) first so code examples stay untouched
  const fenceRe = /(^[ \t]*(?:```+|~~~+)[^\n]*\n[\s\S]*?^[ \t]*(?:```+|~~~+)[ \t]*(?:\n|$))/gm;
  const segments = body.split(fenceRe);

  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg; // Fenced code block — leave verbatim
      // Split by inline code spans (`...`) so inline code stays untouched
      const inlineRe = /(`+[^`\n]+`+)/g;
      return seg
        .split(inlineRe)
        .map((part, j) => (j % 2 === 1 ? part : transformInlineObsidian(part, attachmentBase)))
        .join('');
    })
    .join('');
}
