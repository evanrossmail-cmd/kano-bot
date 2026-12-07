import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, CodeXml, SquareTerminal, Workflow } from 'lucide-react';

/** Copies text. Inside the macOS message view the native side does it (a page there has no clipboard access). */
export async function copyText(text: string): Promise<boolean> {
  const native = (window as any).webkit?.messageHandlers?.copy;
  if (native) { native.postMessage(text); return true; }
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  try {
    const area = Object.assign(document.createElement('textarea'), { value: text });
    area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch { return false; }
}

const NAMES: Record<string, string> = {
  bash: 'Shell', sh: 'Shell', shell: 'Shell', zsh: 'Shell', console: 'Shell', powershell: 'PowerShell', ps1: 'PowerShell',
  js: 'JavaScript', javascript: 'JavaScript', jsx: 'JSX', ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TSX',
  py: 'Python', python: 'Python', rb: 'Ruby', ruby: 'Ruby', go: 'Go', rs: 'Rust', rust: 'Rust', swift: 'Swift', kt: 'Kotlin', kotlin: 'Kotlin',
  java: 'Java', c: 'C', cpp: 'C++', 'c++': 'C++', cs: 'C#', csharp: 'C#', php: 'PHP', sql: 'SQL', json: 'JSON', yaml: 'YAML', yml: 'YAML',
  toml: 'TOML', xml: 'XML', html: 'HTML', css: 'CSS', scss: 'SCSS', md: 'Markdown', markdown: 'Markdown', diff: 'Diff', dockerfile: 'Dockerfile',
  graphql: 'GraphQL', lua: 'Lua', r: 'R', dart: 'Dart', scala: 'Scala', ini: 'INI', makefile: 'Makefile', text: 'Text', txt: 'Text', plaintext: 'Text',
  mermaid: 'Mermaid',
};
const SHELLS = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'powershell', 'ps1']);

/** A code block or diagram in a reply: its language on the left and a copy button in the top corner. */
export function CodeBlock({ lang, code, children }: { lang: string | null; code: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  const key = (lang ?? '').toLowerCase();
  const name = NAMES[key] ?? (key ? key[0].toUpperCase() + key.slice(1) : 'Code');
  const Icon = key === 'mermaid' ? Workflow : SHELLS.has(key) ? SquareTerminal : CodeXml;
  return (
    <div className={`md-code${key === 'mermaid' ? ' md-code--diagram' : ''}`}>
      <div className="md-code__head">
        <span className="md-code__lang"><Icon size={13} aria-hidden />{name}</span>
        <button type="button" className="md-copy" onClick={() => { void copyText(code).then((ok) => setCopied(ok)); }} aria-label={copied ? 'Copied' : `Copy ${key === 'mermaid' ? 'diagram source' : 'code'}`} title={copied ? 'Copied' : 'Copy'}>
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
          <span className="md-copy__label">{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      {children}
    </div>
  );
}
