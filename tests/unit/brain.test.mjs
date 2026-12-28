// Unit tests for Kanto Bot's Second Brain: managed Markdown vault, unified memory graph,
// FTS5 + 1-hop recall/reflect, and built-in Streamable HTTP MCP server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-brain-unit-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
after(() => fs.rmSync(home, { recursive: true, force: true }));

await import('../../server/src/db.ts');

const vault = await import('../../server/src/vault-notes.ts');
const brain = await import('../../server/src/brain.ts');
const links = await import('../../server/src/links.ts');
const mcp = await import('../../server/src/mcp.ts');

const owner = { kind: 'user', name: 'Owner' };

test('vault: initializes starter folders and README, supports frontmatter, wikilinks, backlinks, and blocks traversal', () => {
  vault.ensureVaultInitialized();
  const initial = vault.listVaultNotes();
  assert.ok(initial.some((n) => n.path === 'README.md'), 'starter README.md exists');
  for (const folder of vault.VAULT_FOLDERS) {
    assert.ok(fs.existsSync(path.join(vault.vaultRoot(), folder)), `starter folder ${folder} exists`);
  }

  // Path traversal and dotfiles must be rejected
  for (const bad of ['../secret.md', '/etc/passwd', '.obsidian/config.md', 'Guides/../../escape.md', '']) {
    assert.throws(() => vault.normalizeVaultPath(bad), undefined, `should reject ${bad}`);
  }

  // Write two linked notes
  const router = vault.writeVaultNote(
    'Devices/Home Router.md',
    `---\ntitle: Home Router Manual\ntags: [network, homelab]\n---\n# Home Router\nRuns WireGuard and connects to [[Guides/Backup Runbook]] and [[Evan]].\n`,
    owner,
  );
  assert.equal(router.title, 'Home Router Manual');
  assert.deepEqual(router.tags, ['network', 'homelab']);
  assert.deepEqual(router.wikilinks, ['Guides/Backup Runbook', 'Evan']);

  vault.writeVaultNote(
    'Guides/Backup Runbook.md',
    `---\ntags: [homelab, ops]\n---\n# Backup Runbook\nBacks up nightly via [[Home Router]].\n`,
    owner,
  );

  const readBack = vault.readVaultNote('Guides/Backup Runbook.md');
  assert.ok(readBack, 'note can be read back');
  assert.ok(readBack.backlinks.includes('Devices/Home Router.md'), 'backlink computed from wikilink');

  const hits = vault.searchVaultNotes('WireGuard homelab');
  assert.ok(hits.length >= 1 && hits[0].path === 'Devices/Home Router.md', 'search finds WireGuard note');

  // Delete note cleanly
  assert.equal(vault.deleteVaultNote('Guides/Backup Runbook.md', owner), true);
  assert.equal(vault.readVaultNote('Guides/Backup Runbook.md'), null);
});

