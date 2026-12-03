// Connected apps: Kano Bot's own screen for the apps your agents can use on your
// behalf (the Grokbot clone's "Connect apps" dialog, rebuilt as a page).
//
// The platform underneath (Composio) supplies the list of supported apps, runs
// each app's official sign-in and carries out the actions. It is infrastructure,
// set up once under Settings → Platform; it is not something you connect here.
import { Choices } from '../../components/Choices';
import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { Connection, Toolkit } from '@shared/types';
import { api } from '../../lib/api';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { AppLogo, useConnect } from '../../components/apps';
import { Avatar } from '../../avatar/Avatar';
import { Async, Badge, Button, ConfirmButton, Notice, Section } from '../../components/ui';

interface Apps { configured: boolean; connections: Connection[]; catalog: Toolkit[]; error: string | null; emailRoute: { via: string; detail: string } }
const STATE: Record<string, { label: string; tone: 'ok' | 'warn' | 'error' }> = {
  initiated: { label: 'Sign-in not finished', tone: 'warn' }, initializing: { label: 'Sign-in not finished', tone: 'warn' },
  active: { label: 'Connected', tone: 'ok' }, initiating: { label: 'Sign-in not finished', tone: 'warn' }, expired: { label: 'Sign-in expired', tone: 'error' },
};

