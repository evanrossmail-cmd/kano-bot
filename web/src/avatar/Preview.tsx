import { useEffect, useState } from 'react';
import type { AvatarShape } from '@shared/types';
import { Avatar, type AvatarMood } from './Avatar';

const STATES: AvatarMood[] = ['idle', 'working', 'researching', 'computer', 'writing', 'listening', 'speaking', 'waiting', 'success', 'error', 'offline'];
const SHAPES: AvatarShape[] = ['orb', 'pebble', 'drop', 'bloom', 'shield', 'spark', 'cloud', 'gem', 'leaf', 'tile', 'moon', 'peak'];
const COLORS = ['rose', 'moss', 'slate', 'coral', 'amber', 'clay'];

/** Development only. No application store, account, tools, or service outcomes
 * are modified here. Explicit fixtures exercise the real renderer. */
export function AvatarPreview() {
  const [mood, setMood] = useState<AvatarMood>('idle');
  const [shape, setShape] = useState<AvatarShape>('tile');
  const [tour, setTour] = useState(false);
  useEffect(() => {
    if (!tour) return;
    let i = 0; setMood(STATES[i]);
    const t = setInterval(() => { if (++i === STATES.length) { setTour(false); clearInterval(t); } else setMood(STATES[i]); }, 2200);
    return () => clearInterval(t);
  }, [tour]);
  return <div style={{ height: '100%', overflow: 'auto', padding: 28 }}>
    <div style={{ maxWidth: 1000, margin: '0 auto', display: 'grid', gap: 22 }}>
      <div className="note is-warn"><strong>DEVELOPMENT PREVIEW — simulated activity events</strong></div>
      <h1>Agent expressions & interactions</h1>
      <p className="muted">No task is running. No account is connected. The production app derives these states from Hermes and actual voice activity.</p>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <button className="btn btn--secondary" onClick={() => setTour(!tour)}>{tour ? 'Stop tour' : 'Play state tour'}</button>
        <button className="btn btn--secondary" onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; }}>Switch theme</button>
      </div>
      <section style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-around', gap: 20, padding: '28px 20px', background: 'var(--surface-panel)', borderRadius: 22, boxShadow: 'var(--shadow-raised)' }}>
        <div style={{ display: 'grid', justifyItems: 'center', gap: 18 }}><Avatar shape={shape} color="rose" size={144} mood={mood} motion="full" grounded /><strong style={{ textTransform: 'capitalize' }}>{mood}</strong></div>
        <div style={{ display: 'grid', justifyItems: 'center', gap: 22 }}><button className="pill" aria-label="Preview avatar interaction"><Avatar shape={shape} color="rose" size={28} motion="header" />Kanto</button><Avatar shape={shape} color="rose" size={56} mood={mood} motion="quiet" /><span className="muted">Same state · quieter small portraits</span></div>
      </section>
      <div role="group" aria-label="Preview activity" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{STATES.map((m) => <button key={m} className={`btn ${m === mood ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={m === mood} onClick={() => { setTour(false); setMood(m); }}>{m}</button>)}</div>
      <div role="group" aria-label="Agent identities" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>{SHAPES.map((s,i) => <button key={s} className="btn btn--secondary" aria-label={`Shape ${s}`} aria-pressed={shape === s} style={{ flexDirection: 'column', height: 'auto', gap: 8, padding: 12, minWidth: 90 }} onClick={() => setShape(s)}><Avatar shape={s} color={COLORS[i % COLORS.length]} size={48} mood={mood} motion="quiet" />{s}</button>)}</div>
      <p className="muted">Reduce motion in system settings to stop gestures. Hidden portraits pause. The identity silhouettes stay unchanged in every state.</p>
    </div>
  </div>;
}