test('brain: typed entities, fact retain with credential guard, unified graph, FTS5 + 1-hop recall, and reflect', () => {
  const spencer = brain.upsertEntity(
    { kind: 'person', name: 'Spencer', summary: 'Built a local second brain on Mac Studio over Tailscale.', tags: ['ai', 'youtube'] },
    owner,
  );
  const macStudio = brain.upsertEntity(
    { kind: 'device', name: 'Mac Studio', summary: 'Primary local host running Kanto Bot and Ollama.', tags: ['hardware', 'homelab'] },
    owner,
  );

  // Upsert by same name+kind updates existing entity rather than duplicating
  const updatedSpencer = brain.upsertEntity(
    { kind: 'person', name: 'Spencer', summary: 'Built a local second brain on Mac Studio over Tailscale and Obsidian.', tags: ['ai', 'obsidian'] },
    owner,
  );
  assert.equal(updatedSpencer.id, spencer.id);
  assert.deepEqual(updatedSpencer.tags, ['ai', 'obsidian']);
  const preservedTags = brain.upsertEntity({ kind: 'person', name: 'Spencer' }, owner);
  assert.deepEqual(preservedTags.tags, ['ai', 'obsidian']);

  // Credential guard rejects secrets in retained facts
  assert.throws(() => brain.brainRetain({ text: 'My OpenAI key is sk-proj-1234567890abcdef1234567890abcdef' }, owner));
  assert.throws(() => brain.brainRetain({ text: 'SSH password is super-secret-pass' }, owner));

  // Retain a fact linked to entities
  const fact = brain.brainRetain(
    {
      text: 'Spencer connects Claude Code remotely to his Mac Studio second brain over Tailscale.',
      category: 'world',
      entities: ['Spencer', 'Mac Studio'],
      importance: 2,
    },
    owner,
  );
  assert.ok(fact.id);

  // Explicit link between device and vault manual
  links.addLink({
    from: { type: 'entity', id: macStudio.id, label: macStudio.name },
    to: { type: 'vault', id: 'Devices/Home Router.md', label: 'Home Router Manual' },
    relation: 'connected to',
    reason: 'Local homelab network',
    source: { kind: 'owner' },
    status: 'confirmed',
  });

  // Rebuild index and inspect unified graph
  const idx = brain.rebuildBrainIndex();
  assert.ok(idx.indexed >= 4);

  const g = brain.getBrainGraph();
  const nodeIds = new Set(g.nodes.map((n) => n.id));
  assert.ok(nodeIds.has(`entity:${spencer.id}`), 'person node in graph');
  assert.ok(nodeIds.has(`entity:${macStudio.id}`), 'device node in graph');
  assert.ok(nodeIds.has(`fact:${fact.id}`), 'fact node in graph');
  assert.ok(nodeIds.has('vault:Devices/Home Router.md'), 'vault note node in graph');

  // Verify explicit link and entity mention/structural edges exist
  assert.ok(g.edges.some((e) => e.kind === 'explicit' && e.from === `entity:${macStudio.id}` && e.to === 'vault:Devices/Home Router.md'));
  assert.ok(g.edges.some((e) => (e.from === `fact:${fact.id}` && e.to === `entity:${spencer.id}`) || (e.to === `fact:${fact.id}` && e.from === `entity:${spencer.id}`)));

  // Recall should find direct hits AND 1-hop graph neighbors (searching Tailscale directly hits Spencer & fact, and expands to Mac Studio)
  const hits = brain.brainRecall('Tailscale', { limit: 15, includeGraph: true });
  assert.ok(hits.length >= 3, `expected >= 3 hits, got ${hits.length}`);
  assert.ok(hits.some((h) => h.nodeId === `fact:${fact.id}` && h.via === 'direct'), 'direct fact hit found');
  assert.ok(hits.some((h) => h.nodeId === `entity:${spencer.id}` && h.via === 'direct'), 'Spencer entity found');
  assert.ok(hits.some((h) => h.nodeId === `entity:${macStudio.id}` && h.via === 'graph'), '1-hop graph expansion surfaced Mac Studio');

  // Reflect returns a structured brief with stated facts, entities, vault notes, and connections
  const brief = brain.brainReflect('Mac Studio');
  assert.equal(brief.topic, 'Mac Studio');
  assert.ok(brief.summary.includes('Mac Studio'));
  assert.ok(brief.statedFacts.length >= 1, 'reflect surfaces stated facts');
  assert.ok(brief.entities.length >= 1, 'reflect surfaces entities');
  assert.ok(brief.vaultNotes.length >= 1, 'reflect surfaces connected vault manuals');
  assert.ok(brief.connections.length >= 1, 'reflect surfaces graph connections');
});

