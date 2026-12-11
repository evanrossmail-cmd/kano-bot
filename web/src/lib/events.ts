import type { ServerEvent } from '@shared/types';
import { api, qs } from './api';
import { getClientDevice } from './device';
import { mainChatOf, useStore, workspaceOf, type AuthState } from '../store';

/**
 * One EventSource for the whole app. EventSource retries by itself, but a server
 * restart can leave it CLOSED, so it is also reopened here with backoff, and the
 * app re-reads its state whenever the stream comes back.
 */
export function startEvents(): () => void {
  let es: EventSource | null = null;
  let stopped = false;
  let retry = 1000;
  let errCount = 0;
  let probingAuth = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let everConnected = false;

  const visibleChatIds = () => {
    const s = useStore.getState();
    const ids = new Set<string>();
    const centre = s.convoId ?? (s.selectedAgentId ? mainChatOf(s, s.selectedAgentId)?.id : null);
    if (centre) ids.add(centre);
    if (s.selectedAgentId && !s.convoId) {
      const ws = workspaceOf(s, s.selectedAgentId);
      if (ws.open) {
        const activeTab = ws.tabs.find((t) => t.id === ws.active);
        if (activeTab?.kind === 'chat' && activeTab.chatId) ids.add(activeTab.chatId);
      }
    }
    return ids;
  };

  const resync = () => {
    const st = useStore.getState();
    st.bootstrap({ skipChatLoad: true }).then(() => {
      const s = useStore.getState();
      const visible = visibleChatIds();
      // Evict hidden cached chats so they re-fetch fresh data when reopened, and reload visible chats.
      const keptRows: typeof s.rows = {};
      const keptState: typeof s.rowState = {};
      const keptOlder: typeof s.hasOlder = {};
      for (const id of Object.keys(s.rows)) {
        if (visible.has(id)) {
          keptRows[id] = s.rows[id];
          if (s.rowState[id]) keptState[id] = s.rowState[id];
          if (s.hasOlder[id] !== undefined) keptOlder[id] = s.hasOlder[id];
        }
      }
      s.set({
        rows: keptRows,
        rowState: keptState,
        hasOlder: keptOlder,
        resyncTick: s.resyncTick + 1,
        tick: Object.fromEntries(Object.entries(s.tick).map(([k, v]) => [k, v + 1])),
      });
      for (const chatId of visible) void useStore.getState().loadChat(chatId);
    }).catch(() => {});
  };

  const checkAuthOnErrors = () => {
    if (probingAuth || stopped) return;
    probingAuth = true;
    api.get<AuthState>('/auth/state').then((auth) => {
      if (stopped) return;
      if (auth.setupNeeded || !auth.authenticated) {
        stopped = true;
        clearTimeout(timer);
        es?.close();
        es = null;
        useStore.getState().set({ auth, connected: false, phase: auth.setupNeeded ? 'setup' : 'login' });
      }
    }).catch(() => {}).finally(() => { probingAuth = false; });
  };

  const open = () => {
    if (stopped || es) return;
    clearTimeout(timer);
    timer = undefined;
    const dev = getClientDevice();
    const next = new EventSource(`/api/events${qs({ deviceId: dev.id, deviceName: dev.name, platform: dev.platform })}`, { withCredentials: true });
    es = next;
    next.onopen = () => {
      if (es !== next) return;
      retry = 1000;
      errCount = 0;
      useStore.getState().set({ connected: true });
      if (everConnected) resync();
      everConnected = true;
    };
    next.onmessage = (m) => {
      if (es !== next) return;
      try { useStore.getState().handleEvent(JSON.parse(m.data) as ServerEvent); } catch (e) { console.warn('bad event', e); }
    };
    next.onerror = () => {
      if (es !== next) return;
      errCount += 1;
      useStore.getState().set({ connected: false });
      if (errCount >= 2) checkAuthOnErrors();
      if (next.readyState === EventSource.CLOSED && !stopped) {
        es = null;
        clearTimeout(timer);
        timer = setTimeout(open, retry);
        retry = Math.min(retry * 2, 15_000);
      }
    };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); es?.close(); es = null; useStore.getState().set({ connected: false }); };
}
