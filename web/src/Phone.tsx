// Signed into the iPhone bundle. The native shell owns navigation, credentials
// and the chat list. Reuse the actual workspace controls and their API clients.
import { createRoot } from 'react-dom/client';
import { Shell } from './App';
import { api, ApiError } from './lib/api';
import { startCall, endCall } from './voice/call';
import { startEvents } from './lib/events';
import { chatById, mainChatOf, useStore, workspaceOf, type AuthState, type View, type Modal, type SettingsTab } from './store';
import './styles/all';
import './styles/phone.css';

interface Launch {
  page: string;
  chat?: string;
  sequence?: number;
  tab?: string;
  device: string;
}
declare global {
  interface Window {
    kanoLaunch: Launch;
    webkit: { messageHandlers: { kano: { postMessage: (value: Record<string, unknown>) => void }; kanoLink: { postMessage: (url: string) => Promise<boolean> } } };
  }
}
const launch = window.kanoLaunch;
const send = (type: string, fields = {}) => window.webkit.messageHandlers.kano.postMessage({ type, ...fields });
const rooms = new Set(['feed', 'goals', 'routines', 'experiments', 'brain']);
const settingsTabs = new Set<SettingsTab>([
  'permissions', 'models', 'orchestrator', 'curator', 'apps', 'browser', 'mcp', 'custom_tools',
  'computer', 'devices', 'vault', 'usage', 'history', 'account', 'platform', 'runtime', 'memory', 'related',
]);

async function open() {
  const { page, chat, sequence } = launch;
  try {
    localStorage.setItem('kano.client.deviceId', launch.device);
    localStorage.setItem('kano.client.deviceName', 'Kano on iPhone');
  } catch { /* Storage may be unavailable in private browsing. */ }
  const auth = await api.get<AuthState>('/auth/state');
  if (!auth.authenticated) return send('expired');
  await useStore.getState().bootstrap({ skipChatLoad: true });
  const s = useStore.getState();
  const target = chatById(s, chat);
  if (chat && (!target || target.archived)) return send('missing');
  const agent = target?.agentId ?? s.selectedAgentId;
  const shared = target?.kind === 'group' || target?.kind === 'team';
  const key = shared ? target.id : agent;
  const view: View = rooms.has(page) ? page as View : ['settings', 'apps', 'account'].includes(page) ? 'settings' : 'agent';
  const requestedTab = launch.tab === 'connections' ? 'apps' : launch.tab === 'secrets' ? 'vault' : launch.tab;
  const settingsTab: SettingsTab = page === 'apps'
    ? 'apps'
    : page === 'account'
      ? 'account'
      : (requestedTab && settingsTabs.has(requestedTab as SettingsTab) ? requestedTab as SettingsTab : 'permissions');
  const panel = key ? workspaceOf(s, key) : null;
  const childChat = target && !shared && target.kind !== 'main' && (page === 'conversation' || page === 'call');
  let modal: Modal | null = null;
  if (target && (page === 'chat-options' || page === 'trace')) modal = { kind: page, chatId: target.id, agentId: target.agentId };
  if (target && page === 'agent-settings') modal = { kind: 'agent-settings', agentId: target.agentId, tab: launch.tab };
  useStore.setState({
    auth, selectedAgentId: agent, convoId: shared ? target.id : null, view, settingsTab, mobileMain: true,
    modal, focus: target && sequence ? { chatId: target.id, seq: sequence } : null,
    workspaces: key && panel ? { ...s.workspaces, [key]: { ...panel, open: page === 'workspace', active: 'main' } } : s.workspaces,
  });
  if (childChat) await useStore.getState().openChat(target.agentId, target.id);
  const expired = () => send('expired');
  window.addEventListener('kano:signed-out', expired);
  window.addEventListener('kano:session-changed', () => send('session'));
  useStore.subscribe(async (next, prev) => {
    if (next.phase === 'login' && prev.phase !== 'login') return expired();
    if (next.view !== prev.view && rooms.has(next.view)) return send('room', { id: next.view });
    if (modal && prev.modal && !next.modal && next.view === 'agent') return send('close');
    if (next.view !== 'agent' || next.modal) return;
    const id = next.convoId ?? next.selectedAgentId;
    const nextWs = id ? workspaceOf(next, id) : null;
    const prevWs = id ? workspaceOf(prev, id) : null;
    if (next.view !== prev.view || id !== (prev.convoId ?? prev.selectedAgentId) ||
        nextWs?.open !== prevWs?.open || nextWs?.active !== prevWs?.active) {
      // A room link can select an agent and then open a document or a
      // secondary chat in the same turn. Let both updates settle before handing off natively.
      await Promise.resolve();
      const current = useStore.getState();
      if (current.view !== 'agent' || current.modal) return;
      const curId = current.convoId ?? current.selectedAgentId;
      const curWs = curId ? workspaceOf(current, curId) : null;
      const activeTab = curWs?.open ? curWs.tabs.find((t) => t.id === curWs.active) : null;
      if (activeTab?.kind === 'chat') {
        send('chat', { id: activeTab.chatId });
        return;
      }
      const dest = current.convoId ?? (current.selectedAgentId && mainChatOf(current, current.selectedAgentId)?.id);
      if (dest) {
        if (activeTab?.kind === 'doc') send('chat', { id: dest, tab: `doc:${activeTab.docId}` });
        else if (activeTab?.kind === 'app') send('chat', { id: dest, tab: `app:${activeTab.appId}` });
        else send('chat', { id: dest });
      } else {
        send('close');
      }
    }
  });
  const stop = startEvents();
  window.addEventListener('pagehide', () => { endCall(); stop(); }, { once: true });
  createRoot(document.getElementById('root')!).render(<Shell phone />);
  if (page === 'call' && target && !shared) startCall(target.agentId, target.id);
  requestAnimationFrame(() => send('ready'));
}

void open().catch(e => send(e instanceof ApiError && e.status === 401 ? 'expired' : 'failed'));
