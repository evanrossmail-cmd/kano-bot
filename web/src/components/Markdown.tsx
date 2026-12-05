import { memo, useMemo } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import 'katex/dist/katex.min.css';
import './rich-markdown.css';
import { preprocessObsidianMarkdown } from '../lib/vault-markdown';
import { Diagram } from './Diagram';

function urlTransform(url: string): string {
  if (/^kano-(?:wikilink|vault):/i.test(url)) return url;
  return defaultUrlTransform(url);
}

function decodeWikilink(href: string): string {
  const raw = href.replace(/^kano-wikilink:(?:\/\/(?:open\/)?)?/i, '');
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function buildComponents(onWikilink?: (target: string) => void): Components {
  return {
    a: ({ node: _n, href, onClick, children, ...props }) => {
      if (href && /^kano-wikilink:/i.test(href)) {
        const target = decodeWikilink(href);
        return (
          <a
            {...props}
            href={href}
            className="md-wikilink"
            onClick={onWikilink ? (e) => { e.preventDefault(); onClick?.(e); onWikilink(target); } : onClick}
          >
            {children}
          </a>
        );
      }
      return <a {...props} href={href} onClick={onClick} target="_blank" rel="noreferrer noopener">{children}</a>;
    },
    code: ({ node: _n, className, children, ...props }) => /\blanguage-mermaid\b/.test(className ?? '')
      ? <Diagram source={String(children).trimEnd()} />
      : <code {...props} className={className}>{children}</code>,
    pre: ({ node, children, ...props }) => {
      const first = node?.children?.[0];
      const cls = first && first.type === 'element' ? first.properties?.className : undefined;
      const isMermaid = Array.isArray(cls) && cls.some((c) => String(c) === 'language-mermaid');
      return isMermaid ? <div className="md-diagram-wrap">{children}</div> : <pre {...props}>{children}</pre>;
    },
    table: ({ node: _n, ...props }) => (
      <div className="md-table"><table {...props} /></div>
    ),
  };
}

const defaultComponents = buildComponents();

/** Converts LaTeX \\(...\\) and \\[...\\] delimiters to remark-math $ / $$ outside code fences and inline code. */
function normalizeMathDelimiters(input: string): string {
  if (!input.includes('\\(') && !input.includes('\\[')) return input;
  const segments = input.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg
        .replace(/\\\[([\s\S]+?)\\\]/g, (_m, body: string) => `\n$$\n${body.trim()}\n$$\n`)
        .replace(/\\\(([^\n]+?)\\\)/g, (_m, body: string) => `$${body.trim()}$`);
    })
    .join('');
}

/** Assistant message & Knowledge Vault markdown: GFM, tables, code highlighting, KaTeX math, Mermaid diagrams, and optional Obsidian wikilinks/embeds. */
export const Markdown = memo(function Markdown({
  text,
  obsidian = false,
  attachmentBase,
  onWikilink,
}: {
  text: string;
  obsidian?: boolean;
  attachmentBase?: string;
  onWikilink?: (target: string) => void;
}) {
  const source = useMemo(() => {
    const base = obsidian ? preprocessObsidianMarkdown(text, { attachmentBase }) : text;
    return normalizeMathDelimiters(base);
  }, [text, obsidian, attachmentBase]);
  const components = useMemo(
    () => (onWikilink ? buildComponents(onWikilink) : defaultComponents),
    [onWikilink],
  );
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          [rehypeKatex, { throwOnError: false, strict: false }],
          [rehypeHighlight, { plainText: ['mermaid'], ignoreMissing: true }],
        ]}
        urlTransform={urlTransform}
        components={components}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
});
