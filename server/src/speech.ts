// Speech providers: who turns words into sound and sound into words.
//
// Two providers do the same three jobs: live voice calls (a realtime voice that speaks as the
// agent), speech-to-text (dictation, push to talk) and text-to-speech (voice memos, previews).
//
// - xAI: Grok voice. Voice ids are bare ("eve").
// - OpenAI: the Realtime API, gpt-4o transcription and gpt-4o-mini-tts. Voice ids carry a prefix
//   ("openai:marin") so an agent's voice also says which provider speaks for it.
//
// Keys never leave the server: calls get a short-lived client secret minted here. The OpenAI key
// is the same one agents use for OpenAI models (stored once, used by both).
import { config } from './config.js';
import { getSetting, setSetting } from './db.js';
import { integrationKey } from './integrations.js';
import type { Agent, VoiceOption } from './types.js';

export type SpeechProvider = 'xai' | 'openai';
export const SPEECH_PROVIDERS: { id: SpeechProvider; name: string }[] = [{ id: 'xai', name: 'xAI' }, { id: 'openai', name: 'OpenAI' }];

// Tests point these at a local stand-in; nothing else can change where speech is sent.
const XAI = config.testMode && process.env.KANO_TEST_XAI_URL ? process.env.KANO_TEST_XAI_URL : 'https://api.x.ai/v1';
const OPENAI = config.testMode && process.env.KANO_TEST_OPENAI_URL ? process.env.KANO_TEST_OPENAI_URL : 'https://api.openai.com/v1';
const XAI_VOICE_MODEL = process.env.XAI_VOICE_MODEL ?? 'grok-voice-latest';
const XAI_STT_MODEL = process.env.XAI_STT_MODEL ?? 'grok-voice-transcribe-2.0';
export const SAMPLE_RATE = 24000;

// ---------- setup (which provider does dictation, which OpenAI models) ----------
export const OPENAI_MODELS = {
  realtime: [
    { id: 'gpt-realtime', name: 'gpt-realtime', note: 'Best voice quality' },
    { id: 'gpt-realtime-mini', name: 'gpt-realtime-mini', note: 'Cheaper and faster' },
  ],
  transcribe: [
    { id: 'gpt-4o-transcribe', name: 'gpt-4o-transcribe', note: 'Most accurate' },
    { id: 'gpt-4o-mini-transcribe', name: 'gpt-4o-mini-transcribe', note: 'Cheaper' },
    { id: 'whisper-1', name: 'whisper-1', note: 'Original Whisper' },
  ],
  tts: [
    { id: 'gpt-4o-mini-tts', name: 'gpt-4o-mini-tts', note: 'Natural, follows tone and language' },
    { id: 'tts-1-hd', name: 'tts-1-hd', note: 'High quality' },
    { id: 'tts-1', name: 'tts-1', note: 'Fastest' },
  ],
} as const;
type ModelKind = keyof typeof OPENAI_MODELS;

export type ProviderChoice = 'auto' | SpeechProvider;
export interface SpeechSetup {
  /** Who transcribes dictation and push to talk. Auto: whichever key is there, xAI first. */
  dictation: ProviderChoice;
  openai: { realtime: string; transcribe: string; tts: string };
}
const DEFAULT_SETUP: SpeechSetup = { dictation: 'auto', openai: { realtime: 'gpt-realtime', transcribe: 'gpt-4o-transcribe', tts: 'gpt-4o-mini-tts' } };
const isChoice = (v: unknown): v is ProviderChoice => v === 'auto' || v === 'xai' || v === 'openai';
const pickModel = (kind: ModelKind, v: unknown, fallback: string) => (OPENAI_MODELS[kind] as readonly { id: string }[]).some((m) => m.id === v) ? String(v) : fallback;

export function getSpeechSetup(): SpeechSetup {
  const s = getSetting<Partial<SpeechSetup> | null>('voice.setup', null) ?? {};
  const o = (s.openai ?? {}) as Partial<SpeechSetup['openai']>;
  return {
    dictation: isChoice(s.dictation) ? s.dictation : DEFAULT_SETUP.dictation,
    openai: {
      realtime: pickModel('realtime', o.realtime, DEFAULT_SETUP.openai.realtime),
      transcribe: pickModel('transcribe', o.transcribe, DEFAULT_SETUP.openai.transcribe),
      tts: pickModel('tts', o.tts, DEFAULT_SETUP.openai.tts),
    },
  };
}

