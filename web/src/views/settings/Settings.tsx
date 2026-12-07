import { useEffect, useRef } from 'react';
import { Brain, ArrowRight } from 'lucide-react';
import { Button, EmbeddedPage, Page, Section } from '../../components/ui';
import { useStore, type SettingsTab } from '../../store';
import { HistoryView } from '../History';
import { Knowledge } from '../Knowledge';
import { AccountSettings } from './Account';
import { ComputerSettings } from './Computer';
import { ConnectedAppsSettings } from './ConnectedApps';
import { CuratorSettings } from './Curator';
import { DevicesSettings } from './Devices';
import { OrchestratorSettings } from './Orchestrator';
import { PermissionsSettings } from './Permissions';
import { PlatformSettings } from './Platform';
import { RuntimeSettings } from './Runtime';
import { UsageSettings } from './Usage';
import { VaultSettings } from './Vault';

const GROUPS: { title: string; tabs: { id: SettingsTab; label: string; blurb: string }[] }[] = [
  { title: 'Autonomy & Models', tabs: [
    { id: 'permissions', label: 'Permissions & Autonomy', blurb: 'Always-allow presets, tool toggles, pause and limits' },
    { id: 'orchestrator', label: 'Orchestrator', blurb: 'Two-model Planner + Executor routing' },
    { id: 'curator', label: 'Curator', blurb: 'Background skill maintenance, pruning, consolidation and rollback' },
  ] },
  { title: 'Tools & Access', tabs: [
    { id: 'apps', label: 'Connected apps', blurb: 'Apps your agents can use on your behalf' },
    { id: 'computer', label: 'Computer', blurb: 'Where agents browse and run commands' },
    { id: 'devices', label: 'Devices', blurb: 'Cross-device clients, Tailscale mesh and paired SSH machines' },
    { id: 'vault', label: 'Secrets', blurb: 'Passwords, API keys and Keychain credentials' },
  ] },
  { title: 'Activity & Cost', tabs: [
    { id: 'usage', label: 'Usage', blurb: 'Tokens, time and spending limits' },
    { id: 'history', label: 'History', blurb: 'Every change, who made it, and what can be undone' },
  ] },
  { title: 'System', tabs: [
    { id: 'account', label: 'General & Account', blurb: 'Sign-in, theme and appearance' },
    { id: 'platform', label: 'Platform keys', blurb: 'Keys for external services Kano Bot connects to' },
    { id: 'runtime', label: 'Runtime', blurb: 'Hermes gateway, updates and diagnostics' },
  ] },
];
const ALL = GROUPS.flatMap((g) => g.tabs);

export function Settings({ onBack, narrow }: { onBack?: () => void; narrow: boolean }) {
  const tab = useStore((s) => s.settingsTab);
  const set = (t: SettingsTab) => useStore.setState({ settingsTab: t });
  const openBrain = () => useStore.getState().setView('brain');
  const cur = ALL.find((t) => t.id === tab) ?? (tab === 'memory' || tab === 'related' ? null : ALL[0]);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { bodyRef.current?.scrollTo(0, 0); }, [tab]);
  return (
    <Page title="Settings" subtitle={narrow ? undefined : (cur?.label ?? 'Memory & Knowledge')} onBack={onBack}>
      <div className="settings">
        <nav className="settings__nav" aria-label="Settings sections">
          {GROUPS.map((g) => (
            <div key={g.title} className="settings__group">
              <div className="settings__group-title">{g.title}</div>
              {g.tabs.map((t) => <button key={t.id} type="button" className={`settings__tab${t.id === cur?.id ? ' is-on' : ''}`} onClick={() => set(t.id)} aria-current={t.id === cur?.id ? 'page' : undefined}>{t.label}</button>)}
            </div>
          ))}
          <div className="settings__group">
            <div className="settings__group-title">Second Brain</div>
            <button type="button" className="settings__tab settings__tab--link" onClick={openBrain}>
              <Brain size={13} /> Memory, Vault & MCP <ArrowRight size={12} />
            </button>
          </div>
        </nav>
        <div className="settings__body" ref={bodyRef}>
          {cur?.id === 'permissions' && <PermissionsSettings />}
          {cur?.id === 'orchestrator' && <OrchestratorSettings />}
          {cur?.id === 'curator' && <CuratorSettings />}
          {cur?.id === 'apps' && <ConnectedAppsSettings />}
          {cur?.id === 'vault' && <VaultSettings />}
          {cur?.id === 'computer' && <ComputerSettings />}
          {cur?.id === 'devices' && <DevicesSettings />}
          {cur?.id === 'usage' && <UsageSettings />}
          {cur?.id === 'history' && <EmbeddedPage.Provider value><HistoryView /></EmbeddedPage.Provider>}
          {cur?.id === 'platform' && <PlatformSettings />}
          {cur?.id === 'runtime' && <RuntimeSettings />}
          {cur?.id === 'account' && <AccountSettings />}
          {tab === 'memory' && (
            <Section title="Memory moved to Second Brain" hint="All memories, facts, Hindsight configuration, Obsidian Knowledge Vault notes, Librarian proposals, and MCP connections now live in Second Brain.">
              <Button variant="primary" onClick={openBrain}>Open Second Brain</Button>
            </Section>
          )}
          {tab === 'related' && <EmbeddedPage.Provider value><Knowledge /></EmbeddedPage.Provider>}
        </div>
      </div>
    </Page>
  );
}
