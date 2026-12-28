import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Brain, Search, X, type LucideIcon, ChartNoAxesColumn, CircleUserRound, Cpu, Globe, History, KeyRound, LayoutGrid, Library, LockKeyhole, Monitor, Plug, Server, ShieldCheck, SlidersHorizontal, Smartphone, Sparkles, Terminal, Wrench } from 'lucide-react';
import { Button, EmbeddedPage, Page, Section, Segmented } from '../../components/ui';
import { useStore, type SettingsTab } from '../../store';
import { HistoryView } from '../History';
import { Knowledge } from '../Knowledge';
import { AccountSettings } from './Account';
import { BrowserSignInSettings } from './BrowserSignIn';
import { ComputerSettings } from './Computer';
import { ConnectedAppsSettings } from './ConnectedApps';
import { CuratorSettings } from './Curator';
import { CustomToolsSection } from './CustomToolsPanel';
import { DevicesSettings } from './Devices';
import { McpHubSettings } from './McpHub';
import { ModelProvidersSettings } from './ModelProviders';
import { PermissionsSettings } from './Permissions';
import { PlatformSettings } from './Platform';
import { RuntimeSettings } from './Runtime';
import { UsageSettings } from './Usage';
import { VaultSettings } from './Vault';

interface SubSection {
  id: SettingsTab;
  label: string;
  icon: LucideIcon;
  blurb: string;
  keywords: string;
}

interface Pillar {
  id: 'general' | 'models' | 'connections' | 'autonomy' | 'advanced';
  label: string;
  icon: LucideIcon;
  blurb: string;
  compactLabel: string;
  tabs: SubSection[];
}

const PILLARS: Pillar[] = [
  {
    id: 'general',
    icon: CircleUserRound,
    label: 'Account & Alerts',
    compactLabel: 'Account',
    blurb: 'Sign-in, iPhone & desktop notifications, quiet hours, and theme',
    tabs: [
      {
        id: 'account',
        icon: CircleUserRound,
        label: 'Account & Notifications',
        blurb: 'Sign-in, push notifications, quiet hours, theme and appearance',
        keywords: 'account sign in google passphrase notifications apns push iphone quiet hours theme dark light appearance timezone',
      },
    ],
  },
  {
    id: 'models',
    icon: Sparkles,
    label: 'Models & AI',
    compactLabel: 'Models',
    blurb: 'Link AI providers, let Kanto choose between them, and platform keys',
    tabs: [
      {
        id: 'models',
        icon: Cpu,
        label: 'Model Providers & Auto',
        blurb: 'Link Antigravity, OpenAI, Anthropic, Gemini, OpenRouter, and let Kanto choose between them',
        keywords: 'auto automatic choose orchestrator models providers fallback quota 429 link connect antigravity openai anthropic claude gemini google openrouter codex xai grok deepseek groq oauth api key sign in',
      },
      {
        id: 'platform',
        icon: KeyRound,
        label: 'Platform keys',
        blurb: 'Keys for connected apps, voice, memory, cloud computer and email',
        keywords: 'platform keys composio xai openai voice speech honcho orgo agentmail developer key',
      },
    ],
  },
  {
    id: 'connections',
    icon: Plug,
    label: 'Connections & Browser',
    compactLabel: 'Connect',
    blurb: 'Sign in once to websites, connected apps, MCP servers, and Vault secrets',
    tabs: [
      {
        id: 'browser',
        icon: Globe,
        label: 'Browser Sign-In',
        blurb: 'Sign into websites once so agents reuse your persistent browser sessions',
        keywords: 'browser sign in login cookies 2fa persistent session chrome live interactive sites',
      },
      {
        id: 'apps',
        icon: LayoutGrid,
        label: 'Connected apps',
        blurb: 'External apps your agents can use on your behalf',
        keywords: 'connected apps composio gmail github slack linear calendar oauth integrations',
      },
      {
        id: 'mcp',
        icon: Server,
        label: 'MCP Servers',
        blurb: 'External stdio and HTTP MCP servers with Vault secret injection',
        keywords: 'mcp hub model context protocol stdio http server tools',
      },
      {
        id: 'vault',
        icon: LockKeyhole,
        label: 'Vault Secrets',
        blurb: 'Passwords, API keys, allowed hosts and Keychain credentials',
        keywords: 'vault secrets passwords keychain credentials tokens login hosts api',
      },
    ],
  },
  {
    id: 'autonomy',
    icon: ShieldCheck,
    label: 'Autonomy & Usage',
    compactLabel: 'Autonomy',
    blurb: 'Permissions, pause switch, spending caps, and undo history',
    tabs: [
      {
        id: 'permissions',
        icon: ShieldCheck,
        label: 'Permissions & Autonomy',
        blurb: 'Always-allow presets, tool toggles, pause and limits',
        keywords: 'permissions autonomy approval ask workspace full auto pause stop standing rules deny allow categories',
      },
      {
        id: 'usage',
        icon: ChartNoAxesColumn,
        label: 'Usage & Spend',
        blurb: 'Tokens, time, savings and spending limits',
        keywords: 'usage cost spend tokens budget limit billing analytics',
      },
      {
        id: 'history',
        icon: History,
        label: 'History & Undo',
        blurb: 'Every change, who made it, and what can be undone',
        keywords: 'history audit log undo rollback changes activity',
      },
    ],
  },
  {
    id: 'advanced',
    icon: SlidersHorizontal,
    label: 'Advanced',
    compactLabel: 'Advanced',
    blurb: 'Computer & macOS, paired devices, Skill Curator, Custom Tools, Runtime',
    tabs: [
      {
        id: 'computer',
        icon: Monitor,
        label: 'Computer & macOS',
        blurb: 'VM desktop, Finder, Spotlight, Mail, Notes, Calendar & Reminders',
        keywords: 'computer vm macos native finder spotlight mail notes calendar reminders clipboard',
      },
      {
        id: 'devices',
        icon: Smartphone,
        label: 'Devices & SSH',
        blurb: 'Cross-device clients, Tailscale mesh and paired SSH machines',
        keywords: 'devices tailscale mesh ssh remote machine phone mac linux',
      },
      {
        id: 'curator',
        icon: Library,
        label: 'Skill Curator',
        blurb: 'Background skill maintenance, pruning, consolidation and rollback',
        keywords: 'curator skills prune consolidate rollback maintenance hermes',
      },
      {
        id: 'custom_tools',
        icon: Wrench,
        label: 'Custom Tools',
        blurb: 'Self-forged Python & Node tools with automatic secret scrubbing',
        keywords: 'custom tools forge python node script sandbox tool builder',
      },
      {
        id: 'runtime',
        icon: Terminal,
        label: 'Runtime',
        blurb: 'Hermes gateway, updates and diagnostics',
        keywords: 'runtime hermes gateway updates logs diagnostics version restart',
      },
    ],
  },
];

