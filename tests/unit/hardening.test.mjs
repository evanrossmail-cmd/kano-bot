// Regression tests for backend security, data-integrity, and scaling hardening.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-harden-unit-'));
const outside = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-outside-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
after(() => {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const { db } = await import('../../server/src/db.ts');
const auth = await import('../../server/src/auth.ts');
const vault = await import('../../server/src/vault-notes.ts');
const brain = await import('../../server/src/brain.ts');
const mcp = await import('../../server/src/mcp.ts');
const feed = await import('../../server/src/feed.ts');
const usage = await import('../../server/src/usage.ts');

const owner = { kind: 'owner', id: null, name: 'Owner' };

test('auth: malformed percent-encoded cookie does not throw URIError', () => {
  assert.equal(auth.ownerFromCookieHeader('kano_session=%E0%A4%A'), false);
  assert.equal(auth.ownerFromCookieHeader('foo=bar; kano_session=%ZZinvalid'), false);
});

test('vault: blocks symlinks escaping the vault folder on read, write, and list', () => {
  vault.ensureVaultInitialized();
  const secretFile = path.join(outside, 'secret.md');
  fs.writeFileSync(secretFile, '# Secret Outside Vault\nTop secret content.', 'utf8');

  const notesDir = path.join(vault.vaultRoot(), 'Notes');
  fs.mkdirSync(notesDir, { recursive: true });
  const dirLink = path.join(notesDir, 'escape-dir');
  fs.symlinkSync(outside, dirLink, 'dir');

  const fileLink = path.join(vault.vaultRoot(), 'Notes', 'escape-file.md');
  fs.symlinkSync(secretFile, fileLink, 'file');

  assert.throws(() => vault.normalizeVaultPath('Notes/escape-dir/secret.md'));
  assert.throws(() => vault.normalizeVaultPath('Notes/escape-file.md'));
  assert.equal(vault.readVaultNote('Notes/escape-file.md'), null);
  assert.throws(() => vault.writeVaultNote('Notes/escape-dir/pwn.md', '# pwn', owner));
  assert.throws(() => vault.writeVaultNote('Notes/escape-file.md', '# pwn', owner));

  const listed = vault.listVaultNotes();
  assert.ok(!listed.some((n) => n.path.includes('escape-')), 'symlinks are excluded from vault listing');
});

test('mcp: enforces sharedOnly scope (never leaks private agent facts) and caps batch size', async () => {
  const { secret } = mcp.createMcpToken('Hardening Test', 'read_write');
  const postMcp = (body) =>
    mcp.mcpRoute.request('/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  brain.brainRetain({ text: 'Private agent canary zeta-9911 only for agent A', scope: 'agent', agentId: 'agt_private_a' }, owner);
  brain.brainRetain({ text: 'Shared team canary omega-4422 visible everywhere', scope: 'shared' }, owner);

  const recallRes = await postMcp({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'brain_recall', arguments: { query: 'canary', limit: 20 } },
  });
  assert.equal(recallRes.status, 200);
  const recallJson = await recallRes.json();
  const recallText = recallJson.result.content[0].text;
  assert.ok(recallText.includes('omega-4422'), 'shared fact is returned');
  assert.ok(!recallText.includes('zeta-9911'), 'private agent fact must not leak over MCP recall');

  const reflectRes = await postMcp({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'brain_reflect', arguments: { topic: 'zeta-9911' } },
  });
  const reflectData = JSON.parse((await reflectRes.json()).result.content[0].text);
  assert.equal(reflectData.statedFacts.length, 0, 'private agent fact must not leak in MCP reflect statedFacts');
  assert.equal(reflectData.inferredFacts.length, 0, 'private agent fact must not leak in MCP reflect inferredFacts');

  const graphRes = await postMcp({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'brain_graph', arguments: {} },
  });
  const graphText = (await graphRes.json()).result.content[0].text;
  assert.ok(!graphText.includes('zeta-9911'), 'private agent fact must not leak over MCP graph');

  // Batch size > 25 must be rejected cleanly
  const oversized = Array.from({ length: 26 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' }));
  const batchRes = await postMcp(oversized);
  assert.equal(batchRes.status, 400);
  const emptyRes = await postMcp([]);
  assert.equal(emptyRes.status, 400);
});

test('brainRecall: hydrates older FTS5 facts beyond the 300-node graph cap', () => {
  const baseTs = Date.now() - 10_000_000;
  const insert = db.prepare(
    'INSERT INTO facts(id,text,scope,agent_id,project_id,basis,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  db.transaction(() => {
    insert.run('fct_oldest_needle', 'Unique historical archivalneedle-77881234', 'shared', null, null, 'stated', '{}', baseTs, baseTs);
    for (let i = 0; i < 310; i++) {
      const ts = baseTs + (i + 1) * 1000;
      insert.run(`fct_pad_${i}`, `Filler recent shared memory entry number ${i}`, 'shared', null, null, 'stated', '{}', ts, ts);
    }
  })();
  brain.markIndexDirty();
  const hits = brain.brainRecall('archivalneedle-77881234', { sharedOnly: true, limit: 10 });
  assert.ok(hits.some((h) => h.rawId === 'fct_oldest_needle'), 'older fact beyond 300 cap is hydrated from FTS5');
});

test('feed: rejects non-http/https URLs in postFeedItem', () => {
  const badRes = feed.postFeedItem({
    agentId: null,
    title: 'XSS test',
    summary: 'desc',
    url: 'javascript:alert(1)',
    source: null,
    publishedAt: null,
    topic: null,
    kind: 'update',
  });
  const goodRes = feed.postFeedItem({
    agentId: null,
    title: 'Good link',
    summary: 'desc',
    url: 'https://example.com/news',
    source: null,
    publishedAt: null,
    topic: null,
    kind: 'update',
  });
  assert.equal(badRes.item?.url, null);
  assert.equal(badRes.item?.source, null);
  assert.equal(goodRes.item?.url, 'https://example.com/news');
  assert.equal(goodRes.item?.source, 'example.com');
});

test('usage: recordComputer ignores free local provider and bills only orgo', () => {
  const before = db.prepare("SELECT COUNT(*) n FROM usage_events WHERE kind='computer'").get().n;
  usage.recordComputer(600, 'local');
  const afterLocal = db.prepare("SELECT COUNT(*) n FROM usage_events WHERE kind='computer'").get().n;
  assert.equal(afterLocal, before, 'local VM runtime must not be billed as Orgo');
  usage.recordComputer(600, 'orgo');
  const afterOrgo = db.prepare("SELECT COUNT(*) n FROM usage_events WHERE kind='computer'").get().n;
  assert.equal(afterOrgo, before + 1, 'orgo cloud runtime is recorded');
});
