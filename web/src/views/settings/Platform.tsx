// Platform: the outside services this installation is built on. These are set
// once, by whoever runs the install, and are not "connected apps". Each key is
// kept in the macOS Keychain.
import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { IntegrationStatus } from '@shared/types';
import { api } from '../../lib/api';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { Async, Badge, Button, ConfirmButton, Notice, Section } from '../../components/ui';

const HEALTH: Record<IntegrationStatus['health'], { label: string; tone: 'ok' | 'error' | 'neutral' | 'warn' }> = {
  ok: { label: 'Working', tone: 'ok' },
  error: { label: 'Problem', tone: 'error' },
  unchecked: { label: 'Not checked', tone: 'neutral' },
  missing: { label: 'Not added', tone: 'neutral' },
};

/** What each key switches on, in the app's own words. The service's name comes second. */
const ROLE: Record<IntegrationStatus['id'], { title: string; order: number }> = {
  composio: { title: 'Connected apps', order: 0 },
  xai: { title: 'Voice', order: 1 },
  honcho: { title: 'Long-term memory service', order: 2 },
  orgo: { title: 'Cloud computer', order: 3 },
  agentmail: { title: 'AgentMail', order: 4 },
};

export function PlatformSettings() {
  const services = useLoad(() => api.get<IntegrationStatus[]>('/integrations'), [], ['connections']);
  return (
    <Section title="Platform keys" hint="Optional installation-wide developer keys stored securely in Keychain. Separate from your passphrase and agent models.">
      <Async state={services}>{(list) => (
        <ul className="compact-list">
          {[...list].sort((a, b) => ROLE[a.id].order - ROLE[b.id].order).map((s) => (
            <ServiceRow key={s.id} s={s} onChange={services.reload} />
          ))}
        </ul>
      )}</Async>
    </Section>
  );
}

function ServiceRow({ s, onChange }: { s: IntegrationStatus; onChange: () => void }) {
  const [key, setKey] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const h = HEALTH[s.health];
  const save = () => act.run(async () => {
    setError(null);
    await api.put(`/integrations/${s.id}`, { key: key.trim() });
    setKey('');
    setEditing(false);
    onChange();
  }, (msg) => setError(msg));

  return (
    <li className="compact-row" data-service={s.id}>
      <div className="compact-row__head">
        <div className="compact-row__main">
          <div className="compact-row__title">
            <b>{ROLE[s.id].title}</b>
            {ROLE[s.id].title !== s.name && <span className="muted">· {s.name}</span>}
            <Badge tone={h.tone}>{h.label}</Badge>
          </div>
          <div className="compact-row__meta">
            {s.purpose} · {s.detail ?? (s.configured ? 'Key stored' : 'No key stored')}
            {s.checkedAt ? ` · checked ${ago(s.checkedAt)}` : ''}
            {' · '}{s.recurringCost}
          </div>
        </div>
        <div className="compact-row__right">
          {!editing && (
            <Button size="sm" onClick={() => setEditing(true)}>
              {s.configured ? 'Replace' : 'Add key'}
            </Button>
          )}
          {s.configured && (
            <Button size="sm" variant="ghost" busy={act.busy} onClick={() => act.run(async () => { await api.post(`/integrations/${s.id}/check`); onChange(); })}>
              Check
            </Button>
          )}
          {s.configured && (
            <ConfirmButton variant="ghost" confirm={`Remove ${s.name} key`} busy={act.busy} onConfirm={() => act.run(async () => { await api.del(`/integrations/${s.id}`); onChange(); })}>
              Remove
            </ConfirmButton>
          )}
          <a className="link-btn" href={s.docsUrl} target="_blank" rel="noreferrer noopener">
            <ExternalLink size={12} /> Key docs
          </a>
        </div>
      </div>

      {(editing || error || (s.id === 'composio' && !s.configured)) && (
        <div className="compact-row__drawer">
          {s.id === 'composio' && (!s.configured || editing) && (
            <p className="muted" style={{ margin: 0 }}>
              In Composio, open <b>Platform → Project → Settings → API Keys</b> and use a project key (<code>ak_…</code>). Consumer keys (<code>ck_…</code>) will not work.
            </p>
          )}
          {editing && (
            <div className="inline-form">
              <input
                className="text-input"
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={`${s.name} developer key`}
                aria-label={`${s.name} developer key`}
                autoComplete="off"
                spellCheck={false}
                autoFocus
              />
              <Button size="sm" variant="primary" busy={act.busy} disabled={key.trim().length < 8} onClick={save}>Store</Button>
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setKey(''); }}>Cancel</Button>
            </div>
          )}
          {error && <Notice tone="error">{error}</Notice>}
        </div>
      )}
    </li>
  );
}

