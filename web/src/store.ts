import { reactionFrom, type Reaction } from './avatar/state';
import { create } from 'zustand';
import type { Agent, Approval, Chat, ComputerState, DeviceActionEvent, Limits, LiveState, Notification, QueuedPrompt, Row, RunRecord, ServerEvent } from '@shared/types';
import { api, errorText } from './lib/api';
import { deliverBrowserNotification } from './lib/desktopNotify';
import { getClientDevice } from './lib/device';

export type View = 'agent' | 'feed' | 'goals' | 'routines' | 'experiments' | 'brain' | 'settings';
export type SettingsTab = 'permissions' | 'models' | 'orchestrator' | 'curator' | 'apps' | 'browser' | 'mcp' | 'custom_tools' | 'computer' | 'devices' | 'vault' | 'usage' | 'history' | 'account' | 'platform' | 'runtime' | 'memory' | 'related';

/**
 * Workspace tabs. Every agent has its own strip in the right-hand panel:
 *   main        permanent; the agent's home (its Main chat is the centre conversation)
 *   chat        one of the agent's other chats, with its own transcript and composer
 *   computer, terminal, documents, tasks   one of each at most
 *   doc         a single opened document
 */
export type TabKind = 'main' | 'chat' | 'computer' | 'terminal' | 'documents' | 'tasks' | 'context' | 'doc' | 'app';
export type SingletonTab = 'computer' | 'terminal' | 'documents' | 'tasks' | 'context';
export interface Tab { id: string; kind: TabKind; chatId?: string; docId?: string; appId?: string; title?: string }
export interface Workspace { tabs: Tab[]; active: string; open: boolean }
export const MAIN_TAB: Tab = { id: 'main', kind: 'main' };
const EMPTY_WS: Workspace = { tabs: [MAIN_TAB], active: 'main', open: false };
export const PANEL_MIN = 340;
export const PANEL_DEFAULT = 384;
export type Theme = 'system' | 'light' | 'dark';

export interface AuthState { setupNeeded: boolean; authenticated: boolean; ownerName: string | null; canSetupHere: boolean; methods: { passphrase: boolean; google: boolean }; testMode: boolean; version: string }
export interface AppConfig { timezone: string; locale: string; currency: 'GBP' | 'USD'; testMode: boolean; version: string; bootId: string }

export type Modal =
  | { kind: 'new-agent' }
  | { kind: 'agent-settings'; agentId: string; tab?: string }
  | { kind: 'search' }
  | { kind: 'new-group'; agentId: string }
  | { kind: 'trace'; chatId: string; agentId: string }
  | { kind: 'chat-options'; chatId: string; agentId: string }
  | { kind: 'attention'; agentId:string };

interface Bootstrap {
  owner: { name: string }; agents: Agent[]; chats: Record<string, Chat[]>; live: LiveState[]; pause: { paused: boolean; reason: string | null };
  pendingApprovals: Approval[]; notifications: Notification[]; config: AppConfig; limits: Limits; ui: Record<string, any>;
  onboarding: 'new' | 'upgrade' | 'again' | null;
}

interface State {
  phase: 'loading' | 'unreachable' | 'setup' | 'login' | 'ready';
  auth: AuthState | null;
  ownerName: string;
  agents: Agent[];
  chats: Record<string, Chat[]>;
  rows: Record<string, Row[]>;
  queues: Record<string, QueuedPrompt[]>;
  handoff: DeviceActionEvent | null;
  rowState: Record<string, 'loading' | 'ready' | 'error'>;
  hasOlder: Record<string, boolean>;
  members: Record<string, string[]>;
  live: Record<string, LiveState>;
  reactions: Record<string, Reaction | undefined>;
  pause: { paused: boolean; reason: string | null };
  approvals: Approval[];
  notifications: Notification[];
  config: AppConfig | null;
  limits: Limits | null;
  computer: ComputerState | null;
  connected: boolean;
  /** Counters bumped when the server says a kind of data changed; views re-fetch on them. */
  tick: Record<string, number>;
  /** Bumped on SSE reconnect so every mounted useLoad re-fetches cleanly. */
  resyncTick: number;

