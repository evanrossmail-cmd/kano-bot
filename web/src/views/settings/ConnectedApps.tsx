// Connected apps: Kanto Bot's own screen for the apps your agents can use on your
// behalf (the Grokbot clone's "Connect apps" dialog, rebuilt as a page).
//
// The platform underneath (Composio) supplies the list of supported apps, runs
// each app's official sign-in and carries out the actions. It is infrastructure,
// set up once under Settings → Platform; it is not something you connect here.
import { Choices } from '../../components/Choices';
import { ServiceMark } from '../../components/ServiceMark';
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Filter, Search } from 'lucide-react';
import type { Connection, Toolkit } from '@shared/types';
import { api } from '../../lib/api';
import { ago } from '../../lib/format';
import { useAction, useDebouncedValue, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { useConnect } from '../../components/apps';
import { Avatar } from '../../avatar/Avatar';
import { Async, Badge, Button, ConfirmButton, Notice, Section } from '../../components/ui';

interface Apps { configured: boolean; connections: Connection[]; catalog: Toolkit[]; error: string | null; emailRoute: { via: string; detail: string } }
const STATE: Record<string, { label: string; tone: 'ok' | 'warn' | 'error' }> = {
  initiated: { label: 'Sign-in not finished', tone: 'warn' },
  initializing: { label: 'Sign-in not finished', tone: 'warn' },
  active: { label: 'Connected', tone: 'ok' },
  initiating: { label: 'Sign-in not finished', tone: 'warn' },
  expired: { label: 'Sign-in expired', tone: 'error' },
};

export function ConnectedAppsSettings() {
  const agents = useStore((s) => s.agents);
  const setView = useStore((s) => s.setView);
  const [q, setQ] = useState('');
  const dq = useDebouncedValue(q.trim(), 250);
  const [openConn, setOpenConn] = useState<string | null>(null);
  const apps = useLoad(() => api.get<Apps>(`/apps${dq ? `?q=${encodeURIComponent(dq)}` : ''}`), [dq], ['connections']);
  const act = useAction();
  const { pending, error, connect, check } = useConnect((r) => {
    if (r.status === 'connected') {
      useStore.getState().notify(`${r.toolkitName} is connected.`);
      apps.reload();
    }
  });
  const grant = (c: Connection, agentId: string, on: boolean) => act.run(async () => {
    await api.put(`/apps/grants/${c.toolkit}`, {
      agentIds: on ? [...c.agentIds, agentId] : c.agentIds.filter((x) => x !== agentId),
    });
    apps.reload();
  });

  return (
    <Async state={apps}>{(a) => !a.configured ? (
      <Section title="Connected apps" hint="Let agents read and act in apps such as Gmail, Google Calendar, Notion, or Slack with your approval.">
        <div className="setup-box">
          <b className="service-name"><ServiceMark id="composio" />Connected apps are not switched on yet</b>
          <span>Add a Composio platform key under Settings → Platform to enable official OAuth sign-in for supported apps.</span>
          <Button variant="primary" size="sm" onClick={() => setView('settings', 'platform')}>Open Platform settings</Button>
        </div>
      </Section>
    ) : (
      <>
        <Section
          title={`Connected (${a.connections.length})`}
          hint="Shared only with agents you select. Sending, editing, or deleting asks first."
        >
          {a.error && <Notice tone="error" action={<Button size="sm" onClick={apps.reload}>Try again</Button>}>The list could not be loaded. {a.error}</Notice>}
          {error && <Notice tone="error">{error.msg}</Notice>}
          {a.connections.length === 0 ? (
            <p className="muted">Nothing connected yet. Choose an app below to sign in.</p>
          ) : (
            <ul className="compact-list">
              {a.connections.map((c) => {
                const st = STATE[c.status] ?? { label: 'Problem', tone: 'error' as const };
                const isOpen = openConn === c.id;
                const agentCount = c.agentIds.length;
                return (
                  <li key={c.id} className="compact-row">
                    <div
                      className="compact-row__head compact-row__head--clickable"
                      onClick={() => setOpenConn(isOpen ? null : c.id)}
                    >
                      <ServiceMark id={c.toolkit} logo={c.logo} size={24} />
                      <div className="compact-row__main">
                        <div className="compact-row__title">
                          {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <b>{c.toolkitName}</b>
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </div>
                        <div className="compact-row__meta">
                          {c.account ?? 'Signed in'}
                          {c.createdAt ? ` · ${ago(c.createdAt)}` : ''}
                          {' · '}
                          {agentCount === 0 ? 'no agents' : `${agentCount} agent${agentCount === 1 ? '' : 's'}`}
                        </div>
                      </div>
                      <div className="compact-row__right" onClick={(e) => e.stopPropagation()}>
                        {c.status !== 'active' && (
                          <Button size="sm" busy={pending === c.toolkit} onClick={() => connect(c.toolkit)}>
                            Sign in again
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => setOpenConn(isOpen ? null : c.id)}>
                          {isOpen ? 'Done' : 'Manage'}
                        </Button>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="compact-row__drawer">
                        <div className="grants" role="group" aria-label={`Agents that may use ${c.toolkitName}`}>
                          <b className="rowitem__k">Used by</b>
                          {agents.map((ag) => {
                            const on = c.agentIds.includes(ag.id);
                            return (
                              <button
                                key={ag.id}
                                type="button"
                                role="switch"
                                aria-checked={on}
                                className={`grant${on ? ' is-on' : ''}`}
                                disabled={act.busy}
                                onClick={() => grant(c, ag.id, !on)}
                                title={on ? `${ag.name} may use ${c.toolkitName}. Click to remove.` : `Let ${ag.name} use ${c.toolkitName}`}
                              >
                                <Avatar shape={ag.avatarShape} color={ag.avatarColor} size={20} /> {ag.name}
                              </button>
                            );
                          })}
                          {c.agentIds.length === 0 && <span className="muted">No agent selected yet.</span>}
                        </div>

                        <details className="autonomy-more">
                          <summary>Permissions ({c.scopes.length})</summary>
                          <p className="muted" style={{ marginTop: 6 }}>
                            {c.scopes.length ? c.scopes.join(', ') : 'The app did not report which permissions it granted.'}
                          </p>
                        </details>

                        <div className="compact-row__foot">
                          <Button size="sm" variant="ghost" busy={act.busy} onClick={() => act.run(async () => { await api.post(`/apps/recheck/${c.toolkit}`); apps.reload(); })}>
                            Check now
                          </Button>
                          <ConfirmButton
                            variant="ghost"
                            confirm={`Disconnect ${c.toolkitName}`}
                            busy={act.busy}
                            onConfirm={() => act.run(async () => { await api.del(`/apps/connections/${c.id}?toolkit=${c.toolkit}`); apps.reload(); })}
                          >
                            Disconnect
                          </ConfirmButton>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted">Email route: {a.emailRoute.detail}.</p>
        </Section>

        {pending && (
          <Notice tone="info" action={<Button size="sm" onClick={() => void check()}>Check connection</Button>}>
            Finish signing in in the other window. You can retry Connect if you closed it.
          </Notice>
        )}

        <AppCatalog apps={a} q={q} setQ={setQ} busy={act.busy} pending={pending} onConnect={connect} />

        <details className="autonomy-more">
          <summary>What is not supported</summary>
          <p className="muted" style={{ marginTop: 8 }}>
            Only apps with an official connection are listed. iMessage, WhatsApp, personal iCloud, and networks without official OAuth are not available; Kanto Bot does not scrape sites or use unofficial logins. Optional X research is available via the <code>x_search</code> tool group in an agent's settings.
          </p>
        </details>
      </>
    )}</Async>
  );
}

function AppCatalog({ apps, q, setQ, busy, pending, onConnect }: { apps: Apps; q: string; setQ: (v: string) => void; busy: boolean; pending: string | null; onConnect: (slug: string) => void }) {
  const [category, setCategory] = useState('');
  const [showFilter, setShowFilter] = useState(false);
  const categories = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of apps.catalog) for (const c of t.categories) count.set(c, (count.get(c) ?? 0) + 1);
    return [...count].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([c]) => c);
  }, [apps.catalog]);
  const list = apps.catalog.filter((t) => !category || t.categories.includes(category));
  const shown = list.slice(0, q.trim() || category ? 60 : 18);

  return (
    <Section title="Add an app" hint="Opens that app's official sign-in page in a new window.">
      <div className="app-find">
        <label className="search__bar">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an app, e.g. Gmail" aria-label="Find an app" />
        </label>
        {categories.length > 1 && (
          <Button
            size="sm"
            variant={category ? 'primary' : 'secondary'}
            icon={<Filter size={12} />}
            onClick={() => setShowFilter((v) => !v)}
          >
            {category || 'Category'}
          </Button>
        )}
      </div>
      {showFilter && categories.length > 1 && (
        <div style={{ marginTop: 8 }}>
          <Choices value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kind of app">
            <option value="">All kinds</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </Choices>
        </div>
      )}
      {shown.length === 0 ? (
        <p className="muted">{q.trim() ? `No supported app is called “${q.trim()}”. It cannot be connected here.` : 'No apps to show.'}</p>
      ) : (
        <ul className="app-grid">
          {shown.map((t) => (
            <li key={t.slug} className="app-tile">
              <ServiceMark id={t.slug} logo={t.logo} size={24} />
              <span className="app-tile__text">
                <span className="app-tile__name">{t.name}</span>
                {t.description && <span className="app-tile__desc">{t.description}</span>}
              </span>
              {t.noAuth ? (
                <Badge>No sign-in</Badge>
              ) : t.needsOwnApp ? (
                <Badge tone="warn">Own app</Badge>
              ) : t.connected ? (
                <Badge tone="ok">Connected</Badge>
              ) : (
                <Button size="sm" busy={pending === t.slug} disabled={busy} onClick={() => onConnect(t.slug)}>Connect</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.length > shown.length && <p className="muted">Showing {shown.length} of {list.length}. Search to narrow down.</p>}
    </Section>
  );
}

