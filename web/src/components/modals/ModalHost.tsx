import { lazy, Suspense } from 'react';
import { useStore } from '../../store';

const AgentSettingsModal = lazy(() => import('./AgentSettings').then((m) => ({ default: m.AgentSettingsModal })));
const AttentionModal = lazy(() => import('./Small').then((m) => ({ default: m.AttentionModal })));
const ChatOptionsModal = lazy(() => import('./Small').then((m) => ({ default: m.ChatOptionsModal })));
const NewAgentModal = lazy(() => import('./Small').then((m) => ({ default: m.NewAgentModal })));
const NewGroupModal = lazy(() => import('./Small').then((m) => ({ default: m.NewGroupModal })));
const SearchModal = lazy(() => import('./Small').then((m) => ({ default: m.SearchModal })));
const TraceModal = lazy(() => import('./Small').then((m) => ({ default: m.TraceModal })));

export function ModalHost() {
  const modal = useStore((s) => s.modal);
  const close = () => useStore.getState().openModal(null);
  if (!modal) return null;
  let content: JSX.Element;
  switch (modal.kind) {
    case 'new-agent': content = <NewAgentModal onClose={close} />; break;
    case 'agent-settings': content = <AgentSettingsModal key={modal.agentId} agentId={modal.agentId} initialTab={modal.tab} onClose={close} />; break;
    case 'search': content = <SearchModal onClose={close} />; break;
    case 'new-group': content = <NewGroupModal agentId={modal.agentId} onClose={close} />; break;
    case 'trace': content = <TraceModal chatId={modal.chatId} agentId={modal.agentId} onClose={close} />; break;
    case 'chat-options': content = <ChatOptionsModal chatId={modal.chatId} agentId={modal.agentId} onClose={close} />; break;
    case 'attention': content = <AttentionModal agentId={modal.agentId} onClose={close} />; break;
  }
  return <Suspense fallback={null}>{content}</Suspense>;
}