  selectedAgentId: string | null;
  /** A team or group conversation shown in the centre instead of the selected agent's Main chat. */
  convoId: string | null;
  view: View;
  settingsTab: SettingsTab;
  workspaces: Record<string, Workspace>;
  /** Width of the right-hand panel on wide screens, in pixels. */
  panelWidth: number;
  theme: Theme;
  /** On a phone: whether the main area (true) or the agent list (false) is showing. */
  mobileMain: boolean;
  modal: Modal | null;
  toast: { text: string; tone: 'info' | 'error' } | null;
  roomFocus?: { section: 'feed'|'goals'|'routines'|'experiments'; id:string };
  drafts: Record<string, string>;
  /** A message to scroll to and highlight (from search). */
  focus: { chatId: string; seq: number } | null;
  openExperimentId: string | null;
  /** Set while the welcome guide should be shown. */
  onboarding: 'new' | 'upgrade' | 'again' | null;

  init: () => Promise<void>;
  bootstrap: (opts?: { skipChatLoad?: boolean }) => Promise<void>;
  selectAgent: (id: string) => void;
  selectConvo: (chatId: string) => void;
  /** Go to a chat wherever it lives: Main in the centre, a team or group chat in the centre, any other chat as a tab. */
  openChat: (agentId: string, chatId: string) => Promise<void>;
  togglePanel: (agentId: string, open?: boolean) => void;
  openTab: (agentId: string, tab: Tab | SingletonTab) => void;
  closeTab: (agentId: string, tabId: string) => void;
  selectTab: (agentId: string, tabId: string) => void;
  moveTab: (agentId: string, tabId: string, toIndex: number) => void;
  setPanelWidth: (px: number) => void;
  pinAgent: (agentId: string, pinned: boolean) => Promise<void>;
  reorderAgents: (ids: string[]) => Promise<void>;
  loadChat: (chatId: string) => Promise<void>;
  loadOlder: (chatId: string, limit?: number) => Promise<void>;
  markChatRead: (chatId: string) => void;
  send: (chatId: string, text: string, attachmentIds?: string[]) => Promise<RunRecord[]>;
  queuePrompt: (chatId: string, text: string, attachmentIds?: string[]) => Promise<QueuedPrompt>;
  removeQueuedPrompt: (chatId: string, itemId: string) => Promise<void>;
  runQueuedPrompt: (chatId: string, itemId: string) => Promise<void>;
  runAllQueuedPrompts: (chatId: string) => Promise<void>;
  dismissHandoff: () => void;
  setView: (view: View, settingsTab?: SettingsTab) => void;
  setTheme: (t: Theme) => void;
  setDraft: (chatId: string, text: string) => void;
  showDocument: (agentId: string, documentId: string, title?: string) => void;
  showApp: (agentId: string, appId: string, title?: string) => void;
  openModal: (m: Modal | null) => void;
  notify: (text: string, tone?: 'info' | 'error') => void;
  handleEvent: (ev: ServerEvent) => void;
  set: (p: Partial<State>) => void;
}

const liveKey = (l: { chatId: string; agentId: string }) => `${l.chatId}:${l.agentId}`;

function syncAgentUnread(agents: Agent[], chats: Record<string, Chat[]>): Agent[] {
  let changed = false;
  const next = agents.map((a) => {
    const list = chats[a.id];
    if (!list) return a;
    const unread = list
      .filter((c) => !c.archived && c.agentId === a.id && (c.kind === 'main' || c.kind === 'chat'))
      .reduce((n, c) => n + c.unread, 0);
    if (unread === a.unread) return a;
    changed = true;
    return { ...a, unread };
  });
  return changed ? next : agents;
}

function mergeRows(cur: Row[] | undefined, incoming: Row[]): Row[] {
  if (!incoming.length) return cur ?? [];
  if (incoming.length === 1 && cur && cur.length > 0) {
    const r = incoming[0];
    const last = cur[cur.length - 1];
    if (r.seq > last.seq) return [...cur, r];
    if (r.seq === last.seq) {
      if (r.updatedSeq < last.updatedSeq) return cur;
      const next = cur.slice();
      next[next.length - 1] = r;
      return next;
    }
  }
  const map = new Map((cur ?? []).map((r) => [r.seq, r]));
  for (const r of incoming) {
    const old = map.get(r.seq);
    if (!old || r.updatedSeq >= old.updatedSeq) map.set(r.seq, r);
  }
  return [...map.values()].sort((a, b) => a.seq - b.seq);
}

let uiTimer: ReturnType<typeof setTimeout> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let bootstrapInFlight: Promise<void> | null = null;
const chatLoadSeq = new Map<string, number>();
/** Rows that arrived while their chat was still loading: the answer on its way may predate them. */
const earlyRows = new Map<string, Row[]>();
let rosterSeq = 0;
const chatsSeq = new Map<string, number>();

