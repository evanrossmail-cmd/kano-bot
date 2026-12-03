import type { ServerEvent } from '../types.js';

type Listener = (ev: ServerEvent) => void;

/** Fan-out of server events to every connected browser tab (single owner). */
class Hub {
  private listeners = new Set<Listener>();
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
  emit(ev: ServerEvent) {
    for (const fn of this.listeners) {
      try { fn(ev); } catch { /* ignore a broken listener */ }
    }
  }
  get online() { return this.listeners.size > 0; }
}
export const hub = new Hub();
