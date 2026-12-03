import { useEffect, useState } from 'react';

let nextDiagram = 0;

export function Diagram({ source }: { source: string }) {
  const [image, setImage] = useState('');
  useEffect(() => {
    let disposed = false;
    let url = '';
    setImage('');
    async function draw() {
      // Keep author configuration and interactive directives out of diagrams.
      if (source.length > 24000 || /^\s*(?:---|%%\{|click\s)/im.test(source)) return;
      const { default: mermaid } = await import('mermaid');
      if (disposed) return;
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', flowchart: { htmlLabels: false }, htmlLabels: false, suppressErrorRendering: true });
      const { svg } = await mermaid.render('diagram-' + (++nextDiagram), source);
      if (!disposed) {
        url = URL.createObjectURL(new Blob([svg], {type:'image/svg+xml'}));
        setImage(url);
      }
    }
    void draw().catch(() => {});
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [source]);
  return image ? <img className="md-diagram" src={image} alt={source} /> : <code>{source}</code>;
}