function saveUi(patch: Record<string, unknown>) {
  clearTimeout(uiTimer);
  pendingUi = { ...pendingUi, ...patch };
  uiTimer = setTimeout(() => { const p = pendingUi; pendingUi = {}; api.put('/ui', p).catch(() => {}); }, 600);
}
let pendingUi: Record<string, unknown> = {};

let themeMediaBound = false;
export function applyTheme(theme: Theme) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  if (!themeMediaBound) {
    themeMediaBound = true;
    mq.addEventListener('change', () => {
      if (useStore.getState().theme === 'system') applyTheme('system');
    });
  }
  const dark = theme === 'dark' || (theme === 'system' && mq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#121212' : '#E8E9EA');
  document.querySelector('link[rel="icon"]')?.setAttribute('href', dark ? '/favicon-dark.svg' : '/favicon.svg');
}

function pruneWorkspaces(existing: Record<string, Workspace>, agents: Agent[], chats: Record<string, Chat[]>): Record<string, Workspace> {
  const out: Record<string, Workspace> = {};
  for (const a of agents) {
    const w = existing[a.id];
    if (!w) continue;
    const ownIds = new Set((chats[a.id] ?? []).filter((c) => !isShared(c) && c.kind !== 'main' && !c.archived).map((c) => c.id));
    const tabs = w.tabs.filter((t) => t.kind !== 'chat' || (t.chatId && ownIds.has(t.chatId)));
    const safeTabs = tabs.some((t) => t.id === 'main') ? tabs : [MAIN_TAB, ...tabs];
    out[a.id] = { tabs: safeTabs, active: safeTabs.some((t) => t.id === w.active) ? w.active : 'main', open: w.open };
  }
  return out;
}

