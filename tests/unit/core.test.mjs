// Unit tests for the small pure pieces the safety properties rest on.
// Run with: npm test   (node's built-in test runner; no outside services, no Hermes)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// The server modules read their settings at import time, so point them at a throwaway home first.
const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-unit-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
after(() => fs.rmSync(home, { recursive: true, force: true }));

const ids = await import('../../server/src/lib/ids.ts');
const logs = await import('../../server/src/lib/log.ts');
const des = await import('../../server/src/lib/des.ts');
const usage = await import('../../server/src/usage.ts');
const groups = await import('../../server/src/groups.ts');
const activity = await import('../../server/src/activity.ts');

test('approval hash: the same payload always hashes the same, whatever the key order', () => {
  const a = ids.payloadHash({ tool: 'draft_email', payload: { to: ['a@example.com'], subject: 'Hi', body: 'x' } });
  const b = ids.payloadHash({ payload: { body: 'x', subject: 'Hi', to: ['a@example.com'] }, tool: 'draft_email' });
  assert.equal(a, b);
});

test('approval hash: any change to the payload changes the hash', () => {
  const base = { tool: 'draft_email', payload: { to: ['a@example.com'], subject: 'Hi', body: 'x' } };
  const h = ids.payloadHash(base);
  assert.notEqual(h, ids.payloadHash({ ...base, payload: { ...base.payload, body: 'x ' } }));
  assert.notEqual(h, ids.payloadHash({ ...base, payload: { ...base.payload, to: ['a@example.com', 'b@example.com'] } }));
  assert.notEqual(h, ids.payloadHash({ ...base, tool: 'apps_run' }));
});

test('token comparison is exact and does not throw on different lengths', () => {
  assert.equal(ids.safeEqual('abc', 'abc'), true);
  assert.equal(ids.safeEqual('abc', 'abd'), false);
  assert.equal(ids.safeEqual('abc', 'abcd'), false);
});

test('logs: a registered secret value never appears in redacted text', () => {
  const secret = 'sk-unit-test-9f8e7d6c5b4a';
  logs.registerRedaction(secret);
  const line = logs.redact(`calling provider with key ${secret} and again ${secret}`);
  assert.ok(!line.includes(secret));
  assert.ok(line.includes('calling provider'));
});

test('VNC authentication: the DES implementation matches the known test vector', () => {
  assert.equal(des.desSelfTest(), true);
  assert.equal(des.vncAuthResponse('password', new Uint8Array(16)).length, 16);
});

test('usage days follow Europe/London, including the clock change', () => {
  // Winter: London midnight is midnight UTC.
  assert.equal(new Date(usage.zonedMidnight(2026, 11, 13, 'Europe/London')).toISOString(), '2026-11-13T00:00:00.000Z');
  // Summer time (from 29 March 2026): London midnight is 23:00 UTC the day before.
  assert.equal(new Date(usage.zonedMidnight(2026, 6, 1, 'Europe/London')).toISOString(), '2026-05-31T23:00:00.000Z');
  // 23:30 UTC on a summer evening is already the next day in London.
  assert.equal(usage.dayKey(Date.UTC(2026, 5, 1, 23, 30)), '2026-06-02');
});

test('group chats: @mentions pick who answers; @all means everyone; no mention means nobody is picked here', () => {
  const members = [{ id: 'a', name: 'Kanto' }, { id: 'b', name: 'Scout' }, { id: 'c', name: 'Ada Lovelace' }];
  const names = (text) => groups.mentioned(text, members).map((m) => m.name);
  assert.deepEqual(names('@Scout can you check this?'), ['Scout']);
  assert.deepEqual(names('thoughts, @ada and @kanto?'), ['Kanto', 'Ada Lovelace']);
  assert.deepEqual(names('@all please summarise'), ['Kanto', 'Scout', 'Ada Lovelace']);
  assert.deepEqual(names('no one in particular'), []);
  assert.deepEqual(names('email scout@example.com about it'), []);
  assert.deepEqual(names('email me@all.com about it'), []);
  assert.deepEqual(names('@Kantobot is a product, not the agent'), []);
  assert.deepEqual(names("@scout's notes, please"), ['Scout']);
});

test('group chats: a full name is not also read as the agent who has only the first name', () => {
  const members = [{ id: 'a', name: 'Ada' }, { id: 'b', name: 'Ada Lovelace' }, { id: 'c', name: 'Zoë' }];
  const names = (text) => groups.mentioned(text, members).map((m) => m.name);
  assert.deepEqual(names('@Ada Lovelace, over to you'), ['Ada Lovelace']);
  assert.deepEqual(names('@Ada, over to you'), ['Ada']);
  assert.deepEqual(names('@Ada and @Ada Lovelace'), ['Ada', 'Ada Lovelace']);
  assert.deepEqual(names('ask @zoë'), ['Zoë']);
});

test('activity labels are derived from the tool that is actually running', () => {
  const a = activity.describeTool('web_search', { query: 'trains to Edinburgh' });
  assert.equal(a.kind, 'researching');
  assert.ok(a.text.length > 0);
  const unknown = activity.describeTool('some_new_tool', {});
  assert.ok(unknown.kind && unknown.text, 'an unknown tool still gets an honest generic label');
});

test('local computer: key names are translated for the desktop, and anything that is not a key is refused', async () => {
  const { xdotoolKey, agentKey } = await import('../../server/src/computers/local.ts');
  assert.equal(xdotoolKey('Enter'), 'Return');
  assert.equal(xdotoolKey('ctrl+l'), 'ctrl+l');
  assert.equal(xdotoolKey('Ctrl+Shift+T'), 'ctrl+shift+t');
  assert.equal(xdotoolKey('cmd+a'), 'super+a');
  assert.equal(xdotoolKey('PageDown'), 'Next');
  assert.equal(xdotoolKey('F5'), 'F5');
  // A "key" is passed to a program on the machine, so it must never be able to carry a command.
  for (const bad of ['a; reboot', '$(id)', 'Return --window 1', '', 'a+b+c+d+e+f']) assert.throws(() => xdotoolKey(bad), undefined, bad);
  // Each agent gets its own Linux user: stable for the agent, different between agents, and free of the agent's name.
  const a = agentKey({ id: 'agt_one' }), b = agentKey({ id: 'agt_two' });
  assert.match(a, /^[a-f0-9]{10}$/);
  assert.equal(a, agentKey({ id: 'agt_one' }));
  assert.notEqual(a, b);
});
