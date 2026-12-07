// message-mermaid.js: the real Mermaid, injected into a message view on demand (see mermaid-shim.ts).
import mermaid from 'mermaid';

const w = window as any;
w.__kanoMermaid = mermaid;
w.__kanoMermaidReady?.(mermaid);
