import { Choices } from '../Choices';
import { providerIcon } from '../ServiceMark';
import { useEffect, useState } from 'react';
import { AudioLines, BookOpen, Check, Copy, Cpu, ExternalLink, Fingerprint, LogIn, Play, Star, Trash2, UserRound, Wrench, type LucideIcon } from 'lucide-react';
import type { Agent, Effort, ModelProviderOAuthFlow, ProviderOption, SkillInfo } from '@shared/types';
import { api, ApiError, errorText } from '../../lib/api';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { providerName, voiceApi, voiceLabel, type VoiceOptions } from '../../voice/api';
import { previewVoice } from '../../voice/call';
import { ModelPicker, type ModelChoice } from '../ModelPicker';
import { Async, Badge, Button, ConfirmButton, Field, Modal, Notice, Section, Segmented, Toggle } from '../ui';
import { SpecialistSection } from '../Specialists';
import { AvatarPicker } from './Small';

type Tab = 'profile' | 'personality' | 'model' | 'voice' | 'skills' | 'access';
const TABS: { value: Tab; label: string; icon: LucideIcon }[] = [
  { value: 'profile', icon: UserRound, label: 'Profile' }, { value: 'personality', icon: Fingerprint, label: 'Personality' }, { value: 'model', icon: Cpu, label: 'Model' },
  { value: 'voice', icon: AudioLines, label: 'Voice' }, { value: 'skills', icon: BookOpen, label: 'Skills' }, { value: 'access', icon: Wrench, label: 'Tools' },
];

export function AgentSettingsModal({ agentId, initialTab, onClose }: { agentId: string; initialTab?: string; onClose: () => void }) {
  const agent = useStore((s) => s.agents.find((a) => a.id === agentId));
  const [tab, setTab] = useState<Tab>(TABS.some((t) => t.value === initialTab) ? (initialTab as Tab) : 'profile');
  useEffect(() => {
    setTab(TABS.some((t) => t.value === initialTab) ? (initialTab as Tab) : 'profile');
  }, [agentId, initialTab]);
  if (!agent) return null;
  return (
    <Modal title={`${agent.name} · settings`} onClose={onClose} wide className="modal--tall agent-editor">
      <Segmented label="Sections" value={tab} onChange={setTab} options={TABS} />
      <div className="tabbody">
        {tab === 'profile' && <ProfileTab agent={agent} onClose={onClose} />}
        {tab === 'personality' && <PersonalityTab agent={agent} />}
        {tab === 'model' && <ModelTab agent={agent} />}
        {tab === 'voice' && <VoiceTab agent={agent} onClose={onClose} />}
        {tab === 'skills' && <SkillsTab agent={agent} />}
        {tab === 'access' && <AccessTab agent={agent} />}
      </div>
    </Modal>
  );
}

const patchAgent = async (id: string, body: Record<string, unknown>) => {
  const a = await api.patch<Agent>(`/agents/${id}`, body);
  useStore.setState((s) => ({ agents: s.agents.map((x) => (x.id === a.id ? a : x)) }));
  return a;
};