export const useStore = create<State>((set, get) => ({
  phase: 'loading', auth: null, ownerName: '', agents: [], chats: {}, rows: {}, queues: {}, handoff: null, rowState: {}, hasOlder: {}, members: {}, live: {}, reactions: {},
  pause: { paused: false, reason: null }, approvals: [], notifications: [], config: null, limits: null, computer: null, connected: false, tick: {}, resyncTick: 0,
  selectedAgentId: null, convoId: null, view: 'agent', settingsTab: 'permissions', workspaces: {}, panelWidth: PANEL_DEFAULT, theme: 'system', mobileMain: false, modal: null, toast: null, drafts: {}, focus: null, openExperimentId: null, onboarding: null,

  set: (p) => set(p),

  async init() {
    try {
      const auth = await api.get<AuthState>('/auth/state');
      set({ auth });
      if (auth.setupNeeded) return set({ phase: 'setup' });
      if (!auth.authenticated) return set({ phase: 'login' });
      await get().bootstrap();
    } catch {
      set({ phase: 'unreachable' });
    }
  },

  async bootstrap(opts) {
    if (bootstrapInFlight) return bootstrapInFlight;
    const run = (async () => {
      const b = await api.get<Bootstrap>('/bootstrap');
      const ui = b.ui ?? {};
      const prev = get().selectedAgentId;
      const selected = (prev && b.agents.find((a) => a.id === prev)) || b.agents.find((a) => a.id === ui.selectedAgentId) || b.agents.find((a) => a.isMain) || b.agents[0] || null;
      const theme: Theme = ['light', 'dark', 'system'].includes(ui.theme) ? ui.theme : 'system';
      applyTheme(theme);
      const validConvo = (id: unknown): id is string => {
        if (typeof id !== 'string') return false;
        for (const list of Object.values(b.chats)) {
          if (list.some((c) => c.id === id && isShared(c) && !c.archived)) return true;
        }
        return false;
      };
      const curConvo = get().convoId;
      const convoId = validConvo(curConvo) ? curConvo : validConvo(ui.convoId) ? ui.convoId : null;
      const restored = restoreWorkspaces(ui, b.agents, b.chats);
      const kept = pruneWorkspaces(get().workspaces, b.agents, b.chats);
      set({
        phase: 'ready', ownerName: b.owner.name, agents: b.agents, chats: b.chats, live: Object.fromEntries(b.live.map((l) => [liveKey(l), l])), pause: b.pause,
        approvals: b.pendingApprovals, notifications: b.notifications, config: b.config, limits: b.limits, onboarding: b.onboarding ?? null,
        selectedAgentId: selected?.id ?? null, convoId, theme,
        workspaces: { ...restored, ...kept },
        panelWidth: typeof ui.panelWidth === 'number' ? Math.max(PANEL_MIN, Math.min(1400, ui.panelWidth)) : PANEL_DEFAULT,
      });
      api.get<{ state: ComputerState }>('/computer').then((c) => set({ computer: c.state })).catch(() => {});
      if (!opts?.skipChatLoad) {
        const st = get();
        const centre = st.convoId ?? (selected ? mainChatOf(st, selected.id)?.id : null);
        if (centre) void st.loadChat(centre);
      }
    })();
    bootstrapInFlight = run;
    try { await run; } finally { if (bootstrapInFlight === run) bootstrapInFlight = null; }
  },

  selectAgent(id) {
    set({ selectedAgentId: id, convoId: null, view: 'agent', mobileMain: true });
    saveUi({ selectedAgentId: id, convoId: null });
    const chat = mainChatOf(get(), id);
    if (chat && get().rowState[chat.id] !== 'ready') void get().loadChat(chat.id);
  },

  selectConvo(chatId) {
    const chat = chatById(get(), chatId);
    if (!chat) return;
    set({ convoId: chatId, selectedAgentId: chat.agentId, view: 'agent', mobileMain: true });
    saveUi({ convoId: chatId, selectedAgentId: chat.agentId });
    if (get().rowState[chatId] !== 'ready') void get().loadChat(chatId);
  },

  async openChat(agentId, chatId) {
    const chat = chatById(get(), chatId);
    if (chat && isShared(chat)) return get().selectConvo(chatId);
    if (!chat || chat.kind === 'main') return get().selectAgent(agentId);
    if (get().selectedAgentId !== agentId || get().convoId || get().view !== 'agent') get().selectAgent(agentId);
    get().openTab(agentId, { id: `chat:${chatId}`, kind: 'chat', chatId });
    if (get().rowState[chatId] !== 'ready') await get().loadChat(chatId);
  },

  togglePanel(agentId, open) {
    set((s) => { const w = workspaceOf(s, agentId); return { workspaces: { ...s.workspaces, [agentId]: { ...w, open: open ?? !w.open } } }; });
    saveUi({ workspaces: get().workspaces });
  },
  openTab(agentId, tab) {
    const t: Tab = typeof tab === 'string' ? { id: tab, kind: tab } : tab;
    set((s) => {
      const w = workspaceOf(s, agentId);
      const tabs = w.tabs.some((x) => x.id === t.id) ? w.tabs.map((x) => (x.id === t.id ? { ...x, ...t } : x)) : [...w.tabs, t];
      return { workspaces: { ...s.workspaces, [agentId]: { tabs, active: t.id, open: true } } };
    });
    saveUi({ workspaces: get().workspaces });
  },
  closeTab(agentId, tabId) {
    if (tabId === 'main') return;
    set((s) => {
      const w = workspaceOf(s, agentId);
      const i = w.tabs.findIndex((x) => x.id === tabId);
      if (i < 0) return {};
      const tabs = w.tabs.filter((x) => x.id !== tabId);
      const active = w.active === tabId ? (tabs[i] ?? tabs[i - 1] ?? MAIN_TAB).id : w.active;
      return { workspaces: { ...s.workspaces, [agentId]: { ...w, tabs, active } } };
    });
    saveUi({ workspaces: get().workspaces });
  },
  selectTab(agentId, tabId) {
    set((s) => { const w = workspaceOf(s, agentId); return w.tabs.some((x) => x.id === tabId) ? { workspaces: { ...s.workspaces, [agentId]: { ...w, active: tabId } } } : {}; });
    saveUi({ workspaces: get().workspaces });
  },
  moveTab(agentId, tabId, toIndex) {
    if (tabId === 'main') return;
    set((s) => {
      const w = workspaceOf(s, agentId);
      const from = w.tabs.findIndex((x) => x.id === tabId);
      if (from < 0) return {};
      const tabs = [...w.tabs];
      const [moved] = tabs.splice(from, 1);
      tabs.splice(Math.max(1, Math.min(tabs.length, toIndex)), 0, moved); // Main keeps the first place
      return { workspaces: { ...s.workspaces, [agentId]: { ...w, tabs } } };
    });
    saveUi({ workspaces: get().workspaces });
  },
  setPanelWidth(px) {
    const w = Math.round(Math.max(PANEL_MIN, Math.min(1400, px)));
    set({ panelWidth: w });
    saveUi({ panelWidth: w });
  },

  async pinAgent(agentId, pinned) {
    const prev = get().agents;
    set((s) => ({ agents: s.agents.map((a) => (a.id === agentId ? { ...a, pinned } : a)) }));
    try { await api.patch(`/agents/${agentId}`, { pinned }); get().notify(pinned ? 'Agent pinned' : 'Agent unpinned'); }
    catch (e) { set({ agents: prev }); get().notify(errorText(e), 'error'); }
  },
  async reorderAgents(ids) {
    const prev = get().agents;
    set((s) => ({ agents: s.agents.map((a) => (ids.includes(a.id) ? { ...a, sort: ids.indexOf(a.id) } : a)) }));
    try { await api.put('/agents/order', { ids }); }
    catch (e) { set({ agents: prev }); get().notify(errorText(e), 'error'); }
  },

  async loadChat(chatId) {
    const seq = (chatLoadSeq.get(chatId) ?? 0) + 1;
    chatLoadSeq.set(chatId, seq);
    set((s) => ({ rowState: { ...s.rowState, [chatId]: s.rows[chatId] ? 'ready' : 'loading' } }));
    try {
      const d = await api.get<{ chat: Chat; rows: Row[]; members: string[]; live: LiveState[]; queue?: QueuedPrompt[] }>(`/chats/${chatId}?limit=160`);
      if (chatLoadSeq.get(chatId) !== seq) return;
      const early = earlyRows.get(chatId) ?? [];
      earlyRows.delete(chatId);
      set((s) => {
        // After a long absence the newest page may not reach back to what is cached: start again from it.
        const first = d.rows[0]?.seq ?? 0;
        const cached = s.rows[chatId];
        const gap = !!cached?.length && cached[cached.length - 1].seq + 1 < first;
        const nextLive: Record<string, LiveState> = {};
        for (const [k, v] of Object.entries(s.live)) if (v.chatId !== chatId) nextLive[k] = v;
        for (const l of d.live) nextLive[liveKey(l)] = l;
        return {
          rows: { ...s.rows, [chatId]: mergeRows(mergeRows(gap ? undefined : cached, d.rows), early.filter((r) => r.seq >= first)) },
          queues: { ...s.queues, [chatId]: d.queue ?? [] },
          rowState: { ...s.rowState, [chatId]: 'ready' },
          hasOlder: { ...s.hasOlder, [chatId]: gap || (s.hasOlder[chatId] ?? d.rows.length >= 160) },
          members: { ...s.members, [chatId]: d.members },
          live: nextLive,
        };
      });
    } catch (e) {
      if (chatLoadSeq.get(chatId) !== seq) return;
      earlyRows.delete(chatId);
      set((s) => ({ rowState: { ...s.rowState, [chatId]: 'error' } }));
      get().notify(errorText(e), 'error');
    }
  },

  async loadOlder(chatId, limit = 160) {
    const cur = get().rows[chatId] ?? [];
    if (!cur.length) return;
    const older = await api.get<Row[]>(`/chats/${chatId}/rows?before=${cur[0].seq}&limit=${limit}`);
    set((s) => ({ rows: { ...s.rows, [chatId]: mergeRows(s.rows[chatId], older) }, hasOlder: { ...s.hasOlder, [chatId]: older.length >= limit } }));
  },

  markChatRead(chatId) {
    set((s) => {
      let chatChanged = false;
      const out: Record<string, Chat[]> = {};
      for (const [aid, list] of Object.entries(s.chats)) {
        out[aid] = list.map((c) => {
          if (c.id === chatId && c.unread !== 0) { chatChanged = true; return { ...c, unread: 0 }; }
          return c;
        });
      }
      let notifChanged = false;
      const notifications = s.notifications.map((n) => {
        if (n.chatId === chatId && !n.read) { notifChanged = true; return { ...n, read: true }; }
        return n;
      });
      if (!chatChanged && !notifChanged) return {};
      return {
        ...(chatChanged ? { chats: out, agents: syncAgentUnread(s.agents, out) } : {}),
        ...(notifChanged ? { notifications } : {}),
      };
    });
    api.post(`/chats/${chatId}/read`).catch(() => {});
  },

  async send(chatId, text, attachmentIds = []) {
    const r = await api.post<{ runs: RunRecord[] }>(`/chats/${chatId}/messages`, { text, attachmentIds });
    return r.runs;
  },

  async queuePrompt(chatId, text, attachmentIds = []) {
    const r = await api.post<{ item: QueuedPrompt; items: QueuedPrompt[] }>(`/chats/${chatId}/queue`, { text, attachmentIds });
    set((s) => ({ queues: { ...s.queues, [chatId]: r.items } }));
    return r.item;
  },

  async removeQueuedPrompt(chatId, itemId) {
    const r = await api.del<{ items: QueuedPrompt[] }>(`/chats/${chatId}/queue/${itemId}`);
    set((s) => ({ queues: { ...s.queues, [chatId]: r.items } }));
  },

  async runQueuedPrompt(chatId, itemId) {
    const r = await api.post<{ items: QueuedPrompt[] }>(`/chats/${chatId}/queue/${itemId}/run`, {});
    set((s) => ({ queues: { ...s.queues, [chatId]: r.items } }));
  },

  async runAllQueuedPrompts(chatId) {
    const r = await api.post<{ items: QueuedPrompt[] }>(`/chats/${chatId}/queue/run`, {});
    set((s) => ({ queues: { ...s.queues, [chatId]: r.items } }));
  },

  dismissHandoff() {
    set({ handoff: null });
  },

  setView(view, settingsTab) {
    set({ view, mobileMain: true, ...(settingsTab ? { settingsTab } : {}) });
  },
  setTheme(theme) {
    applyTheme(theme);
    set({ theme });
    // The native sheet can disappear immediately after a tap.
    if (window.kanoLaunch) api.put('/ui', { theme }).catch((e) => get().notify(errorText(e), 'error'));
    else saveUi({ theme });
  },
  showDocument(agentId, documentId, title) {
    if (get().selectedAgentId !== agentId || get().convoId || get().view !== 'agent') get().selectAgent(agentId);
    get().openTab(agentId, { id: `doc:${documentId}`, kind: 'doc', docId: documentId, ...(title ? { title } : {}) });
  },
  showApp(agentId, appId, title) {
    if (get().selectedAgentId !== agentId || get().convoId || get().view !== 'agent') get().selectAgent(agentId);
    get().openTab(agentId, { id: `app:${appId}`, kind: 'app', appId, ...(title ? { title } : {}) });
  },
  setDraft(chatId, text) { set((s) => ({ drafts: { ...s.drafts, [chatId]: text } })); },
  openModal(modal) { set({ modal }); },
  notify(text, tone = 'info') {
    clearTimeout(toastTimer);
    set({ toast: { text, tone } });
    toastTimer = setTimeout(() => set({ toast: null }), tone === 'error' ? 7000 : 3500);
  },

  handleEvent(ev) {
    switch (ev.type) {
      case 'hello': {
        const known = get().config?.bootId;
        if (known && known !== ev.bootId) void get().bootstrap().catch(() => {}); // the server restarted
        return;
      }
      case 'rows':
        if (ev.rows.some((r) => r.body.type === 'card' && r.body.card === 'approval')) refreshApprovals();
        if (!get().rows[ev.chatId]) { // loaded in full when the chat is opened
          if (get().rowState[ev.chatId] === 'loading') earlyRows.set(ev.chatId, mergeRows(earlyRows.get(ev.chatId), ev.rows));
          return;
        }
        set((s) => ({ rows: { ...s.rows, [ev.chatId]: mergeRows(s.rows[ev.chatId], ev.rows) } }));
        return;
      case 'live':
        set((s) => {
          const reaction = reactionFrom(s.live[liveKey(ev.state)], ev.state, Date.now());
          const clear = ['running', 'queued', 'paused'].includes(ev.state.state ?? '');
          return { live: { ...s.live, [liveKey(ev.state)]: ev.state }, reactions: reaction || clear ? { ...s.reactions, [ev.state.agentId]: reaction } : s.reactions };
        });
        return;
      case 'agent':
        set((s) => ({ agents: s.agents.some((a) => a.id === ev.agent.id) ? s.agents.map((a) => (a.id === ev.agent.id ? ev.agent : a)) : [...s.agents, ev.agent] }));
        return;
      case 'roster': {
        const seq = ++rosterSeq;
        api.get<Agent[]>('/agents').then((agents) => {
          if (seq !== rosterSeq) return;
          const sel = get().selectedAgentId;
          const still = agents.some((a) => a.id === sel);
          set((s) => ({
            agents,
            selectedAgentId: still ? sel : agents.find((a) => a.isMain)?.id ?? agents[0]?.id ?? null,
            ...(still ? {} : { convoId: null }),
            workspaces: pruneWorkspaces(s.workspaces, agents, s.chats),
          }));
          for (const a of agents) if (!get().chats[a.id]) {
            const cseq = (chatsSeq.get(a.id) ?? 0) + 1;
            chatsSeq.set(a.id, cseq);
            api.get<Chat[]>(`/agents/${a.id}/chats`).then((c) => {
              if (chatsSeq.get(a.id) !== cseq) return;
              set((s) => {
                const chats = { ...s.chats, [a.id]: c };
                return { chats, agents: syncAgentUnread(s.agents, chats) };
              });
            }).catch(() => {});
          }
        }).catch(() => {});
        return;
      }
      case 'chat':
        set((s) => {
          const out = { ...s.chats };
          for (const id of new Set([ev.chat.agentId, ...ev.chat.memberIds, ...(ev.chat.peerAgentId ? [ev.chat.peerAgentId] : [])])) {
            const list = out[id];
            if (!list) continue;
            out[id] = list.some((c) => c.id === ev.chat.id) ? list.map((c) => (c.id === ev.chat.id ? ev.chat : c)) : id === ev.chat.agentId ? [...list, ev.chat] : list;
          }
          return { chats: out, agents: syncAgentUnread(s.agents, out) };
        });
        return;
      case 'chats': {
        const cseq = (chatsSeq.get(ev.agentId) ?? 0) + 1;
        chatsSeq.set(ev.agentId, cseq);
        api.get<Chat[]>(`/agents/${ev.agentId}/chats`).then((c) => {
          if (chatsSeq.get(ev.agentId) !== cseq) return;
          set((s) => {
            const chats = { ...s.chats, [ev.agentId]: c };
            return { chats, agents: syncAgentUnread(s.agents, chats), workspaces: pruneWorkspaces(s.workspaces, s.agents, chats) };
          });
        }).catch(() => {});
        return;
      }
      case 'queue':
        set((s) => ({ queues: { ...s.queues, [ev.chatId]: ev.items } }));
        return;
      case 'device_action': {
        const local = getClientDevice();
        if (ev.action.targetDeviceId && ev.action.targetDeviceId !== local.id) return;
        set({ handoff: ev.action });
        if (ev.action.action === 'clipboard' && ev.action.text && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(ev.action.text).catch(() => {});
        }
        return;
      }
      case 'ui': {
        const t = ev.ui?.theme;
        if (typeof t === 'string' && ['light', 'dark', 'system'].includes(t) && t !== get().theme) {
          applyTheme(t as Theme);
          set({ theme: t as Theme });
        }
        return;
      }
      case 'computer':
        set({ computer: ev.state });
        return;
      case 'pause':
        set({ pause: { paused: ev.paused, reason: ev.reason } });
        return;
      case 'notification': {
        const n = ev.notification;
        set((s) => ({
          notifications: [n, ...s.notifications.filter((x) => x.id !== n.id)].slice(0, 80),
        }));
        deliverBrowserNotification(n, (clicked) => {
          if (clicked.agentId && clicked.chatId) {
            void get().openChat(clicked.agentId, clicked.chatId);
          } else if (clicked.agentId) {
            get().selectAgent(clicked.agentId);
          }
        });
        return;
      }
      case 'changed':
        set((s) => ({ tick: { ...s.tick, [ev.what]: (s.tick[ev.what] ?? 0) + 1 } }));
        if (ev.what === 'notifications') api.get<Notification[]>('/notifications').then((notifications) => set({ notifications })).catch(() => {});
        if (ev.what === 'rules' || ev.what === 'notifications') refreshApprovals();
        return;
      case 'ping':
        return;
    }
  },
}));

