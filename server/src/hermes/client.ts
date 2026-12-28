import fs from 'node:fs';
import path from 'node:path';
import { config, paths } from '../config.js';
import { readEnvFile } from './gateway.js';

/**
 * The narrow adapter to Hermes's supported HTTP interface (the gateway's API
 * server). Every agent is a Hermes profile, addressed as /p/<profile>/... with
 * that profile's own bearer key. Nothing else in Kanto talks to Hermes over HTTP.
 */
export class HermesError extends Error {
  constructor(public status: number, public code: string | undefined, message: string, public retryAfterSec?: number) { super(message); }
}

/** Events on GET /v1/runs/{id}/events, as Hermes v0.23.1 emits them. */
export type RunEvent =
  | { event: 'message.delta'; delta: string; seq: number }
  | { event: 'message.interim'; text: string; already_streamed?: boolean; seq: number }
  | { event: 'tool.started'; tool: string; preview?: string; tool_call_id?: string; seq: number }
  | { event: 'tool.completed'; tool: string; duration?: number; error?: boolean; preview?: string; tool_call_id?: string; seq: number }
  | { event: 'approval.request'; kind?: string; prompt_id: string; execution_generation: number; command?: string; description?: string; choices?: string[]; seq: number }
  | { event: 'approval.responded'; prompt_id?: string; choice?: string; seq: number }
  | { event: 'clarify.request'; kind?: string; prompt_id: string; execution_generation: number; question: string; choices?: string[]; multi_select?: boolean; timeout_s?: number; seq: number }
  | { event: 'clarify.settled' | 'clarify.responded'; prompt_id?: string; execution_generation?: number; seq: number }
  | { event: 'reasoning.available'; seq: number }
  | { event: 'subagent.start'; goal?: string; subagent_id?: string; delegation_id?: string; seq: number }
  | { event: 'subagent.complete'; status?: string; summary?: string; duration?: number; child_session_id?: string; delegation_id?: string; seq: number }
  | { event: 'run.steered'; seq: number }
  | { event: 'replay.truncated'; seq: number }
  | { event: 'run.completed'; output: string; usage?: HermesUsage; runtime?: HermesRuntime; partial?: boolean; seq: number }
  /** A turn that ended unfinished (retries exhausted, empty replies, iteration limit) carries its explanation in `output` and `turn_exit_reason`, not `error`. */
  | { event: 'run.failed'; error?: string; message?: string; output?: string; turn_exit_reason?: string; usage?: HermesUsage; runtime?: HermesRuntime; seq: number }
  | { event: 'run.cancelled'; output?: string; usage?: HermesUsage; runtime?: HermesRuntime; seq: number }
  | { event: 'run.interrupted'; error?: string; output?: string; usage?: HermesUsage; runtime?: HermesRuntime; seq: number };

export interface HermesUsage { input_tokens?: number; output_tokens?: number; total_tokens?: number; cache_read_tokens?: number; cache_write_tokens?: number }
export interface HermesRuntime { provider?: string; model?: string; route_source?: string }
export interface HermesRunStatus {
  run_id: string; status: string; session_id?: string; output?: string; error?: string; turn_exit_reason?: string; usage?: HermesUsage; runtime?: HermesRuntime;
  pending_controls?: { kind: string; prompt_id: string; execution_generation: number; command?: string; description?: string; choices?: string[]; question?: string; multi_select?: boolean }[];
  admission_id?: string; execution_generation?: number;
}
export interface HermesSession {
  id: string; title?: string; model?: string; message_count?: number; tool_call_count?: number; input_tokens?: number; output_tokens?: number;
  cache_read_tokens?: number; cache_write_tokens?: number; reasoning_tokens?: number; estimated_cost_usd?: number | null; actual_cost_usd?: number | null;
  cost_status?: string | null; api_call_count?: number; started_at?: number; last_active?: number; parent_session_id?: string | null;
}
export interface HermesMessage { id: number; role: string; content: string | null; tool_calls?: any[] | null; tool_name?: string | null; tool_call_id?: string | null; timestamp: number }

const TERMINAL = new Set(['run.completed', 'run.failed', 'run.cancelled', 'run.interrupted']);
export const isTerminalEvent = (e: RunEvent) => TERMINAL.has(e.event);

