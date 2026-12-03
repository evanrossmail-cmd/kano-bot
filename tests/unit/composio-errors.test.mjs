import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateComposioKey, composioRequest } from '../../server/src/lib/composio-errors.ts';
test('Composio consumer keys get actionable guidance without echoing the key', () => {
  const key = 'ck_private_test_material';
  assert.throws(() => validateComposioKey(' ' + key + ' '), e => /MCP consumer key/.test(e.message) && /Platform/.test(e.message) && !e.message.includes(key));
  assert.doesNotThrow(() => validateComposioKey('ak_test_project'));
});
test('Composio SDK failures never expose raw error bodies', async () => {
  for (const status of [401, 403, 429, 500, undefined]) {
    await assert.rejects(composioRequest(async () => { throw Object.assign(new Error('secret-key-and-provider-body'), { status }); }), e => !e.message.includes('secret-key') && (status !== 401 || /API Keys/.test(e.message)));
  }
  assert.equal(await composioRequest(async () => 'ok'), 'ok');
});