/** Change the setup. Unknown models or providers are refused rather than quietly ignored. */
export function setSpeechSetup(patch: { dictation?: unknown; openai?: { realtime?: unknown; transcribe?: unknown; tts?: unknown } }): SpeechSetup {
  const cur = getSpeechSetup();
  if (patch.dictation !== undefined && !isChoice(patch.dictation)) throw new Error('Dictation can use auto, xai or openai.');
  for (const kind of ['realtime', 'transcribe', 'tts'] as const) {
    const v = patch.openai?.[kind];
    if (v !== undefined && pickModel(kind, v, '') !== v) throw new Error(`${String(v)} is not an OpenAI ${kind === 'tts' ? 'speech' : kind} model Kanto can use.`);
  }
  const next: SpeechSetup = {
    dictation: (patch.dictation as ProviderChoice | undefined) ?? cur.dictation,
    openai: {
      realtime: (patch.openai?.realtime as string | undefined) ?? cur.openai.realtime,
      transcribe: (patch.openai?.transcribe as string | undefined) ?? cur.openai.transcribe,
      tts: (patch.openai?.tts as string | undefined) ?? cur.openai.tts,
    },
  };
  setSetting('voice.setup', next);
  return next;
}

// ---------- keys ----------
export const providerKey = (p: SpeechProvider) => integrationKey(p);
export async function configuredProviders(): Promise<Record<SpeechProvider, boolean>> {
  return { xai: !!(await providerKey('xai')), openai: !!(await providerKey('openai')) };
}
export class SpeechNotSetUp extends Error {
  need = 'xai';
  constructor(message = 'Voice needs an xAI or OpenAI key. Add one under Settings → Platform.') { super(message); }
}
async function auth(p: SpeechProvider): Promise<Record<string, string>> {
  const key = await providerKey(p);
  if (!key) throw new SpeechNotSetUp(`This needs ${p === 'openai' ? 'an OpenAI' : 'an xAI'} key. Add it under Settings → Platform.`);
  return { Authorization: `Bearer ${key}` };
}
const providerName = (p: SpeechProvider) => (p === 'openai' ? 'OpenAI' : 'xAI');

// ---------- voices ----------
const OPENAI_PREFIX = 'openai:';
/** OpenAI voices that work both on calls (Realtime) and for voice memos (speech). */
export const OPENAI_VOICES: VoiceOption[] = [
  ['marin', 'Marin'], ['cedar', 'Cedar'], ['alloy', 'Alloy'], ['ash', 'Ash'], ['ballad', 'Ballad'],
  ['coral', 'Coral'], ['echo', 'Echo'], ['sage', 'Sage'], ['shimmer', 'Shimmer'], ['verse', 'Verse'],
].map(([id, name]) => ({ id: OPENAI_PREFIX + id, name, provider: 'openai' as const }));
/** Used only when xAI's voice list cannot be fetched; the live list is preferred and cached for an hour. */
const XAI_FALLBACK: VoiceOption[] = ['ara', 'eve', 'leo', 'rex', 'sal', 'luna', 'iris', 'orion'].map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), provider: 'xai' as const }));
export const DEFAULT_VOICE: Record<SpeechProvider, string> = { xai: 'eve', openai: `${OPENAI_PREFIX}marin` };

/** Which provider a stored voice id belongs to, and the id that provider knows it by. */
export function parseVoice(id: string | null | undefined): { provider: SpeechProvider; voice: string } {
  const v = String(id ?? '').trim();
  if (v.toLowerCase().startsWith(OPENAI_PREFIX)) return { provider: 'openai', voice: v.slice(OPENAI_PREFIX.length).toLowerCase() || 'marin' };
  return { provider: 'xai', voice: v || 'eve' };
}