test('mcp: Streamable HTTP auth, scope enforcement, tool calls, and resources', async () => {
  const rpc = async (body, token) => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    return mcp.mcpRoute.request('/', { method: 'POST', headers, body: JSON.stringify(body) });
  };

  // Unauthenticated request rejected with 401
  const unauth = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(unauth.status, 401);

  // Create read-write and read-only tokens
  const rw = mcp.createMcpToken('Claude Code Test', 'read_write');
  const ro = mcp.createMcpToken('Read Only Client', 'read');
  assert.ok(rw.secret.startsWith('kano_mcp_'));
  assert.equal(mcp.listMcpTokens().length, 2);

  // Initialize handshake
  const initRes = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, rw.secret);
  assert.equal(initRes.status, 200);
  const initJson = await initRes.json();
  assert.equal(initJson.result.serverInfo.name, 'kano-second-brain');

  // Notification returns 202 Accepted
  const notifRes = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, rw.secret);
  assert.equal(notifRes.status, 202);

  // tools/list exposes all 10 Second Brain tools
  const listRes = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, rw.secret);
  const listJson = await listRes.json();
  const toolNames = listJson.result.tools.map((t) => t.name);
  for (const expected of ['brain_recall', 'brain_reflect', 'brain_retain', 'brain_entity_upsert', 'brain_link', 'brain_graph', 'vault_list', 'vault_read', 'vault_write', 'vault_search']) {
    assert.ok(toolNames.includes(expected), `missing MCP tool ${expected}`);
  }

  // Write via read_write token succeeds
  const writeVaultRes = await rpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'vault_write',
      arguments: { path: 'Guides/MCP Setup.md', content: '# MCP Setup\nConnects remote agents to [[Mac Studio]].\n' },
    },
  }, rw.secret);
  const writeVaultJson = await writeVaultRes.json();
  assert.ok(!writeVaultJson.result.isError, 'vault_write succeeded');

  const retainRes = await rpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'brain_retain',
      arguments: { text: 'Remote agents connect to Kanto Bot via Streamable HTTP MCP.', entities: ['Mac Studio'] },
    },
  }, rw.secret);
  const retainJson = await retainRes.json();
  assert.ok(!retainJson.result.isError, 'brain_retain succeeded');

  // Read-only token can recall, but is blocked from write tools
  const roRecall = await rpc({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'brain_recall', arguments: { query: 'Streamable HTTP MCP' } },
  }, ro.secret);
  const roRecallJson = await roRecall.json();
  assert.ok(!roRecallJson.result.isError, 'read-only token can call brain_recall');
  assert.ok(roRecallJson.result.content[0].text.includes('Streamable HTTP MCP'));

  const roWrite = await rpc({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'brain_retain', arguments: { text: 'Should be blocked' } },
  }, ro.secret);
  const roWriteJson = await roWrite.json();
  assert.equal(roWriteJson.result.isError, true, 'read-only token blocked from brain_retain');

  // Resources list + read
  const resList = await rpc({ jsonrpc: '2.0', id: 7, method: 'resources/list' }, ro.secret);
  const resListJson = await resList.json();
  assert.ok(resListJson.result.resources.some((r) => r.uri === 'kano://brain/summary'));
  assert.ok(resListJson.result.resources.some((r) => r.uri === 'kano://vault/Guides/MCP%20Setup.md'));

  const resRead = await rpc({
    jsonrpc: '2.0',
    id: 8,
    method: 'resources/read',
    params: { uri: 'kano://vault/Guides/MCP%20Setup.md' },
  }, ro.secret);
  const resReadJson = await resRead.json();
  assert.ok(resReadJson.result.contents[0].text.includes('Connects remote agents'));

  // Revoking a token immediately invalidates it
  assert.equal(mcp.revokeMcpToken(ro.info.id), true);
  const afterRevoke = await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/list' }, ro.secret);
  assert.equal(afterRevoke.status, 401);
});

