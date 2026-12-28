// The in-browser side of a voice call (adapted from the Grokbot clone's voice/call.ts).
//
// A lightweight voice agent runs against a realtime voice API (xAI or OpenAI, whichever speaks
// for the agent's chosen voice) and speaks as the selected agent.
// It cannot do work itself: `send_task` hands the request to the server, which starts an ordinary
// Hermes run for that agent (same profile, same permission checks, same task record). This file
// watches that run and tells the voice agent when the result has landed.
//
// Changed for Kanto Bot: calls belong to an agent and one of its chats, hand-offs are tracked by
// run id rather than by transcript position, and nothing here chooses or changes the agent's model.
import { create } from 'zustand';
import type { Row, RunRecord } from '@shared/types';
import { api } from '../lib/api';
import { useStore } from '../store';
import { voiceApi, type VoiceSession } from './api';
import { MicCapture, PcmPlayer, base64ToPcm, createAudioContext, micErrorMessage, openMic, pcmToBase64 } from './audio';

export interface Caption { id: string; role: 'user' | 'assistant'; text: string; final: boolean }

export type CallStatus = 'idle' | 'connecting' | 'live' | 'ending' | 'error';

interface VoiceState {
  status: CallStatus;
  agentId: string | null;
  chatId: string | null;
  callId: string | null;
  muted: boolean;
  /** Agent audio is playing. */
  speaking: boolean;
  /** Server VAD hears the user. */
  listening: boolean;
  /** A response is being generated but no audio yet. */
  thinking: boolean;
  /** send_task requests still running in the text agent. */
  working: { runId: string; request: string }[];
  captions: Caption[];
  error: string | null;
  startedAt: number | null;
}

export const useVoice = create<VoiceState>(() => ({
  status: 'idle', agentId: null, chatId: null, callId: null, muted: false, speaking: false, listening: false, thinking: false,
  working: [], captions: [], error: null, startedAt: null,
}));

const setV = (p: Partial<VoiceState>) => useVoice.setState(p);

let current: VoiceCall | null = null;

/** Start a call with an agent, in one of its chats. Must be called from a click so audio can start. */
export function startCall(agentId: string, chatId: string) {
  if (current && !current.ended) {
    if (current.agentId === agentId) return;
    current.end();
  }
  current = new VoiceCall(agentId, chatId);
  void current.start();
}

export function endCall() { current?.end(); }
export function toggleMute() { current?.setMuted(!useVoice.getState().muted); }
export function callLevels(): { out: number; mic: number } {
  return current && !current.ended ? { out: current.player.level(), mic: current.micLevel() } : { out: 0, mic: 0 };
}
export const isCallActive = (s: VoiceState = useVoice.getState()) => s.status === 'connecting' || s.status === 'live';

type Json = Record<string, any>;

interface PendingTask { runId: string; request: string; awaitingNoted: boolean }

class VoiceCall {
  ended = false;
  readonly ctx: AudioContext;
  readonly player: PcmPlayer;
  private mic: MicCapture | null = null;
  private ws: WebSocket | null = null;
  private sess: VoiceSession | null = null;
  private ready = false;
  private responseActive = false;
  private responseSpoke = false;
  private responseId: string | null = null;
  /** Response the user talked over; its late audio deltas are dropped. */
  private interruptedId: string | null = null;
  private userSpeaking = false;
  private inflight = new Map<string, { name: string; promise: Promise<string> }>();
  private handledCalls = new Set<string>();
  private tasks: PendingTask[] = [];
  private notes: string[] = [];
  private flushWaiting = false;
  private checkTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private onUnload = () => { if (this.sess && !this.ended) voiceApi.endBeacon(this.sess.callId, this.transcript()); };

  constructor(readonly agentId: string, readonly chatId: string) {
    // Created synchronously inside the click so autoplay policy lets it run.
    this.ctx = createAudioContext();
    this.player = new PcmPlayer(this.ctx);
    this.player.onStart = () => setV({ speaking: true, thinking: false });
    this.player.onIdle = () => setV({ speaking: false });
  }

  micLevel() { return useVoice.getState().muted ? 0 : this.mic?.level ?? 0; }

  async start() {
    setV({ status: 'connecting', agentId: this.agentId, chatId: this.chatId, callId: null, muted: false, speaking: false, listening: false, thinking: false, working: [], captions: [], error: null, startedAt: null });
    window.addEventListener('pagehide', this.onUnload);
    let stream: MediaStream;
    try {
      stream = await openMic();
    } catch (e) {
      this.end(micErrorMessage(e));
      return;
    }
    if (this.ended) { stream.getTracks().forEach((t) => t.stop()); return; }
    try {
      this.mic = new MicCapture(this.ctx, stream, (pcm) => this.sendAudio(pcm));
      await this.mic.start();
      this.sess = await voiceApi.session(this.agentId, this.chatId);
      if (this.ended) { void voiceApi.end(this.sess.callId, [], 'Cancelled'); return; }
      setV({ callId: this.sess.callId });
      this.connect(this.sess);
    } catch (e) {
      this.end((e as Error).message || 'Could not start the call');
    }
  }

