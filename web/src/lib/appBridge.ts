// The window.kano bridge for HTML artifacts. The artifact runs in a sandboxed frame served by Kanto
// (server/src/artifact-frame.ts) with scripts on but no same-origin access and no network. The only
// way out is postMessage to this page, which answers a fixed set of calls: saved state for a pinned
// app, and a message to the agent when the owner allows it. Everything is checked again on the server.
import { useEffect, type RefObject } from 'react';

export type BridgeHandler = (op: string, args: Record<string, unknown>) => Promise<unknown>;

/** Answers window.kano calls from one frame (and only that frame). */
export function useAppBridge(frame: RefObject<HTMLIFrameElement | null>, handler: BridgeHandler) {
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      const d = e.data;
      if (!win || e.source !== win || !d || d.__kano !== 1 || typeof d.id !== 'number' || typeof d.op !== 'string') return;
      const reply = (ok: boolean, valueOrError: unknown) => win.postMessage(ok ? { __kanoReply: 1, id: d.id, ok, value: valueOrError } : { __kanoReply: 1, id: d.id, ok, error: valueOrError }, '*');
      const args = d.args && typeof d.args === 'object' ? (d.args as Record<string, unknown>) : {};
      handler(d.op, args).then((v) => reply(true, v ?? null), (err) => reply(false, err instanceof Error ? err.message : String(err)));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frame, handler]);
}

/** In chat (not pinned): state lives only as long as the card is on screen, and asking is refused. */
export function memoryBridge(store: Map<string, unknown>): BridgeHandler {
  return async (op, args) => {
    const key = String(args.key ?? '');
    if (op === 'state.get') return key ? (store.has(key) ? store.get(key) : null) : Object.fromEntries(store);
    if (op === 'state.set') { if (args.value === null) store.delete(key); else store.set(key, args.value); return null; }
    if (op === 'ask') throw new Error('Pin this app to let it message its agent.');
    throw new Error('Unknown call.');
  };
}