export function ConnectedAppsSettings() {
  const agents = useStore((s) => s.agents);
  const setView = useStore((s) => s.setView);
  const [q, setQ] = useState('');
  const apps = useLoad(() => api.get<Apps>(`/apps${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`), [q], ['connections']);
  const act = useAction();
  const { pending, error, connect, check } = useConnect((r) => {
    if (r.status === 'connected') { useStore.getState().notify(`${r.toolkitName} is connected.`); apps.reload(); }
  });
  const grant = (c: Connection, agentId: string, on: boolean) => act.run(async () => { await api.put(`/apps/grants/${c.toolkit}`, { agentIds: on ? [...c.agentIds, agentId] : c.agentIds.filter((x) => x !== agentId) }); apps.reload(); });

  return (
    <Async state={apps}>{(a) => !a.configured ? (
      <Section title="Connected apps" hint="Let agents read and act in apps such as Gmail, Google Calendar, Notion or Slack, on your behalf and with your approval.">
        <div className="setup-box">
          <b>Connected apps are not switched on yet</b>
          <span>Kano Bot uses a connection platform (Composio) behind the scenes to run each app's official sign-in and carry out actions. It needs one platform key for this installation, added once. After that, this page lists every supported app and you sign in to the ones you want.</span>
          <Button variant="primary" size="sm" onClick={() => setView('settings', 'platform')}>Open Platform settings</Button>
        </div>
        <p className="muted">Nothing here is connected in the meantime, and agents will say so rather than pretend. Signing in to Kano Bot, choosing a model for an agent, and connecting an app are three separate things: none of them gives access to the others.</p>
      </Section>
    ) : (
      <>
        <Section title="Your connected apps" hint="Signed in once, then shared only with the agents you choose. An agent that is not selected cannot see or use the account. Reading is allowed; anything that sends, changes or deletes asks you first.">
          {a.error && <Notice tone="error" action={<Button size="sm" onClick={apps.reload}>Try again</Button>}>The list could not be loaded. {a.error}</Notice>}
          {error && <Notice tone="error">{error.msg}</Notice>}
          {a.connections.length === 0 ? <p className="muted">Nothing connected yet. Choose an app below to sign in.</p> : (
            <ul className="rows">
              {a.connections.map((c) => {
                const st = STATE[c.status] ?? { label: 'Problem', tone: 'error' as const };
                return (
                  <li key={c.id} className="rowitem rowitem--stack">
                    <div className="rowitem__line">
                      <AppLogo src={c.logo} name={c.toolkitName} />
                      <div className="rowitem__main"><b>{c.toolkitName}</b><span>{c.account ?? 'Signed in'}{c.createdAt ? ` · connected ${ago(c.createdAt)}` : ''}</span></div>
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </div>
                    <p className="rowitem__text"><b className="rowitem__k">Permissions</b> {c.scopes.length ? `${c.scopes.slice(0, 8).join(', ')}${c.scopes.length > 8 ? ` and ${c.scopes.length - 8} more` : ''}` : 'The app did not report which permissions it granted.'}</p>
                    <div className="grants" role="group" aria-label={`Agents that may use ${c.toolkitName}`}>
                      <b className="rowitem__k">Used by</b>
                      {agents.map((ag) => {
                        const on = c.agentIds.includes(ag.id);
                        return (
                          <button key={ag.id} type="button" role="switch" aria-checked={on} className={`grant${on ? ' is-on' : ''}`} disabled={act.busy} onClick={() => grant(c, ag.id, !on)} title={on ? `${ag.name} may use ${c.toolkitName}. Click to remove.` : `Let ${ag.name} use ${c.toolkitName}`}>
                            <Avatar shape={ag.avatarShape} color={ag.avatarColor} size={20} /> {ag.name}
                          </button>
                        );
                      })}
                      {c.agentIds.length === 0 && <span className="muted">No agent may use this yet.</span>}
                    </div>
                    <div className="rowitem__actions">
                      {c.status !== 'active' && <Button size="sm" busy={act.busy && pending === c.toolkit} onClick={() => connect(c.toolkit)}>Sign in again</Button>}
                      <Button size="sm" variant="ghost" busy={act.busy} onClick={() => act.run(async () => { await api.post(`/apps/recheck/${c.toolkit}`); apps.reload(); })}>Check now</Button>
                      <ConfirmButton variant="ghost" confirm={`Disconnect ${c.toolkitName}`} busy={act.busy} onConfirm={() => act.run(async () => { await api.del(`/apps/connections/${c.id}?toolkit=${c.toolkit}`); apps.reload(); })}>Disconnect</ConfirmButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted">Email drafts are sent from: {a.emailRoute.detail}.</p>
        </Section>

        {pending && <Notice tone="info" action={<Button size="sm" onClick={() => void check()}>Check connection</Button>}>Finish signing in in the other window. You can retry Connect if you closed it.</Notice>}
        <AppCatalog apps={a} q={q} setQ={setQ} busy={act.busy} pending={pending} onConnect={connect} />

        <Section title="What is not supported">
          <p className="muted">Only apps with an official connection are listed. There is no iMessage, WhatsApp or other messaging channel: you talk to your agents here. Personal iCloud, and social networks without an official connection, are not available, and Kano Bot does not scrape sites or use unofficial sign-ins to get round that. X research, where wanted, is the optional <code>x_search</code> tool group in an agent's settings.</p>
        </Section>
      </>
    )}</Async>
  );
}

function AppCatalog({ apps, q, setQ, busy, pending, onConnect }: { apps: Apps; q: string; setQ: (v: string) => void; busy: boolean; pending: string | null; onConnect: (slug: string) => void }) {
  const [category, setCategory] = useState('');
  const categories = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of apps.catalog) for (const c of t.categories) count.set(c, (count.get(c) ?? 0) + 1);
    return [...count].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([c]) => c);
  }, [apps.catalog]);
  const list = apps.catalog.filter((t) => !category || t.categories.includes(category));
  const shown = list.slice(0, q.trim() || category ? 60 : 18);
  return (
    <Section title="Add an app" hint="Choosing an app opens that app's own sign-in page in a new window. Kano Bot never sees your password for it.">
      <div className="app-find">
        <label className="search__bar"><Search size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an app, for example Gmail" aria-label="Find an app" /></label>
        {categories.length > 1 && (
          <Choices value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kind of app">
            <option value="">All kinds</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </Choices>
        )}
      </div>
      {shown.length === 0 ? <p className="muted">{q.trim() ? `No supported app is called “${q.trim()}”. It cannot be connected here.` : 'No apps to show.'}</p> : (
        <ul className="app-grid">
          {shown.map((t) => (
            <li key={t.slug} className="app-tile">
              <AppLogo src={t.logo} name={t.name} />
              <span className="app-tile__text"><span className="app-tile__name">{t.name}</span>{t.description && <span className="app-tile__desc">{t.description}</span>}</span>
              {t.noAuth ? <Badge>No sign-in needed</Badge> : t.needsOwnApp ? <Badge tone="warn">Developer app required</Badge> : t.connected ? <Badge tone="ok">Connected</Badge> : <Button size="sm" busy={pending === t.slug} disabled={busy} onClick={() => onConnect(t.slug)}>Connect</Button>}
            </li>
          ))}
        </ul>
      )}
      {list.length > shown.length && <p className="muted">Showing {shown.length} of {list.length}. Type a name to find a particular app.</p>}
    </Section>
  );
}
