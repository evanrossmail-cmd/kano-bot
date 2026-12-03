import { createRoot } from 'react-dom/client';
import { Markdown } from '../../web/src/components/Markdown';

const root = createRoot(document.getElementById('message')!);
Object.assign(window,{showMessage:(source:string) => root.render(<Markdown text={source}/>)});
new ResizeObserver(() => {
  (window as any).webkit.messageHandlers.height.postMessage(document.getElementById('message')!.offsetHeight);
}).observe(document.getElementById('message')!);
