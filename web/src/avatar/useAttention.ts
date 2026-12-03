import { useEffect, type RefObject } from 'react';
const bound = (n: number) => Math.max(-1, Math.min(1, n));
/** Local, imperative motion: no store writes or React renders on pointer/token updates.
 * Separate SVG layers own posture, gaze and blink, so transforms never compete. */
export function useAttention(ref: RefObject<HTMLSpanElement | null>, enabled: boolean, watchResponse: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const fine = matchMedia('(hover: hover) and (pointer: fine)');
    const target = el.closest<HTMLElement>('.atile, .pill') ?? el;
    const pane = watchResponse ? el.closest<HTMLElement>('.convo-pane') : null;
    const transcript = pane?.querySelector<HTMLElement>('.transcript');
    let hovering = false, frame = 0, timer = 0, px = 0, py = 0;
    let gaze: [number, number] = [0, 0];
    const paint = (x: number, y: number, source: string) => {
      el.style.setProperty('--look-x', String(bound(x)));
      el.style.setProperty('--look-y', String(bound(y)));
      el.dataset.attention = source;
    };
    const update = () => {
      clearTimeout(timer); timer = 0;
      const bubble = transcript?.querySelector('.bubble.is-agent.is-streaming');
      gaze = [0, 0];
      if (bubble && transcript) {
        const a = el.getBoundingClientRect(), viewport = transcript.getBoundingClientRect();
        // Last rendered text node works for paragraphs, code, lists and wrapped lines.
        const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
        let tail: Node = bubble;
        while (tail.lastChild) tail = tail.lastChild;
        walker.currentNode = tail;
        while (tail.nodeType !== Node.TEXT_NODE || !tail.textContent?.trim()) {
          const prev = walker.previousNode();
          if (!prev) break;
          tail = prev;
        }
        const last = tail.nodeType === Node.TEXT_NODE ? tail as Text : null;
        let end: DOMRect | undefined;
        if (last) { const range = document.createRange(); range.setStart(last, Math.max(0, last.length - 1)); range.setEnd(last, last.length); end = range.getBoundingClientRect(); }
        const headerBottom = pane?.querySelector('.pillbar')?.getBoundingClientRect().bottom ?? viewport.top;
        if (end && end.bottom > Math.max(viewport.top, headerBottom) && end.top < viewport.bottom && end.right > viewport.left && end.left < viewport.right) {
          const dx = end.right - (a.left + a.width / 2), dy = end.bottom - (a.top + a.height / 2);
          const scale = Math.max(180, Math.hypot(dx, dy));
          gaze = [dx / scale, dy / scale];
        } else gaze = [0, .65]; // Offscreen: attend to conversation, never force scroll.
      }
      if (!hovering) paint(...gaze, bubble ? 'response' : 'rest');
    };
    const schedule = () => { if (!timer) timer = window.setTimeout(update, 100); };
    const move = (e: PointerEvent) => {
      if (!fine.matches || e.pointerType === 'touch') return;
      hovering = true; px = e.clientX; py = e.clientY;
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        const box = target.getBoundingClientRect();
        paint((px - box.left - box.width / 2) / (box.width / 2), (py - box.top - box.height / 2) / (box.height / 2), 'pointer');
      });
    };
    const leave = () => { hovering = false; cancelAnimationFrame(frame); frame = 0; update(); };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerleave', leave);
    target.addEventListener('pointercancel', leave);
    fine.addEventListener('change', leave);
    const observer = new MutationObserver(schedule);
    const resize = new ResizeObserver(schedule);
    if (transcript) { observer.observe(transcript, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] }); transcript.addEventListener('scroll', schedule, { passive: true }); resize.observe(transcript); }
    if (pane) resize.observe(pane);
    update();
    return () => {
      cancelAnimationFrame(frame); clearTimeout(timer); observer.disconnect(); resize.disconnect();
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerleave', leave); target.removeEventListener('pointercancel', leave); fine.removeEventListener('change', leave);
      transcript?.removeEventListener('scroll', schedule); paint(0, 0, 'rest');
    };
  }, [ref, enabled, watchResponse]);
}
