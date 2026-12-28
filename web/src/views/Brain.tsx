import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { FileMark, MemoryTypeIcon, providerIcon } from '../components/ServiceMark';
import {
  Activity as ActivityIcon,
  BookOpen,
  Brain as BrainIcon,
  Check,
  Copy,
  Download,
  Eye,
  FileText,
  Filter,
  FolderKanban,
  History,
  LayoutDashboard,
  List,
  Network,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { BrainGraph, BrainNodeType, McpTokenInfo, VaultNote, VaultNoteMeta } from '@shared/types';
import { BrainGraphCanvas, NODE_META } from '../components/BrainGraph';
import { Choices } from '../components/Choices';
import { Markdown } from '../components/Markdown';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Notice, Page, Section } from '../components/ui';
import { api, qs } from '../lib/api';
import { ago, fullDate } from '../lib/format';
import { useAction, useDebouncedValue, useLoad, type Loaded } from '../lib/hooks';
import { stripFrontmatter } from '../lib/vault-markdown';
import { useStore } from '../store';

type BrainTab = 'overview' | 'memories' | 'knowledge' | 'projects' | 'connections' | 'activity' | 'settings';
type MemoryScope = 'global' | 'agent' | 'project' | 'conversation' | 'core';
type EpistemicType = 'user_explicit' | 'verified_external' | 'agent_observed' | 'inferred' | 'unconfirmed';

interface HindsightHealth {
  state: 'running' | 'starting' | 'stopped' | 'degraded' | 'unavailable' | 'error' | 'disabled' | 'external' | 'uninstalled';
  mode: 'local' | 'remote' | 'cloud' | 'disabled';
  url?: string;
  baseUrl?: string;
  installed: boolean;
  pid: number | null;
  detail: string | null;
  queueDepth?: number;
  queuePending?: number;
  queueFailed?: number;
}

interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  bankId: string;
  agentId: string | null;
  projectId: string | null;
  content: string;
  category: string;
  epistemicType: EpistemicType;
  confidence: number;
  importance: number;
  status: string;
  pinnedCore: boolean;
  tags: string[];
  entities: string[];
  syncState: string;
  sourceVaultPath: string | null;
  recallCount?: number;
  createdAt: number;
  updatedAt: number;
}

interface LibrarianProposal {
  id: string;
  kind: string;
  title: string;
  summary: string;
  severity: 'info' | 'warn' | 'action' | 'low' | 'medium' | 'high';
  status: 'pending' | 'approved' | 'rejected' | 'applied';
  scope: string;
  createdAt: number;
}

interface OverviewPayload {
  health: HindsightHealth;
  counts: {
    memories: number;
    documents: number;
    projects: number;
    pendingProposals: number;
    conflictedMemories: number;
  };
  recentMemories: MemoryRecord[];
  pinnedMemories: MemoryRecord[];
  recentDocs: { path: string; title: string; folder: string; note_type: string; updated_at: number; excerpt: string }[];
  projects: { id: string; name: string; slug: string; summary: string; status: string; vault_folder: string; updated_at: number }[];
  pendingProposals: LibrarianProposal[];
  librarian: {
    running: boolean;
    lastRun?: { ranAt: number; proposalsCreated: number } | null;
    lastRunAt?: number | null;
    lastSummary?: string | null;
    pendingCount: number;
    intervalMinutes: number;
    eventDriven: boolean;
  };
  vault: { path: string; external: boolean; folders: string[] };
}

interface ProjectSummary {
  id: string;
  name: string;
  slug: string;
  summary: string;
  status: string;
  vaultFolder: string;
  createdAt: number;
  updatedAt: number;
  counts: { memories: number; documents: number; decisions: number; chats: number };
  assignedAgents: { agentId: string; name: string; role: 'read' | 'write' | 'none' }[];
}

interface ProjectDetail {
  project: { id: string; name: string; slug: string; summary: string; status: string; vaultFolder: string; createdAt: number; updatedAt: number };
  memories: MemoryRecord[];
  documents: VaultNoteMeta[];
  decisions: { id: string; title: string; detail: string; created_at: number }[];
  tasks: { id: string; title: string; status: string; agent_id: string | null; updated_at: number }[];
  chats: { id: string; title: string; agent_id: string; is_private: number; updated_at: number }[];
  agents: { id: string; name: string; role: string; access: 'read' | 'write' | 'none' }[];
}

interface ActivityEvent {
  id: string;
  kind: string;
  actor: string;
  scope: string | null;
  agentId: string | null;
  projectId: string | null;
  summary: string;
  createdAt: number;
}

interface MemoryPolicy {
  entityType: 'agent' | 'project';
  entityId: string;
  readGlobal: boolean;
  writeGlobal: boolean;
  readAgent: boolean;
  writeAgent: boolean;
  autoRetain: boolean;
  autoRecall: boolean;
  vaultRead: boolean;
  vaultWrite: boolean;
  coreWrite: boolean;
  tokenBudget: number;
  retentionDays: number;
}

interface BrainSettingsPayload {
  settings: {
    mode: 'local' | 'remote' | 'cloud' | 'disabled';
    remoteUrl: string;
    llmProvider: string;
    llmModel: string;
    llmBaseUrl: string;
    retainModel: string;
    autoRetain: boolean;
    autoRecall: boolean;
    defaultTokenBudget: number;
    maxInjectedMemories: number;
    librarianIntervalMinutes: number;
    librarianEventDriven: boolean;
    exclusions: string[];
    vaultPath: string;
    conversationRetentionDays: number;
  };
  health: HindsightHealth;
  llmKeyStored: boolean;
  remoteTokenStored: boolean;
  agents: { id: string; name: string; role: string; policy: MemoryPolicy }[];
}

const ALL_GRAPH_TYPES: BrainNodeType[] = ['fact', 'person', 'place', 'project', 'goal', 'decision', 'vault', 'device', 'topic', 'preference', 'model', 'document'];

const SCOPE_LABELS: Record<MemoryScope, string> = {
  global: 'Global',
  project: 'Project',
  agent: 'Agent',
  core: 'Core',
  conversation: 'Conversation',
};

const EPISTEMIC_LABELS: Record<EpistemicType, string> = {
  user_explicit: 'User stated',
  verified_external: 'Verified',
  agent_observed: 'Observed',
  inferred: 'Inferred',
  unconfirmed: 'Unconfirmed',
};

function healthTone(state: HindsightHealth['state']): 'ok' | 'warn' | 'error' | 'neutral' {
  if (state === 'running' || state === 'external') return 'ok';
  if (state === 'starting' || state === 'degraded' || state === 'uninstalled') return 'warn';
  if (state === 'error' || state === 'unavailable') return 'error';
  return 'neutral';
}

