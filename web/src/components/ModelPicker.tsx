import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Effort, ProviderOption } from '@shared/types';
import { api } from '../lib/api';
import { useLoad } from '../lib/hooks';
import { Dropdown, type DropdownOption } from './Dropdown';
import { providerIcon } from './ServiceMark';
import { Async, Badge, Button, Field, IconButton } from './ui';

export interface ModelChoice { provider: string; model: string; effort: Effort | '' }
export const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'none', label: 'None' }, { value: 'minimal', label: 'Minimal' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' },
];
const ACCESS: Record<ProviderOption['access'], string> = {
  'api-key-billing': 'API key, billed per use', 'subscription-login': 'Subscription sign-in', local: 'Runs locally', test: 'Test stand-in', unsupported: 'Not supported',
};
export const accessLabel = (p: ProviderOption) => ACCESS[p.access];

interface ModelsResponse { providers: ProviderOption[]; customBaseUrl: string | null; hasCustomKey?: boolean }

function providerBadge(p: ProviderOption): Pick<DropdownOption, 'badge' | 'badgeTone'> {
  if (p.access === 'unsupported') return { badge: 'Not supported', badgeTone: 'muted' };
  if (p.access === 'local') return { badge: p.models.length ? `${p.models.length} loaded` : 'Local', badgeTone: 'muted' };
  if (p.authenticated) return { badge: p.models.length ? `Connected · ${p.models.length}` : 'Connected', badgeTone: 'ok' };
  return { badge: 'Needs sign-in', badgeTone: 'muted' };
}

/**
 * Provider, model and effort for one agent (or one chat). The lists come live from
 * Hermes, Antigravity, or a local server so models are chosen from a dropdown and
 * newly released models appear on refresh without typing IDs by hand.
 */
export function ModelPicker({ agentId, value, onChange, allowInherit, children }: {
  agentId: string; value: ModelChoice; onChange: (v: ModelChoice) => void; allowInherit?: boolean;
  children?: (ctx: { provider: ProviderOption | undefined; data: ModelsResponse; reload: () => void }) => React.ReactNode;
}) {
  const [refresh, setRefresh] = useState(0);
  const [customEntry, setCustomEntry] = useState(false);
  const models = useLoad(() => api.get<ModelsResponse>(`/agents/${agentId}/models${refresh ? '?refresh=1' : ''}`), [agentId, refresh], ['vault']);

  const activeProvider = models.data?.providers.find((x) => x.slug === value.provider);
  const activeModels = activeProvider?.models ?? [];

  // When a newly linked provider finishes loading models, exit custom input and pick its first model if none is chosen yet.
  useEffect(() => {
    if (!activeProvider) return;
    if (activeModels.length > 0 && !value.model) {
      setCustomEntry(false);
      onChange({ ...value, model: activeModels[0] });
    }
  }, [activeProvider?.slug, activeModels.length]);

  return (
    <Async state={models} loadingLabel="Loading available models…">{(data) => {
      const p = data.providers.find((x) => x.slug === value.provider);
      const known = p?.models ?? [];
      const providerOptions: DropdownOption[] = [
        ...(allowInherit ? [{ value: '', label: 'Same as the agent' }] : []),
        ...(!allowInherit && value.provider && !p ? [{ value: value.provider, label: value.provider }] : []),
        ...data.providers.map((x) => ({
          value: x.slug,
          label: x.name,
          ...providerBadge(x),
          disabled: x.access === 'unsupported',
        })),
      ];
      const modelOptions: DropdownOption[] = [
        ...(value.model && !known.includes(value.model) ? [{ value: value.model, label: value.model, badge: 'Custom', badgeTone: 'muted' as const }] : []),
        ...known.map((m) => ({ value: m, label: m })),
      ];
      const effortOptions: DropdownOption[] = [
        ...(allowInherit ? [{ value: '', label: 'Same as the agent' }] : []),
        ...EFFORTS.map((e) => ({ value: e.value, label: e.label })),
      ];

      return (
        <div className="model-picker">
          <Field group label="Provider" hint={p ? <>{accessLabel(p)} · {p.authenticated ? 'signed in' : 'not signed in yet'}</> : allowInherit && !value.provider ? "Uses the agent's own provider" : undefined}>
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <Dropdown
                aria-label="Provider"
                value={value.provider}
                placeholder="Choose a provider…"
                icon={(slug) => (slug ? providerIcon(slug) : null)}
                options={providerOptions}
                onChange={(nextSlug) => {
                  const np = data.providers.find((x) => x.slug === nextSlug);
                  const nextModels = np?.models ?? [];
                  setCustomEntry(false);
                  onChange({ ...value, provider: nextSlug, model: nextModels.includes(value.model) ? value.model : (nextModels[0] ?? '') });
                }}
              />
              <IconButton label="Refresh available models" onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={15} /></IconButton>
            </div>
          </Field>
          {(value.provider || !allowInherit) && (
            <Field
              group
              label="Model"
              hint={p
                ? (known.length > 0
                  ? (p.totalModels > known.length ? `${known.length} of ${p.totalModels} models listed · Refresh checks for new releases` : `${known.length} model${known.length === 1 ? '' : 's'} available · Refresh checks for new releases`)
                  : (p.slug === 'custom' ? 'Save your server URL below to load its models, or type a model ID' : 'Link this provider below or press Refresh to load models'))
                : undefined}
            >
              {known.length > 0 && !customEntry ? (
                <div className="row" style={{ alignItems: 'flex-start' }}>
                  <Dropdown
                    aria-label="Model"
                    value={value.model}
                    placeholder="Choose a model…"
                    options={modelOptions}
                    onChange={(m) => onChange({ ...value, model: m })}
                    footerAction={{ label: 'Enter a custom model ID…', onSelect: () => setCustomEntry(true) }}
                  />
                  <IconButton label="Refresh models" onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={15} /></IconButton>
                </div>
              ) : (
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <input className="text-input" value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value.trim() })} placeholder="Exact model ID" spellCheck={false} />
                  {known.length > 0 && <Button size="sm" variant="ghost" onClick={() => setCustomEntry(false)}>Choose from list</Button>}
                  <IconButton label="Refresh models" onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={15} /></IconButton>
                </div>
              )}
            </Field>
          )}
          <Field group label="Thinking effort" hint="How much the model reasons before answering. Higher is slower and costs more; not every model uses it.">
            <Dropdown
              aria-label="Thinking effort"
              value={value.effort}
              options={effortOptions}
              onChange={(v) => onChange({ ...value, effort: v as Effort | '' })}
            />
          </Field>
          {p && <div className="model-picker__badges"><Badge tone={p.authenticated ? 'ok' : 'warn'}>{p.authenticated ? 'Ready' : 'Needs sign-in'}</Badge><Badge>{accessLabel(p)}</Badge></div>}
          {children?.({ provider: p, data, reload: () => setRefresh((n) => n + 1) })}
        </div>
      );
    }}</Async>
  );
}
