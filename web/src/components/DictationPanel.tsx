// While you dictate, the message row becomes a timer and sound wave, with Cancel, Send and Edit above it.
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, SquarePen, X } from 'lucide-react';
import type { DictationChoice, DictationSample, DictationState } from '../voice/dictation';
import { Spinner } from './ui';

const CHOICES: { id: DictationChoice; label: string; Icon: typeof X }[] = [
  { id: 'cancel', label: 'Cancel dictation', Icon: X },
  { id: 'send', label: 'Send dictation', Icon: ArrowUp },
  { id: 'edit', label: 'Edit before sending', Icon: SquarePen },
];
const PITCH = 7, SIDE = 3, HEIGHT = 26;

export function DictationPanel({ state, hot, sample, onChoose }: { state: DictationState; hot: DictationChoice | null; sample: () => DictationSample | null; onChoose: (c: DictationChoice) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (state !== 'recording') return;
    const levels: number[] = [];
    const tick = () => {
      const now = sample();
      const el = canvas.current;
      const g = el?.getContext('2d');
      if (!now || !el || !g) return;
      levels.unshift(now.level);
      setSeconds(Math.floor(now.seconds));
      const width = el.clientWidth, scale = window.devicePixelRatio || 1;
      levels.length = Math.min(levels.length, Math.ceil(width / PITCH));
      el.width = width * scale; el.height = HEIGHT * scale;
      g.scale(scale, scale);
      g.fillStyle = getComputedStyle(el).color;
      for (let i = 0; i < Math.floor(width / PITCH); i++) {
        const level = levels[i] ?? 0;
        const h = SIDE + (HEIGHT - SIDE) * level;
        g.globalAlpha = level > 0.08 ? 0.85 : 0.4;
        g.fillRect(width - i * PITCH - SIDE, (HEIGHT - h) / 2, SIDE, h);
      }
    };
    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [state, sample]);

  return (
    <>
      {state !== 'transcribing' && (
        <div className="dictation__choices" role="group" aria-label="Dictation">
          {CHOICES.map(({ id, label, Icon }) => (
            <button key={id} type="button" data-dictation={id} className={`dictation__choice is-${id}${hot === id ? ' is-hot' : ''}`} aria-label={label} title={label} disabled={state === 'opening' && id !== 'cancel'} onClick={() => onChoose(id)}><Icon size={18} /></button>
          ))}
        </div>
      )}
      <div className={`dictation${state === 'transcribing' ? ' is-transcribing' : ''}`} role="status" aria-label={state === 'transcribing' ? 'Turning your words into text' : 'Recording'}>
        <span className="dictation__time" aria-hidden>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
        <canvas ref={canvas} className="dictation__wave" aria-hidden />
        {state === 'transcribing' && <Spinner size={14} />}
      </div>
    </>
  );
}
