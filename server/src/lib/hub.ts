import type { ServerEvent } from '../types.js';

type Listener = (ev: ServerEvent) => void;

/** Fan-out of server events to the owner's connected apps and browser tabs, and to modules of this server that keep caches. */
class Hub {
  private listeners = new Set<Listener>();
  private devices = 0;
  /** For the server's own modules. */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
  /** For an app or browser tab: the owner counts as online while at least one is connected. */
  connect(fn: Listener): () => void {
    const off = this.subscribe(fn);
    let connected = true;
    this.devices++;
    return () => { if (connected) { connected = false; this.devices--; off(); } };
  }
  emit(ev: ServerEvent) {
    for (const fn of this.listeners) {
      try { fn(ev); } catch { /* ignore a broken listener */ }
    }
  }
  get online() { return this.devices > 0; }
}
export const hub = new Hub();