export const profileDir = (profile: string) => path.join(paths.hermesHome, 'profiles', profile);

export class HermesClient {
  private cachedKey: { mtimeMs: number; value: string } | null = null;
  constructor(readonly profile: string) {}

  private key(): string {
    const envPath = path.join(profileDir(this.profile), '.env');
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(envPath).mtimeMs; } catch { mtimeMs = 0; }
    if (this.cachedKey && this.cachedKey.mtimeMs === mtimeMs && mtimeMs > 0) return this.cachedKey.value;
    const key = readEnvFile(envPath).API_SERVER_KEY;
    if (!key) throw new HermesError(0, 'no_key', `Profile ${this.profile} has no API key; it has not been provisioned.`);
    if (mtimeMs > 0) this.cachedKey = { mtimeMs, value: key };
    return key;
  }
  private url(p: string) { return `${config.hermesBase}/p/${this.profile}${p}`; }

  async request<T = any>(method: string, p: string, body?: unknown, opts: { headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url(p), {
        method,
        headers: { Authorization: `Bearer ${this.key()}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
    } catch (e: any) {
      if (e instanceof HermesError) throw e;
      throw new HermesError(0, 'unreachable', `Hermes gateway is not reachable (${e?.cause?.code ?? e?.name ?? 'network error'}).`);
    }
    const text = await res.text();
    let json: any;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = { raw: text }; }
    if (!res.ok) {
      const err = json?.error;
      const msg = typeof err === 'string' ? err : err?.message ?? json?.message ?? `${res.status} ${res.statusText}`;
      throw new HermesError(res.status, err?.code ?? json?.code, `Hermes ${method} ${p}: ${msg}`, Number(res.headers.get('retry-after')) || undefined);
    }
    return json as T;
  }

  // ---- runs ----
  startRun(body: { input: string | unknown[]; session_id: string; instructions?: string; model?: string; provider?: string; model_options?: Record<string, unknown> }, opts: { idempotencyKey: string; sessionKey?: string }) {
    const headers: Record<string, string> = { 'Idempotency-Key': opts.idempotencyKey };
    if (opts.sessionKey) headers['X-Hermes-Session-Key'] = opts.sessionKey;
    return this.request<{ run_id: string; status: string; replayed?: boolean }>('POST', '/v1/runs', body, { headers });
  }
  getRun(runId: string) { return this.request<HermesRunStatus>('GET', `/v1/runs/${runId}`); }
  stopRun(runId: string) { return this.request<{ status: string }>('POST', `/v1/runs/${runId}/stop`, {}); }
  steerRun(runId: string, text: string) { return this.request('POST', `/v1/runs/${runId}/steer`, { text }); }
  approve(runId: string, body: { request_id: string; execution_generation: number; choice: 'once' | 'session' | 'always' | 'deny' }) {
    return this.request<{ status: string }>('POST', `/v1/runs/${runId}/approval`, body);
  }
  /** Answer a clarify question: the chosen label, a JSON list of labels for multi-select, or free text. */
  clarify(runId: string, body: { request_id: string; execution_generation: number; answer: string }) {
    return this.request<{ status: string }>('POST', `/v1/runs/${runId}/clarify`, body);
  }
  resolveUnknown(runId: string, body: { admission_id: string; execution_generation: number }) {
    return this.request('POST', `/v1/runs/${runId}/resolve-unknown`, body);
  }

  /**
   * Streams a run's events. Resumes from `afterSeq` so a dropped connection or a
   * Kanto restart never replays or loses events that Hermes still has buffered.
   */
  async *events(runId: string, afterSeq: number, signal: AbortSignal): AsyncGenerator<RunEvent> {
    const res = await fetch(this.url(`/v1/runs/${runId}/events${afterSeq >= 0 ? `?last_seq=${afterSeq}` : ''}`), {
      headers: { Authorization: `Bearer ${this.key()}`, Accept: 'text/event-stream', ...(afterSeq >= 0 ? { 'Last-Event-ID': String(afterSeq) } : {}) },
      signal,
    });
    if (!res.ok || !res.body) throw new HermesError(res.status, undefined, `Hermes events stream: ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const parseFrame = (frame: string): RunEvent | null => {
      const data = frame.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (!data) return null;
      try {
        const ev = JSON.parse(data) as RunEvent;
        return ev && typeof ev.event === 'string' ? ev : null;
      } catch {
        return null;
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        buf += decoder.decode();
        if (buf.trim()) {
          const ev = parseFrame(buf);
          if (ev) yield ev;
        }
        return;
      }
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const ev = parseFrame(frame);
        if (ev) yield ev;
      }
    }
  }

  // ---- sessions ----
  session(id: string) { return this.request<{ session: HermesSession }>('GET', `/api/sessions/${encodeURIComponent(id)}`).then((r) => r.session); }
  sessions(limit = 50, offset = 0) { return this.request<{ data: HermesSession[]; has_more: boolean }>('GET', `/api/sessions?limit=${limit}&offset=${offset}&include_children=true`); }
  messages(id: string) { return this.request<{ data: HermesMessage[] }>('GET', `/api/sessions/${encodeURIComponent(id)}/messages?inline_images=false`).then((r) => r.data); }
  deleteSession(id: string) { return this.request('DELETE', `/api/sessions/${encodeURIComponent(id)}`); }

  // ---- jobs (Hermes cron) ----
  jobs() { return this.request<{ jobs: any[] }>('GET', '/api/jobs?include_disabled=true').then((r) => r.jobs ?? []); }
  job(id: string) { return this.request<any>('GET', `/api/jobs/${id}`).then((r) => r.job ?? r); }
  createJob(body: Record<string, unknown>) { return this.request<any>('POST', '/api/jobs', body).then((r) => r.job ?? r); }
  updateJob(id: string, body: Record<string, unknown>) { return this.request<any>('PATCH', `/api/jobs/${id}`, body).then((r) => r.job ?? r); }
  deleteJob(id: string) { return this.request('DELETE', `/api/jobs/${id}`); }
  pauseJob(id: string) { return this.request('POST', `/api/jobs/${id}/pause`, {}); }
  resumeJob(id: string) { return this.request('POST', `/api/jobs/${id}/resume`, {}); }
  runJob(id: string) { return this.request('POST', `/api/jobs/${id}/run`, {}); }

  // ---- discovery ----
  capabilities() { return this.request<any>('GET', '/v1/capabilities', undefined, { timeoutMs: 6000 }); }
  toolsets() { return this.request<any>('GET', '/v1/toolsets').then((r) => (Array.isArray(r) ? r : r.data ?? r.toolsets ?? [])); }
  skills() { return this.request<any>('GET', '/v1/skills').then((r) => (Array.isArray(r) ? r : r.data ?? r.skills ?? [])); }
  modelOptions(refresh = false) { return this.request<{ providers: any[] }>('GET', `/api/model/options${refresh ? '?refresh=1' : ''}`, undefined, { timeoutMs: 45_000 }); }
}

const clients = new Map<string, HermesClient>();
export function hermesClient(profile: string): HermesClient {
  let c = clients.get(profile);
  if (!c) clients.set(profile, (c = new HermesClient(profile)));
  return c;
}
export function evictHermesClient(profile: string) {
  clients.delete(profile);
}

const EXIT_REASONS: [RegExp, string][] = [
  [/^empty_response_exhausted/, 'The model kept returning empty replies.'],
  [/^max_iterations_reached/, 'The turn hit its step limit before finishing.'],
  [/^context_compression_(?:exhausted|timeout)/, 'The conversation is too long for the model, even after compressing it.'],
  [/^interpreter_shutdown/, 'Hermes was shutting down.'],
];

/**
 * Why a run failed, from whichever field Hermes put it in. Hermes v0.23.1 sets
 * `error` only for exceptions and non-retryable client errors; a turn that ended
 * unfinished puts its user-facing explanation in `output` and a machine reason
 * in `turn_exit_reason`.
 */
export function runFailureText(ev: { error?: string; message?: string; output?: string; turn_exit_reason?: string }): string {
  const pick = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const direct = pick(ev.error) || pick(ev.message);
  if (direct && direct !== 'agent run failed') return direct;
  const output = pick(ev.output);
  if (output) return output;
  const reason = pick(ev.turn_exit_reason);
  if (reason) {
    const known = EXIT_REASONS.find(([re]) => re.test(reason));
    return known ? `${known[1]} (${reason})` : `The turn ended without finishing (${reason}).`;
  }
  return direct || 'The run failed without a reason from Hermes.';
}

