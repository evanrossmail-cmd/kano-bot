// Stands in for `mermaid` inside the macOS message view (message.js).
// Mermaid and its layout engines are about 5 MB, so they ship as a separate
// script (message-mermaid.js) that the native view injects only the first time
// a diagram in that message needs it. Every other message stays light.
type Mermaid = {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, source: string) => Promise<{ svg: string }>;
};

let loading: Promise<Mermaid> | null = null;
let config: Record<string, unknown> = {};

function load(): Promise<Mermaid> {
  const w = window as any;
  if (w.__kanoMermaid) return Promise.resolve(w.__kanoMermaid as Mermaid);
  loading ??= new Promise<Mermaid>((resolve, reject) => {
    w.__kanoMermaidReady = (m: Mermaid) => resolve(m);
    const handler = w.webkit?.messageHandlers?.mermaid;
    if (!handler) { reject(new Error('Diagrams are not available here.')); return; }
    handler.postMessage(1);
  });
  return loading;
}

const mermaid = {
  initialize(next: Record<string, unknown>) { config = next; },
  async render(id: string, source: string) {
    const m = await load();
    m.initialize(config);
    return m.render(id, source);
  },
};

export default mermaid;
