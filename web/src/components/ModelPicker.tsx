import { Choices } from './Choices';
import { providerIcon } from './ServiceMark';
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Effort, ProviderOption } from '@shared/types';
import { api } from '../lib/api';
import { useLoad } from '../lib/hooks';
import { Async, Badge, Field, IconButton } from './ui';

export interface ModelChoice { provider: string; model: string; effort: Effort | '' }
export const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'none', label: 'None' }, { value: 'minimal', label: 'Minimal' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' },
];
const ACCESS: Record<ProviderOption['access'], string> = {
  'api-key-billing': 'API key, billed per use', 'subscription-login': 'Subscription sign-in', local: 'Runs locally', test: 'Test stand-in', unsupported: 'Not supported',
};
export const accessLabel = (p: ProviderOption) => ACCESS[p.access];

interface ModelsResponse { providers: ProviderOption[]; customBaseUrl: string | null; hasCustomKey?: boolean }

/**
 * Provider, model and effort for one agent (or one chat). The lists come from
 * Hermes for that agent's own profile, so what is offered is what that agent
 * can actually reach; nothing is assumed about subscriptions or keys.
 */
export function ModelPicker({ agentId, value, onChange, allowInherit, children }: {
  agentId: string; value: ModelChoice; onChange: (v: ModelChoice) => void; allowInherit?: boolean;
  children?: (ctx: { provider: ProviderOption | undefined; data: ModelsResponse; reload: () => void }) => React.ReactNode;
}) {
  const [refresh, setRefresh] = useState(0);
  const models = useLoad(() => api.get<ModelsResponse>(`/agents/${agentId}/models${refresh ? '?refresh=1' : ''}`), [agentId, refresh], ['vault']);
  return (
    <Async state={models} loadingLabel="Asking Hermes which models this agent can use…">{(data) => {
      const p = data.providers.find((x) => x.slug === value.provider);
      const known = p?.models ?? [];
      const custom = !!value.model && !known.includes(value.model);
      return (
        <div className="model-picker">
          <Field group label="Provider" hint={p ? <>{accessLabel(p)} · {p.authenticated ? 'signed in' : 'not signed in yet'}</> : allowInherit && !value.provider ? "Uses the agent's own provider" : undefined}>
            <div className="row">
              <Choices icon={providerIcon} value={value.provider} onChange={(e) => { const np = data.providers.find((x) => x.slug === e.target.value); onChange({ ...value, provider: e.target.value, model: np?.models[0] ?? '' }); }}>
                {allowInherit && <option value="">Same as the agent</option>}
                {!allowInherit && !p && <option value={value.provider}>{value.provider || 'Choose a provider'}</option>}
                {data.providers.map((x) => <option key={x.slug} value={x.slug} disabled={x.access === 'unsupported'}>{x.name}{x.authenticated ? '' : ' (needs sign-in)'}{x.access === 'unsupported' ? ' (not supported)' : ''}</option>)}
              </Choices>
              <IconButton label="Check again with Hermes" onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={15} /></IconButton>
            </div>
          </Field>
          {(value.provider || !allowInherit) && (
            <Field group label="Model" hint={p ? (p.totalModels > known.length ? `${known.length} of ${p.totalModels} models listed; type a name to use another` : `${known.length} models listed by ${p.name}`) : undefined}>
              <div className="row">
                {known.length > 0 && (
                  <Choices value={custom ? '__custom' : value.model} onChange={(e) => onChange({ ...value, model: e.target.value === '__custom' ? '' : e.target.value })}>
                    {known.map((m) => <option key={m} value={m}>{m}</option>)}
                    <option value="__custom">Another model…</option>
                  </Choices>
                )}
                {(custom || known.length === 0 || value.model === '') && <input className="text-input" value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value.trim() })} placeholder="Exact model name" spellCheck={false} />}
              </div>
            </Field>
          )}
          <Field label="Thinking effort" hint="How much the model reasons before answering. Higher is slower and costs more; not every model uses it.">
            <Choices value={value.effort} onChange={(e) => onChange({ ...value, effort: e.target.value as Effort | '' })}>
              {allowInherit && <option value="">Same as the agent</option>}
              {EFFORTS.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
            </Choices>
          </Field>
          {p && <div className="model-picker__badges"><Badge tone={p.authenticated ? 'ok' : 'warn'}>{p.authenticated ? 'Ready' : 'Needs sign-in'}</Badge><Badge>{accessLabel(p)}</Badge></div>}
          {children?.({ provider: p, data, reload: () => setRefresh((n) => n + 1) })}
        </div>
      );
    }}</Async>
  );
}