function useIsDark(): boolean {
  const theme = useStore((s) => s.theme);
  const [sysDark, setSysDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches,
  );
  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : null;
    if (!mq) return;
    const onChange = () => setSysDark(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return theme === 'dark' || (theme === 'system' && sysDark);
}

export function Brain({ onBack }: { onBack?: () => void }) {
  const [tab, setTab] = useState<BrainTab>('overview');
  const [openVaultPath, setOpenVaultPath] = useState<string | null>(null);
  const [openProjectId, setOpenProjectId] = useState<string | null>(null);
  const overview = useLoad(() => api.get<OverviewPayload>('/brain/overview'), [], ['brain', 'memory', 'vault']);

  const jumpToVault = (p: string) => {
    setOpenVaultPath(p);
    setTab('knowledge');
  };
  const jumpToProject = (id: string) => {
    setOpenProjectId(id);
    setTab('projects');
  };

  const primaryTab: 'overview' | 'memories' | 'vault' | 'setup' =
    tab === 'overview' ? 'overview'
      : tab === 'knowledge' ? 'vault'
        : (tab === 'memories' || tab === 'projects') ? 'memories'
          : 'setup';

  const hState = overview.data?.health?.state;
  const hTone = hState ? healthTone(hState) : 'neutral';

  return (
    <Page
      title="Brain"
      subtitle="Memories, Knowledge Vault, Librarian, and Hindsight engine"
      onBack={onBack}
    >
      <div className="brain-nav-row">
        <div className="brain-tabs" role="tablist" aria-label="Second brain sections">
          <button type="button" role="tab" aria-selected={primaryTab === 'overview'} className={`brain-tab${primaryTab === 'overview' ? ' is-active' : ''}`} onClick={() => setTab('overview')}>
            <LayoutDashboard size={14} /> Overview
          </button>
          <button type="button" role="tab" aria-selected={primaryTab === 'memories'} className={`brain-tab${primaryTab === 'memories' ? ' is-active' : ''}`} onClick={() => setTab(tab === 'projects' ? 'projects' : 'memories')}>
            <BrainIcon size={14} /> Memories
          </button>
          <button type="button" role="tab" aria-selected={primaryTab === 'vault'} className={`brain-tab${primaryTab === 'vault' ? ' is-active' : ''}`} onClick={() => setTab('knowledge')}>
            <BookOpen size={14} /> Vault
          </button>
          <button type="button" role="tab" aria-selected={primaryTab === 'setup'} className={`brain-tab${primaryTab === 'setup' ? ' is-active' : ''}`} onClick={() => setTab(primaryTab === 'setup' ? tab : 'settings')}>
            <SettingsIcon size={14} /> Setup
          </button>
        </div>

        {hState && (
          <button type="button" className={`brain-health-pill is-${hTone}`} onClick={() => setTab('settings')} title="Open Hindsight engine setup">
            <span className="brain-health-pill__dot" aria-hidden />
            <span>Hindsight · {hState}</span>
          </button>
        )}
      </div>

      {primaryTab === 'memories' && (
        <div className="brain-subtabs" role="tablist" aria-label="Memory views">
          <button type="button" role="tab" aria-selected={tab === 'memories'} className={`brain-subtab${tab === 'memories' ? ' is-active' : ''}`} onClick={() => setTab('memories')}>
            <List size={12} aria-hidden /> All Memories
          </button>
          <button type="button" role="tab" aria-selected={tab === 'projects'} className={`brain-subtab${tab === 'projects' ? ' is-active' : ''}`} onClick={() => setTab('projects')}>
            <FolderKanban size={12} /> Projects
          </button>
        </div>
      )}

      {primaryTab === 'setup' && (
        <div className="brain-subtabs" role="tablist" aria-label="Brain setup views">
          <button type="button" role="tab" aria-selected={tab === 'settings'} className={`brain-subtab${tab === 'settings' ? ' is-active' : ''}`} onClick={() => setTab('settings')}>
            <SettingsIcon size={12} /> Engine &amp; MCP
          </button>
          <button type="button" role="tab" aria-selected={tab === 'connections'} className={`brain-subtab${tab === 'connections' ? ' is-active' : ''}`} onClick={() => setTab('connections')}>
            <Network size={12} /> Graph Explorer
          </button>
          <button type="button" role="tab" aria-selected={tab === 'activity'} className={`brain-subtab${tab === 'activity' ? ' is-active' : ''}`} onClick={() => setTab('activity')}>
            <ActivityIcon size={12} /> Activity Log
          </button>
        </div>
      )}

      {tab === 'overview' && (
        <OverviewTab
          overview={overview}
          onOpenVault={jumpToVault}
          onOpenProject={jumpToProject}
          onOpenTab={setTab}
        />
      )}
      {tab === 'memories' && <MemoriesTab onOpenVault={jumpToVault} />}
      {tab === 'knowledge' && (
        <KnowledgeTab
          initialPath={openVaultPath}
          onConsumedPath={() => setOpenVaultPath(null)}
        />
      )}
      {tab === 'projects' && (
        <ProjectsTab
          initialProjectId={openProjectId}
          onConsumedProject={() => setOpenProjectId(null)}
          onOpenVault={jumpToVault}
        />
      )}
      {tab === 'connections' && <ConnectionsTab onOpenVault={jumpToVault} />}
      {tab === 'activity' && <ActivityTab />}
      {tab === 'settings' && <BrainSettingsTab />}
    </Page>
  );
}

// ---------- 1. Overview Tab ----------

function OverviewTab({
  overview,
  onOpenVault,
  onOpenProject,
  onOpenTab,
}: {
  overview: Loaded<OverviewPayload>;
  onOpenVault: (p: string) => void;
  onOpenProject: (id: string) => void;
  onOpenTab: (t: BrainTab) => void;
}) {
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickText, setQuickText] = useState('');
  const [quickScope, setQuickScope] = useState<MemoryScope>('global');
  const [error, setError] = useState<string | null>(null);
  const notify = useStore((s) => s.notify);
  const act = useAction();

  const quickSave = (e: FormEvent) => {
    e.preventDefault();
    if (!quickText.trim()) return;
    void act.run(async () => {
      setError(null);
      await api.post('/brain/memories', { content: quickText.trim(), scope: quickScope, epistemicType: 'user_explicit', importance: 3 });
      setQuickText('');
      setQuickOpen(false);
      notify('Saved to Second Brain memory', 'info');
      overview.reload();
    }, (m) => setError(m));
  };

  const runLibrarian = () =>
    act.run(async () => {
      setError(null);
      const r = await api.post<{ message?: string; summary?: string | { proposalsCreated?: number; scannedMemories?: number; scannedDocs?: number } }>('/brain/librarian/run', {});
      const msg = r.message
        || (typeof r.summary === 'string'
          ? r.summary
          : r.summary
            ? `Librarian scanned ${r.summary.scannedMemories ?? 0} memories and ${r.summary.scannedDocs ?? 0} notes (${r.summary.proposalsCreated ?? 0} proposals)`
            : 'Librarian pass complete');
      notify(msg, 'info');
      overview.reload();
    }, (m) => setError(m));

  const handleProposal = (id: string, action: 'approve' | 'reject') =>
    act.run(async () => {
      setError(null);
      await api.post(`/brain/librarian/proposals/${id}/${action}`, {});
      notify(action === 'approve' ? 'Proposal applied' : 'Proposal dismissed', 'info');
      overview.reload();
    }, (m) => setError(m));

  const restartEngine = () =>
    act.run(async () => {
      setError(null);
      await api.post('/brain/hindsight/restart', {});
      notify('Hindsight restart requested', 'info');
      overview.reload();
    }, (m) => setError(m));

  const installEngine = () =>
    act.run(async () => {
      setError(null);
      await api.post('/brain/hindsight/install', {});
      notify('Local Hindsight installed', 'info');
      overview.reload();
    }, (m) => setError(m));

  return (
    <Async state={overview} loadingLabel="Loading Second Brain overview…">
      {(data) => {
        const engineUrl = data.health.baseUrl || data.health.url;
        const queuePending = data.health.queuePending ?? data.health.queueDepth ?? 0;
        const queueFailed = data.health.queueFailed ?? 0;
        const lastRunAt = data.librarian.lastRunAt ?? data.librarian.lastRun?.ranAt ?? null;
        return (
        <>
          <div className="brain-engine-bar">
            <div className="brain-engine-bar__info">
              <Badge tone={healthTone(data.health.state)}>Hindsight: {data.health.state}</Badge>
              <span className="muted">mode: {data.health.mode}</span>
              {engineUrl && <code>{engineUrl}</code>}
              {queuePending > 0 && <Badge tone="warn">{queuePending} queued</Badge>}
              {queueFailed > 0 && <Badge tone="error">{queueFailed} failed</Badge>}
              {data.health.detail && <span className="muted">{data.health.detail}</span>}
            </div>
            <div className="brain-engine-bar__actions">
              {!data.health.installed && data.health.mode === 'local' && (
                <Button size="sm" variant="primary" busy={act.busy} onClick={installEngine}>Install local Hindsight</Button>
              )}
              <Button size="sm" variant={quickOpen ? 'primary' : 'secondary'} icon={<Plus size={13} />} onClick={() => setQuickOpen((o) => !o)}>
                {quickOpen ? 'Close' : 'Remember'}
              </Button>
              <Button size="sm" busy={act.busy} onClick={runLibrarian} icon={<Sparkles size={13} />}>Run Librarian</Button>
              <Button size="sm" variant="ghost" busy={act.busy} onClick={restartEngine} icon={<RefreshCw size={13} />}>Restart</Button>
              <Button size="sm" variant="ghost" onClick={() => onOpenTab('settings')}>Settings</Button>
            </div>
          </div>

          {error && <Notice tone="error">{error}</Notice>}

          {quickOpen && (
            <form className="brain-composer" onSubmit={quickSave}>
              <div className="brain-composer__head">
                <b>Quick remember</b>
                <span className="muted">Stored with secret screening and synced to Hindsight</span>
              </div>
              <div className="brain-composer__row">
                <input
                  className="text-input"
                  value={quickText}
                  onChange={(e) => setQuickText(e.target.value)}
                  placeholder="Write a durable fact, preference, decision, or core instruction…"
                  aria-label="Quick remember"
                  maxLength={1200}
                  autoFocus
                />
                <Choices value={quickScope} onChange={(e) => setQuickScope(e.target.value as MemoryScope)} aria-label="Quick memory scope">
                  <option value="global">Global</option>
                  <option value="core">Core</option>
                </Choices>
                <Button type="submit" variant="primary" busy={act.busy} disabled={!quickText.trim()} icon={<Plus size={14} />}>Save</Button>
              </div>
            </form>
          )}

          <div className="brain-stats-grid">
            <div className="brain-stat">
              <span className="brain-stat__label">Memories</span>
              <span className="brain-stat__val">{data.counts.memories}</span>
              <span className="brain-stat__sub">{data.counts.conflictedMemories > 0 ? `${data.counts.conflictedMemories} conflicted` : 'Hindsight + SQLite'}</span>
            </div>
            <div className="brain-stat">
              <span className="brain-stat__label">Knowledge Vault</span>
              <span className="brain-stat__val">{data.counts.documents}</span>
              <span className="brain-stat__sub">{data.vault.external ? 'External Obsidian vault' : 'Managed Markdown vault'}</span>
            </div>
            <div className="brain-stat">
              <span className="brain-stat__label">Projects</span>
              <span className="brain-stat__val">{data.counts.projects}</span>
              <span className="brain-stat__sub">Isolated project banks</span>
            </div>
            <div className="brain-stat">
              <span className="brain-stat__label">Librarian Queue</span>
              <span className="brain-stat__val">{data.counts.pendingProposals}</span>
              <span className="brain-stat__sub">{lastRunAt ? `Last run ${ago(lastRunAt)}` : 'Not run yet'}</span>
            </div>
          </div>

          {data.pendingProposals.length > 0 && (
            <Section title={`Librarian review queue (${data.pendingProposals.length})`} hint="High-impact merges, contradictions, link suggestions, and extracted lessons wait for your approval.">
              <div className="brain-mem-list">
                {data.pendingProposals.map((p) => (
                  <div key={p.id} className="brain-mem-card">
                    <div className="brain-mem-card__top">
                      <div className="brain-mem-card__badges">
                        <Badge tone={p.severity === 'high' || p.severity === 'action' ? 'error' : p.severity === 'medium' || p.severity === 'warn' ? 'warn' : 'neutral'}>{p.kind.replace(/_/g, ' ')}</Badge>
                        <b>{p.title}</b>
                      </div>
                      <span className="muted">{ago(p.createdAt)}</span>
                    </div>
                    <div className="brain-mem-card__text">{p.summary}</div>
                    <div className="brain-mem-card__actions">
                      <Button size="sm" variant="primary" busy={act.busy} icon={<Check size={13} />} onClick={() => void handleProposal(p.id, 'approve')}>Approve</Button>
                      <Button size="sm" variant="ghost" busy={act.busy} icon={<X size={13} />} onClick={() => void handleProposal(p.id, 'reject')}>Dismiss</Button>
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          )}

          <div className="brain-two-col">
            <Section title="Recent memories" action={<Button size="sm" variant="ghost" onClick={() => onOpenTab('memories')}>View all</Button>}>
              {data.recentMemories.length === 0 ? (
                <Empty title="No memories yet">Memories learned from chats or saved above appear here.</Empty>
              ) : (
                <ul className="brain-list">
                  {data.recentMemories.map((m) => (
                    <li key={m.id}>
                      <button type="button" className="brain-list__item" onClick={() => onOpenTab('memories')}>
                        <div className="brain-list__meta">
                          <span>{SCOPE_LABELS[m.scope]} · {EPISTEMIC_LABELS[m.epistemicType]}</span>
                          <span>{ago(m.updatedAt)}</span>
                        </div>
                        <div>{m.content.slice(0, 160)}{m.content.length > 160 ? '…' : ''}</div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Recent Knowledge Vault notes" action={<Button size="sm" variant="ghost" onClick={() => onOpenTab('knowledge')}>Open vault</Button>}>
              {data.recentDocs.length === 0 ? (
                <Empty title="Vault is empty">Create Markdown notes in Knowledge to build your long-form library.</Empty>
              ) : (
                <ul className="brain-list">
                  {data.recentDocs.map((d) => (
                    <li key={d.path}>
                      <button type="button" className="brain-list__item" onClick={() => onOpenVault(d.path)}>
                        <div className="brain-list__meta">
                          <span>{d.folder || 'Root'} · {d.note_type}</span>
                          <span>{ago(d.updated_at)}</span>
                        </div>
                        <b>{d.title}</b>
                        {d.excerpt && <span className="muted">{d.excerpt.slice(0, 120)}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>

          {data.projects.length > 0 && (
            <Section title="Active projects" action={<Button size="sm" variant="ghost" onClick={() => onOpenTab('projects')}>Manage</Button>}>
              <div className="brain-stats-grid">
                {data.projects.slice(0, 6).map((p) => (
                  <button key={p.id} type="button" className="brain-list__item" onClick={() => onOpenProject(p.id)}>
                    <b>{p.name}</b>
                    <span className="muted">{p.summary || p.vault_folder}</span>
                  </button>
                ))}
              </div>
            </Section>
          )}
        </>
        );
      }}
    </Async>
  );
}

// ---------- 2. Memories Tab ----------

function MemoriesTab({ onOpenVault }: { onOpenVault: (p: string) => void }) {
  const agents = useStore((s) => s.agents);
  const projects = useLoad(() => api.get<{ projects: ProjectSummary[] }>('/brain/projects'), [], ['brain']);
  const [scope, setScope] = useState<string>('');
  const [epistemic, setEpistemic] = useState<string>('');
  const [agentFilter, setAgentFilter] = useState<string>('');
  const [projectFilter, setProjectFilter] = useState<string>('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilterCount = [scope, epistemic, agentFilter, projectFilter].filter(Boolean).length;
  const [q, setQ] = useState('');
  const [searchMode, setSearchMode] = useState<'list' | 'recall' | 'reflect'>('list');
  const [recallResults, setRecallResults] = useState<{ results: any[]; degraded: boolean; provider: string } | null>(null);
  const [reflectResult, setReflectResult] = useState<{ answer: string; basedOn: any[]; degraded: boolean; provider: string } | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [newScope, setNewScope] = useState<MemoryScope>('global');
  const [newAgentId, setNewAgentId] = useState('');
  const [newProjectId, setNewProjectId] = useState('');
  const [newEpistemic, setNewEpistemic] = useState<EpistemicType>('user_explicit');
  const [newTags, setNewTags] = useState('');
  const [newPinned, setNewPinned] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editSupersede, setEditSupersede] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const notify = useStore((s) => s.notify);
  const act = useAction();

  const listQuery = useDebouncedValue(searchMode === 'list' ? q.trim() : '', 220);

  const list = useLoad(
    () => api.get<{ memories: MemoryRecord[]; health: HindsightHealth }>(
      `/brain/memories${qs({ scope, epistemic, agentId: agentFilter, projectId: projectFilter, q: listQuery || undefined, limit: 200 })}`,
    ),
    [scope, epistemic, agentFilter, projectFilter, listQuery],
    ['memory', 'brain'],
  );

  const runSearch = (e?: FormEvent) => {
    e?.preventDefault();
    const clean = q.trim();
    if (!clean) {
      setRecallResults(null);
      setReflectResult(null);
      return;
    }
    if (searchMode === 'recall') {
      void act.run(async () => {
        setError(null);
        const r = await api.get<any>(`/brain/memories/search${qs({ q: clean, scope, agentId: agentFilter, projectId: projectFilter, limit: 20 })}`);
        setRecallResults({
          results: Array.isArray(r?.results) ? r.results : Array.isArray(r?.items) ? r.items : [],
          degraded: Boolean(r?.degraded),
          provider: r?.provider ?? 'sqlite',
        });
        setReflectResult(null);
      }, (m) => setError(m));
    } else if (searchMode === 'reflect') {
      void act.run(async () => {
        setError(null);
        const r = await api.post<any>('/brain/memories/reflect', { query: clean, agentId: agentFilter || undefined, projectId: projectFilter || undefined });
        setReflectResult({
          answer: r?.answer ?? r?.text ?? '',
          basedOn: Array.isArray(r?.basedOn) ? r.basedOn : [],
          degraded: Boolean(r?.degraded),
          provider: r?.provider ?? 'sqlite',
        });
        setRecallResults(null);
      }, (m) => setError(m));
    }
  };

  const createMemory = (e: FormEvent) => {
    e.preventDefault();
    if (!newContent.trim()) return;
    void act.run(async () => {
      setError(null);
      await api.post('/brain/memories', {
        content: newContent.trim(),
        scope: newScope,
        agentId: newScope === 'agent' ? (newAgentId || agents[0]?.id || null) : null,
        projectId: newScope === 'project' ? (newProjectId || null) : null,
        epistemicType: newEpistemic,
        tags: newTags.split(',').map((t) => t.trim()).filter(Boolean),
        pinnedCore: newPinned || newScope === 'core',
      });
      setNewContent('');
      setNewTags('');
      setNewPinned(false);
      setComposerOpen(false);
      notify('Memory saved', 'info');
      list.reload();
    }, (m) => setError(m));
  };

  const saveEdit = (id: string) =>
    act.run(async () => {
      setError(null);
      await api.patch(`/brain/memories/${id}`, { content: editContent.trim(), supersedeOld: editSupersede });
      setEditingId(null);
      notify(editSupersede ? 'Memory corrected (history preserved)' : 'Memory updated', 'info');
      list.reload();
    }, (m) => setError(m));

  const togglePin = (m: MemoryRecord) =>
    act.run(async () => {
      await api.patch(`/brain/memories/${m.id}`, { pinnedCore: !m.pinnedCore });
      list.reload();
    }, (msg) => setError(msg));

  const confirmMemory = (m: MemoryRecord) =>
    act.run(async () => {
      await api.patch(`/brain/memories/${m.id}`, { epistemicType: 'user_explicit', status: 'active' });
      notify('Confirmed as user-stated memory', 'info');
      list.reload();
    }, (msg) => setError(msg));

  const removeMemory = (id: string) =>
    act.run(async () => {
      await api.del(`/brain/memories/${id}`);
      notify('Memory deleted from SQLite and Hindsight', 'info');
      list.reload();
    }, (msg) => setError(msg));

  const agentName = (id: string | null) => agents.find((a) => a.id === id)?.name ?? id;
  const projectName = (id: string | null) => (projects.data?.projects ?? []).find((p) => p.id === id)?.name ?? id;

  return (
    <>
      <form className="brain-bar" onSubmit={runSearch}>
        <input
          className="text-input"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={searchMode === 'reflect' ? 'Ask Hindsight to synthesize a brief on any topic…' : 'Search or recall memories…'}
          aria-label="Search memories"
        />
        <Choices value={searchMode} onChange={(e) => setSearchMode(e.target.value as any)} aria-label="Search mode">
          <option value="list">Filter list</option>
          <option value="recall">Hybrid Recall</option>
          <option value="reflect">Reflect</option>
        </Choices>
        {searchMode !== 'list' && (
          <Button type="submit" variant="primary" busy={act.busy} disabled={!q.trim()} icon={<Search size={14} />}>
            {searchMode === 'reflect' ? 'Reflect' : 'Recall'}
          </Button>
        )}
        <Button
          type="button"
          variant={filtersOpen || activeFilterCount > 0 ? 'primary' : 'ghost'}
          icon={<Filter size={13} />}
          onClick={() => setFiltersOpen((o) => !o)}
        >
          {activeFilterCount > 0 ? `Filters (${activeFilterCount})` : 'Filters'}
        </Button>
        <Button type="button" variant={composerOpen ? 'primary' : 'secondary'} icon={<Plus size={14} />} onClick={() => setComposerOpen((o) => !o)}>
          New memory
        </Button>
      </form>

      {filtersOpen && (
        <div className="brain-bar">
          <Choices value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Filter by scope">
            <option value="">All scopes</option>
            <option value="global">Global</option>
            <option value="project">Project</option>
            <option value="agent">Agent</option>
            <option value="core">Core</option>
            <option value="conversation">Conversation</option>
          </Choices>
          <Choices value={epistemic} onChange={(e) => setEpistemic(e.target.value)} aria-label="Filter by trust">
            <option value="">All trust levels</option>
            <option value="user_explicit">User stated</option>
            <option value="verified_external">Verified</option>
            <option value="agent_observed">Observed</option>
            <option value="inferred">Inferred</option>
            <option value="unconfirmed">Unconfirmed</option>
          </Choices>
          {agents.length > 0 && (
            <Choices value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)} aria-label="Filter by agent">
              <option value="">All agents</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Choices>
          )}
          {(projects.data?.projects?.length ?? 0) > 0 && (
            <Choices value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} aria-label="Filter by project">
              <option value="">All projects</option>
              {(projects.data?.projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Choices>
          )}
          {activeFilterCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => { setScope(''); setEpistemic(''); setAgentFilter(''); setProjectFilter(''); }}
            >
              Clear
            </Button>
          )}
        </div>
      )}

      {error && <Notice tone="error">{error}</Notice>}

      {composerOpen && (
        <form className="brain-composer" onSubmit={createMemory}>
          <div className="brain-composer__head">
            <b>Add memory record</b>
            <Button size="sm" variant="ghost" onClick={() => setComposerOpen(false)}>Close</Button>
          </div>
          <textarea
            className="text-input text-area"
            rows={3}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder="Write a clear, standalone fact, preference, decision, or lesson…"
            required
          />
          <div className="brain-composer__row">
            <Choices value={newScope} onChange={(e) => setNewScope(e.target.value as MemoryScope)} aria-label="Memory scope">
              <option value="global">Global</option>
              <option value="project">Project</option>
              <option value="agent">Agent private</option>
              <option value="core">Core</option>
            </Choices>
            {newScope === 'agent' && (
              <Choices value={newAgentId || agents[0]?.id || ''} onChange={(e) => setNewAgentId(e.target.value)} aria-label="Agent owner">
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Choices>
            )}
            {newScope === 'project' && (
              <Choices value={newProjectId} onChange={(e) => setNewProjectId(e.target.value)} aria-label="Project owner">
                <option value="">Choose project</option>
                {(projects.data?.projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Choices>
            )}
            <Choices value={newEpistemic} onChange={(e) => setNewEpistemic(e.target.value as EpistemicType)} aria-label="Epistemic type">
              <option value="user_explicit">User stated</option>
              <option value="verified_external">Verified</option>
              <option value="agent_observed">Observed</option>
              <option value="inferred">Inferred</option>
            </Choices>
          </div>
          <div className="brain-composer__row">
            <input className="text-input" value={newTags} onChange={(e) => setNewTags(e.target.value)} placeholder="Tags (comma-separated, optional)" />
            <label className="check">
              <input type="checkbox" checked={newPinned} onChange={(e) => setNewPinned(e.target.checked)} /> Pin to Core Memory
            </label>
            <Button type="submit" variant="primary" busy={act.busy} disabled={!newContent.trim()}>Save memory</Button>
          </div>
        </form>
      )}

      {reflectResult && (
        <div className="brain-card" style={{ marginBottom: 14 }}>
          <div className="brain-mem-card__top">
            <h3>Hindsight reflection · {reflectResult.provider}{reflectResult.degraded ? ' (fallback)' : ''}</h3>
            <Button size="sm" variant="ghost" onClick={() => setReflectResult(null)}>Clear</Button>
          </div>
          <Markdown text={reflectResult.answer} />
          {reflectResult.basedOn?.length > 0 && (
            <div className="brain-mem-card__meta">
              <span>Based on {reflectResult.basedOn.length} recalled items</span>
            </div>
          )}
        </div>
      )}

      {recallResults && (
        <div className="brain-card" style={{ marginBottom: 14 }}>
          <div className="brain-mem-card__top">
            <h3>Hybrid recall · {recallResults.results.length} hits ({recallResults.provider}{recallResults.degraded ? ' fallback' : ''})</h3>
            <Button size="sm" variant="ghost" onClick={() => setRecallResults(null)}>Clear</Button>
          </div>
          {recallResults.results.length === 0 ? (
            <p className="muted">No matching memories recalled.</p>
          ) : (
            <div className="brain-mem-list">
              {recallResults.results.map((r: any, idx: number) => (
                <div key={r.id || idx} className="brain-mem-card">
                  <div className="brain-mem-card__badges">
                    <Badge>{SCOPE_LABELS[r.scope as MemoryScope] ?? r.scope}</Badge>
                    <Badge tone="neutral">{EPISTEMIC_LABELS[r.epistemicType as EpistemicType] ?? r.epistemicType}</Badge>
                    <span className="muted">score {(r.score ?? 0).toFixed(2)}</span>
                    {r.vaultPath && (
                      <button type="button" className="brain-wikilink" onClick={() => onOpenVault(r.vaultPath)}>
                        {r.vaultPath}
                      </button>
                    )}
                  </div>
                  <div className="brain-mem-card__text">{r.content}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <Async state={list} loadingLabel="Loading memories…">
        {(data) =>
          data.memories.length === 0 ? (
            <Empty icon={<BrainIcon size={26} />} title="No matching memories">
              Adjust filters or add a memory above.
            </Empty>
          ) : (
            <div className="brain-mem-list">
              {data.memories.map((m) => (
                <div key={m.id} className="brain-mem-card">
                  <div className="brain-mem-card__top">
                    <div className="brain-mem-card__badges">
                      <Badge tone={m.scope === 'core' ? 'ok' : 'neutral'}><MemoryTypeIcon kind={m.scope} size={11} />{SCOPE_LABELS[m.scope]}</Badge>
                      <Badge tone={m.epistemicType === 'user_explicit' || m.epistemicType === 'verified_external' ? 'ok' : m.epistemicType === 'unconfirmed' ? 'warn' : 'neutral'}>
                        <MemoryTypeIcon kind={m.epistemicType} size={11} />{EPISTEMIC_LABELS[m.epistemicType]}
                      </Badge>
                      {m.pinnedCore && <Badge tone="ok"><Pin size={10} aria-hidden />Pinned core</Badge>}
                      {m.status !== 'active' && <Badge tone="warn">{m.status}</Badge>}
                      {m.agentId && <span className="muted">agent: {agentName(m.agentId)}</span>}
                      {m.projectId && <span className="muted">project: {projectName(m.projectId)}</span>}
                    </div>
                    <div className="brain-mem-card__badges">
                      <Badge tone={m.syncState === 'synced' ? 'ok' : m.syncState === 'error' ? 'error' : 'neutral'}>{m.syncState}</Badge>
                      <span className="muted">{ago(m.updatedAt)}</span>
                    </div>
                  </div>

                  {editingId === m.id ? (
                    <div className="form">
                      <textarea className="text-input text-area" rows={3} value={editContent} onChange={(e) => setEditContent(e.target.value)} />
                      <div className="brain-composer__row">
                        <label className="check">
                          <input type="checkbox" checked={editSupersede} onChange={(e) => setEditSupersede(e.target.checked)} />
                          Supersede old record (keep audit history)
                        </label>
                        <Button size="sm" variant="primary" busy={act.busy} onClick={() => void saveEdit(m.id)}>Save</Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>Cancel</Button>
                      </div>
                    </div>
                  ) : (
                    <div className="brain-mem-card__text">{m.content}</div>
                  )}

                  <div className="brain-mem-card__meta">
                    <span>bank: <code>{m.bankId}</code></span>
                    <span>importance: {m.importance}/3</span>
                    <span>confidence: {Math.round((m.confidence ?? 0.8) * 100)}%</span>
                    {m.recallCount != null && <span>recalls: {m.recallCount}</span>}
                    {m.tags.length > 0 && <span>tags: {m.tags.map((t) => `#${t}`).join(' ')}</span>}
                    {m.sourceVaultPath && (
                      <button type="button" className="brain-wikilink" onClick={() => onOpenVault(m.sourceVaultPath!)}>
                        <FileText size={11} /> {m.sourceVaultPath}
                      </button>
                    )}
                  </div>

                  {editingId !== m.id && (
                    <div className="brain-mem-card__actions">
                      <Button size="sm" variant="ghost" icon={<Pencil size={12} />} onClick={() => { setEditingId(m.id); setEditContent(m.content); setEditSupersede(true); }}>
                        Edit / Correct
                      </Button>
                      <Button size="sm" variant="ghost" icon={<Pin size={12} />} busy={act.busy} onClick={() => void togglePin(m)}>
                        {m.pinnedCore ? 'Unpin core' : 'Pin core'}
                      </Button>
                      {(m.epistemicType === 'inferred' || m.epistemicType === 'unconfirmed') && (
                        <Button size="sm" variant="ghost" icon={<Check size={12} />} busy={act.busy} onClick={() => void confirmMemory(m)}>
                          Confirm
                        </Button>
                      )}
                      <ConfirmButton size="sm" variant="ghost" confirm="Delete permanently" busy={act.busy} onConfirm={() => removeMemory(m.id)}>
                        Delete
                      </ConfirmButton>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        }
      </Async>
    </>
  );
}

// ---------- 3. Knowledge Vault Tab ----------

interface VaultNoteVersion {
  id: string;
  summary?: string;
  reason?: string;
  actor: string;
  createdAt: number;
  size?: number;
}

interface VaultNotePayload extends Partial<VaultNote> {
  note?: VaultNote;
  related?: { path: string; title: string; reason?: string }[];
  versions?: VaultNoteVersion[];
}

function unwrapVaultNote(payload: VaultNotePayload | null | undefined): VaultNote | null {
  if (!payload) return null;
  if (payload.note && typeof payload.note.content === 'string') return payload.note;
  if (typeof payload.content === 'string' && payload.path) return payload as VaultNote;
  return null;
}

/** Edits not saved yet, by note: opening another note or another page must not throw them away. */
const unsavedNotes = new Map<string, string>();

function KnowledgeTab({ initialPath, onConsumedPath }: { initialPath: string | null; onConsumedPath: () => void }) {
  const [folder, setFolder] = useState('');
  const [search, setSearch] = useState('');
  const [selectedPath, setSelectedPath] = useState<string | null>(initialPath);
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const [draft, setDraft] = useState('');
  const [draftPath, setDraftPath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState('Knowledge/');
  const [importing, setImporting] = useState(false);
  const [importPath, setImportPath] = useState('Inbox/Imported.md');
  const [importContent, setImportContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const notify = useStore((s) => s.notify);
  const act = useAction();

  const vault = useLoad(
    () => api.get<{ root?: string; vaultPath?: string; external: boolean; folders: string[]; notes: VaultNoteMeta[] }>(`/brain/vault${qs({ folder })}`),
    [folder],
    ['brain', 'vault'],
  );

  const dSearch = useDebouncedValue(search.trim(), 220);

  const searchHits = useLoad(
    () => (dSearch.length >= 2
      ? api.get<{ results: { path: string; title: string; excerpt: string; score: number }[] }>(`/brain/vault/search${qs({ q: dSearch, limit: 30 })}`)
      : Promise.resolve({ results: [] })),
    [dSearch],
    ['brain', 'vault'],
  );

  const noteState = useLoad(
    () => (selectedPath
      ? api.get<VaultNotePayload>(`/brain/vault/note${qs({ path: selectedPath })}`)
      : Promise.resolve(null)),
    [selectedPath],
    ['brain', 'vault'],
  );

  const activeNote = useMemo(
    () => (noteState.error ? null : unwrapVaultNote(noteState.data)),
    [noteState.data, noteState.error],
  );
  const noteVersions = noteState.data?.versions ?? [];
  const noteRelated = noteState.data?.related ?? [];

  useEffect(() => {
    if (initialPath) {
      setSelectedPath(initialPath);
      setShowVersions(false);
      onConsumedPath();
    }
  }, [initialPath, onConsumedPath]);

  useEffect(() => {
    if (!selectedPath && vault.data?.notes?.length) {
      setSelectedPath(vault.data.notes[0].path);
    }
  }, [selectedPath, vault.data]);

  useEffect(() => {
    if (!activeNote) return;
    if (activeNote.path !== draftPath) {
      const unsaved = unsavedNotes.get(activeNote.path);
      setDraft(unsaved ?? activeNote.content);
      setDraftPath(activeNote.path);
      setDirty(unsaved !== undefined);
      if (unsaved !== undefined) setMode('edit');
    } else if (!dirty) {
      setDraft(activeNote.content);
    }
  }, [activeNote, draftPath, dirty]);

  const vaultNotes = vault.data?.notes;
  const resolveWikilink = useCallback(async (target: string) => {
    const rawTarget = target.split('|')[0].split('#')[0].trim();
    const clean = rawTarget.toLowerCase();
    if (!clean) return;
    const notes = vaultNotes ?? [];
    const hit = notes.find(
      (n) =>
        n.path.toLowerCase() === clean ||
        n.path.toLowerCase() === `${clean}.md` ||
        n.title.toLowerCase() === clean ||
        n.path.replace(/\.md$/i, '').split('/').pop()?.toLowerCase() === clean ||
        (n.aliases ?? []).some((a) => a.toLowerCase() === clean),
    );
    if (hit) {
      setSelectedPath(hit.path);
      setShowVersions(false);
      setMode('preview');
      return;
    }
    try {
      const res = await api.get<VaultNotePayload>(`/brain/vault/note${qs({ path: rawTarget, resolve: '1' })}`);
      const resolved = unwrapVaultNote(res);
      if (resolved?.path) {
        setSelectedPath(resolved.path);
        setShowVersions(false);
        setMode('preview');
        return;
      }
    } catch {
      // Fall through to missing-note notice below
    }
    notify(`Note "${rawTarget}" not found yet — create it with New note`, 'info');
  }, [vaultNotes, notify]);
  const onWikilink = useCallback((target: string) => { void resolveWikilink(target); }, [resolveWikilink]);

  const openPath = useRef(selectedPath);
  openPath.current = selectedPath;

  const editDraft = (text: string) => {
    if (!draftPath) return;
    unsavedNotes.set(draftPath, text);
    setDraft(text);
    setDirty(true);
  };

  const discardDraft = () => {
    if (!activeNote) return;
    unsavedNotes.delete(activeNote.path);
    setDraft(activeNote.content);
    setDirty(false);
  };

  const saveNote = () => {
    // The note the draft belongs to: another one may be selected and still loading.
    if (!draftPath) return;
    const path = draftPath;
    const sent = draft;
    void act.run(async () => {
      setError(null);
      const saved = await api.put<VaultNotePayload>('/brain/vault/note', { path, content: sent, reason: 'Edited in Second Brain' });
      const typedSince = unsavedNotes.get(path) !== sent;
      if (!typedSince) unsavedNotes.delete(path);
      if (openPath.current === path) {
        noteState.setData(saved);
        if (!typedSince) setDirty(false);
      }
      notify(`Saved ${path}`, 'info');
      vault.reload();
    }, (m) => setError(m));
  };

  const createNoteAt = (rawPath: string) => {
    const clean = rawPath.trim();
    if (!clean) return;
    const finalPath = clean.endsWith('.md') ? clean : `${clean}.md`;
    const title = finalPath.split('/').pop()!.replace(/\.md$/i, '').replace(/[-_]+/g, ' ');
    const template = `---\ntitle: ${title}\ntype: note\ntags: []\nepistemic: user_explicit\n---\n\n# ${title}\n\n`;
    void act.run(async () => {
      setError(null);
      await api.put('/brain/vault/note', { path: finalPath, content: template, reason: 'Created note', create: true });
      setCreating(false);
      setSelectedPath(finalPath);
      setShowVersions(false);
      setMode('edit');
      vault.reload();
      noteState.reload();
    }, (m) => setError(m));
  };

  const createNote = (e: FormEvent) => {
    e.preventDefault();
    createNoteAt(newPath);
  };

  const deleteNote = () => {
    if (!selectedPath) return;
    void act.run(async () => {
      setError(null);
      await api.del(`/brain/vault/note${qs({ path: selectedPath })}`);
      notify(`Deleted ${selectedPath}`, 'info');
      unsavedNotes.delete(selectedPath);
      setSelectedPath(null);
      setDraftPath(null);
      setDraft('');
      setDirty(false);
      vault.reload();
    }, (m) => setError(m));
  };

  const restoreVersion = (versionId: string) =>
    act.run(async () => {
      if (!selectedPath) return;
      await api.post('/brain/vault/restore', { path: selectedPath, versionId });
      notify('Version restored', 'info');
      unsavedNotes.delete(selectedPath);
      setShowVersions(false);
      setDirty(false);
      noteState.reload();
      vault.reload();
    }, (m) => setError(m));

  const reindex = () =>
    act.run(async () => {
      const r = await api.post<any>('/brain/vault/reindex', {});
      notify(`Reindexed vault (${r.indexed ?? 0} notes)`, 'info');
      vault.reload();
    }, (m) => setError(m));

  const exportVault = () =>
    act.run(async () => {
      const bundle = await api.get<any>('/brain/vault/export');
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kano-vault-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify('Vault exported as JSON bundle', 'info');
    }, (m) => setError(m));

  const importNote = (e: FormEvent) => {
    e.preventDefault();
    if (!importPath.trim() || !importContent.trim()) return;
    void act.run(async () => {
      await api.post('/brain/vault/import', { notes: [{ path: importPath.trim(), content: importContent }] });
      notify(`Imported ${importPath.trim()}`, 'info');
      setImporting(false);
      setImportContent('');
      setSelectedPath(importPath.trim().endsWith('.md') ? importPath.trim() : `${importPath.trim()}.md`);
      vault.reload();
    }, (m) => setError(m));
  };

  const displayedNotes = useMemo(() => {
    if (search.trim().length >= 2 && searchHits.data?.results) {
      const byPath = new Map((vault.data?.notes ?? []).map((n) => [n.path, n]));
      return searchHits.data.results.map((h) => byPath.get(h.path) ?? {
        path: h.path,
        folder: h.path.includes('/') ? h.path.slice(0, h.path.lastIndexOf('/')) : '',
        title: h.title,
        kind: null,
        summary: h.excerpt,
        tags: [],
        aliases: [],
        wikilinks: [],
        backlinks: [],
        size: 0,
        updatedAt: Date.now(),
      });
    }
    return vault.data?.notes ?? [];
  }, [search, searchHits.data, vault.data]);

  return (
    <Async state={vault} loadingLabel="Loading Knowledge Vault…">
      {(v) => {
        const vaultRoot = v.root || v.vaultPath || '~/.kanobot/vault';
        const noteTags = activeNote?.tags ?? [];
        const noteWikilinks = activeNote?.wikilinks ?? [];
        const noteBacklinks = activeNote?.backlinks ?? [];
        const previewBody = stripFrontmatter(draft);
        return (
        <>
          <div className="brain-path-bar">
            <Badge tone={v.external ? 'ok' : 'neutral'}>{v.external ? 'External Obsidian Vault' : 'Managed Obsidian Vault'}</Badge>
            <code title={vaultRoot}>{vaultRoot}</code>
            <Button size="sm" icon={<Plus size={13} />} onClick={() => setCreating((c) => !c)}>New note</Button>
            <Button size="sm" variant="ghost" icon={<Upload size={13} />} onClick={() => setImporting((i) => !i)}>Import</Button>
            <Button size="sm" variant="ghost" icon={<Download size={13} />} busy={act.busy} onClick={exportVault}>Export</Button>
            <Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} busy={act.busy} onClick={reindex}>Reindex</Button>
          </div>

          {error && <Notice tone="error">{error}</Notice>}

          {creating && (
            <form className="brain-composer" onSubmit={createNote}>
              <div className="brain-composer__row">
                <input
                  className="text-input"
                  value={newPath}
                  onChange={(e) => setNewPath(e.target.value)}
                  placeholder="Folder/Note-Title.md (e.g. Research/Hindsight-Notes.md)"
                  required
                />
                <Button type="submit" variant="primary" busy={act.busy}>Create</Button>
                <Button type="button" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
              </div>
            </form>
          )}

          {importing && (
            <form className="brain-composer" onSubmit={importNote}>
              <div className="brain-composer__head">
                <b>Import Markdown note into Vault</b>
                <Button size="sm" variant="ghost" onClick={() => setImporting(false)}>Close</Button>
              </div>
              <input className="text-input" value={importPath} onChange={(e) => setImportPath(e.target.value)} placeholder="Inbox/Imported-Note.md" required />
              <textarea className="text-input text-area" rows={5} value={importContent} onChange={(e) => setImportContent(e.target.value)} placeholder="Paste Obsidian Markdown (with optional YAML frontmatter)…" required />
              <div className="brain-composer__row">
                <Button type="submit" variant="primary" busy={act.busy}>Import note</Button>
              </div>
            </form>
          )}

          <div className="brain-vault-grid">
            <div className="brain-vault-list">
              <input
                className="text-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search vault notes…"
                aria-label="Search vault"
              />
              <Choices value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Vault folder">
                <option value="">All folders ({v.notes.length})</option>
                {v.folders.map((f) => <option key={f} value={f}>{f}</option>)}
              </Choices>
              <ul className="brain-list" style={{ maxHeight: '62vh', overflowY: 'auto' }}>
                {displayedNotes.map((n) => (
                  <li key={n.path}>
                    <button
                      type="button"
                      className={`brain-list__item${selectedPath === n.path ? ' is-selected' : ''}`}
                      onClick={() => { setSelectedPath(n.path); setShowVersions(false); }}
                    >
                      <b className="service-name"><FileMark name={n.path} size={13} />{n.title}</b>
                      <div className="brain-list__meta">
                        <span>{n.folder || 'Root'}</span>
                        <span>{ago(n.updatedAt)}</span>
                      </div>
                    </button>
                  </li>
                ))}
                {displayedNotes.length === 0 && <li className="muted" style={{ padding: 8 }}>No notes found.</li>}
              </ul>
            </div>

            <div className="brain-vault-editor">
              {!selectedPath ? (
                <Empty icon={<FileText size={26} />} title="Select a note">
                  Choose a Markdown document on the left or create a new note.
                </Empty>
              ) : noteState.error ? (
                <Notice
                  tone="error"
                  action={
                    <div className="brain-mem-card__actions">
                      {noteState.error.toLowerCase().includes('not found') && (
                        <Button size="sm" variant="primary" busy={act.busy} onClick={() => createNoteAt(selectedPath)}>
                          Create {selectedPath}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => noteState.reload()}>Retry</Button>
                    </div>
                  }
                >
                  Could not open <code>{selectedPath}</code>: {noteState.error}
                </Notice>
              ) : !activeNote || (noteState.loading && draftPath !== selectedPath) ? (
                <Empty icon={<FileText size={26} />} title="Loading note…">
                  Reading <code>{selectedPath}</code> from the Knowledge Vault.
                </Empty>
              ) : (
                <>
                  <div className="brain-mem-card__top">
                    <div>
                      <b>{activeNote.title}</b>
                      <div className="brain-mem-card__meta">
                        <code>{activeNote.path}</code>
                        {activeNote.wordCount != null && <span>{activeNote.wordCount} words</span>}
                        <span>updated {ago(activeNote.updatedAt)}</span>
                      </div>
                    </div>
                    <div className="brain-mem-card__actions">
                      <Button size="sm" variant={mode === 'preview' ? 'primary' : 'ghost'} icon={<Eye size={13} />} onClick={() => setMode('preview')}>Preview</Button>
                      <Button size="sm" variant={mode === 'edit' ? 'primary' : 'ghost'} icon={<Pencil size={13} />} onClick={() => setMode('edit')}>Edit</Button>
                      <Button size="sm" variant="ghost" icon={<History size={13} />} onClick={() => setShowVersions((s) => !s)}>
                        Versions ({noteVersions.length})
                      </Button>
                      {dirty && <Button size="sm" variant="primary" busy={act.busy} onClick={saveNote}>Save</Button>}
                      <ConfirmButton size="sm" variant="ghost" confirm="Delete note" busy={act.busy} aria-label="Delete note" title="Delete note" onConfirm={deleteNote}>
                        <Trash2 size={13} />
                      </ConfirmButton>
                    </div>
                  </div>

                  {noteTags.length > 0 && (
                    <div className="brain-wikilinks-row">
                      {noteTags.map((t) => <Badge key={t}>#{t}</Badge>)}
                    </div>
                  )}

                  {showVersions && (
                    <div className="brain-card">
                      <h3>Version history</h3>
                      {noteVersions.length === 0 ? (
                        <p className="muted">No previous versions recorded yet.</p>
                      ) : (
                        <ul className="brain-list">
                          {noteVersions.map((ver) => (
                            <li key={ver.id} className="brain-list__item brain-list__item--static">
                              <div className="brain-mem-card__top">
                                <span><b>{ver.actor}</b> · {ver.summary || ver.reason || 'Edit'} · {fullDate(ver.createdAt)}</span>
                                <Button size="sm" busy={act.busy} onClick={() => void restoreVersion(ver.id)}>Restore</Button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {mode === 'preview' ? (
                    <div className="brain-vault-preview">
                      {previewBody.trim() ? (
                        <Markdown text={draft} obsidian onWikilink={onWikilink} />
                      ) : (
                        <p className="muted">This note has no body content yet. Click Edit to start writing.</p>
                      )}
                    </div>
                  ) : (
                    <>
                      <textarea
                        className="brain-textarea"
                        value={draft}
                        onChange={(e) => editDraft(e.target.value)}
                        spellCheck={false}
                      />
                      <div className="brain-composer__row">
                        <Button variant="primary" busy={act.busy} disabled={!dirty} onClick={saveNote}>Save changes</Button>
                        {dirty && <Button variant="ghost" onClick={discardDraft}>Discard</Button>}
                      </div>
                    </>
                  )}

                  {(noteWikilinks.length > 0 || noteBacklinks.length > 0 || noteRelated.length > 0) && (
                    <div className="brain-two-col">
                      {noteWikilinks.length > 0 && (
                        <div className="brain-card">
                          <h3>Outgoing [[WikiLinks]]</h3>
                          <div className="brain-wikilinks-row">
                            {noteWikilinks.map((w) => (
                              <button key={w} type="button" className="brain-wikilink" onClick={() => void resolveWikilink(w)}>[[{w}]]</button>
                            ))}
                          </div>
                        </div>
                      )}
                      {noteBacklinks.length > 0 && (
                        <div className="brain-card">
                          <h3>Backlinks</h3>
                          <div className="brain-wikilinks-row">
                            {noteBacklinks.map((b) => (
                              <button key={b} type="button" className="brain-wikilink" onClick={() => { setSelectedPath(b); setShowVersions(false); }}>{b}</button>
                            ))}
                          </div>
                        </div>
                      )}
                      {noteRelated.length > 0 && (
                        <div className="brain-card">
                          <h3>Related notes</h3>
                          <div className="brain-wikilinks-row">
                            {noteRelated.map((r) => (
                              <button key={r.path} type="button" className="brain-wikilink" onClick={() => { setSelectedPath(r.path); setShowVersions(false); }}>{r.title}</button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
        );
      }}
    </Async>
  );
}

// ---------- 4. Projects Tab ----------

function ProjectsTab({
  initialProjectId,
  onConsumedProject,
  onOpenVault,
}: {
  initialProjectId: string | null;
  onConsumedProject: () => void;
  onOpenVault: (p: string) => void;
}) {
  const list = useLoad(() => api.get<{ projects: ProjectSummary[] }>('/brain/projects'), [], ['brain', 'memory']);
  const [selectedId, setSelectedId] = useState<string | null>(initialProjectId);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');
  const [projMemText, setProjMemText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const notify = useStore((s) => s.notify);
  const act = useAction();

  useEffect(() => {
    if (initialProjectId) {
      setSelectedId(initialProjectId);
      onConsumedProject();
    }
  }, [initialProjectId, onConsumedProject]);

  useEffect(() => {
    if (!selectedId && list.data?.projects?.length) {
      setSelectedId(list.data.projects[0].id);
    }
  }, [selectedId, list.data]);

  const detail = useLoad(
    () => (selectedId ? api.get<ProjectDetail>(`/brain/projects/${selectedId}`) : Promise.resolve(null)),
    [selectedId],
    ['brain', 'memory', 'vault'],
  );

  useEffect(() => {
    setProjMemText('');
  }, [selectedId]);

  const activeDetail = detail.data && detail.data.project.id === selectedId ? detail.data : null;

  const createProject = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    void act.run(async () => {
      setError(null);
      const created = await api.post<{ id: string }>('/brain/projects', { name: name.trim(), summary: summary.trim() });
      setName('');
      setSummary('');
      setCreating(false);
      setSelectedId(created.id);
      notify('Project created with isolated Hindsight bank & Vault folder', 'info');
      list.reload();
    }, (m) => setError(m));
  };

  const setAccess = (projectId: string, agentId: string, role: 'none' | 'read' | 'write') => {
    void act.run(async () => {
      await api.put(`/brain/projects/${projectId}/access`, { agentId, role });
      notify('Project access updated', 'info');
      detail.reload();
      list.reload();
    }, (m) => setError(m));
  };

  const addProjectMemory = (e: FormEvent) => {
    e.preventDefault();
    const projectId = activeDetail?.project.id;
    if (!projectId || !projMemText.trim()) return;
    void act.run(async () => {
      await api.post('/brain/memories', { content: projMemText.trim(), scope: 'project', projectId, epistemicType: 'user_explicit', importance: 3 });
      setProjMemText('');
      notify('Added project memory', 'info');
      detail.reload();
      list.reload();
    }, (m) => setError(m));
  };

  return (
    <Async state={list} loadingLabel="Loading projects…">
      {(data) => (
        <>
          <div className="brain-bar">
            <span className="muted">Projects share an isolated Hindsight bank (<code>kano-project-&lt;id&gt;</code>) and Knowledge Vault folder across authorized agents.</span>
            <Button variant="primary" size="sm" icon={<Plus size={13} />} onClick={() => setCreating((c) => !c)}>New project</Button>
          </div>
          {error && <Notice tone="error">{error}</Notice>}

          {creating && (
            <form className="brain-composer" onSubmit={createProject}>
              <div className="brain-composer__row">
                <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name (e.g. Kanto Second Brain)" required />
                <input className="text-input" value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Short summary (optional)" />
                <Button type="submit" variant="primary" busy={act.busy}>Create project</Button>
                <Button type="button" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
              </div>
            </form>
          )}

          {data.projects.length === 0 ? (
            <Empty icon={<FolderKanban size={26} />} title="No projects yet">
              Create a project to give multiple agents a shared memory bank and Knowledge Vault folder.
            </Empty>
          ) : (
            <div className="brain-project-grid">
              <div className="brain-vault-list">
                <ul className="brain-list">
                  {data.projects.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        className={`brain-list__item${selectedId === p.id ? ' is-selected' : ''}`}
                        onClick={() => setSelectedId(p.id)}
                      >
                        <b>{p.name}</b>
                        <div className="brain-list__meta">
                          <span>{p.counts.memories} mem · {p.counts.documents} docs</span>
                          <span>{p.assignedAgents.length} agents</span>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                {activeDetail && (
                  <div className="brain-mem-list">
                    <div className="brain-card">
                      <div className="brain-mem-card__top">
                        <div>
                          <b>{activeDetail.project.name}</b>
                          <div className="brain-mem-card__meta">
                            <span>bank: <code>kano-project-{activeDetail.project.id}</code></span>
                            <span>vault: <code>{activeDetail.project.vaultFolder}</code></span>
                          </div>
                        </div>
                        <Button size="sm" onClick={() => onOpenVault(`${activeDetail.project.vaultFolder}/Overview.md`)}>Open Overview.md</Button>
                      </div>
                      {activeDetail.project.summary && <p className="muted" style={{ margin: 0 }}>{activeDetail.project.summary}</p>}
                    </div>

                    <div className="brain-card">
                      <h3>Agent access matrix (backend enforced)</h3>
                      {activeDetail.agents.map((a) => (
                        <div key={a.id} className="brain-mem-card__top">
                          <span><b>{a.name}</b> <span className="muted">{a.role}</span></span>
                          <Choices value={a.access} onChange={(e) => setAccess(activeDetail.project.id, a.id, e.target.value as any)} aria-label={`Access for ${a.name}`}>
                            <option value="none">No access</option>
                            <option value="read">Read only</option>
                            <option value="write">Read &amp; write</option>
                          </Choices>
                        </div>
                      ))}
                    </div>

                    <div className="brain-card">
                      <h3>Project memories ({activeDetail.memories.length})</h3>
                      <form className="brain-composer__row" onSubmit={addProjectMemory}>
                        <input className="text-input" value={projMemText} onChange={(e) => setProjMemText(e.target.value)} placeholder="Add a project requirement, decision, or constraint…" />
                        <Button type="submit" size="sm" variant="primary" busy={act.busy} disabled={!projMemText.trim()}>Add</Button>
                      </form>
                      {activeDetail.memories.length === 0 ? (
                        <p className="muted">No memories scoped to this project yet.</p>
                      ) : (
                        <ul className="brain-list">
                          {activeDetail.memories.map((m) => (
                            <li key={m.id} className="brain-list__item brain-list__item--static">
                              <div className="brain-list__meta">
                                <span>{EPISTEMIC_LABELS[m.epistemicType]}</span>
                                <span>{ago(m.updatedAt)}</span>
                              </div>
                              <div>{m.content}</div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {activeDetail.documents.length > 0 && (
                      <div className="brain-card">
                        <h3>Project vault notes ({activeDetail.documents.length})</h3>
                        <div className="brain-wikilinks-row">
                          {activeDetail.documents.map((d) => (
                            <button key={d.path} type="button" className="brain-wikilink" onClick={() => onOpenVault(d.path)}>
                              <FileText size={11} /> {d.title}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Async>
  );
}

// ---------- 5. Connections Tab (Optional Real Relationship Explorer) ----------

function ConnectionsTab({ onOpenVault }: { onOpenVault: (p: string) => void }) {
  const graph = useLoad(() => api.get<BrainGraph & { stats: BrainGraph['stats'] & { hindsightOnline?: boolean } }>('/brain/connections'), [], ['brain', 'memory', 'links', 'vault']);
  const isDark = useIsDark();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hiddenTypes, setHiddenTypes] = useState<Set<BrainNodeType>>(new Set());
  const emptyHighlights = useMemo(() => new Set<string>(), []);

  const toggleType = (t: BrainNodeType) =>
    setHiddenTypes((cur) => {
      const next = new Set(cur);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });

  return (
    <Async state={graph} loadingLabel="Loading real relationship graph…">
      {(g) => {
        const presentTypes = ALL_GRAPH_TYPES.filter((t) => g.nodes.some((n) => n.type === t));
        const visibleNodes = g.nodes.filter((n) => !hiddenTypes.has(n.type));
        const visibleIds = new Set(visibleNodes.map((n) => n.id));
        const visibleEdges = g.edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));
        const selected = visibleNodes.find((n) => n.id === selectedId) ?? null;
        const neighborEdges = selected ? visibleEdges.filter((e) => e.from === selected.id || e.to === selected.id) : [];

        return (
          <>
            <div className="brain-bar">
              <Badge tone={g.stats.hindsightOnline ? 'ok' : 'neutral'}>
                {g.stats.hindsightOnline ? 'Hindsight entity graph live' : 'Vault + Memory links'}
              </Badge>
              <span className="muted">{visibleNodes.length} nodes · {visibleEdges.length} real relationships</span>
              <Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} onClick={() => graph.reload()}>Refresh</Button>
            </div>

            <div className="brain-filters">
              {presentTypes.map((t) => {
                const on = !hiddenTypes.has(t);
                const meta = NODE_META[t];
                return (
                  <button key={t} type="button" className={`brain-chip${on ? ' is-on' : ''}`} onClick={() => toggleType(t)}>
                    <span className="brain-chip__swatch" style={{ background: (isDark ? meta?.colorDark : meta?.colorLight) ?? '#888' }} />
                    {meta?.label ?? t}
                  </button>
                );
              })}
            </div>

            {visibleNodes.length === 0 ? (
              <Empty icon={<Network size={26} />} title="No connections yet">
                Add memories, link Vault notes with [[WikiLinks]], or create projects to populate real relationships.
              </Empty>
            ) : (
              <div className={`brain-map-grid${selected ? ' has-inspector' : ''}`}>
                <BrainGraphCanvas
                  nodes={visibleNodes}
                  edges={visibleEdges}
                  selectedId={selectedId}
                  highlightedIds={emptyHighlights}
                  onSelect={setSelectedId}
                />
                {selected && (
                  <aside className="brain-inspector">
                    <div className="brain-inspector__head">
                      <div>
                        <Badge>{selected.type.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())}</Badge>
                        <div className="brain-inspector__title">{selected.label}</div>
                      </div>
                      <Button size="sm" variant="ghost" aria-label="Close inspector" title="Close inspector" onClick={() => setSelectedId(null)}><X size={13} /></Button>
                    </div>
                    {selected.subtitle && <div className="muted">{selected.subtitle}</div>}
                    <div className="brain-inspector__detail">{selected.detail}</div>
                    {selected.path && (
                      <Button size="sm" variant="primary" onClick={() => onOpenVault(selected.path!)}>Open Vault note</Button>
                    )}
                    {neighborEdges.length > 0 && (
                      <div>
                        <div className="brain-stat__label" style={{ marginBottom: 6 }}>Connections ({neighborEdges.length})</div>
                        <ul className="brain-list">
                          {neighborEdges.map((e) => {
                            const otherId = e.from === selected.id ? e.to : e.from;
                            const other = visibleNodes.find((n) => n.id === otherId);
                            return (
                              <li key={e.id}>
                                <button type="button" className="brain-list__item" onClick={() => setSelectedId(otherId)}>
                                  <span className="brain-list__meta"><span>{e.relation}</span><span>{e.kind}</span></span>
                                  <span>{other?.label ?? otherId}</span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                  </aside>
                )}
              </div>
            )}
          </>
        );
      }}
    </Async>
  );
}

// ---------- 6. Activity Tab ----------

function ActivityTab() {
  const [kind, setKind] = useState('');
  const activity = useLoad(
    () => api.get<{ events: ActivityEvent[] }>(`/brain/activity${qs({ kind, limit: 120 })}`),
    [kind],
    ['memory', 'brain', 'vault'],
  );

  return (
    <>
      <div className="brain-bar">
        <Choices value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Filter activity">
          <option value="">All events</option>
          <option value="retain">Retain</option>
          <option value="recall">Recall</option>
          <option value="update">Update</option>
          <option value="delete">Delete</option>
          <option value="vault">Vault</option>
          <option value="librarian">Librarian</option>
          <option value="flag">Flagged</option>
        </Choices>
        <Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} onClick={() => activity.reload()}>Refresh</Button>
      </div>

      <Async state={activity} loadingLabel="Loading memory activity…">
        {(data) =>
          data.events.length === 0 ? (
            <Empty icon={<ActivityIcon size={26} />} title="No activity recorded yet">
              Recalls, retentions, vault edits, and Librarian runs will appear here chronologically.
            </Empty>
          ) : (
            <div className="brain-mem-list">
              {data.events.map((ev) => (
                <div key={ev.id} className="brain-mem-card">
                  <div className="brain-mem-card__top">
                    <div className="brain-mem-card__badges">
                      <Badge tone={ev.kind === 'delete' || ev.kind === 'flag' ? 'warn' : ev.kind === 'retain' ? 'ok' : 'neutral'}><MemoryTypeIcon kind={ev.kind} size={11} />{ev.kind}</Badge>
                      <b>{ev.actor}</b>
                      {ev.scope && <span className="muted">scope: {ev.scope}</span>}
                    </div>
                    <span className="muted">{fullDate(ev.createdAt)}</span>
                  </div>
                  <div className="brain-mem-card__text">{ev.summary}</div>
                </div>
              ))}
            </div>
          )
        }
      </Async>
    </>
  );
}

// ---------- 7. Settings Tab (Hindsight + Policies + Vault + Migration + MCP) ----------

function BrainSettingsTab() {
  const state = useLoad(() => api.get<BrainSettingsPayload>('/brain/settings'), [], ['brain', 'memory']);
  const mcp = useLoad(() => api.get<{ endpoint: string; publicEndpoint: string | null; tokens: McpTokenInfo[] }>('/brain/mcp/tokens'), [], ['brain']);
  const [settingsTab, setSettingsTab] = useState<'engine' | 'policies' | 'mcp'>('engine');
  const [mcpComposerOpen, setMcpComposerOpen] = useState(false);
  const [form, setForm] = useState<BrainSettingsPayload['settings'] | null>(null);
  const [llmApiKey, setLlmApiKey] = useState('');
  const [remoteApiKey, setRemoteApiKey] = useState('');
  const [exclusionsText, setExclusionsText] = useState('');
  const [tokName, setTokName] = useState('');
  const [tokScope, setTokScope] = useState<'read_write' | 'read'>('read_write');
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const notify = useStore((s) => s.notify);
  const act = useAction();

  useEffect(() => {
    if (state.data?.settings) {
      setForm(state.data.settings);
      setExclusionsText(state.data.settings.exclusions.join('\n'));
    }
  }, [state.data?.settings]);

  const saveSettings = (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    void act.run(async () => {
      setError(null);
      await api.patch('/brain/settings', {
        ...form,
        exclusions: exclusionsText.split('\n').map((s) => s.trim()).filter(Boolean),
        ...(llmApiKey.trim() ? { llmApiKey: llmApiKey.trim() } : {}),
        ...(remoteApiKey.trim() ? { remoteApiKey: remoteApiKey.trim() } : {}),
      });
      setLlmApiKey('');
      setRemoteApiKey('');
      notify('Second Brain settings saved', 'info');
      state.reload();
    }, (m) => setError(m));
  };

  const updatePolicy = (agentId: string, patch: Partial<MemoryPolicy>) =>
    act.run(async () => {
      setError(null);
      await api.put(`/brain/policies/agent/${agentId}`, patch);
      state.reload();
    }, (m) => setError(m));

  const createToken = (e: FormEvent) => {
    e.preventDefault();
    if (!tokName.trim()) return;
    void act.run(async () => {
      setError(null);
      const r = await api.post<{ info: McpTokenInfo; secret: string }>('/brain/mcp/tokens', { name: tokName.trim(), scope: tokScope });
      setCreatedSecret(r.secret);
      setTokName('');
      setMcpComposerOpen(false);
      notify('MCP token created — copy it now', 'info');
      mcp.reload();
    }, (m) => setError(m));
  };

  const revokeToken = (id: string) =>
    act.run(async () => {
      await api.del(`/brain/mcp/tokens/${id}`);
      notify('MCP token revoked', 'info');
      mcp.reload();
    }, (m) => setError(m));

  const copyText = (txt: string, label: string) => {
    void navigator.clipboard?.writeText(txt);
    notify(`Copied ${label}`, 'info');
  };

  return (
    <Async state={state} loadingLabel="Loading Second Brain settings…">
      {(data) =>
        form && (
          <>
            {error && <Notice tone="error">{error}</Notice>}

            <div className="autonomy-seg" role="tablist" aria-label="Second Brain settings sections">
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === 'engine'}
                className={settingsTab === 'engine' ? 'is-active' : undefined}
                onClick={() => setSettingsTab('engine')}
              >
                Engine
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === 'policies'}
                className={settingsTab === 'policies' ? 'is-active' : undefined}
                onClick={() => setSettingsTab('policies')}
              >
                Agent policies ({data.agents.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === 'mcp'}
                className={settingsTab === 'mcp' ? 'is-active' : undefined}
                onClick={() => setSettingsTab('mcp')}
              >
                Remote MCP ({mcp.data?.tokens.length ?? 0})
              </button>
            </div>

            {settingsTab === 'engine' && (
              <Section title="Hindsight memory engine" hint="Self-hosted local Hindsight runs natively on this Mac with embedded PostgreSQL (pg0/pgvector) and local ONNX embeddings.">
                <div className="brain-engine-bar">
                  <div className="brain-engine-bar__info">
                    <Badge tone={healthTone(data.health.state)}>{data.health.state}</Badge>
                    {(data.health.baseUrl || data.health.url) && <code>{data.health.baseUrl || data.health.url}</code>}
                    {data.health.pid && <span className="muted">PID {data.health.pid}</span>}
                    {data.health.detail && <span className="muted">{data.health.detail}</span>}
                  </div>
                  <div className="brain-engine-bar__actions">
                    {!data.health.installed && (
                      <Button size="sm" variant="primary" busy={act.busy} onClick={() => void act.run(() => api.post('/brain/hindsight/install', {}).then(() => state.reload()), setError)}>
                        Install local Hindsight
                      </Button>
                    )}
                    <Button size="sm" busy={act.busy} onClick={() => void act.run(() => api.post('/brain/hindsight/restart', {}).then(() => { notify('Engine restarted', 'info'); state.reload(); }), setError)}>
                      Restart
                    </Button>
                    <Button size="sm" variant="ghost" busy={act.busy} onClick={() => void act.run(() => api.post('/brain/hindsight/flush', {}).then((r: any) => { notify(`Flushed ${r.processed ?? r.flushed ?? 0} queued items`, 'info'); state.reload(); }), setError)}>
                      Flush queue ({data.health.queuePending ?? data.health.queueDepth ?? 0})
                    </Button>
                    <Button size="sm" variant="ghost" busy={act.busy} onClick={() => void act.run(() => api.post('/brain/migrate', { force: true }).then(() => { notify('Legacy migration & Core Memory sync complete', 'info'); state.reload(); }), setError)}>
                      Run migration
                    </Button>
                  </div>
                </div>

                <form className="brain-composer" onSubmit={saveSettings}>
                  <Field label="Engine mode">
                    <Choices value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as any })} aria-label="Hindsight mode">
                      <option value="local">Local managed (recommended)</option>
                      <option value="remote">Self-hosted remote</option>
                      <option value="cloud">Hindsight Cloud</option>
                      <option value="disabled">SQLite fallback only</option>
                    </Choices>
                  </Field>

                  {(form.mode === 'remote' || form.mode === 'cloud') && (
                    <div className="brain-composer__row">
                      <Field label="Remote Hindsight URL">
                        <input className="text-input" value={form.remoteUrl} onChange={(e) => setForm({ ...form, remoteUrl: e.target.value })} placeholder="https://hindsight.example.com" />
                      </Field>
                      <Field label={`Remote bearer token (${data.remoteTokenStored ? 'stored in Keychain' : 'not set'})`}>
                        <input className="text-input" type="password" value={remoteApiKey} onChange={(e) => setRemoteApiKey(e.target.value)} placeholder="Leave blank to keep existing" />
                      </Field>
                    </div>
                  )}

                  <div className="brain-composer__row">
                    <Field label="Extraction LLM provider">
                      <Choices icon={providerIcon} value={form.llmProvider} onChange={(e) => setForm({ ...form, llmProvider: e.target.value })} aria-label="LLM provider">
                        <option value="none">None (embeddings + FTS only)</option>
                        <option value="openai-codex">OpenAI Codex (local auth)</option>
                        <option value="openai">OpenAI</option>
                        <option value="anthropic">Anthropic</option>
                        <option value="gemini">Gemini</option>
                        <option value="openrouter">OpenRouter</option>
                        <option value="ollama">Ollama (local)</option>
                      </Choices>
                    </Field>
                    <Field label="Model">
                      <input className="text-input" value={form.llmModel} onChange={(e) => setForm({ ...form, llmModel: e.target.value })} placeholder="e.g. gpt-4o-mini or claude-haiku-4-5" />
                    </Field>
                    <Field label={`LLM API key (${data.llmKeyStored ? 'stored in Keychain' : 'auto-resolved or unset'})`}>
                      <input className="text-input" type="password" value={llmApiKey} onChange={(e) => setLlmApiKey(e.target.value)} placeholder="Optional override stored in Keychain" />
                    </Field>
                  </div>

                  <div className="brain-policy-checks">
                    <label className="check">
                      <input type="checkbox" checked={form.autoRecall} onChange={(e) => setForm({ ...form, autoRecall: e.target.checked })} />
                      Automatic pre-turn memory recall
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={form.autoRetain} onChange={(e) => setForm({ ...form, autoRetain: e.target.checked })} />
                      Automatic post-turn retention
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={form.librarianEventDriven} onChange={(e) => setForm({ ...form, librarianEventDriven: e.target.checked })} />
                      Event-driven Librarian pass
                    </label>
                  </div>

                  <details className="details-block">
                    <summary>Advanced budgets, Vault path &amp; exclusions</summary>
                    <div className="details-block__body">
                      <div className="brain-composer__row">
                        <Field label="Default recall token budget">
                          <input className="text-input" type="number" min={200} max={8000} value={form.defaultTokenBudget} onChange={(e) => setForm({ ...form, defaultTokenBudget: Number(e.target.value) || 1600 })} />
                        </Field>
                        <Field label="Max injected memories / turn">
                          <input className="text-input" type="number" min={1} max={30} value={form.maxInjectedMemories} onChange={(e) => setForm({ ...form, maxInjectedMemories: Number(e.target.value) || 8 })} />
                        </Field>
                        <Field label="Librarian interval (minutes, 0 = manual)">
                          <input className="text-input" type="number" min={0} max={1440} value={form.librarianIntervalMinutes} onChange={(e) => setForm({ ...form, librarianIntervalMinutes: Number(e.target.value) || 0 })} />
                        </Field>
                      </div>

                      <Field label="External Obsidian Vault path (optional)" hint="Leave blank to use Kanto's built-in ~/.kanobot/vault. Point at an existing Obsidian folder for two-way live sync.">
                        <input className="text-input" value={form.vaultPath} onChange={(e) => setForm({ ...form, vaultPath: e.target.value })} placeholder="~/.kanobot/vault (default)" />
                      </Field>

                      <Field label="Custom exclusion patterns (one per line)" hint="Messages matching these phrases or patterns are never retained into long-term memory.">
                        <textarea className="text-input text-area" rows={3} value={exclusionsText} onChange={(e) => setExclusionsText(e.target.value)} placeholder="e.g. off the record" />
                      </Field>
                    </div>
                  </details>

                  <div className="brain-composer__row">
                    <Button type="submit" variant="primary" busy={act.busy}>Save settings</Button>
                  </div>
                </form>
              </Section>
            )}

            {settingsTab === 'policies' && (
              <Section title="Per-agent memory permissions" hint="Enforced strictly in the backend before every memory recall, retain, and Vault operation.">
                <div className="brain-mem-list">
                  {data.agents.map((a) => (
                    <div key={a.id} className="brain-policy-row">
                      <div className="brain-mem-card__top">
                        <span><b>{a.name}</b> <span className="muted">{a.role}</span></span>
                        <span className="muted">bank: <code>kano-agent-{a.id}</code></span>
                      </div>
                      <div className="brain-policy-checks">
                        <label className="check"><input type="checkbox" checked={a.policy.readGlobal} onChange={(e) => void updatePolicy(a.id, { readGlobal: e.target.checked })} /> Read Global</label>
                        <label className="check"><input type="checkbox" checked={a.policy.writeGlobal} onChange={(e) => void updatePolicy(a.id, { writeGlobal: e.target.checked })} /> Write Global</label>
                        <label className="check"><input type="checkbox" checked={a.policy.readAgent} onChange={(e) => void updatePolicy(a.id, { readAgent: e.target.checked })} /> Read Own</label>
                        <label className="check"><input type="checkbox" checked={a.policy.writeAgent} onChange={(e) => void updatePolicy(a.id, { writeAgent: e.target.checked })} /> Write Own</label>
                        <label className="check"><input type="checkbox" checked={a.policy.vaultRead} onChange={(e) => void updatePolicy(a.id, { vaultRead: e.target.checked })} /> Vault Read</label>
                        <label className="check"><input type="checkbox" checked={a.policy.vaultWrite} onChange={(e) => void updatePolicy(a.id, { vaultWrite: e.target.checked })} /> Vault Write</label>
                        <label className="check"><input type="checkbox" checked={a.policy.autoRecall} onChange={(e) => void updatePolicy(a.id, { autoRecall: e.target.checked })} /> Auto Recall</label>
                        <label className="check"><input type="checkbox" checked={a.policy.autoRetain} onChange={(e) => void updatePolicy(a.id, { autoRetain: e.target.checked })} /> Auto Retain</label>
                      </div>
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {settingsTab === 'mcp' && (
              <Section
                title="Remote MCP access"
                hint="Connect Claude Code, Cursor, Codex, or remote Hermes clients to Kanto's shared Second Brain over Streamable HTTP MCP."
                action={
                  <Button size="sm" variant={mcpComposerOpen ? 'primary' : 'secondary'} icon={<Plus size={13} />} onClick={() => setMcpComposerOpen((o) => !o)}>
                    {mcpComposerOpen ? 'Close' : 'Create token'}
                  </Button>
                }
              >
                {mcp.data && (
                  <div className="brain-mcp-wrap">
                    <div className="brain-path-bar">
                      <span>Endpoint:</span>
                      <code>{mcp.data.endpoint}</code>
                      <Button size="sm" variant="ghost" icon={<Copy size={13} />} onClick={() => copyText(mcp.data!.endpoint, 'MCP endpoint')}>Copy</Button>
                    </div>

                    {createdSecret && (
                      <Notice tone="warn" action={<Button size="sm" icon={<Copy size={13} />} onClick={() => copyText(createdSecret, 'MCP token')}>Copy token</Button>}>
                        Save this token now (shown once): <code>{createdSecret}</code>
                      </Notice>
                    )}

                    {mcpComposerOpen && (
                      <form className="brain-composer__row" style={{ marginBottom: 12 }} onSubmit={createToken}>
                        <input className="text-input" value={tokName} onChange={(e) => setTokName(e.target.value)} placeholder="Token name (e.g. Claude Code)" required autoFocus />
                        <Choices value={tokScope} onChange={(e) => setTokScope(e.target.value as any)} aria-label="MCP token scope">
                          <option value="read_write">Read &amp; write</option>
                          <option value="read">Read only</option>
                        </Choices>
                        <Button type="submit" variant="primary" busy={act.busy}>Create token</Button>
                      </form>
                    )}

                    <ul className="brain-list">
                      {mcp.data.tokens.map((t) => (
                        <li key={t.id} className="brain-list__item brain-list__item--static">
                          <div className="brain-mem-card__top">
                            <span><b>{t.name}</b> · <code>{t.tokenPrefix}…</code> · <Badge>{t.scope === 'read_write' ? 'Read & write' : t.scope === 'read' ? 'Read only' : t.scope}</Badge></span>
                            <div className="brain-mem-card__actions">
                              <span className="muted">{t.requestCount} reqs{t.lastUsedAt ? ` · ${ago(t.lastUsedAt)}` : ''}</span>
                              {t.revokedAt ? <Badge tone="error">Revoked</Badge> : (
                                <ConfirmButton size="sm" variant="ghost" confirm="Revoke token" busy={act.busy} onConfirm={() => revokeToken(t.id)}>Revoke</ConfirmButton>
                              )}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </Section>
            )}
          </>
        )
      }
    </Async>
  );
}