const ALL_SUBS = PILLARS.flatMap((p) => p.tabs.map((t) => ({ pillar: p, sub: t })));

export function Settings({ onBack, narrow }: { onBack?: () => void; narrow: boolean }) {
  const tab = useStore((s) => s.settingsTab);
  const set = (t: SettingsTab) => useStore.setState({ settingsTab: t });
  const openBrain = () => useStore.getState().setView('brain');
  const [query, setQuery] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);

  const activeEntry = useMemo(
    () => ALL_SUBS.find((x) => x.sub.id === tab) ?? (tab === 'memory' || tab === 'related' ? null : ALL_SUBS[0]),
    [tab],
  );
  const activePillar = activeEntry?.pillar ?? null;
  const activeSub = activeEntry?.sub ?? null;

  const q = query.trim().toLowerCase();
  const filteredPillars = useMemo(() => {
    if (!q) return PILLARS;
    return PILLARS.filter((p) =>
      p.label.toLowerCase().includes(q)
      || p.blurb.toLowerCase().includes(q)
      || p.tabs.some((t) =>
        t.label.toLowerCase().includes(q)
        || t.blurb.toLowerCase().includes(q)
        || t.keywords.includes(q),
      ),
    );
  }, [q]);

  const directHits = useMemo(() => {
    if (!q) return [];
    return ALL_SUBS.filter(({ pillar, sub }) =>
      pillar.tabs.length > 1
      && (sub.label.toLowerCase().includes(q) || sub.blurb.toLowerCase().includes(q) || sub.keywords.includes(q)),
    );
  }, [q]);

  useEffect(() => {
    bodyRef.current?.scrollTo(0, 0);
  }, [tab]);

  const subtitle = narrow
    ? undefined
    : activePillar
      ? (activePillar.tabs.length > 1 && activeSub ? `${activePillar.label} · ${activeSub.label}` : activePillar.label)
      : 'Memory & Knowledge';

  return (
    <Page title="Settings" subtitle={subtitle} onBack={onBack}>
      <div className="settings">
        <nav className="settings__nav" aria-label="Settings sections">
          <div className="settings__search">
            <Search size={13} className="settings__search-icon" aria-hidden />
            <input
              type="text"
              className="settings__search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search settings…"
              aria-label="Search settings"
            />
            {query && (
              <button type="button" className="settings__search-clear" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={12} />
              </button>
            )}
          </div>

          {narrow && !q && (
            <button type="button" className="settings__tab settings__tab--link" onClick={openBrain} aria-label="Memory & Vault">
              <Brain size={16} aria-hidden /> Memory <ArrowRight size={12} aria-hidden />
            </button>
          )}
          <div className="settings__group settings__group--sections">
            <div className="settings__group-title">{q ? `Matches (${filteredPillars.length})` : 'Sections'}</div>
            {filteredPillars.map((p) => {
              const isOn = activePillar?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`settings__tab${isOn ? ' is-on' : ''}`}
                  onClick={() => { if (!isOn) set(p.tabs[0].id); setQuery(''); }}
                  aria-label={p.label}
                  aria-current={isOn ? 'page' : undefined}
                >
                  <p.icon size={narrow ? 18 : 16} aria-hidden />
                  <span className="settings__tab-label">{narrow ? p.compactLabel : p.label}</span>
                  {!narrow && p.tabs.length > 1 && <span className="settings__tab-count" aria-hidden>{p.tabs.length}</span>}
                </button>
              );
            })}
            {filteredPillars.length === 0 && (
              <div className="settings__empty">No matching settings.</div>
            )}
          </div>

          {directHits.length > 0 && (
            <div className="settings__group">
              <div className="settings__group-title">Jump to</div>
              {directHits.map(({ pillar, sub }) => (
                <button
                  key={sub.id}
                  type="button"
                  className={`settings__tab settings__tab--sub${tab === sub.id ? ' is-on' : ''}`}
                  onClick={() => { set(sub.id); setQuery(''); }}
                >
                  <sub.icon size={15} aria-hidden />
                  <span className="settings__match">{sub.label}<span className="settings__tab-count">{pillar.label}</span></span>
                </button>
              ))}
            </div>
          )}

          {!narrow && !q && (
            <div className="settings__group">
              <div className="settings__group-title">Second Brain</div>
              <button type="button" className="settings__tab settings__tab--link" onClick={openBrain}>
                <Brain size={16} aria-hidden /> Memory &amp; Vault <ArrowRight size={12} aria-hidden />
              </button>
            </div>
          )}
        </nav>

        <div className="settings__body" ref={bodyRef}>
          {activePillar && activePillar.tabs.length > 1 && activeSub && (
            <div className="settings__subbar">
              <Segmented<SettingsTab>
                label={`${activePillar.label} subsections`}
                value={activeSub.id}
                onChange={set}
                options={activePillar.tabs.map((t) => ({ value: t.id, label: t.label, icon: t.icon }))}
              />
            </div>
          )}

          {activeSub?.id === 'account' && <AccountSettings />}
          {activeSub?.id === 'permissions' && <PermissionsSettings />}
          {activeSub?.id === 'models' && <ModelProvidersSettings />}
          {activeSub?.id === 'browser' && <BrowserSignInSettings />}
          {activeSub?.id === 'platform' && <PlatformSettings />}
          {activeSub?.id === 'curator' && <CuratorSettings />}
          {activeSub?.id === 'apps' && <ConnectedAppsSettings />}
          {activeSub?.id === 'mcp' && <McpHubSettings />}
          {activeSub?.id === 'custom_tools' && <CustomToolsSection />}
          {activeSub?.id === 'vault' && <VaultSettings />}
          {activeSub?.id === 'computer' && <ComputerSettings />}
          {activeSub?.id === 'devices' && <DevicesSettings />}
          {activeSub?.id === 'runtime' && <RuntimeSettings />}
          {activeSub?.id === 'usage' && <UsageSettings />}
          {activeSub?.id === 'history' && <EmbeddedPage.Provider value><HistoryView /></EmbeddedPage.Provider>}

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