function ProfileTab({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const [name, setName] = useState(agent.name);
  const [role, setRole] = useState(agent.role);
  const [description, setDescription] = useState(agent.description);
  const [shape, setShape] = useState<string>(agent.avatarShape);
  const [color, setColor] = useState<string>(agent.avatarColor);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const dirty = name !== agent.name || role !== agent.role || description !== agent.description || shape !== agent.avatarShape || color !== agent.avatarColor;
  const save = () => act.run(async () => { await patchAgent(agent.id, { name: name.trim() || agent.name, role, description, avatarShape: shape, avatarColor: color }); setSaved(true); setTimeout(() => setSaved(false), 2000); });
  const makeMain = () => act.run(async () => { const agents = await api.post<Agent[]>(`/agents/${agent.id}/main`); useStore.setState({ agents }); });
  const remove = () => act.run(async () => { await api.del(`/agents/${agent.id}`); onClose(); });
  return (
    <div className="form">
      <AvatarPicker shape={shape} color={color} onChange={(p) => { if (p.shape) setShape(p.shape); if (p.color) setColor(p.color); }} />
      <Field label="Name"><input className="text-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></Field>
      <Field label="Role"><input className="text-input" value={role} onChange={(e) => setRole(e.target.value)} maxLength={80} /></Field>
      <Field label="What it is for" hint="Other agents read this when deciding whether to ask it for help."><textarea className="text-input text-area" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={600} /></Field>
      <div className="form__row"><Button variant="primary" busy={act.busy} disabled={!dirty} onClick={save}>Save</Button>{saved && <span className="saved">Saved</span>}</div>
      {/* It may fill in an empty role or purpose; show that here too, or Save would put the old text back. */}
      <SpecialistSection agent={agent} onApplied={(a) => { if (role === agent.role) setRole(a.role); if (description === agent.description) setDescription(a.description); }} />
      <Section title="In the list">
        <div className="setting"><div><b>Keep near the top</b><p>Pinned agents stay above the others.</p></div><Toggle label="Pinned" checked={agent.pinned} onChange={(v) => void act.run(() => patchAgent(agent.id, { pinned: v }))} /></div>
        <div className="setting"><div><b>Main agent</b><p>{agent.isMain ? 'This is your main agent: the default for new requests.' : 'There is always exactly one main agent.'}</p></div>{agent.isMain ? <Badge tone="agent"><Star size={11} /> Main</Badge> : <Button size="sm" busy={act.busy} onClick={makeMain}>Make main</Button>}</div>
      </Section>
      {!agent.isMain && (
        <Section title="Remove">
          <div className="setting"><div><b>Delete {agent.name}</b><p>Removes the agent, its chats and its Hermes profile, and stops anything it is running. Shared memory stays. This cannot be undone.</p></div><ConfirmButton variant="ghost" icon={<Trash2 size={14} />} confirm={`Delete ${agent.name}`} busy={act.busy} onConfirm={remove}>Delete</ConfirmButton></div>
        </Section>
      )}
      <p className="card__fine">Hermes profile: <code>{agent.profile}</code> (fixed when the agent was created).</p>
    </div>
  );
}

function PersonalityTab({ agent }: { agent: Agent }) {
  const soul = useLoad(() => api.get<{ text: string }>(`/agents/${agent.id}/soul`), [agent.id]);
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const value = text ?? soul.data?.text ?? '';
  const save = () => act.run(async () => { const r = await api.put<{ text: string }>(`/agents/${agent.id}/soul`, { text: value }); soul.setData(r); setText(null); setSaved(true); setTimeout(() => setSaved(false), 2000); });
  return (
    <Async state={soul}>{() => (
      <div className="form">
        <p className="muted">These are {agent.name}'s standing instructions and personality: the SOUL file that Hermes loads at the start of every conversation. Facts about you belong in Memory instead, so they are not kept in two places.</p>
        <textarea className="text-input text-area text-area--tall" value={value} onChange={(e) => setText(e.target.value)} spellCheck aria-label="Personality and instructions" />
        <div className="form__row"><Button variant="primary" busy={act.busy} disabled={text === null || !value.trim()} onClick={save}>Save</Button>{saved && <span className="saved">Saved. It applies from the next message.</span>}</div>
      </div>
    )}</Async>
  );
}

function ModelTab({ agent }: { agent: Agent }) {
  const [choice, setChoice] = useState<ModelChoice>({ provider: agent.provider, model: agent.model, effort: agent.effort });
  const [check, setCheck] = useState<{ ok: boolean; warning?: string; error?: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const [auto, setAuto] = useState(!!agent.autoModel);
  const switchAuto = (on: boolean) => act.run(async () => { await patchAgent(agent.id, { autoModel: on }); setAuto(on); });
  const dirty = choice.provider !== agent.provider || choice.model !== agent.model || choice.effort !== agent.effort;
  useEffect(() => { setCheck(null); }, [choice.provider, choice.model]);
  const save = () => act.run(async () => {
    const v = await api.post<{ ok: boolean; warning?: string; error?: string }>(`/agents/${agent.id}/models/validate`, { provider: choice.provider, model: choice.model });
    setCheck(v);
    if (!v.ok) return;
    await patchAgent(agent.id, { provider: choice.provider, model: choice.model, effort: (choice.effort || 'medium') as Effort, autoModel: false });
    setSaved(true); setTimeout(() => setSaved(false), 2500);
  });
  return (
    <div className="form">
      <label className="check"><input type="checkbox" checked={auto} disabled={act.busy || (auto && !agent.model)} onChange={(e) => void switchAuto(e.target.checked)} /> Let Kanto choose the model for each message</label>
      <p className="muted">{auto ? `Kanto picks from your linked providers by what the task needs, what is left of each allowance and what it costs. ${agent.model ? 'Untick to fix one model.' : 'To fix one model instead, choose it below.'}` : `${agent.name} always uses the model below.`} Voice calls use xAI for speech only and never change this.</p>
      {agent.status === 'needs_model' && <Notice tone="warn">{agent.statusDetail ?? `${agent.name} cannot answer until a provider is signed in and a model is chosen.`}</Notice>}
      {(!auto || !agent.model) && <>
      <ModelPicker agentId={agent.id} value={choice} onChange={setChoice}>
        {({ provider, data, reload }) => (
          <>
            {provider && !provider.authenticated && <ProviderSetup key={provider.slug} agent={agent} provider={provider} onDone={reload} />}
            {choice.provider === 'custom' && <CustomEndpoint agent={agent} current={data.customBaseUrl} hasKey={!!data.hasCustomKey} onDone={reload} />}
          </>
        )}
      </ModelPicker>
      {check?.error && <Notice tone="error">{check.error}</Notice>}
      {check?.warning && <Notice tone="warn">{check.warning}</Notice>}
      <div className="form__row"><Button variant="primary" busy={act.busy} disabled={(!dirty && !auto) || !choice.provider || !choice.model} onClick={save}>Check and save</Button>{saved && <span className="saved">Saved. New messages use {choice.model}.</span>}</div>
      </>}
    </div>
  );
}

const OAUTH_SLUGS = new Set(['antigravity', 'openai-codex', 'nous', 'xai-oauth', 'minimax-oauth', 'qwen-oauth']);

/** Getting a provider signed in. Keys go to the Keychain; OAuth providers sign in directly with a one-time code. */
function ProviderSetup({ agent, provider, onDone }: { agent: Agent; provider: ProviderOption; onDone: () => void }) {
  const [key, setKey] = useState('');
  const [scope, setScope] = useState<'shared' | 'agent'>('shared');
  const [error, setError] = useState<string | null>(null);
  const [flow, setFlow] = useState<ModelProviderOAuthFlow | null>(null);
  const [oauthCode, setOAuthCode] = useState('');
  const [copied, setCopied] = useState(false);
  const act = useAction();

  useEffect(() => {
    if (!flow || (flow.status !== 'starting' && flow.status !== 'waiting')) return;
    let alive = true;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.get<{ flow: ModelProviderOAuthFlow | null }>(`/model-providers/${encodeURIComponent(provider.slug)}/oauth/status`);
        if (!alive) return;
        if (res.flow) {
          setFlow(res.flow);
          if (res.flow.status === 'succeeded') onDone();
        }
      } catch { /* retry */ }
    }, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [flow?.id, flow?.status, provider.slug, onDone]);

  if (provider.access === 'unsupported') return <Notice tone="warn">{provider.name} is listed by Hermes but cannot be used here. {provider.setupHint ?? ''}</Notice>;
  if (provider.authType === 'api_key' && provider.keyEnv) {
    const save = () => act.run(async () => { setError(null); await api.put('/vault/env', { name: provider.keyEnv, scope: scope === 'shared' ? 'shared' : agent.profile, value: key.trim() }); setKey(''); onDone(); }, (msg) => setError(msg));
    return (
      <div className="setup-box">
        <b>{provider.name} needs an API key</b>
        <p>Paste a key from your {provider.name} account. It is stored in the macOS Keychain and handed to Hermes only when this agent runs; it is never shown again, and never put in prompts, chat or memory. API keys are billed per use by {provider.name}, separately from any chat subscription you may have.</p>
        <div className="row"><input className="text-input" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={provider.keyEnv} autoComplete="off" spellCheck={false} />
          <Choices value={scope} onChange={(e) => setScope(e.target.value as 'shared' | 'agent')} aria-label="Who may use this key"><option value="shared">All agents</option><option value="agent">Only {agent.name}</option></Choices></div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button size="sm" variant="primary" busy={act.busy} disabled={key.trim().length < 8} onClick={save}>Store key & load models</Button>
          {provider.docsUrl && (
            <a className="link-btn" href={provider.docsUrl} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={12} /> Get API key
            </a>
          )}
        </div>
      </div>
    );
  }
  const canInAppOAuth = OAUTH_SLUGS.has(provider.slug);
  const startOAuth = () => act.run(async () => {
    setError(null);
    setOAuthCode('');
    const next = await api.post<ModelProviderOAuthFlow>(`/model-providers/${encodeURIComponent(provider.slug)}/oauth/start`, { profile: agent.profile });
    setFlow(next);
    if (next.status === 'succeeded') onDone();
  }, (msg) => setError(msg));
  const submitOAuthCode = () => act.run(async () => {
    setError(null);
    const next = await api.post<ModelProviderOAuthFlow>(`/model-providers/${encodeURIComponent(provider.slug)}/oauth/code`, { code: oauthCode.trim() });
    setFlow(next);
    setOAuthCode('');
    if (next.status === 'succeeded') onDone();
  }, (msg) => setError(msg));
  const cancelOAuth = () => act.run(async () => {
    setOAuthCode('');
    await api.post(`/model-providers/${encodeURIComponent(provider.slug)}/oauth/cancel`, {});
    setFlow(null);
  });
  const copyCode = async (code: string) => {
    try { await navigator.clipboard.writeText(code); setCopied(true); window.setTimeout(() => setCopied(false), 2000); } catch { /* ignore */ }
  };

  return (
    <div className="setup-box">
      <b>{provider.name} needs you to sign in</b>
      <p>{canInAppOAuth ? `Sign in directly with ${provider.name} using a one-time code, or manage all providers in Settings → Models & AI.` : 'This provider is signed in from Terminal on the Mac.'}</p>
      {canInAppOAuth && (!flow || flow.status === 'failed' || flow.status === 'cancelled') && (
        <div className="row" style={{ gap: 8, marginBottom: 8 }}>
          <Button size="sm" variant="primary" busy={act.busy} onClick={startOAuth}>
            <LogIn size={12} /> {flow?.status === 'failed' ? 'Try sign-in again' : `Sign in to ${provider.name}`}
          </Button>
          <Button size="sm" onClick={onDone}>Check again</Button>
        </div>
      )}
      {flow && (flow.status === 'starting' || flow.status === 'waiting') && (
        <div className="stack" style={{ gap: 8, marginBottom: 8 }}>
          {flow.message && <p style={{ margin: 0 }}>{flow.message}</p>}
          {flow.userCode && (
            <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <code style={{ fontSize: 15, fontWeight: 700, letterSpacing: '0.08em', padding: '5px 9px', border: '1px solid var(--border)' }}>{flow.userCode}</code>
              <Button size="sm" onClick={() => copyCode(flow.userCode!)}>{copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy code</>}</Button>
            </div>
          )}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {flow.verificationUrl && <a className="btn btn--primary btn--sm" href={flow.verificationUrl} target="_blank" rel="noreferrer noopener"><ExternalLink size={12} /> Open sign-in page</a>}
            <Button size="sm" variant="ghost" busy={act.busy} onClick={cancelOAuth}>Cancel</Button>
          </div>
          {flow.requiresCodeInput && flow.status === 'waiting' && (
            <div className="inline-form" style={{ flexWrap: 'wrap' }}>
              <input className="text-input" value={oauthCode} onChange={(e) => setOAuthCode(e.target.value)} placeholder="Paste authorization code or callback URL…" autoComplete="off" spellCheck={false} />
              <Button size="sm" variant="primary" busy={act.busy} disabled={!oauthCode.trim()} onClick={submitOAuthCode}>Complete sign-in</Button>
            </div>
          )}
        </div>
      )}
      {flow?.status === 'failed' && flow.message && <Notice tone="error">{flow.message}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {!canInAppOAuth && provider.setupHint && <pre className="code">{provider.setupHint}</pre>}
      {!canInAppOAuth && <Button size="sm" onClick={onDone}>I have signed in, check again</Button>}
    </div>
  );
}

function CustomEndpoint({ agent, current, hasKey, onDone }: { agent: Agent; current: string | null; hasKey: boolean; onDone: () => void }) {
  const [url, setUrl] = useState(current ?? '');
  const [key, setKey] = useState('');
  useEffect(() => { setUrl(current ?? ''); }, [current]);
  const act = useAction();
  const send = (p: Record<string, unknown>) => act.run(async () => { await patchAgent(agent.id, p); setKey(''); onDone(); });
  return (
    <>
      <Field label="Address of your own model server" hint="An OpenAI-compatible endpoint, for example a local server on this Mac. Requests go only to this address.">
        <input className="text-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:11434/v1" spellCheck={false} />
      </Field>
      <Field label="Key (optional)" hint={`Only if your server asks for one. It is stored securely, for ${agent.name} only, and removed if you change to a server on another computer.`}>
        <input className="text-input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={hasKey ? 'A key is saved. Enter a new one to replace it.' : 'No key saved'} spellCheck={false} />
      </Field>
      <div className="form__row">
        <Button size="sm" busy={act.busy} disabled={url.trim() === (current ?? '') && !key.trim()} onClick={() => send({ customBaseUrl: url.trim() || null, ...(key.trim() ? { customApiKey: key.trim() } : {}) })}>Save server & load models</Button>
        {hasKey && <ConfirmButton variant="ghost" confirm="Remove key" busy={act.busy} onConfirm={() => send({ customApiKey: null })}>Remove key</ConfirmButton>}
      </div>
    </>
  );
}

function VoiceTab({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const opts = useLoad<VoiceOptions>(() => voiceApi.options(), [], ['connections']);
  const [note, setNote] = useState<{ tone: 'error' | 'warn'; text: string } | null>(null);
  const act = useAction();
  const preview = useAction();
  const set = (p: Record<string, unknown>) => act.run(() => patchAgent(agent.id, p));
  const play = () => preview.run(async () => { setNote(null); await previewVoice({ agentId: agent.id }); }, (msg, e) => setNote({ tone: e instanceof ApiError && e.status === 424 ? 'warn' : 'error', text: msg }));
  const voiceProvider = (id: string) => id?.toLowerCase().startsWith('openai:') ? 'openai' : 'xai';
  const chosen = voiceProvider(agent.voice);
  return (
    <Async state={opts}>{(o) => { const chosenMissing = !!o.providers && !o.providers.find((p) => p.id === chosen)?.configured; return (
      <div className="form">
        <p className="muted">Calls, voice memos and samples speak in the voice you pick here, with xAI (Grok) or OpenAI. The voice only speaks and listens: anything you ask for is handed to {agent.name} and done with its usual model, tools and permissions.</p>
        {!o.configured && <Notice tone="warn" action={<Button size="sm" onClick={() => { onClose(); useStore.getState().setView('settings', 'platform'); }}>Open Platform</Button>}>Voice is not set up. Add an xAI or OpenAI key under Settings → Platform to make calls. You can still choose a voice now.</Notice>}
        {o.configured && chosenMissing && <Notice tone="warn">{providerName(chosen)} has no key yet, so {agent.name} will use {providerName(chosen === 'openai' ? 'xai' : 'openai')}'s default voice until you add one.</Notice>}
        {o.configured && !o.voicesLive && o.providers?.find((p) => p.id === 'xai')?.configured && <Notice>xAI's voice list could not be fetched, so a standard list is shown.</Notice>}
        <Field label="Voice"><Choices icon={(id) => providerIcon(voiceProvider(id))} value={agent.voice} onChange={(e) => set({ voice: e.target.value })}>{!o.voices.some((v) => v.id === agent.voice) && <option value={agent.voice}>{voiceLabel(agent.voice)}</option>}{o.voices.map((v) => <option key={v.id} value={v.id}>{v.name}{v.gender ? ` (${v.gender})` : ''} · {providerName(v.provider ?? 'xai')}</option>)}</Choices></Field>
        <Field label="Speaking speed"><Choices value={String(agent.voiceSpeed)} onChange={(e) => set({ voiceSpeed: Number(e.target.value) })}>{o.speeds.map((s) => <option key={s} value={String(s)}>{s === 1 ? 'Normal' : `${s}×`}</option>)}</Choices></Field>
        <Field label="Language"><Choices value={agent.voiceLanguage || 'auto'} onChange={(e) => set({ voiceLanguage: e.target.value })}>{o.languages.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}</Choices></Field>
        <div className="form__row"><Button icon={<Play size={14} />} busy={preview.busy} disabled={!o.configured} onClick={play}>Hear a sample</Button></div>
        {note && <Notice tone={note.tone}>{note.text}</Notice>}
      </div>
    ); }}</Async>
  );
}

function SkillsTab({ agent }: { agent: Agent }) {
  const skills = useLoad(() => api.get<SkillInfo[]>(`/agents/${agent.id}/skills`), [agent.id], ['skills']);
  const [open, setOpen] = useState<{ name: string; text: string } | null>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<string | null>(null);
  const [ref, setRef] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const act = useAction();
  const toggle = (s: SkillInfo, enabled: boolean) => act.run(async () => { skills.setData(await api.post<SkillInfo[]>(`/agents/${agent.id}/skills/toggle`, { name: s.name, enabled })); });
  const read = (s: SkillInfo) => act.run(async () => { if (open?.name === s.name) return setOpen(null); const r = await api.get<{ text: string }>(`/agents/${agent.id}/skills/read?path=${encodeURIComponent(s.path ?? '')}`); setOpen({ name: s.name, text: r.text }); });
  const search = () => act.run(async () => { setFound((await api.get<{ output: string }>(`/agents/${agent.id}/skills/search?q=${encodeURIComponent(q)}`)).output || 'Nothing found.'); });
  const install = () => act.run(async () => {
    const r = await api.post<{ ok: boolean; output: string }>(`/agents/${agent.id}/skills/install`, { ref: ref.trim(), confirm: true });
    setMsg({ tone: r.ok ? 'ok' : 'error', text: r.ok ? 'Installed. It is available from the next message.' : r.output.slice(-400) });
    if (r.ok) { setRef(''); skills.reload(); }
  }, (m) => setMsg({ tone: 'error', text: m }));
  return (
    <div className="form">
      <p className="muted">Skills are instructions Hermes can load when a task calls for them. {agent.name} only sees the ones switched on here.</p>
      <Async state={skills}>{(list) => list.length === 0 ? <p className="muted">Hermes reports no skills for this agent.</p> : (
        <ul className="skills">
          {list.map((s) => (
            <li key={s.name} className="skill">
              <div className="skill__top">
                <button type="button" className="skill__name" onClick={() => read(s)} disabled={!s.path} title={s.path ? 'Read this skill' : undefined}>{s.name}</button>
                <Badge>{s.source === 'bundled' ? 'Built in' : s.source === 'installed' ? 'Installed' : 'Written by the agent'}</Badge>
                {s.category && <span className="skill__cat">{s.category}</span>}
                <Toggle label={`Enable ${s.name}`} checked={s.enabled} onChange={(v) => toggle(s, v)} disabled={act.busy} />
              </div>
              <div className="skill__desc">{s.description}</div>
              {(s.requiresEnv.length > 0 || s.requiresToolsets.length > 0) && <div className="skill__needs">Needs: {[...s.requiresToolsets, ...s.requiresEnv].join(', ')}</div>}
              {open?.name === s.name && <pre className="code code--tall">{open.text}</pre>}
            </li>
          ))}
        </ul>
      )}</Async>
      <Section title="Add a skill" hint="Skills from the Hermes hub are written by other people. Read one before installing it; installing adds its instructions to this agent.">
        <div className="row"><input className="text-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the skill hub" onKeyDown={(e) => { if (e.key === 'Enter') void search(); }} /><Button size="sm" busy={act.busy} disabled={q.trim().length < 2} onClick={search}>Search</Button></div>
        {found && <pre className="code code--tall">{found}</pre>}
        <div className="row"><input className="text-input" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Skill name or reference from the search" spellCheck={false} /><ConfirmButton confirm="Install this third-party skill" busy={act.busy} disabled={!ref.trim()} onConfirm={install}>Install</ConfirmButton></div>
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      </Section>
    </div>
  );
}

interface Toolsets { enabled: string[]; base: string[]; local: string[]; optional: string[]; available: any[]; error: string | null }
const TOOLSET_NOTES: Record<string, string> = {
  web: 'Search and read web pages', skills: 'Load skills when a task needs them', todo: 'Keep a working checklist', memory: "Hermes's own memory notes", session_search: 'Search its past conversations',
  delegation: 'Start temporary helpers for parts of a task', cronjob: 'Schedule routines', vision: 'Look at images', kano: 'Kanto Bot tools: cards, documents, tasks, other agents, the computer, connected apps',
  terminal: 'Run commands (local execution only)', file: 'Read and write files (local execution only)', code_execution: 'Run code (local execution only)',
  x_search: 'Search X through xAI (needs an xAI key; billed by xAI)', image_gen: 'Create images', tts: 'Turn text into speech', browser: "Hermes's own browser automation",
};

function AccessTab({ agent }: { agent: Agent }) {
  const sets = useLoad(() => api.get<Toolsets>(`/agents/${agent.id}/toolsets`), [agent.id, agent.execTarget]);
  const [confirmLocal, setConfirmLocal] = useState<false | 'host' | 'local'>(false);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const setTarget = (execTarget: Agent['execTarget'], confirmed = false) => act.run(async () => {
    setError(null);
    if ((execTarget === 'host' || execTarget === 'local') && !confirmed) { setConfirmLocal(execTarget); return; }
    await patchAgent(agent.id, { execTarget, ...(confirmed ? { confirmLocal: true } : {}) });
    setConfirmLocal(false);
  }, (msg) => setError(msg));
  const toggle = (name: string, on: boolean, cur: string[]) => act.run(async () => { await patchAgent(agent.id, { toolsets: on ? [...new Set([...cur, name])] : cur.filter((t) => t !== name) }); sets.reload(); }, (msg) => setError(errorText(msg)));
  return (
    <div className="form">
      <Section title="Where it works" hint="Running Kanto Bot on your Mac does not give agents the run of your Mac. By default, commands, files and the desktop are on the agents' own separate computer.">
        <div className="choices" role="radiogroup" aria-label="Where it works">
          {([['remote', 'The agents\' computer', 'Its own desktop and folder on the separate Linux computer. Recommended.'], ['local', 'A folder on this Mac', 'Commands and files inside its own workspace folder here. No desktop control.'], ['host', 'Host Mac and desktop', 'Use files, commands and the actual desktop on the Mac running Kanto. The separate Linux computer stays available.'], ['none', 'Nowhere', 'Chat, web and connected apps only: no commands or files.']] as const).map(([v, t, d]) => (
            <button key={v} type="button" role="radio" aria-checked={agent.execTarget === v} className={`choice${agent.execTarget === v ? ' is-on' : ''}`} onClick={() => agent.execTarget !== v && setTarget(v)} disabled={act.busy}><b>{t}</b><span>{d}</span></button>
          ))}
        </div>
        {confirmLocal && (
          <Notice tone="warn" action={<span className="confirm"><Button size="sm" variant="danger" busy={act.busy} onClick={() => setTarget(confirmLocal, true)}>Allow on this Mac</Button><Button size="sm" variant="ghost" onClick={() => setConfirmLocal(false)}>Cancel</Button></span>}>
            {confirmLocal === 'host' ? `Allow ${agent.name} to work with files, commands and the logged-in desktop on the host Mac?` : <>This lets {agent.name} run commands and change files on this Mac, as your user account, starting in its own workspace folder. File tools are kept to that folder, but a shell command is not a sandbox: it can reach anything your account can. Hermes still asks before commands it recognises as dangerous.</>}
          </Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </Section>
      <Section title="Tool groups" hint="What this agent may use, enforced by Hermes. Individual actions can be limited further under Settings → Permissions.">
        <Async state={sets}>{(t) => (
          <>
            {t.error && <Notice tone="warn">Hermes could not list its tool groups just now ({t.error}). The switches still apply.</Notice>}
            <ul className="toolsets">
              {[...t.base, ...t.optional, ...t.local].map((name) => {
                const local = t.local.includes(name);
                return (
                  <li key={name} className="setting">
                    <div><b>{name}</b><p>{TOOLSET_NOTES[name] ?? 'A Hermes tool group'}{local ? '. Switched on and off with local execution above.' : ''}</p></div>
                    <Toggle label={name} checked={t.enabled.includes(name)} disabled={local || name === 'kano' || act.busy} onChange={(on) => toggle(name, on, t.enabled)} />
                  </li>
                );
              })}
            </ul>
          </>
        )}</Async>
        <div className="form__row"><Button size="sm" busy={act.busy} onClick={() => act.run(async () => { await api.post(`/agents/${agent.id}/reprovision`); useStore.getState().notify(`${agent.name}'s Hermes profile was rewritten from these settings.`); })}>Rewrite Hermes profile</Button><span className="card__fine">Use this if the agent seems out of step with its settings.</span></div>
      </Section>
    </div>
  );
}
