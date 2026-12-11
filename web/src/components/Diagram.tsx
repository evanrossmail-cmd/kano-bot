import { useEffect, useState } from 'react';

let nextDiagram = 0;
let mermaidReady = false;

/**
 * Mermaid sizes its drawing with width="100%", which gives the image no natural width: inside a chat
 * bubble that sizes to its content, the diagram collapses to a sliver. Give the SVG the drawing's own
 * size from its viewBox; CSS (max-width: 100%) still scales it down to fit narrower spaces.
 */
export function withNaturalSize(svg: string): string {
  const box = svg.match(/<svg\b[^>]*\sviewBox="\s*-?[\d.]+[\s,]+-?[\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/);
  if (!box) return svg;
  const width = Math.ceil(Number(box[1])), height = Math.ceil(Number(box[2]));
  if (!(width > 0 && height > 0)) return svg;
  return svg.replace(/<svg\b([^>]*)>/, (_m, attrs: string) => `<svg${attrs.replace(/\s(?:width|height)="[^"]*"/g, '')} width="${width}" height="${height}">`);
}

export function Diagram({ source, streaming = false }: { source: string; streaming?: boolean }) {
  const [image, setImage] = useState('');
  useEffect(() => {
    if (streaming) return;
    let disposed = false;
    let url = '';
    setImage('');
    async function draw() {
      // Keep author configuration and interactive directives out of diagrams.
      if (source.length > 24000 || /^\s*(?:---|%%\{|click\s)/im.test(source)) return;
      const { default: mermaid } = await import('mermaid');
      if (disposed) return;
      if (!mermaidReady) {
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', flowchart: { htmlLabels: false }, htmlLabels: false, suppressErrorRendering: true });
        mermaidReady = true;
      }
      const { svg } = await mermaid.render('diagram-' + (++nextDiagram), source);
      if (!disposed) {
        url = URL.createObjectURL(new Blob([withNaturalSize(svg)], {type:'image/svg+xml'}));
        setImage(url);
      }
    }
    void draw().catch(() => {});
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [source, streaming]);
  return image ? <img className="md-diagram" src={image} alt={source} /> : <code>{source}</code>;
}