let approvalTimer: ReturnType<typeof setTimeout> | undefined;
/** Pending approvals are few and change with runs, so they are simply re-read (debounced). */
export function refreshApprovals() {
  clearTimeout(approvalTimer);
  approvalTimer = setTimeout(() => api.get<Approval[]>('/approvals?status=pending').then((approvals) => useStore.setState({ approvals })).catch(() => {}), 250);
}

// ---------- selectors ----------

export const agentById = (s: Pick<State, 'agents'>, id: string | null | undefined) => s.agents.find((a) => a.id === id) ?? null;

/** Team chats (two agents) and group chats belong to several agents, so they are listed as conversations rather than under one agent. */
export const isShared = (c: Pick<Chat, 'kind'>) => c.kind === 'team' || c.kind === 'group';

/** An agent's permanent Main chat: what the centre shows when that agent is selected. */
export function mainChatOf(s: Pick<State, 'chats'>, agentId: string): Chat | null {
  const list = s.chats[agentId] ?? [];
  return list.find((c) => c.kind === 'main') ?? null;
}
export function chatById(s: Pick<State, 'chats'>, chatId: string | null | undefined): Chat | null {
  if (!chatId) return null;
  for (const list of Object.values(s.chats)) {
    const found = list.find((c) => c.id === chatId);
    if (found) return found;
  }
  return null;
}