test('regressions: short-name entities, vault link resolution & cleanup, MCP malformed/special URIs, and API routes', async () => {
  const { db, now } = await import('../../server/src/db.ts');
  const { sha256 } = await import('../../server/src/lib/ids.ts');
  const { brainApi } = await import('../../server/src/routes/brain.ts');
  const { workApi } = await import('../../server/src/routes/work.ts');

  // 1. Short 2-char entity name ("AI") must NOT generate a bogus empty regex matching every fact
  const ai = brain.upsertEntity({ kind: 'topic', name: 'AI', summary: 'Artificial intelligence' }, owner);
  const unrelatedFact = brain.brainRetain({ text: 'Bananas are yellow fruit kept on the kitchen counter.' }, owner);
  const g1 = brain.getBrainGraph();
  assert.equal(
    g1.edges.some((e) => e.from === `fact:${unrelatedFact.id}` && e.to === `entity:${ai.id}`),
    false,
    '2-char entity name must not create fake mention edge to unrelated fact',
  );

  // 2. resolveEntity rejects empty refs, missing vault notes, and traversal paths; resolves real vault notes
  assert.equal(links.resolveEntity('entity', '   '), null);
  assert.equal(links.resolveEntity('vault', 'Guides/Does Not Exist.md'), null);
  assert.equal(links.resolveEntity('vault', '../escape.md'), null);

  vault.writeVaultNote('Guides/C# & Ops.md', '# C# & Ops\nSpecial filename test.\n', owner);
  const resolvedVault = links.resolveEntity('vault', 'Guides/C# & Ops.md');
  assert.ok(resolvedVault && resolvedVault.id === 'Guides/C# & Ops.md');

  // 3. HTTP /links and /related accept entity + vault types, and deleteVaultNote cleans up dangling links
  const sessToken = 'test-brain-session-token';
  db.prepare('INSERT INTO auth_sessions(token_hash,label,created_at,last_seen_at,expires_at) VALUES (?,?,?,?,?)')
    .run(sha256(sessToken), 'unit-test', now(), now(), now() + 60_000);
  const cookieHeader = { cookie: `kano_session=${sessToken}`, 'content-type': 'application/json' };

  const linkRes = await workApi.request('/links', {
    method: 'POST',
    headers: cookieHeader,
    body: JSON.stringify({
      from: { type: 'entity', id: ai.id },
      to: { type: 'vault', id: 'Guides/C# & Ops.md' },
      relation: 'documented in',
    }),
  });
  assert.equal(linkRes.status, 201, 'POST /links should allow entity -> vault links');

  const relRes = await workApi.request(`/related?type=entity&id=${encodeURIComponent(ai.id)}`, {
    headers: { cookie: `kano_session=${sessToken}` },
  });
  assert.equal(relRes.status, 200);
  const relJson = await relRes.json();
  assert.ok(relJson.links.some((l) => l.to.type === 'vault' && l.to.id === 'Guides/C# & Ops.md'));

  // 4. MCP resources/list encodes '#' safely and resources/read handles it + rejects malformed '%ZZ' with -32002
  const tok = mcp.createMcpToken('Regression MCP', 'read');
  const rpc = (body) => mcp.mcpRoute.request('/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.secret}` },
    body: JSON.stringify(body),
  });
  const resList = await (await rpc({ jsonrpc: '2.0', id: 10, method: 'resources/list' })).json();
  const specialRes = resList.result.resources.find((r) => r.name === 'C# & Ops');
  assert.ok(specialRes, 'C# & Ops note listed in MCP resources');
  assert.ok(specialRes.uri.includes('%23'), 'hash character percent-encoded in MCP vault URI');

  const specialRead = await (await rpc({ jsonrpc: '2.0', id: 11, method: 'resources/read', params: { uri: specialRes.uri } })).json();
  assert.ok(specialRead.result.contents[0].text.includes('Special filename test'));

  const badUriRes = await rpc({ jsonrpc: '2.0', id: 12, method: 'resources/read', params: { uri: 'kano://vault/%ZZ' } });
  assert.equal(badUriRes.status, 200, 'malformed percent-encoding returns JSON-RPC error, not HTTP 500');
  const badUriJson = await badUriRes.json();
  assert.equal(badUriJson.error.code, -32002);

  // Deleting the vault note cleans up its explicit links
  assert.equal(vault.deleteVaultNote('Guides/C# & Ops.md', owner), true);
  assert.equal(links.listLinks({ type: 'vault', id: 'Guides/C# & Ops.md' }).length, 0);

  // 5. PATCH /brain/entities/:id returns 404 on unknown id and preserves kind/name on partial update
  const missingPatch = await brainApi.request('/brain/entities/ent_does_not_exist', {
    method: 'PATCH',
    headers: cookieHeader,
    body: JSON.stringify({ summary: 'nope' }),
  });
  assert.equal(missingPatch.status, 404);

  const partialPatch = await brainApi.request(`/brain/entities/${ai.id}`, {
    method: 'PATCH',
    headers: cookieHeader,
    body: JSON.stringify({ summary: 'Updated AI summary' }),
  });
  assert.equal(partialPatch.status, 200);
  const patchedEntity = await partialPatch.json();
  assert.equal(patchedEntity.kind, 'topic', 'partial PATCH preserves existing kind');
  assert.equal(patchedEntity.name, 'AI', 'partial PATCH preserves existing name');
  assert.equal(patchedEntity.summary, 'Updated AI summary');
});