let xaiVoiceCache: { at: number; voices: VoiceOption[]; live: boolean } | null = null;
async function xaiVoices(): Promise<{ voices: VoiceOption[]; live: boolean }> {
  if (xaiVoiceCache && Date.now() - xaiVoiceCache.at < 3600_000) return xaiVoiceCache;
  try {
    const r = await fetch(`${XAI}/tts/voices`, { headers: await auth('xai'), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = (await r.json()) as { voices?: { voice_id: string; name?: string; gender?: string }[] };
    const voices = (j.voices ?? []).filter((v) => v.voice_id && !v.voice_id.includes(':')).map((v) => ({ id: v.voice_id, name: v.name ?? v.voice_id, gender: v.gender, provider: 'xai' as const }));
    if (!voices.length) throw new Error('empty list');
    xaiVoiceCache = { at: Date.now(), voices, live: true };
  } catch {
    xaiVoiceCache = { at: Date.now() - 3000_000, voices: XAI_FALLBACK, live: false };
  }
  return xaiVoiceCache;
}
export const forgetVoiceCache = () => { xaiVoiceCache = null; };

/** Every voice an agent can be given, xAI's then OpenAI's. */
export async function listVoices(): Promise<{ voices: VoiceOption[]; live: boolean }> {
  const x = await xaiVoices();
  return { voices: [...x.voices, ...OPENAI_VOICES], live: x.live };
}

// ---------- an agent's voice, resolved against the keys that exist ----------
export const LANGUAGES: { code: string; name: string }[] = [
  { code: 'auto', name: 'Auto-detect' }, { code: 'en', name: 'English' }, { code: 'fr', name: 'French' }, { code: 'de', name: 'German' }, { code: 'es-ES', name: 'Spanish (Spain)' },
  { code: 'es-MX', name: 'Spanish (Mexico)' }, { code: 'it', name: 'Italian' }, { code: 'pt-PT', name: 'Portuguese (Portugal)' }, { code: 'pt-BR', name: 'Portuguese (Brazil)' },
  { code: 'hi', name: 'Hindi' }, { code: 'ja', name: 'Japanese' }, { code: 'ko', name: 'Korean' }, { code: 'zh', name: 'Chinese' }, { code: 'ar-SA', name: 'Arabic' }, { code: 'tr', name: 'Turkish' },
];
export const SPEEDS = [0.7, 0.85, 1, 1.15, 1.3, 1.5];
export const clampSpeed = (s: unknown) => { const n = Number(s); return Number.isFinite(n) ? Math.min(1.5, Math.max(0.7, n)) : 1; };
export const langName = (code: string) => LANGUAGES.find((l) => l.code.toLowerCase() === code?.toLowerCase())?.name;
/** ISO-639-1 ("pt-BR" → "pt"), which is what OpenAI's transcription takes. */
const iso1 = (code: string) => (code && code !== 'auto' ? code.slice(0, 2).toLowerCase() : '');

export interface VoiceChoice { provider: SpeechProvider; voice: string; speed: number; language: string }

/**
 * The voice an agent speaks with. Its chosen voice decides the provider; when that provider has no
 * key but the other does, the other provider's default voice is used so voice still works.
 */
export async function resolveVoice(agent: Pick<Agent, 'voice' | 'voiceSpeed' | 'voiceLanguage'> | null, override?: { voice?: string; speed?: unknown; language?: string; provider?: SpeechProvider }): Promise<VoiceChoice> {
  const keys = await configuredProviders();
  let { provider, voice } = parseVoice(override?.voice || agent?.voice);
  // A required provider (Live wants OpenAI, which can see images): use the agent's voice if it is
  // one of that provider's, otherwise that provider's default.
  if (override?.provider && override.provider !== provider && keys[override.provider]) ({ provider, voice } = parseVoice(DEFAULT_VOICE[override.provider]));
  if (!keys[provider]) {
    const other: SpeechProvider = provider === 'xai' ? 'openai' : 'xai';
    if (keys[other]) ({ provider, voice } = parseVoice(DEFAULT_VOICE[other]));
  }
  const lang = override?.language && langName(override.language) ? override.language : agent && langName(agent.voiceLanguage) ? agent.voiceLanguage : 'auto';
  return { provider, voice, speed: clampSpeed(override?.speed ?? agent?.voiceSpeed), language: lang };
}

// ---------- text to speech ----------
/** Speak text and return an MP3. */
export async function textToSpeech(v: VoiceChoice, text: string, timeoutMs = 60_000): Promise<Buffer> {
  const headers = { ...(await auth(v.provider)), 'Content-Type': 'application/json' };
  let r: Response | null;
  if (v.provider === 'openai') {
    const model = getSpeechSetup().openai.tts;
    const hints = [v.language !== 'auto' ? `Speak in ${langName(v.language)}.` : '', v.speed > 1.05 ? 'Speak a little faster than usual.' : v.speed < 0.95 ? 'Speak a little slower than usual.' : ''].filter(Boolean).join(' ');
    r = await fetch(`${OPENAI}/audio/speech`, {
      method: 'POST', headers,
      body: JSON.stringify({ model, voice: v.voice, input: text.slice(0, 4096), response_format: 'mp3', speed: v.speed, ...(model === 'gpt-4o-mini-tts' && hints ? { instructions: hints } : {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => null);
  } else {
    r = await fetch(`${XAI}/tts`, {
      method: 'POST', headers,
      body: JSON.stringify({ text, voice_id: v.voice, language: v.language, speed: v.speed, output_format: { codec: 'mp3', sample_rate: SAMPLE_RATE } }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => null);
  }
  if (!r?.ok) throw new Error(`Speech is unavailable right now (${providerName(v.provider)} ${r?.status ?? 'unreachable'}).`);
  return Buffer.from(await r.arrayBuffer());
}

// ---------- speech to text ----------
/** The provider that transcribes dictation, given the setup and the keys that exist. */
export async function dictationProvider(): Promise<SpeechProvider | null> {
  const keys = await configuredProviders();
  const want = getSpeechSetup().dictation;
  // The chosen provider first; the other one if the chosen one has no key, so dictation keeps working.
  const order: SpeechProvider[] = want === 'openai' ? ['openai', 'xai'] : ['xai', 'openai'];
  return order.find((p) => keys[p]) ?? null;
}

export async function speechToText(file: File, language: string): Promise<{ text: string; provider: SpeechProvider; model: string }> {
  const provider = await dictationProvider();
  if (!provider) throw new SpeechNotSetUp();
  const out = new FormData();
  const model = provider === 'openai' ? getSpeechSetup().openai.transcribe : XAI_STT_MODEL;
  out.append('model', model);
  const lang = provider === 'openai' ? iso1(language) : /^[a-z]{2}$/.test(language) ? language : '';
  if (lang) out.append('language', lang);
  if (provider === 'openai') out.append('response_format', 'json');
  out.append('file', file, file.name || 'dictation.webm');
  const r = await fetch(provider === 'openai' ? `${OPENAI}/audio/transcriptions` : `${XAI}/stt`, { method: 'POST', headers: await auth(provider), body: out, signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (!r?.ok) throw new Error(`Transcription failed (${providerName(provider)} ${r?.status ?? 'unreachable'}).`);
  return { text: (((await r.json()) as { text?: string }).text ?? '').trim(), provider, model };
}

// ---------- realtime calls ----------
export interface RealtimeSession {
  provider: SpeechProvider; model: string; clientSecret: string; expiresAt: number;
  websocketUrl: string; protocols: string[]; session: Record<string, unknown>;
}

/**
 * Mint a short-lived secret for one call and the session the client sends when it connects.
 * `live` is for Live on a Mac: OpenAI answers as soon as the owner has finished a thought, and
 * the Mac starts each reply itself so it can show the model the screen first.
 */
export async function mintRealtime(v: VoiceChoice, instructions: string, tools: unknown[], opts: { live?: boolean } = {}): Promise<RealtimeSession> {
  const headers = { ...(await auth(v.provider)), 'Content-Type': 'application/json' };
  if (v.provider === 'openai') {
    const setup = getSpeechSetup().openai;
    const lang = iso1(v.language);
    const session = {
      type: 'realtime', instructions, output_modalities: ['audio'], tools, tool_choice: 'auto',
      audio: {
        input: { format: { type: 'audio/pcm', rate: SAMPLE_RATE }, transcription: { model: setup.transcribe, ...(lang ? { language: lang } : {}) }, turn_detection: opts.live ? { type: 'semantic_vad', eagerness: 'high', create_response: false, interrupt_response: true } : { type: 'server_vad' }, noise_reduction: { type: 'near_field' } },
        output: { format: { type: 'audio/pcm', rate: SAMPLE_RATE }, voice: v.voice, speed: v.speed },
      },
    };
    const secret = await mint(`${OPENAI}/realtime/client_secrets`, headers, { expires_after: { anchor: 'created_at', seconds: 300 }, session: { ...session, model: setup.realtime } }, 'OpenAI');
    return {
      provider: 'openai', model: setup.realtime, clientSecret: secret.value, expiresAt: secret.expires_at, session,
      websocketUrl: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(setup.realtime)}`,
      protocols: ['realtime', `openai-insecure-api-key.${secret.value}`],
    };
  }
  const secret = await mint(`${XAI}/realtime/client_secrets`, headers, { expires_after: { seconds: 300 } }, 'xAI');
  const session = {
    voice: v.voice, instructions, turn_detection: opts.live ? { type: 'server_vad', silence_duration_ms: 450 } : { type: 'server_vad' }, tools,
    audio: {
      input: { format: { type: 'audio/pcm', rate: SAMPLE_RATE }, transcription: { model: 'grok-transcribe', ...(v.language !== 'auto' ? { language_hint: v.language } : {}) } },
      output: { format: { type: 'audio/pcm', rate: SAMPLE_RATE }, speed: v.speed },
    },
  };
  return {
    provider: 'xai', model: XAI_VOICE_MODEL, clientSecret: secret.value, expiresAt: secret.expires_at, session,
    websocketUrl: `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(XAI_VOICE_MODEL)}`,
    protocols: [`xai-client-secret.${secret.value}`],
  };
}

export class RealtimeMintError extends Error { constructor(message: string, public status: number, public detail: string) { super(message); } }
async function mint(url: string, headers: Record<string, string>, body: unknown, who: string): Promise<{ value: string; expires_at: number }> {
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) })
    .catch((e) => ({ ok: false, status: 0, text: async () => String(e?.message ?? e) }) as unknown as Response);
  if (!r.ok) {
    const detail = String(await r.text().catch(() => '')).slice(0, 200);
    throw new RealtimeMintError(r.status === 401 || r.status === 403 ? `${who} rejected the stored key. Check it under Settings → Platform.` : `${who} could not start a voice session (${r.status || 'network error'}).`, r.status, detail);
  }
  const j = (await r.json()) as { value?: string; expires_at?: number; client_secret?: { value?: string; expires_at?: number } };
  const value = j.value ?? j.client_secret?.value;
  if (!value) throw new RealtimeMintError(`${who} did not return a session key.`, 502, '');
  return { value, expires_at: j.expires_at ?? j.client_secret?.expires_at ?? Math.floor(Date.now() / 1000) + 300 };
}

// ---------- health checks ----------
export async function checkProvider(p: SpeechProvider): Promise<string> {
  if (p === 'openai') {
    const r = await fetch(`${OPENAI}/models`, { headers: await auth('openai'), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`OpenAI answered ${r.status}`);
    const j = (await r.json()) as { data?: { id: string }[] };
    const ids = new Set((j.data ?? []).map((m) => m.id));
    const speech = ['gpt-realtime', 'gpt-4o-transcribe', 'gpt-4o-mini-tts'].filter((m) => ids.has(m)).length;
    return ids.size ? `${speech} of 3 speech models available to this key` : 'Key accepted';
  }
  const r = await fetch(`${XAI}/tts/voices`, { headers: await auth('xai'), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`xAI answered ${r.status}`);
  const j = (await r.json()) as { voices?: unknown[] };
  return `${j.voices?.length ?? 0} voices available`;
}
