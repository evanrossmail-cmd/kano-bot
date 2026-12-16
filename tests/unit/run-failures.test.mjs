// A failed Hermes run says why, whichever field Hermes put the reason in, and quota failures are recognised.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-run-failures-'));
process.env.KANO_HOME = tmp;
process.env.KANO_TEST_MODE = '1';
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { runFailureText } = await import('../../server/src/hermes/client.ts');
const { isQuotaOrRateLimitError } = await import('../../server/src/model-providers.ts');

test('an exception or client error is reported as Hermes gave it', () => {
  assert.equal(runFailureText({ error: 'HTTP 401: invalid api key' }), 'HTTP 401: invalid api key');
  assert.equal(runFailureText({ message: 'boom' }), 'boom');
});

test('an unfinished turn is explained from its output, then its exit reason, never a bare "failed"', () => {
  const copy = 'Gemini rate-limited every one of 3 attempts. Wait a minute and send /retry, or switch models with /model.';
  assert.equal(runFailureText({ output: copy, turn_exit_reason: 'repeated_outer_errors(429)' }), copy);
  assert.equal(runFailureText({ error: 'agent run failed', output: copy }), copy, "Hermes's generic placeholder never hides the real explanation");
  assert.match(runFailureText({ turn_exit_reason: 'empty_response_exhausted' }), /empty replies/);
  assert.match(runFailureText({ turn_exit_reason: 'repeated_outer_errors(Connection reset)' }), /repeated_outer_errors\(Connection reset\)/);
  assert.match(runFailureText({ output: '   ' }), /without a reason from Hermes/);
});

test('Hermes failure copy for rate limits counts as a quota error, so the fallback model is tried', () => {
  assert.equal(isQuotaOrRateLimitError('Gemini rate-limited every one of 3 attempts'), true);
  assert.equal(isQuotaOrRateLimitError('rate limited'), true);
  assert.equal(isQuotaOrRateLimitError('HTTP 429'), true);
  assert.equal(isQuotaOrRateLimitError('The model kept returning empty replies.'), false);
});

test('a provider that stays down or silent after retries also tries the fallback model; a bad request does not', async () => {
  const { shouldTryFallbackModel } = await import('../../server/src/model-providers.ts');
  for (const msg of [
    'Gemini returned a server error on all 3 attempts. Wait a minute and send /retry.',
    "Gemini didn't respond in time on any of 3 attempts.",
    "Gemini didn't answer after 3 attempts.",
    'Gemini sent back an empty or broken reply 3 times — it is probably overloaded or rate-limiting you.',
    'The model kept returning empty replies.',
    'HTTP 503 Service Unavailable',
    'Gemini rate-limited every one of 3 attempts',
  ]) assert.equal(shouldTryFallbackModel(msg), true, msg);
  for (const msg of [
    "Model 'x' isn't available on Gemini. Pick a different model with /model.",
    'HTTP 401: invalid api key',
    "This conversation has grown too long for gemini-4 to read",
  ]) assert.equal(shouldTryFallbackModel(msg), false, msg);
});
