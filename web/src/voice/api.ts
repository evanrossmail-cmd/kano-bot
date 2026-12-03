// Calls to the Kano server's voice routes (adapted from the Grokbot clone). The xAI key never
// reaches the browser: the server mints a short-lived client secret for each call.
import type { VoiceOption } from '@shared/types';
import { ApiError } from '../lib/api';

export interface VoiceSession {
  callId: string; chatId: string; clientSecret: string; expiresAt: number; model: string; websocketUrl: string; sampleRate: number;
  voice: string; speed: number; language: string; session: Record<string, unknown>;
}
export interface VoiceOptions { voices: VoiceOption[]; voicesLive: boolean; languages: { code: string; name: string }[]; speeds: number[]; configured: boolean }

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/voice${path}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    let data: any = {};
    try { data = await res.json(); } catch { /* not json */ }
    throw new ApiError(res.status, data.error ?? `Voice request failed (${res.status}).`, data);
  }
  return res.json() as Promise<T>;
}

export const voiceApi = {
  options: () => fetch('/api/voice/options', { credentials: 'include' }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<VoiceOptions>; }),
  session: (agentId: string, chatId: string) => post<VoiceSession>('/session', { agentId, chatId }),
  tool: (callId: string, name: string, args: unknown) => post<{ output: string; runId?: string }>('/tool', { callId, name, args }),
  end: (callId: string, transcript: { role: 'user' | 'assistant'; text: string }[], error?: string) => post<{ ok: true }>('/end', { callId, transcript, error }),
  /** Best-effort end when the tab closes. */
  endBeacon: (callId: string, transcript: { role: 'user' | 'assistant'; text: string }[]) => {
    try { navigator.sendBeacon('/api/voice/end', new Blob([JSON.stringify({ callId, transcript })], { type: 'application/json' })); } catch { /* ignore */ }
  },
  async preview(p: { agentId: string; voice?: string; speed?: number; language?: string; text?: string }): Promise<Blob> {
    const res = await fetch('/api/voice/preview', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
    if (!res.ok) {
      let data: any = {};
      try { data = await res.json(); } catch { /* not json */ }
      throw new ApiError(res.status, data.error ?? 'Preview unavailable.', data);
    }
    return res.blob();
  },
  async transcribe(blob: Blob, language?: string): Promise<string> {
    const fd = new FormData();
    if (language) fd.append('language', language);
    const ext = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
    fd.append('file', blob, `dictation.${ext}`);
    const res = await fetch('/api/voice/stt', { method: 'POST', credentials: 'include', body: fd });
    if (!res.ok) {
      let msg = 'Transcription failed';
      try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* not json */ }
      throw new Error(msg);
    }
    return ((await res.json()) as { text: string }).text;
  },
};