  private connect(sess: VoiceSession) {
    // The server says how the provider wants the secret presented (xAI and OpenAI differ).
    const ws = new WebSocket(sess.websocketUrl, sess.protocols?.length ? sess.protocols : [`xai-client-secret.${sess.clientSecret}`]);
    this.ws = ws;
    this.connectTimer = setTimeout(() => { if (!this.ready) this.end('Couldn’t connect the call'); }, 15000);
    ws.onopen = () => this.send({ type: 'session.update', session: sess.session });
    ws.onmessage = (m) => {
      if (typeof m.data !== 'string') return;
      try { this.handle(JSON.parse(m.data)); } catch (e) { console.warn('[voice] bad event', e); }
    };
    ws.onclose = (e) => {
      if (this.ended) return;
      this.end(this.ready ? 'Call dropped' : `Couldn’t connect the call${e.reason ? ` (${e.reason})` : ''}`);
    };
  }

  private send(ev: Json) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(ev));
  }

  private sendAudio(pcm: Int16Array) {
    if (!this.ready || this.ended || useVoice.getState().muted) return;
    this.send({ type: 'input_audio_buffer.append', audio: pcmToBase64(pcm) });
  }

  setMuted(m: boolean) {
    if (this.mic) this.mic.muted = m;
    if (m && this.ready) this.send({ type: 'input_audio_buffer.clear' });
    setV({ muted: m, listening: m ? false : useVoice.getState().listening });
  }

  // ---------- realtime events ----------

  private handle(ev: Json) {
    switch (ev.type) {
      case 'session.updated':
        if (!this.ready) {
          this.ready = true;
          if (this.connectTimer) clearTimeout(this.connectTimer);
          setV({ status: 'live', startedAt: Date.now() });
          this.send({ type: 'response.create' }); // the agent greets first
        }
        return;

      case 'input_audio_buffer.speech_started':
        this.userSpeaking = true;
        setV({ listening: true });
        // Barge-in: stop talking and listen.
        if (this.player.playing) this.player.clear();
        if (this.responseActive) {
          this.interruptedId = this.responseId;
          this.send({ type: 'response.cancel' });
        }
        return;
      case 'input_audio_buffer.speech_stopped':
      case 'input_audio_buffer.committed':
        this.userSpeaking = false;
        setV({ listening: false });
        this.flushNotes();
        return;

      case 'conversation.item.added':
      case 'conversation.item.created': {
        const item = ev.item ?? {};
        if (item.role === 'user' && Array.isArray(item.content) && item.content.some((c: Json) => c?.type === 'input_audio')) {
          const t = item.content.find((c: Json) => c?.transcript)?.transcript;
          this.caption(item.id, 'user', t ?? '', !!t, 'set');
        }
        return;
      }
      // xAI sends the cumulative transcript in `.updated`; OpenAI sends `.delta` increments.
      case 'conversation.item.input_audio_transcription.updated':
        this.caption(ev.item_id, 'user', ev.transcript ?? '', false, 'set');
        return;
      case 'conversation.item.input_audio_transcription.delta':
        this.caption(ev.item_id, 'user', ev.delta ?? '', false, 'append');
        return;
      case 'conversation.item.input_audio_transcription.completed':
        this.caption(ev.item_id, 'user', ev.transcript ?? '', true, 'set');
        return;

      case 'response.created':
        this.responseActive = true;
        this.responseSpoke = false;
        this.responseId = ev.response?.id ?? null;
        setV({ thinking: true });
        return;
      case 'response.output_item.added':
        if (ev.item?.type === 'message') this.caption(ev.item.id, 'assistant', '', false, 'set');
        return;
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
      case 'response.output_text.delta':
      case 'response.text.delta':
        this.responseSpoke = true;
        this.caption(ev.item_id, 'assistant', ev.delta ?? '', false, 'append');
        return;
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        if (ev.transcript) this.caption(ev.item_id, 'assistant', ev.transcript, true, 'set');
        return;
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        if (ev.delta && !(this.interruptedId && ev.response_id === this.interruptedId)) {
          this.responseSpoke = true;
          this.player.push(base64ToPcm(ev.delta), this.sess?.sampleRate);
        }
        return;

      case 'response.function_call_arguments.done':
        this.startTool(ev.call_id, ev.name, ev.arguments);
        return;
      case 'response.done': {
        this.responseActive = false;
        setV({ thinking: false });
        for (const o of (ev.response?.output ?? []) as Json[]) if (o?.type === 'function_call') this.startTool(o.call_id, o.name, o.arguments);
        if (this.inflight.size) void this.finishTools(this.responseSpoke);
        else this.flushNotes();
        return;
      }

      case 'error': {
        const code = ev.error?.code ?? ev.code ?? '';
        if (/cancel/i.test(String(code)) || /no active response/i.test(String(ev.error?.message ?? ''))) return;
        console.warn('[voice] realtime error', ev.error ?? ev);
        if (!this.ready) this.end(ev.error?.message ?? 'Voice service error');
        return;
      }
    }
  }

  private caption(id: string | undefined, role: Caption['role'], text: string, final: boolean, mode: 'set' | 'append') {
    if (!id) return;
    const caps = useVoice.getState().captions;
    const i = caps.findIndex((c) => c.id === id);
    if (i < 0) {
      setV({ captions: [...caps, { id, role, text, final }].slice(-200) });
      return;
    }
    const prev = caps[i];
    const next = { ...prev, text: mode === 'append' ? prev.text + text : text || prev.text, final: final || prev.final };
    const copy = caps.slice();
    copy[i] = next;
    setV({ captions: copy });
  }

  transcript() {
    return useVoice.getState().captions.filter((c) => c.text.trim()).map((c) => ({ role: c.role, text: c.text.trim() }));
  }

  // ---------- relay tools ----------

  private startTool(callId: string | undefined, name: string | undefined, rawArgs: string | undefined) {
    if (!callId || !name || this.handledCalls.has(callId)) return;
    this.handledCalls.add(callId);
    let args: Json = {};
    try { args = rawArgs ? JSON.parse(rawArgs) : {}; } catch { /* model sent bad JSON */ }
    let promise: Promise<string>;
    if (name === 'end_the_call') promise = Promise.resolve('Ending the call.');
    else {
      // Show "working" right away; replaced by the real task once the server answers.
      const placeholder = { runId: '', request: String(args.request ?? '') };
      const dropOptimistic = () => setV({ working: useVoice.getState().working.filter((x) => x !== placeholder) });
      if (name === 'send_task') setV({ working: [...useVoice.getState().working, placeholder] });
      promise = voiceApi.tool(this.sess!.callId, name, args)
        .then((r) => {
          if (name === 'send_task') {
            dropOptimistic();
            if (r.runId) this.addTask(r.runId, String(args.request ?? ''));
          }
          return r.output;
        })
        .catch((e) => {
          if (name === 'send_task') dropOptimistic();
          return `Tool error: ${(e as Error).message}. Tell the user it didn't go through.`;
        });
    }
    this.inflight.set(callId, { name, promise });
  }

  private async finishTools(spoke: boolean) {
    const batch = [...this.inflight.entries()];
    this.inflight.clear();
    const outputs = await Promise.all(batch.map(([, b]) => b.promise));
    if (this.ended) return;
    // Every output first, then a single response.create (parallel-call rule on both providers).
    batch.forEach(([callId], i) => this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: outputs[i] } }));
    if (batch.some(([, b]) => b.name === 'end_the_call')) {
      await this.player.whenIdle(8000);
      this.end();
      return;
    }
    // A hand-off the bot already announced needs no follow-up turn; read tools do.
    const needsReply = !spoke || batch.some(([, b]) => b.name !== 'send_task');
    if (needsReply) {
      await this.player.whenIdle(8000); // don't talk over the current sentence
      if (!this.ended && !this.responseActive && !this.inflight.size) this.send({ type: 'response.create' });
    } else this.flushNotes();
  }

  // ---------- work_landed: follow the Hermes run that the hand-off started ----------

  private addTask(runId: string, request: string) {
    this.tasks.push({ runId, request, awaitingNoted: false });
    this.syncWorking();
    this.scheduleCheck(1200);
  }

  private syncWorking() {
    const optimistic = useVoice.getState().working.filter((x) => !x.runId);
    setV({ working: [...this.tasks.map((t) => ({ runId: t.runId, request: t.request })), ...optimistic] });
  }

  private scheduleCheck(ms: number) {
    if (this.checkTimer) clearTimeout(this.checkTimer);
    this.checkTimer = setTimeout(() => void this.checkTasks(), ms);
  }

  private async checkTasks() {
    if (this.ended || !this.tasks.length) return;
    for (const task of [...this.tasks]) {
      let run: RunRecord;
      try { run = await api.get<RunRecord>(`/runs/${task.runId}`); } catch { continue; }
      if (this.ended) return;
      if (run.status === 'waiting') {
        if (!task.awaitingNoted) {
          task.awaitingNoted = true;
          const why = useStore.getState().live[`${this.chatId}:${this.agentId}`]?.activity?.text ?? 'an approval';
          this.queueNote(`The work you handed off ("${clip(task.request, 160)}") is paused and needs ${this.firstName()}'s OK in the chat: ${why}. Tell them it is waiting for their approval on screen. You cannot approve it yourself.`);
        }
        continue;
      }
      task.awaitingNoted = false;
      if (run.status === 'queued' || run.status === 'running' || run.status === 'paused') continue;
      this.tasks = this.tasks.filter((t) => t !== task);
      let rows = useStore.getState().rows[this.chatId] ?? [];
      if (!rows.some((r) => 'runId' in r.body && r.body.runId === task.runId)) {
        try { rows = (await api.get<{ rows: Row[] }>(`/chats/${this.chatId}?limit=60`)).rows; } catch { /* use what we have */ }
      }
      this.queueNote(landedNote(task.request, run, rows.filter((r) => 'runId' in r.body && r.body.runId === task.runId)));
    }
    this.syncWorking();
    if (this.tasks.length) this.scheduleCheck(1500);
  }

  private firstName() {
    return (useStore.getState().ownerName ?? '').split(/\s+/)[0] || 'the owner';
  }

  private queueNote(text: string) {
    this.notes.push(text);
    this.flushNotes();
  }

  private flushNotes() {
    if (!this.ready || this.ended || !this.notes.length) return;
    if (this.responseActive || this.userSpeaking || this.inflight.size) return; // retried on response.done / speech_stopped
    if (this.player.playing) {
      if (!this.flushWaiting) {
        this.flushWaiting = true;
        void this.player.whenIdle().then(() => { this.flushWaiting = false; this.flushNotes(); });
      }
      return;
    }
    const text = this.notes.splice(0).map((n) => `[work_landed] ${n}`).join('\n\n');
    // A user-role item: the voice model ignores system-role items mid-call (tested), but relays these.
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${text}\n\n(Automatic note from your text agent, not spoken by ${this.firstName()}. Tell them the outcome now, briefly.)` }] } });
    this.send({ type: 'response.create' });
  }

  // ---------- teardown ----------

  end(error?: string) {
    if (this.ended) return;
    this.ended = true;
    window.removeEventListener('pagehide', this.onUnload);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.checkTimer) clearTimeout(this.checkTimer);
    try { this.ws?.close(1000, 'call ended'); } catch { /* ignore */ }
    this.mic?.stop();
    this.player.dispose();
    void this.ctx.close().catch(() => {});
    const transcript = this.transcript();
    if (this.sess) void voiceApi.end(this.sess.callId, transcript, error).catch((e) => console.warn('[voice] end failed', e));
    if (current === this) current = null;
    if (error) {
      setV({ status: 'error', error, speaking: false, listening: false, thinking: false, working: [] });
      setTimeout(() => { if (useVoice.getState().status === 'error' && !current) setV({ status: 'idle', agentId: null, chatId: null, error: null }); }, 8000);
    } else {
      setV({ status: 'idle', agentId: null, chatId: null, callId: null, speaking: false, listening: false, thinking: false, working: [], startedAt: null });
    }
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function landedNote(request: string, run: RunRecord, rows: Row[]): string {
  const text = rows.map((r) => (r.body.type === 'message' && r.body.role === 'assistant' && !r.body.interim ? r.body.text : '')).filter(Boolean).join('\n\n').trim();
  const waiting = rows
    .map((r) => r.body)
    .map((b) => (b.type !== 'card' ? '' : b.card === 'approval' && b.status === 'pending' ? b.title : b.card === 'connect' && b.status === 'pending' ? `connecting ${b.toolkitName}` : b.card === 'email' && b.status === 'draft' ? `an email draft to review ("${b.draft.subject}")` : ''))
    .filter(Boolean);
  const outcome = run.status === 'completed' ? 'just finished' : run.status === 'cancelled' ? 'was stopped' : `did not finish (${run.status}${run.error ? `: ${clip(run.error, 200)}` : ''})`;
  return `The work you handed off ${outcome}. Request: "${clip(request, 200)}". ${text ? `Your full agent replied:\n\"\"\"\n${clip(text, 1800)}\n\"\"\"` : 'There was no written reply.'}${waiting.length ? `\nStill waiting on the owner in the chat: ${waiting.join('; ')}.` : ''}`;
}

/** Play a short sample of a voice. The server returns an MP3 from the voice's provider. */
export async function previewVoice(p: { agentId: string; voice?: string; speed?: number; language?: string }): Promise<void> {
  const blob = await voiceApi.preview(p);
  const url = URL.createObjectURL(blob);
  try {
    const audio = new Audio(url);
    await audio.play();
    await new Promise<void>((resolve) => { audio.onended = () => resolve(); audio.onerror = () => resolve(); setTimeout(resolve, 30_000); });
  } finally { URL.revokeObjectURL(url); }
}
