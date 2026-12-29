import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-model-providers-'));
process.env.KANO_HOME = tmp;
process.env.KANO_TEST_MODE = '1';

const {
  OAUTH_DEVICE_PROVIDERS,
  listModelProviders,
  parseOAuthOutput,
  removeProviderKey,
  saveProviderKey,
  startProviderOAuth,
} = await import('../../server/src/model-providers.ts');
const { probeCustomModels } = await import('../../server/src/models.ts');

test('parseOAuthOutput extracts Codex ANSI URL and indented device code', () => {
  const sample = [
    'Signing in to OpenAI Codex...',
    '  1. Open this URL in your browser:',
    '     \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m',
    '  2. Enter this one-time code:',
    '     \x1b[94mK7QM-49BX\x1b[0m',
    '',
  ].join('\n');
  const parsed = parseOAuthOutput(sample);
  assert.equal(parsed.verificationUrl, 'https://auth.openai.com/codex/device');
  assert.equal(parsed.userCode, 'K7QM-49BX');
  assert.equal(parsed.errorLine, null);
});

test('parseOAuthOutput extracts Nous / xAI / MiniMax enter-code output and skips docs links', () => {
  const sample = [
    'Docs: https://github.com/NousResearch/hermes-agent/docs/auth',
    '  1. Open: https://portal.nousresearch.com/device?user_code=ABCD-EF12',
    '  2. If prompted, enter code: ABCD-EF12',
  ].join('\n');
  const parsed = parseOAuthOutput(sample);
  assert.equal(parsed.verificationUrl, 'https://portal.nousresearch.com/device?user_code=ABCD-EF12');
  assert.equal(parsed.userCode, 'ABCD-EF12');
});

test('parseOAuthOutput captures failure reasons cleanly', () => {
  const parsed = parseOAuthOutput('Login failed: Device code expired. Run again.');
  assert.match(parsed.errorLine ?? '', /Device code expired/i);
});

test('saveProviderKey and removeProviderKey store, expose, and clear keys cleanly', async () => {
  const initial = await listModelProviders(false);
  const anth0 = initial.providers.find((p) => p.slug === 'anthropic');
  assert.ok(anth0, 'anthropic appears in fallback provider list');
  assert.equal(anth0.keyStored, false);

  const afterSave = await saveProviderKey('anthropic', 'sk-ant-test-1234567890', 'shared');
  const anth1 = afterSave.providers.find((p) => p.slug === 'anthropic');
  assert.equal(anth1?.keyStored, true);
  assert.equal(anth1?.authenticated, true);
  assert.deepEqual(anth1?.keyScopes, ['shared']);

  const afterRemove = await removeProviderKey('anthropic', 'shared');
  const anth2 = afterRemove.providers.find((p) => p.slug === 'anthropic');
  assert.equal(anth2?.keyStored, false);
});

test('startProviderOAuth rejects unsupported providers', async () => {
  assert.ok(OAUTH_DEVICE_PROVIDERS.has('openai-codex'));
  assert.ok(OAUTH_DEVICE_PROVIDERS.has('nous'));
  await assert.rejects(() => startProviderOAuth('anthropic'), /not available/i);
  await assert.rejects(() => startProviderOAuth('; rm -rf /'), /not available/i);
});

test('probeCustomModels discovers models from OpenAI-compatible and Ollama endpoints', async () => {
  let seenAuth = '';
  let mode = 'openai';
  const srv = http.createServer((req, res) => {
    seenAuth = String(req.headers.authorization ?? '');
    if (req.url !== '/v1/models') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (mode === 'openai') {
      res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b' }, { id: 'qwen-3-32b' }, { id: 'llama-3.3-70b' }] }));
    } else {
      res.end(JSON.stringify({ models: [{ name: 'deepseek-r1:14b' }, { id: 'gemma3:12b' }] }));
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/v1`;
  try {
    const openaiList = await probeCustomModels(`${base}/`, 'secret-token');
    assert.deepEqual(openaiList, ['llama-3.3-70b', 'qwen-3-32b']);
    assert.equal(seenAuth, 'Bearer secret-token');

    mode = 'ollama';
    const ollamaList = await probeCustomModels(base);
    assert.deepEqual(ollamaList, ['deepseek-r1:14b', 'gemma3:12b']);

    assert.deepEqual(await probeCustomModels('not-a-url'), []);
    assert.deepEqual(await probeCustomModels('file:///etc/passwd'), []);
  } finally {
    srv.close();
  }
});
