import { memo, useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import './rich-markdown.css';
import { normalizeMathDelimiters } from '../lib/math-delimiters';
import { preprocessObsidianMarkdown } from '../lib/vault-markdown';
import { CodeBlock } from './CodeBlock';
import { Diagram } from './Diagram';

type Pluggable = any;

const REMARK_BASE: Pluggable[] = [remarkGfm];
const REMARK_MATH: Pluggable[] = [remarkGfm, remarkMath];
const REHYPE_EMPTY: Pluggable[] = [];
const KATEX_OPTS = { throwOnError: false, strict: false };
const HIGHLIGHT_OPTS = { plainText: ['mermaid'], ignoreMissing: true };

const HAS_MATH = /\$\$|(?<!\\)\$[^$\n]+?\$|\\\(|\\\[/;
const HAS_CODE_FENCE = /(?:^|\n)[ \t]*(?:```|~~~)/;

let katexPlugin: Pluggable | null = null;
let katexPromise: Promise<Pluggable> | null = null;
let highlightPlugin: Pluggable | null = null;
let highlightPromise: Promise<Pluggable> | null = null;

function loadKatex(): Promise<Pluggable> {
  if (katexPlugin) return Promise.resolve(katexPlugin);
  if (!katexPromise) {
    katexPromise = Promise.all([
      import('rehype-katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => {
      katexPlugin = [mod.default, KATEX_OPTS];
      return katexPlugin;
    });
  }
  return katexPromise;
}

function loadHighlight(): Promise<Pluggable> {
  if (highlightPlugin) return Promise.resolve(highlightPlugin);
  if (!highlightPromise) {
    highlightPromise = import('rehype-highlight').then((mod) => {
      highlightPlugin = [mod.default, HIGHLIGHT_OPTS];
      return highlightPlugin;
    });
  }
  return highlightPromise;
}

/** The plain text of a rendered (possibly highlighted) node, for copying exactly what was written. */
function hastText(node: any): string {
  if (!node) return '';
  if (node.type === 'text') return String(node.value ?? '');
  return Array.isArray(node.children) ? node.children.map(hastText).join('') : '';
}

function urlTransform(url: string): string {
  if (/^kano-(?:wikilink|vault):/i.test(url)) return url;
  return defaultUrlTransform(url);
}

function decodeWikilink(href: string): string {
  const raw = href.replace(/^kano-wikilink:(?:\/\/(?:open\/)?)?/i, '');
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function buildComponents(onWikilink?: (target: string) => void, streaming = false): Components {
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
      ? <Diagram source={String(children).trimEnd()} streaming={streaming} />
      : <code {...props} className={className}>{children}</code>,
    // Every code block and diagram gets a header with its language and a copy button in the top corner.
    pre: ({ node, children, ...props }) => {
      const first = node?.children?.[0];
      const cls = first && first.type === 'element' ? first.properties?.className : undefined;
      const lang = Array.isArray(cls) ? (cls.map(String).find((c) => c.startsWith('language-'))?.slice('language-'.length) ?? null) : null;
      const code = first ? hastText(first).replace(/\n$/, '') : '';
      return lang === 'mermaid'
        ? <CodeBlock lang="mermaid" code={code}><div className="md-diagram-wrap">{children}</div></CodeBlock>
        : <CodeBlock lang={lang} code={code}><pre {...props}>{children}</pre></CodeBlock>;
    },
    table: ({ node: _n, ...props }) => (
      <div className="md-table"><table {...props} /></div>
    ),
  };
}

const defaultComponents = buildComponents(undefined, false);
const streamingComponents = buildComponents(undefined, true);

/** Assistant message & Knowledge Vault markdown: GFM, tables, code highlighting, KaTeX math, Mermaid diagrams, and optional Obsidian wikilinks/embeds. */
export const Markdown = memo(function Markdown({
  text,
  obsidian = false,
  attachmentBase,
  onWikilink,
  streaming = false,
}: {
  text: string;
  obsidian?: boolean;
  attachmentBase?: string;
  onWikilink?: (target: string) => void;
  streaming?: boolean;
}) {
  const source = useMemo(() => {
    const base = obsidian ? preprocessObsidianMarkdown(text, { attachmentBase }) : text;
    return normalizeMathDelimiters(base);
  }, [text, obsidian, attachmentBase]);

  const needsMath = useMemo(() => HAS_MATH.test(source), [source]);
  const needsHighlight = useMemo(() => !streaming && HAS_CODE_FENCE.test(source), [source, streaming]);

  const [katexReady, setKatexReady] = useState(() => !!katexPlugin);
  const [highlightReady, setHighlightReady] = useState(() => !!highlightPlugin);

  useEffect(() => {
    if (!needsMath || katexReady) return;
    let alive = true;
    void loadKatex().then(() => { if (alive) setKatexReady(true); }).catch(() => {});
    return () => { alive = false; };
  }, [needsMath, katexReady]);

  useEffect(() => {
    if (!needsHighlight || highlightReady) return;
    let alive = true;
    void loadHighlight().then(() => { if (alive) setHighlightReady(true); }).catch(() => {});
    return () => { alive = false; };
  }, [needsHighlight, highlightReady]);

  const remarkPlugins = needsMath ? REMARK_MATH : REMARK_BASE;
  const rehypePlugins = useMemo(() => {
    const useK = needsMath && katexReady && katexPlugin;
    const useH = needsHighlight && highlightReady && highlightPlugin;
    if (!useK && !useH) return REHYPE_EMPTY;
    const out: Pluggable[] = [];
    if (useK) out.push(katexPlugin);
    if (useH) out.push(highlightPlugin);
    return out;
  }, [needsMath, katexReady, needsHighlight, highlightReady]);

  const components = useMemo(
    () => (onWikilink ? buildComponents(onWikilink, streaming) : (streaming ? streamingComponents : defaultComponents)),
    [onWikilink, streaming],
  );

  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        urlTransform={urlTransform}
        components={components}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
});
