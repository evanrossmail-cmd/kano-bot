import { useStore } from '../../store';
import { AgentSettingsModal } from './AgentSettings';
import { AttentionModal, ChatOptionsModal, NewAgentModal, NewGroupModal, SearchModal, TraceModal } from './Small';

export function ModalHost() {
  const modal = useStore((s) => s.modal);
  const close = () => useStore.getState().openModal(null);
  if (!modal) return null;
  switch (modal.kind) {
    case 'new-agent': return <NewAgentModal onClose={close} />;
    case 'agent-settings': return <AgentSettingsModal key={modal.agentId} agentId={modal.agentId} initialTab={modal.tab} onClose={close} />;
    case 'search': return <SearchModal onClose={close} />;
    case 'new-group': return <NewGroupModal agentId={modal.agentId} onClose={close} />;
    case 'trace': return <TraceModal chatId={modal.chatId} agentId={modal.agentId} onClose={close} />;
    case 'chat-options': return <ChatOptionsModal chatId={modal.chatId} agentId={modal.agentId} onClose={close} />;
    case 'attention': return <AttentionModal agentId={modal.agentId} onClose={close} />;
  }
}