/** Every team and group conversation, newest first, once each. */
export function sharedChats(chats: Record<string, Chat[]>): Chat[] {
  const seen = new Map<string, Chat>();
  for (const list of Object.values(chats)) {
    for (const c of list) if (isShared(c) && !c.archived && !seen.has(c.id)) seen.set(c.id, c);
  }
  return [...seen.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
}

export const workspaceOf = (s: Pick<State, 'workspaces'>, agentId: string): Workspace => s.workspaces[agentId] ?? EMPTY_WS;

/** Saved tabs, checked against what still exists. Installs from before tabs get theirs from the panel and chat they had open. */
function restoreWorkspaces(ui: Record<string, any>, agents: Agent[], chats: Record<string, Chat[]>): Record<string, Workspace> {
  const out: Record<string, Workspace> = {};
  const KINDS: TabKind[] = ['main', 'chat', 'computer', 'terminal', 'documents', 'tasks', 'context', 'doc', 'app'];
  for (const a of agents) {
    const own = (chats[a.id] ?? []).filter((c) => !isShared(c) && c.kind !== 'main' && !c.archived);
    const saved = ui.workspaces?.[a.id];
    if (saved && Array.isArray(saved.tabs)) {
      const tabs: Tab[] = [MAIN_TAB];
      for (const t of saved.tabs as Tab[]) {
        if (!t || typeof t.id !== 'string' || !KINDS.includes(t.kind) || t.kind === 'main' || tabs.some((x) => x.id === t.id)) continue;
        if (t.kind === 'chat' && !own.some((c) => c.id === t.chatId)) continue; // the chat was deleted meanwhile
        if (t.kind === 'app' && !t.appId) continue;
        tabs.push({ id: t.id, kind: t.kind, ...(t.chatId ? { chatId: t.chatId } : {}), ...(t.docId ? { docId: t.docId } : {}), ...(t.appId ? { appId: t.appId } : {}), ...(t.title ? { title: String(t.title).slice(0, 120) } : {}) });
      }
      out[a.id] = { tabs, active: tabs.some((t) => t.id === saved.active) ? saved.active : 'main', open: !!saved.open };
      continue;
    }
    const tabs: Tab[] = [MAIN_TAB];
    let active = 'main';
    const chat = own.find((c) => c.id === a.activeChatId);
    if (chat) { tabs.push({ id: `chat:${chat.id}`, kind: 'chat', chatId: chat.id }); active = `chat:${chat.id}`; }
    const panel = ui.panels?.[a.id];
    if (['computer', 'terminal', 'documents', 'tasks'].includes(panel)) { tabs.push({ id: panel, kind: panel }); active = panel; }
    const doc = ui.openDoc?.[a.id];
    if (typeof doc === 'string' && doc) { tabs.push({ id: `doc:${doc}`, kind: 'doc', docId: doc }); if (panel === 'documents') active = `doc:${doc}`; }
    out[a.id] = { tabs, active, open: tabs.length > 1 };
  }
  return out;
}

const RANK: Record<string, number> = { waiting: 4, running: 3, queued: 2, paused: 1 };
/** What an agent is doing across all its chats: the most pressing live state. */
export function agentLive(live: Record<string, LiveState>, agentId: string): LiveState | null {
  let best: LiveState | null = null;
  for (const l of Object.values(live)) {
    if (l.agentId !== agentId || !l.state || !(l.state in RANK)) continue;
    if (!best || RANK[l.state] > RANK[best.state!]) best = l;
  }
  return best;
}

export const chatLive = (live: Record<string, LiveState>, chatId: string): LiveState[] => Object.values(live).filter((l) => l.chatId === chatId && l.state && l.state in RANK);

export function useSelectedAgent(): Agent | null {
  return useStore((s) => s.agents.find((a) => a.id === s.selectedAgentId) ?? null);
}
