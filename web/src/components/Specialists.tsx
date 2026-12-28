import { useState } from 'react';
import { BookOpen, Check, Sparkles } from 'lucide-react';
import type { Agent } from '@shared/types';
import { AGENT_PRESETS, PRESET_GROUPS, presetsByIds, type AgentPreset } from '@shared/presets';
import { Avatar } from '../avatar/Avatar';
import { api, errorText } from '../lib/api';
import { palette } from '../lib/colors';
import { useAction } from '../lib/hooks';
import { useStore } from '../store';
import { Button, Notice, Section } from './ui';

/** "Coder", "Coder and Teacher", "Coder, Teacher and Chef". */
export const specialistNames = (list: AgentPreset[]) => new Intl.ListFormat('en-GB').format(list.map((p) => p.label));

/** Every specialist, in groups, each with its own character. Picks any number; the first one picked is the main one. */
export function SpecialistGallery({ value, onChange, blank }: { value: string[]; onChange: (ids: string[]) => void; blank?: { label: string; summary: string; onPick: () => void } }) {
  return (
    <div className="specialists" role="group" aria-label="Specialists">
      {blank && (
        <button type="button" aria-pressed={!value.length} className={`specialist${!value.length ? ' is-on' : ''}`} onClick={blank.onPick}>
          <span className="specialist__blank" aria-hidden="true" />
          <span className="specialist__text"><b>{blank.label}</b><span>{blank.summary}</span></span>
        </button>
      )}
      {PRESET_GROUPS.map((group) => (
        <div key={group} className="specialists__group" role="group" aria-label={group}>
          <div className="specialists__title" aria-hidden="true">{group}</div>
          <div className="specialists__grid">
            {AGENT_PRESETS.filter((p) => p.group === group).map((p) => {
              const on = value.includes(p.id);
              return (
                <button key={p.id} type="button" role="checkbox" aria-checked={on} className={`specialist${on ? ' is-on' : ''}`} style={{ '--agent-fill': palette(p.avatarColor).fill } as React.CSSProperties} onClick={() => onChange(on ? value.filter((id) => id !== p.id) : [...value, p.id])}>
                  <span aria-hidden="true"><Avatar shape={p.avatarShape} color={p.avatarColor} size={34} motion="hover" /></span>
                  <span className="specialist__text"><b>{p.label}</b><span>{p.summary}</span></span>
                  {on && <Check className="specialist__check" size={16} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** What choosing these specialists gives an agent. */
export function SpecialistDetail({ presets }: { presets: AgentPreset[] }) {
  const several = presets.length > 1;
  const books = presets.filter((p) => p.handbook).length;
  const tools = [...new Set(presets.flatMap((p) => p.extraToolsets))].map((t) => TOOLS[t] ?? t);
  return (
    <div className="specialist-detail">
      <ul>{presets.length > 4 ? <li><Check size={14} aria-hidden="true" /><b>{specialistNames(presets)}</b></li> : several
        ? presets.map((p) => <li key={p.id}><Check size={14} aria-hidden="true" /><span><b>{p.label}</b><span className="specialist-detail__about">: {p.summary}</span></span></li>)
        : presets.flatMap((p) => p.goodAt).map((g) => <li key={g}><Check size={14} aria-hidden="true" />{g}</li>)}</ul>
      {books > 0 && <p><BookOpen size={14} aria-hidden="true" />{several ? 'It works out which one you need, and reads that handbook first. You can read and edit them under Skills.' : 'Comes with a handbook it reads before this kind of work. You can read and edit it under Skills.'}</p>}
      {tools.length > 0 && <p><Sparkles size={14} aria-hidden="true" />Also turns on {new Intl.ListFormat('en-GB').format(tools)}.</p>}
    </div>
  );
}
const TOOLS: Record<string, string> = { browser: 'its own web browser', image_gen: 'making images', tts: 'reading aloud', x_search: 'searching X' };

/** Set an agent that already exists up as one or more specialists, change which, or take the setup away. */
export function SpecialistSection({ agent, onApplied }: { agent: Agent; onApplied?: (next: Agent) => void }) {
  const current = presetsByIds(agent.specialists);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const act = useAction();
  const presets = presetsByIds(picked);
  const wantMac = agent.execTarget === 'local' || agent.execTarget === 'host' ? [] : presets.filter((p) => p.execTarget === 'local');
  const same = picked.join() === current.map((p) => p.id).join();
  const apply = (allowLocal = false) => act.run(async () => {
    const a = await api.put<Agent>(`/agents/${agent.id}/specialists`, { specialists: picked, ...(allowLocal ? { allowLocal: true } : {}) });
    useStore.setState((s) => ({ agents: s.agents.map((x) => (x.id === a.id ? a : x)) }));
    onApplied?.(a);
    setOpen(false); setError(null);
    setDone(picked.length ? `${a.name} is set up. It applies from the next message.` : `${a.name} no longer has a specialist setup.`);
  }, (msg) => setError(errorText(msg)));
  const start = () => { setPicked(current.map((p) => p.id)); setDone(null); setOpen(true); };
  return (
    <Section title="Specialists" hint={open ? `Choose what ${agent.name} should be an expert in: one, or as many as you like. Its name, look, chats, memory and anything you wrote yourself stay as they are.` : undefined}>
      {!open && (
        <div className="setting specialist-now">
          {current.length > 0 && <span aria-hidden="true">{current.map((p) => <Avatar key={p.id} shape={p.avatarShape} color={p.avatarColor} size={34} />)}</span>}
          <div>
            <b>{current.length ? specialistNames(current) : 'None yet'}</b>
            <p>{current.length > 1 ? `${agent.name} works out which one each message needs.` : current[0]?.summary ?? `Give ${agent.name} expert knowledge, working habits and the right tools for one or more kinds of work.`}</p>
          </div>
          <Button size="sm" onClick={start}>{current.length ? 'Change' : 'Choose specialists'}</Button>
        </div>
      )}
      {done && !open && <p className="saved">{done}</p>}
      {open && (
        <>
          <SpecialistGallery value={picked} onChange={setPicked} />
          <div className="specialist-apply">
            {presets.length ? <SpecialistDetail presets={presets} /> : <p className="muted">{current.length ? `With none chosen, ${agent.name} goes back to being a general agent.` : 'Choose one or more to see what they are good at.'}</p>}
            {wantMac.length > 0 && <Notice>{specialistNames(wantMac)} {wantMac.length > 1 ? 'work' : 'works'} best when {agent.name} can run commands on the Mac running Kanto. They start in {agent.name}'s own workspace folder, and its file tools stay inside that folder. {agent.name} does not have this now.</Notice>}
            <div className="form__row">
              {wantMac.length > 0 ? (
                <>
                  <Button variant="primary" busy={act.busy} onClick={() => void apply(true)}>Set up and allow Mac commands</Button>
                  <Button busy={act.busy} onClick={() => void apply()}>Set up without</Button>
                </>
              ) : presets.length ? <Button variant="primary" busy={act.busy} onClick={() => void apply()}>{same ? 'Set up again' : 'Set up'}</Button>
                : current.length > 0 && <Button variant="primary" busy={act.busy} onClick={() => void apply()}>{current.length > 2 ? `Remove all ${current.length}` : `Remove ${specialistNames(current)}`}</Button>}
              <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            </div>
          </div>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Section>
  );
}
