import { createRoot } from 'react-dom/client';
import { Markdown } from '../../web/src/components/Markdown';

interface ShowOptions {
  obsidian?: boolean;
  attachmentBase?: string;
}

const el = document.getElementById('message')!;
const root = createRoot(el);
const postHeight = () => {
  const h = Math.ceil(el.getBoundingClientRect().height);
  (window as any).webkit?.messageHandlers?.height?.postMessage(h || el.offsetHeight);
};
Object.assign(window, {
  showMessage: (source: string, opts?: ShowOptions) => {
    root.render(
      <Markdown
        text={source}
        obsidian={Boolean(opts?.obsidian)}
        attachmentBase={opts?.attachmentBase}
      />,
    );
    requestAnimationFrame(() => requestAnimationFrame(postHeight));
  },
});
new ResizeObserver(postHeight).observe(el);
