// Composer dictation: tap the mic to record hands-free, or hold it and slide onto Cancel, Send or Edit.
// Records with MediaRecorder and transcribes through the server's STT proxy.
import { useCallback, useEffect, useRef, useState } from 'react';
import { voiceApi } from './api';
import { createAudioContext, micErrorMessage, openMic } from './audio';

/** `opening`: waiting for the microphone or its permission prompt; only Cancel works until it is live. */
export type DictationState = 'idle' | 'opening' | 'recording' | 'transcribing';
export type DictationChoice = 'cancel' | 'send' | 'edit';
export interface DictationSample { level: number; seconds: number }

const MAX_MS = 120_000;
const MIN_MS = 300;
/** Peaks below this (about -45 dB) are silence or room hiss. */
const QUIET = 0.0056;
const UNHEARD = 'Kanto didn’t catch that. Try again.';

function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  for (const m of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4']) if (MediaRecorder.isTypeSupported?.(m)) return m;
  return undefined;
}

/** Loudness for the wave. If the browser will not run it, recording still works and the wave stays flat. */
class Meter {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private buf = new Float32Array(2048);
  loudest = 0;
  constructor(stream: MediaStream) {
    try {
      this.ctx = createAudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = this.buf.length;
      this.ctx.createMediaStreamSource(stream).connect(this.analyser);
    } catch { this.analyser = null; }
  }
  get running() { return !!this.analyser && this.ctx?.state === 'running'; }
  level(): number {
    if (!this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const s of this.buf) { sum += s * s; this.loudest = Math.max(this.loudest, Math.abs(s)); }
    const db = 20 * Math.log10(Math.sqrt(sum / this.buf.length) || 1e-9);
    return Math.max(0, Math.min(1, (db + 50) / 40));
  }
  close() { void this.ctx?.close().catch(() => {}); this.ctx = null; this.analyser = null; }
}

interface Recording { mr: MediaRecorder; stream: MediaStream; meter: Meter; chunks: Blob[]; startedAt: number; endedAt: number; choice: DictationChoice; timer: ReturnType<typeof setTimeout> }

/** The choice under a finger that is still holding the mic. */
function choiceAt(e: React.PointerEvent): DictationChoice | null {
  const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-dictation]');
  return (el?.dataset.dictation as DictationChoice | undefined) ?? null;
}

export function useDictation(onText: (text: string, send: boolean) => void, onError: (msg: string) => void, language?: string) {
  const [state, setState] = useState<DictationState>('idle');
  const [hot, setHot] = useState<DictationChoice | null>(null);
  const rec = useRef<Recording | null>(null);
  const busy = useRef(false);
  const opening = useRef<{ cancelled: boolean } | null>(null);
  const holding = useRef(false);
  const cb = useRef({ onText, onError, language });
  cb.current = { onText, onError, language };

  const finish = useCallback((choice: DictationChoice) => {
    if (choice === 'cancel' && opening.current) {
      opening.current.cancelled = true;
      opening.current = null;
      busy.current = false;
      setHot(null);
      setState('idle');
      return;
    }
    const r = rec.current;
    if (!r || r.mr.state === 'inactive') return;
    r.choice = choice;
    r.endedAt = Date.now();
    clearTimeout(r.timer);
    r.mr.stop();
  }, []);

  const begin = useCallback(async () => {
    if (busy.current) return;
    if (typeof MediaRecorder === 'undefined') { cb.current.onError('Dictation isn’t supported in this browser.'); return; }
    busy.current = true;
    const attempt = { cancelled: false };
    opening.current = attempt;
    setState('opening');
    let stream: MediaStream | null = null;
    try {
      stream = await openMic();
      if (attempt.cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
      const mime = pickMime();
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const r: Recording = { mr, stream, meter: new Meter(stream), chunks: [], startedAt: Date.now(), endedAt: 0, choice: 'edit', timer: setTimeout(() => finish('edit'), MAX_MS) };
      mr.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
      mr.onstop = async () => {
        clearTimeout(r.timer);
        r.stream.getTracks().forEach((t) => t.stop());
        r.meter.level();
        const silent = r.meter.running && r.meter.loudest < QUIET;
        r.meter.close();
        rec.current = null;
        setHot(null);
        try {
          if (r.choice === 'cancel') return;
          if (silent || !r.chunks.length || (r.endedAt || Date.now()) - r.startedAt < MIN_MS) { cb.current.onError(UNHEARD); return; }
          setState('transcribing');
          const text = (await voiceApi.transcribe(new Blob(r.chunks, { type: mr.mimeType || mime || 'audio/webm' }), cb.current.language)).trim();
          if (text) cb.current.onText(text, r.choice === 'send');
          else cb.current.onError(UNHEARD);
        } catch (e) {
          cb.current.onError((e as Error).message || 'Transcription failed');
        } finally {
          busy.current = false;
          setState('idle');
        }
      };
      mr.start(250);
      rec.current = r;
      opening.current = null;
      setState('recording');
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      if (attempt.cancelled) return;
      opening.current = null;
      busy.current = false;
      setState('idle');
      cb.current.onError(micErrorMessage(e));
    }
  }, [finish]);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* ignore */ }
    holding.current = true;
    void begin();
  }, [begin]);
  const onPointerMove = useCallback((e: React.PointerEvent) => { if (holding.current && busy.current) setHot(choiceAt(e)); }, []);
  // Letting go anywhere but a choice keeps recording, so nothing is sent or lost by accident.
  const onPointerUp = useCallback((e: React.PointerEvent) => {
    if (!holding.current) return;
    holding.current = false;
    setHot(null);
    const choice = choiceAt(e);
    if (choice) finish(choice);
  }, [finish]);
  const onPointerCancel = useCallback(() => { holding.current = false; setHot(null); }, []);
  /** Keyboard and screen-reader presses, which send no pointer events first. */
  const onClick = useCallback((e: React.MouseEvent) => { if (e.detail === 0) void begin(); }, [begin]);

  const sample = useCallback((): DictationSample | null => {
    const r = rec.current;
    return r ? { level: r.meter.level(), seconds: (Date.now() - r.startedAt) / 1000 } : null;
  }, []);

  // Enter sends and Esc cancels, unless a choice has focus and Enter presses that instead.
  useEffect(() => {
    if (state !== 'recording' && state !== 'opening') return;
    const k = (e: KeyboardEvent) => {
      const onChoice = (e.target as Element | null)?.closest?.('[data-dictation]');
      if (e.key === 'Escape') finish('cancel');
      else if (e.key === 'Enter' && !onChoice && !e.isComposing) finish('send');
      else return;
      e.preventDefault(); e.stopPropagation();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [state, finish]);
  useEffect(() => () => finish('cancel'), [finish]);

  return { state, hot, sample, finish, mic: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClick } };
}
