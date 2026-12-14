import assert from 'node:assert/strict';
import fs from 'node:fs';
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
