// Speech providers: xAI and OpenAI side by side, against a local stand-in for both APIs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanobot-speech-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';
delete process.env.XAI_API_KEY;
process.env.OPENAI_API_KEY = 'sk-standin-openai';

/** Every request the stand-in saw: path, auth header, and the body (JSON or raw multipart text). */
const seen = [];
const standin = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = raw;
    try { body = JSON.parse(raw); } catch { /* multipart */ }
    seen.push({ path: req.url, auth: req.headers.authorization, body });
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.endsWith('/audio/speech') || req.url.endsWith('/tts')) { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(Buffer.from('ID3fake-mp3')); return; }
    if (req.url.endsWith('/audio/transcriptions') || req.url.endsWith('/stt')) return json({ text: ' hello from the stand-in ' });
    if (req.url.endsWith('/realtime/client_secrets')) return json({ value: req.url.startsWith('/openai') ? 'ek_standin' : 'xai_standin', expires_at: 1900000000 });
    if (req.url.endsWith('/tts/voices')) return json({ voices: [{ voice_id: 'eve', name: 'Eve' }, { voice_id: 'rex', name: 'Rex' }] });
    if (req.url.endsWith('/models')) return json({ data: [{ id: 'gpt-realtime' }, { id: 'gpt-4o-transcribe' }, { id: 'gpt-4o-mini-tts' }, { id: 'gpt-5' }] });
    res.writeHead(404); res.end();
  });
});
await new Promise((r) => standin.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${standin.address().port}`;
process.env.KANO_TEST_OPENAI_URL = `${base}/openai`;
process.env.KANO_TEST_XAI_URL = `${base}/xai`;

after(() => {
  standin.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const speech = await import('../../server/src/speech.ts');
const { setIntegrationKey } = await import('../../server/src/integrations.ts');
const last = (suffix) => [...seen].reverse().find((s) => s.path.endsWith(suffix));
const agent = (voice, voiceLanguage = 'auto', voiceSpeed = 1) => ({ voice, voiceLanguage, voiceSpeed });

test('voice ids say which provider speaks', () => {
  assert.deepEqual(speech.parseVoice('eve'), { provider: 'xai', voice: 'eve' });
  assert.deepEqual(speech.parseVoice('openai:Cedar'), { provider: 'openai', voice: 'cedar' });
  assert.deepEqual(speech.parseVoice(''), { provider: 'xai', voice: 'eve' });
  assert.deepEqual(speech.parseVoice('openai:'), { provider: 'openai', voice: 'marin' });
});

test('with only an OpenAI key, an xAI voice falls back to OpenAI so voice still works', async () => {
  const v = await speech.resolveVoice(agent('eve', 'pt-BR', 1.3));
  assert.equal(v.provider, 'openai');
  assert.equal(v.voice, 'marin');
  assert.equal(v.language, 'pt-BR');
  assert.equal(v.speed, 1.3);
  assert.equal(await speech.dictationProvider(), 'openai');
});

test('OpenAI text to speech sends the model, voice and a language hint', async () => {
  const mp3 = await speech.textToSpeech(await speech.resolveVoice(agent('openai:coral', 'fr')), 'Bonjour');
  assert.equal(mp3.toString(), 'ID3fake-mp3');
  const req = last('/audio/speech');
  assert.equal(req.auth, 'Bearer sk-standin-openai');
  assert.equal(req.body.model, 'gpt-4o-mini-tts');
  assert.equal(req.body.voice, 'coral');
  assert.equal(req.body.input, 'Bonjour');
  assert.equal(req.body.response_format, 'mp3');
  assert.match(req.body.instructions, /French/);
});

test('OpenAI transcription uses the chosen model and a two-letter language', async () => {
  const file = new File([Buffer.alloc(400, 1)], 'dictation.webm', { type: 'audio/webm' });
  const heard = await speech.speechToText(file, 'pt-BR');
  assert.deepEqual(heard, { text: 'hello from the stand-in', provider: 'openai', model: 'gpt-4o-transcribe' });
  const req = last('/audio/transcriptions');
  assert.equal(req.auth, 'Bearer sk-standin-openai');
  assert.match(req.body, /name="model"\r\n\r\ngpt-4o-transcribe/);
  assert.match(req.body, /name="language"\r\n\r\npt\r\n/);
});

test('an OpenAI call gets a short-lived secret, the GA session shape and the right subprotocols', async () => {
  const tools = [{ type: 'function', name: 'send_task', description: 'x', parameters: { type: 'object', properties: {} } }];
  const rt = await speech.mintRealtime(await speech.resolveVoice(agent('openai:cedar', 'de', 1.15)), 'Be brief.', tools);
  assert.equal(rt.provider, 'openai');
  assert.equal(rt.model, 'gpt-realtime');
  assert.equal(rt.clientSecret, 'ek_standin');
  assert.equal(rt.websocketUrl, 'wss://api.openai.com/v1/realtime?model=gpt-realtime');
  assert.deepEqual(rt.protocols, ['realtime', 'openai-insecure-api-key.ek_standin']);
  assert.equal(rt.session.type, 'realtime');
  assert.equal(rt.session.model, undefined, 'the model is fixed by the secret and URL, not sent in session.update');
  assert.equal(rt.session.audio.output.voice, 'cedar');
  assert.equal(rt.session.audio.output.speed, 1.15);
  assert.equal(rt.session.audio.input.transcription.language, 'de');
  assert.equal(rt.session.audio.input.format.rate, 24000);
  const minted = last('/realtime/client_secrets');
  assert.ok(minted.path.startsWith('/openai/'));
  assert.equal(minted.body.session.model, 'gpt-realtime');
  assert.equal(minted.body.session.type, 'realtime');
  assert.equal(minted.body.expires_after.seconds, 300);
});

test('the setup refuses unknown models and the chosen models are used', async () => {
  assert.throws(() => speech.setSpeechSetup({ openai: { realtime: 'gpt-made-up' } }), /not an OpenAI/);
  assert.throws(() => speech.setSpeechSetup({ dictation: 'elevenlabs' }), /Dictation/);
  speech.setSpeechSetup({ openai: { realtime: 'gpt-realtime-mini', tts: 'tts-1-hd', transcribe: 'whisper-1' } });
  const rt = await speech.mintRealtime(await speech.resolveVoice(agent('openai:marin')), 'x', []);
  assert.equal(rt.model, 'gpt-realtime-mini');
  assert.match(rt.websocketUrl, /model=gpt-realtime-mini$/);
  await speech.textToSpeech(await speech.resolveVoice(agent('openai:marin')), 'hi');
  assert.equal(last('/audio/speech').body.model, 'tts-1-hd');
  assert.equal(last('/audio/speech').body.instructions, undefined, 'tts-1 models take no instructions');
  speech.setSpeechSetup({ openai: { realtime: 'gpt-realtime', tts: 'gpt-4o-mini-tts', transcribe: 'gpt-4o-transcribe' } });
});

test('with both keys, each agent speaks with its own provider and dictation follows the setup', async () => {
  await setIntegrationKey('xai', 'xai-standin-key');
  const grok = await speech.resolveVoice(agent('eve'));
  assert.deepEqual([grok.provider, grok.voice], ['xai', 'eve']);
  const oa = await speech.resolveVoice(agent('openai:sage'));
  assert.deepEqual([oa.provider, oa.voice], ['openai', 'sage']);

  assert.equal(await speech.dictationProvider(), 'xai', 'automatic prefers xAI when both keys exist');
  speech.setSpeechSetup({ dictation: 'openai' });
  assert.equal(await speech.dictationProvider(), 'openai');
  speech.setSpeechSetup({ dictation: 'auto' });

  const rt = await speech.mintRealtime(grok, 'x', []);
  assert.equal(rt.provider, 'xai');
  assert.deepEqual(rt.protocols, ['xai-client-secret.xai_standin']);
  assert.match(rt.websocketUrl, /^wss:\/\/api\.x\.ai\//);
  assert.equal(last('/realtime/client_secrets').auth, 'Bearer xai-standin-key');

  const { voices } = await speech.listVoices();
  assert.ok(voices.some((v) => v.id === 'eve' && v.provider === 'xai'));
  assert.ok(voices.some((v) => v.id === 'openai:marin' && v.provider === 'openai'));
  await setIntegrationKey('xai', null);
});

test('Live uses OpenAI when it can (it sees screenshots) and lets the Mac start each reply', async () => {
  await setIntegrationKey('xai', 'xai-standin-key');
  const v = await speech.resolveVoice(agent('eve'), { provider: 'openai' });
  assert.deepEqual([v.provider, v.voice], ['openai', 'marin'], 'an xAI voice gives way to the OpenAI default');
  const own = await speech.resolveVoice(agent('openai:sage'), { provider: 'openai' });
  assert.equal(own.voice, 'sage', 'an OpenAI voice is kept');
  const rt = await speech.mintRealtime(v, 'x', [], { live: true });
  assert.deepEqual(rt.session.audio.input.turn_detection, { type: 'semantic_vad', eagerness: 'high', create_response: false, interrupt_response: true });
  const call = await speech.mintRealtime(v, 'x', []);
  assert.deepEqual(call.session.audio.input.turn_detection, { type: 'server_vad' }, 'ordinary calls are unchanged');
  await setIntegrationKey('xai', null);
});

test('the OpenAI health check names the speech models the key can use', async () => {
  assert.equal(await speech.checkProvider('openai'), '3 of 3 speech models available to this key');
});
