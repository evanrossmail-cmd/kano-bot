// Comprehensive unit tests for Kanto Bot's upgraded Memory & Second Brain architecture (v2):
// - Multi-scope isolated memory banks (global / agent / project)
// - Backend-enforced access control policies
// - Secret scrubbing, credential hard-blocking, and custom privacy exclusions
// - Private chat exclusion from post-turn retention
// - Superseding corrections with audit trail and genuine deletion
// - Obsidian-compatible Knowledge Vault (frontmatter, wikilinks, backlinks, versions/restore, export/import)
// - Internal Librarian review queue (duplicates, contradictions, stale items, link suggestions, approve/reject)
// - Idempotent legacy migration + offline SQLite FTS5 fallback
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-memory-v2-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { db } = await import('../../server/src/db.ts');
const { updateHindsightSettings } = await import('../../server/src/hindsight/service.ts');
const policies = await import('../../server/src/memory/policies.ts');
const scrub = await import('../../server/src/memory/scrub.ts');
const orchestrator = await import('../../server/src/memory/orchestrator.ts');
const migrate = await import('../../server/src/memory/migrate.ts');
const librarian = await import('../../server/src/librarian/index.ts');
const vault = await import('../../server/src/vault-notes.ts');

// Disable external Hindsight HTTP calls in unit tests so fallback & local invariants run deterministically
updateHindsightSettings({ mode: 'disabled' });

const ownerActor = { kind: 'owner', label: 'Owner' };
const ownerHistory = { kind: 'user', name: 'Owner' };

// Seed two agents and two projects directly in SQLite
const now = Date.now();
db.prepare(`
  INSERT INTO agents(id, profile, name, role, avatar_shape, avatar_color, status, created_at, updated_at)
  VALUES (?, ?, ?, ?, 'fox', 'blue', 'ready', ?, ?)
`).run('agent-alpha', 'profile-alpha', 'Alpha', 'Researcher', now, now);
db.prepare(`
  INSERT INTO agents(id, profile, name, role, avatar_shape, avatar_color, status, created_at, updated_at)
  VALUES (?, ?, ?, ?, 'owl', 'green', 'ready', ?, ?)
`).run('agent-beta', 'profile-beta', 'Beta', 'Engineer', now, now);

db.prepare(`
  INSERT INTO projects(id, name, slug, summary, status, vault_folder, created_at, updated_at)
  VALUES (?, ?, ?, ?, 'active', ?, ?, ?)
`).run('proj-apollo', 'Apollo', 'apollo', 'Apollo launch project', 'Projects/apollo', now, now);

db.prepare(`
  INSERT INTO projects(id, name, slug, summary, status, vault_folder, created_at, updated_at)
  VALUES (?, ?, ?, ?, 'active', ?, ?, ?)
`).run('proj-zephyr', 'Zephyr', 'zephyr', 'Zephyr secret project', 'Projects/zephyr', now, now);

// Authorize only agent-alpha on proj-apollo (explicit access restricts other agents to 'none')
policies.setProjectAgentAccess('proj-apollo', 'agent-alpha', 'write');
policies.setProjectAgentAccess('proj-apollo', 'agent-beta', 'none');
policies.setProjectAgentAccess('proj-zephyr', 'agent-beta', 'read');

const alphaActor = { kind: 'agent', agentId: 'agent-alpha', label: 'Alpha' };
const betaActor = { kind: 'agent', agentId: 'agent-beta', label: 'Beta' };

test('v2: multi-scope bank isolation (global shared, agent private isolated, project restricted)', async () => {
  await orchestrator.retainMemory({
    content: 'Owner prefers concise TypeScript solutions with strict types and minimal dependencies.',
    scope: 'global',
    epistemicType: 'user_explicit',
  }, ownerActor);

  await orchestrator.retainMemory({
    content: 'Alpha private mnemonic: always cross-check botanical taxonomy citations in Latin.',
    scope: 'agent',
    agentId: 'agent-alpha',
  }, alphaActor);

  await orchestrator.retainMemory({
    content: 'Beta private mnemonic: benchmark Rust binaries with hyperfine before shipping.',
    scope: 'agent',
    agentId: 'agent-beta',
  }, betaActor);

  await orchestrator.retainMemory({
    content: 'Apollo telemetry uses protobuf v3 frames over QUIC transport.',
    scope: 'project',
    projectId: 'proj-apollo',
  }, alphaActor);

  // Alpha can recall global, its own private bank, and authorized proj-apollo,
  // and must NEVER see Beta's private memory.
  const alphaGlobal = await orchestrator.recallMemories({
    query: 'TypeScript strict types',
    actor: alphaActor,
    agentId: 'agent-alpha',
    skipCache: true,
  });
  assert.equal(alphaGlobal.degraded, true, 'offline Hindsight reports degraded mode');
  assert.equal(alphaGlobal.provider, 'sqlite-fallback', 'falls back to SQLite FTS5 when offline');
  assert.ok(alphaGlobal.items.some((i) => i.content.includes('TypeScript')), 'Alpha sees global memory');

  const alphaOwn = await orchestrator.recallMemories({
    query: 'botanical taxonomy Latin',
    actor: alphaActor,
    agentId: 'agent-alpha',
    skipCache: true,
  });
  assert.ok(alphaOwn.items.some((i) => i.content.includes('botanical taxonomy')), 'Alpha sees own private memory');

  const alphaLeak = await orchestrator.recallMemories({
    query: 'hyperfine Rust binaries',
    actor: alphaActor,
    agentId: 'agent-alpha',
    skipCache: true,
  });
  assert.equal(alphaLeak.items.some((i) => i.content.includes('hyperfine')), false, 'Alpha must not read Beta private memory');

  // Even if Beta explicitly passes agentId: 'agent-alpha', backend policy blocks reading Alpha's private bank
  const betaCrossAgent = await orchestrator.recallMemories({
    query: 'botanical taxonomy',
    actor: betaActor,
    agentId: 'agent-alpha',
    skipCache: true,
  });
  assert.equal(betaCrossAgent.items.some((i) => i.content.includes('botanical taxonomy')), false, 'Cross-agent private recall blocked');

  // Project isolation: Alpha recalls Apollo, Beta cannot recall Apollo
  const alphaApollo = await orchestrator.recallMemories({
    query: 'protobuf QUIC transport',
    actor: alphaActor,
    projectId: 'proj-apollo',
    skipCache: true,
  });
  assert.ok(alphaApollo.items.some((i) => i.content.includes('protobuf v3')), 'Authorized Alpha recalls Apollo memory');

  const betaApollo = await orchestrator.recallMemories({
    query: 'protobuf QUIC transport',
    actor: betaActor,
    projectId: 'proj-apollo',
    skipCache: true,
  });
  assert.equal(betaApollo.items.some((i) => i.content.includes('protobuf v3')), false, 'Unauthorized Beta cannot recall Apollo memory');
});

test('v2: backend-enforced write permissions reject unauthorized writes across scopes', async () => {
  // Restricting writeGlobal via policy strictly blocks agent writes to global scope
  policies.upsertMemoryPolicy('agent', 'agent-beta', { writeGlobal: false });
  assert.equal(policies.canWriteScope({ kind: 'agent', agentId: 'agent-beta' }, 'global'), false);
  await assert.rejects(
    () => orchestrator.retainMemory({ content: 'Unauthorized global write', scope: 'global' }, betaActor),
    /Permission denied/i,
  );

  // Beta cannot write to Alpha's private agent bank
  await assert.rejects(
    () => orchestrator.retainMemory({ content: 'Cross-agent injection', scope: 'agent', agentId: 'agent-alpha' }, betaActor),
    /Permission denied/i,
  );

  // Beta has only 'read' on proj-zephyr, so write must fail while read succeeds
  assert.equal(policies.canReadScope({ kind: 'agent', agentId: 'agent-beta' }, 'project', { projectId: 'proj-zephyr' }), true);
  assert.equal(policies.canWriteScope({ kind: 'agent', agentId: 'agent-beta' }, 'project', { projectId: 'proj-zephyr' }), false);
  await assert.rejects(
    () => orchestrator.retainMemory({ content: 'Read-only project write attempt', scope: 'project', projectId: 'proj-zephyr' }, betaActor),
    /Permission denied/i,
  );

  // Enabling writeGlobal for agent-alpha via policy allows global write
  policies.upsertMemoryPolicy('agent', 'agent-alpha', { writeGlobal: true });
  const okGlobal = await orchestrator.retainMemory({
    content: 'Authorized shared operational guideline from Alpha.',
    scope: 'global',
  }, alphaActor);
  assert.equal(okGlobal.scope, 'global');
});

test('v2: secret detection, credential hard-blocking, and custom exclusion rules', async () => {
  assert.ok(scrub.containsSecret('Use sk-proj-1234567890abcdef1234567890abcdef for inference'));
  assert.ok(scrub.containsSecret('GitHub token ghp_abcdefghijklmnopqrstuvwxyz1234567890'));
  assert.ok(scrub.containsSecret('-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA'));
  assert.equal(scrub.containsSecret('We use Postgres pgvector for local semantic search.'), null);

  await assert.rejects(
    () => orchestrator.retainMemory({ content: 'My API key is sk-proj-1234567890abcdef1234567890abcdef', scope: 'global' }, ownerActor),
    /Refused to store potential secret/i,
  );

  // Custom privacy exclusion rule blocks matching content
  updateHindsightSettings({ exclusions: ['Project-Omega-NDA'] });
  const scrubbed = scrub.scrubForMemory('Discussed Project-Omega-NDA roadmap today.', ['Project-Omega-NDA']);
  assert.equal(scrubbed.blocked, true);

  await assert.rejects(
    () => orchestrator.retainMemory({ content: 'Notes on Project-Omega-NDA milestones', scope: 'global' }, ownerActor),
    /exclusion/i,
  );
  updateHindsightSettings({ exclusions: [] });
});

test('v2: private chats are strictly excluded from post-turn retention', () => {
  const ts = Date.now();
  db.prepare(`
    INSERT INTO chats(id, kind, title, agent_id, hermes_session_id, is_private, created_at, updated_at)
    VALUES ('chat-priv', 'chat', 'Private Session', 'agent-alpha', 'sess-priv-1', 0, ?, ?)
  `).run(ts, ts);
  db.prepare(`
    INSERT INTO chats(id, kind, title, agent_id, hermes_session_id, is_private, created_at, updated_at)
    VALUES ('chat-pub', 'chat', 'Normal Session', 'agent-alpha', 'sess-pub-1', 0, ?, ?)
  `).run(ts, ts);

  policies.setChatPrivacy('chat-priv', true);
  assert.equal(policies.isChatPrivate('chat-priv'), true);

  const before = orchestrator.pendingQueueCount();
  orchestrator.schedulePostTurnRetention({
    agentId: 'agent-alpha',
    chatId: 'chat-priv',
    runId: 'run-priv-1',
    userText: 'We decided to switch our quarterly budget forecast to GBP for all European subsidiaries.',
    assistantText: 'Understood, I will keep all European subsidiary forecasts in GBP moving forward.',
  });
  assert.equal(orchestrator.pendingQueueCount(), before, 'private chat must enqueue zero retention work');

  // Non-private substantive chat DOES enqueue retention work
  orchestrator.schedulePostTurnRetention({
    agentId: 'agent-alpha',
    chatId: 'chat-pub',
    runId: 'run-pub-1',
    userText: 'We decided to deploy the analytics pipeline on Fly.io in the London region every Tuesday.',
    assistantText: 'Noted! Weekly Tuesday deployments to Fly.io London region are now tracked.',
  });
  assert.equal(orchestrator.pendingQueueCount(), before + 1, 'non-private substantive turn enqueues retention');
});

test('v2: superseding correction preserves history and genuine forget removes record cleanly', async () => {
  const original = await orchestrator.retainMemory({
    content: 'Primary deployment region is us-east-1.',
    scope: 'global',
    epistemicType: 'agent_observed',
  }, ownerActor);

  const corrected = await orchestrator.updateMemory(original.id, {
    content: 'Primary deployment region is eu-west-2 (London).',
    supersedeOld: true,
    epistemicType: 'user_explicit',
  }, ownerActor);
  assert.ok(corrected && corrected.id !== original.id, 'superseding edit creates a new active record');

  const oldReloaded = orchestrator.getMemoryRecord(original.id);
  assert.equal(oldReloaded?.status, 'superseded');
  assert.equal(oldReloaded?.supersededBy, corrected.id);

  // Recall should return the corrected memory and not the superseded one
  const hits = await orchestrator.recallMemories({
    query: 'Primary deployment region',
    actor: ownerActor,
    skipCache: true,
  });
  assert.ok(hits.items.some((i) => i.content.includes('eu-west-2')), 'recalled corrected value');
  assert.equal(hits.items.some((i) => i.content.includes('us-east-1')), false, 'superseded value excluded from recall');

  // Genuine deletion removes from SQLite and FTS
  const res = await orchestrator.forgetMemory(corrected.id, ownerActor);
  assert.equal(res.deleted, true);
  assert.equal(orchestrator.getMemoryRecord(corrected.id), null, 'deleted record is no longer returned');

  const afterForget = await orchestrator.recallMemories({
    query: 'eu-west-2 London deployment',
    actor: ownerActor,
    skipCache: true,
  });
  assert.equal(afterForget.items.some((i) => i.id === corrected.id), false, 'deleted record removed from FTS');
});

test('v2: Obsidian Knowledge Vault folders, frontmatter, versions/restore, related notes, and export/import', () => {
  vault.ensureVaultInitialized();
  for (const folder of vault.VAULT_FOLDERS) {
    assert.ok(fs.existsSync(path.join(vault.vaultRoot(), folder)), `folder ${folder} exists`);
  }

  vault.writeVaultNote(
    'Knowledge/Hindsight Architecture.md',
    `---\ntitle: Hindsight Architecture\ntype: knowledge\ntags: [memory, hindsight, pgvector]\n---\n# Hindsight Architecture\nUses embedded pg0 and ONNX embeddings. See [[Knowledge/Vault Design]].\n`,
    ownerHistory,
  );
  vault.writeVaultNote(
    'Knowledge/Vault Design.md',
    `---\ntitle: Vault Design\ntype: knowledge\ntags: [memory, obsidian]\n---\n# Vault Design\nPlain Markdown files with YAML frontmatter and wikilinks.\n`,
    ownerHistory,
  );

  // Overwrite to generate a version snapshot
  vault.writeVaultNote(
    'Knowledge/Hindsight Architecture.md',
    `---\ntitle: Hindsight Architecture\ntype: knowledge\ntags: [memory, hindsight, pgvector]\n---\n# Hindsight Architecture\nUpdated v2 body with RRF reranking and [[Knowledge/Vault Design]].\n`,
    ownerHistory,
  );

  const versions = vault.listVaultVersions('Knowledge/Hindsight Architecture.md');
  assert.ok(versions.length >= 2, 'current and previous versions captured in snapshot history');
  assert.ok(versions[0].content.includes('RRF reranking'), 'versions[0] is the newest revision');
  const prevVersion = versions.find((v) => v.content.includes('embedded pg0'));
  assert.ok(prevVersion, 'prior revision is preserved in vault_versions');

  const restored = vault.restoreVaultVersion('Knowledge/Hindsight Architecture.md', prevVersion.id, ownerHistory);
  assert.ok(restored?.content.includes('embedded pg0'), 'version restore brings back prior content');

  const related = vault.relatedVaultNotes('Knowledge/Hindsight Architecture.md');
  assert.ok(related.some((r) => r.path === 'Knowledge/Vault Design.md'), 'related notes detects wikilink + tag overlap');

  // Export & import into a fresh folder
  const bundle = vault.exportVaultBundle('Knowledge');
  assert.ok(bundle.notes.length >= 2, 'export bundle contains Knowledge notes');
  const imported = vault.importVaultNotes(
    [{ path: 'Resources/Imported Reference.md', content: '# Imported Reference\nPortable markdown note.' }],
    ownerHistory,
  );
  assert.equal(imported.imported, 1);
  assert.ok(vault.readVaultNote('Resources/Imported Reference.md')?.content.includes('Portable markdown'));
});

test('v2: Librarian detects duplicates, contradictions, stale memories, link suggestions, and executes approve/reject', async () => {
  // 1. Near-duplicate pair in global scope
  await orchestrator.retainMemory({
    content: 'Kanto Bot stores its Obsidian knowledge vault inside ~/.kanobot/vault as plain markdown files.',
    scope: 'global',
    epistemicType: 'agent_observed',
  }, ownerActor);
  await orchestrator.retainMemory({
    content: 'Kanto Bot stores its Obsidian knowledge vault inside ~/.kanobot/vault as plain markdown documents.',
    scope: 'global',
    epistemicType: 'agent_observed',
  }, ownerActor);

  // 2. Contradiction pair (same subject, polarity flip)
  await orchestrator.retainMemory({
    content: 'Nightly automated database backups are enabled on the production cluster.',
    scope: 'global',
    epistemicType: 'agent_observed',
  }, ownerActor);
  await orchestrator.retainMemory({
    content: 'Nightly automated database backups are not enabled on the production cluster.',
    scope: 'global',
    epistemicType: 'agent_observed',
  }, ownerActor);

  // 3. Stale unconfirmed memory (> 45 days old)
  const stale = await orchestrator.retainMemory({
    content: 'Maybe the staging server still runs Node 18 on port 4100.',
    scope: 'global',
    epistemicType: 'unconfirmed',
  }, ownerActor);
  const oldTs = Date.now() - 60 * 24 * 60 * 60 * 1000;
  db.prepare('UPDATE memory_records SET created_at=?, updated_at=? WHERE id=?').run(oldTs, oldTs, stale.id);

  // 4. Vault note mentioning another note's title without [[WikiLink]]
  vault.writeVaultNote(
    'Inbox/Unlinked Draft.md',
    '# Unlinked Draft\nWe should review Vault Design carefully before adding more templates.\n',
    ownerHistory,
  );

  const summary = await librarian.runLibrarianPass('unit-test');
  assert.ok(summary.duplicatesFound >= 1, 'detected duplicate pair');
  assert.ok(summary.contradictionsFound >= 1, 'detected contradiction pair');
  assert.ok(summary.staleFound >= 1, 'detected stale unconfirmed memory');
  assert.ok(summary.linkSuggestions >= 1, 'detected unlinked vault title mention');

  const pending = librarian.listProposals({ status: 'pending', limit: 50 });
  const dupProp = pending.find((p) => p.kind === 'duplicate_merge');
  const staleProp = pending.find((p) => p.kind === 'stale_review');
  const linkProp = pending.find((p) => p.kind === 'link_suggestion');
  assert.ok(dupProp && staleProp && linkProp, 'all proposal kinds created');

  // Approve duplicate merge -> supersedes dropped duplicate
  const dupRes = await librarian.approveProposal(dupProp.id);
  assert.equal(dupRes.ok, true);
  assert.equal(dupRes.proposal?.status, 'applied');

  // Approve link suggestion -> appends wikilink to note
  const linkRes = await librarian.approveProposal(linkProp.id);
  assert.equal(linkRes.ok, true);
  const updatedNote = vault.readVaultNote('Inbox/Unlinked Draft.md');
  assert.ok(updatedNote?.content.includes('[[Knowledge/Vault Design]]'), 'approved link suggestion appended wikilink');

  // Reject stale review -> keeps memory intact and marks proposal rejected
  const rej = librarian.rejectProposal(staleProp.id);
  assert.equal(rej?.status, 'rejected');
  assert.ok(orchestrator.getMemoryRecord(stale.id), 'rejected stale proposal keeps the memory');
});

test('v2: idempotent legacy migration preserves legacy facts and decisions without duplicates', async () => {
  const ts = Date.now();
  db.prepare(`
    INSERT INTO facts(id, text, scope, agent_id, project_id, basis, source, created_at, updated_at)
    VALUES ('legacy-fact-1', 'Legacy fact: weekly design sync happens Thursdays at 10am GMT.', 'shared', NULL, NULL, 'stated', '{}', ?, ?)
  `).run(ts, ts);
  db.prepare(`
    INSERT INTO decisions(id, project_id, title, detail, chat_id, decided_at)
    VALUES ('legacy-dec-1', 'proj-apollo', 'Memory Engine', 'Use Hindsight local-first pg0 + ONNX with temporal entity graph', NULL, ?)
  `).run(ts);

  const first = await migrate.migrateLegacyMemory({ force: true });
  assert.ok(first.factsMigrated >= 1, 'migrated legacy fact');
  assert.ok(first.decisionsMigrated >= 1, 'migrated legacy decision');
  assert.ok(fs.existsSync(first.backupPath), 'created pre-migration SQLite backup');

  const countAfterFirst = orchestrator.listMemoryRecords({ limit: 500 }).length;

  // Running again without force returns cached report without re-migrating; forced re-run creates zero duplicates
  const secondNoForce = await migrate.migrateLegacyMemory({ force: false });
  assert.equal(secondNoForce.completedAt, first.completedAt, 'subsequent migration returns cached report');

  const secondForce = await migrate.migrateLegacyMemory({ force: true });
  const countAfterSecond = orchestrator.listMemoryRecords({ limit: 500 }).length;
  assert.equal(countAfterSecond, countAfterFirst, 'forced re-migration produces zero duplicates');
  assert.equal(secondForce.factsMigrated, 0);
  assert.equal(secondForce.decisionsMigrated, 0);

  // Verify overview summary SQL queries work cleanly end-to-end
  const overview = orchestrator.getOverviewSummary();
  assert.ok(overview.counts.memories >= countAfterFirst);
  assert.ok(overview.counts.projects >= 2);
  assert.ok(overview.counts.documents >= 2);
});

test('v2: a better match scores higher, in memories and in vault search', async () => {
  for (const content of ['The cedar bookshelf arrives Tuesday', 'Cedar smells nice', 'The bookshelf in the hall is oak']) {
    await orchestrator.retainMemory({ content, scope: 'agent', agentId: 'agent-alpha' }, alphaActor);
  }
  const res = await orchestrator.recallMemories({ query: 'cedar bookshelf arrives', actor: alphaActor, agentId: 'agent-alpha', scopes: ['agent'], includeVault: false });
  assert.match(res.items[0].content, /cedar bookshelf arrives/);

  for (let i = 0; i < 12; i++) vault.writeVaultNote(`Filler/Note ${i}.md`, `# Note ${i}\n\nNothing much here about item ${i}.`, ownerHistory);
  vault.writeVaultNote('Garden/Marigolds.md', '# Marigolds\n\nMarigolds: water marigolds daily.', ownerHistory);
  vault.writeVaultNote('Garden/Shed.md', '# Shed\n\nThe shed holds tools, pots, soil, twine, gloves and one packet of marigolds behind the ladder by the door.', ownerHistory);
  await vault.syncVaultIndex({ syncHindsight: false });
  const found = vault.searchVaultNotes('marigolds');
  assert.equal(found[0].path, 'Garden/Marigolds.md');
  assert.ok(found[0].score > found[1].score);
});

test('v2: what an agent may not read never comes from the cache or the vault', async () => {
  vault.writeVaultNote('Projects/apollo/Launch codename.md', '---\nproject_id: proj-apollo\n---\n# Launch codename\n\nThe codename is Heliotrope.', ownerHistory);
  await vault.syncVaultIndex({ syncHindsight: false });
  const ask = (actor) => orchestrator.recallMemories({ query: 'Heliotrope codename', actor, scopes: ['global'] });
  const sees = (r) => r.items.some((i) => i.vaultPath === 'Projects/apollo/Launch codename.md');
  assert.equal(sees(await ask(alphaActor)), true);
  assert.equal(sees(await ask(betaActor)), false, 'no access to the project');
  policies.upsertMemoryPolicy('agent', 'agent-alpha', { vaultRead: false });
  assert.equal(sees(await ask(alphaActor)), false, 'the vault switch counts at once');
  policies.upsertMemoryPolicy('agent', 'agent-alpha', { vaultRead: true });
  await assert.rejects(orchestrator.reflectMemories({ query: 'launch', actor: betaActor, agentId: 'agent-beta', projectId: 'proj-apollo' }), /Permission denied/);
});

test('v2: correcting only the capitals keeps the memory', async () => {
  const rec = await orchestrator.retainMemory({ content: 'the owner prefers earl grey', scope: 'global' }, ownerActor);
  const next = await orchestrator.updateMemory(rec.id, { content: 'The owner prefers Earl Grey', supersedeOld: true }, ownerActor);
  assert.equal(next.id, rec.id);
  assert.equal(next.status, 'active');
  assert.equal(next.content, 'The owner prefers Earl Grey');
});

test('v2: a privacy exclusion also applies to an edited memory', async () => {
  updateHindsightSettings({ exclusions: ['project nightjar'] });
  try {
    const rec = await orchestrator.retainMemory({ content: 'The owner has a side project', scope: 'global' }, ownerActor);
    await assert.rejects(orchestrator.updateMemory(rec.id, { content: 'The side project is Project Nightjar' }, ownerActor), /exclusion/);
  } finally { updateHindsightSettings({ exclusions: [] }); }
});

test('v2: deleting reaches Hindsight in the end, and nothing older brings the text back', async (t) => {
  const { hindsightProvider } = await import('../../server/src/memory/hindsight-provider.ts');
  const store = new Map();
  let online = false, deletesWork = true;
  t.mock.method(hindsightProvider, 'isAvailable', async () => online);
  t.mock.method(hindsightProvider, 'retain', async (i) => { store.set(i.documentId, i.content); return { ok: true, async: true }; });
  t.mock.method(hindsightProvider, 'deleteDocument', async (_b, id) => { if (deletesWork) store.delete(id); return deletesWork; });
  db.prepare('DELETE FROM memory_queue').run();

  // Saved and corrected while Hindsight is down: only the newest text is sent.
  const rec = await orchestrator.retainMemory({ content: 'The spare key is under the blue pot', scope: 'global' }, ownerActor);
  await orchestrator.updateMemory(rec.id, { content: 'The spare key is with the neighbour' }, ownerActor);
  assert.equal(orchestrator.pendingQueueCount(), 1);
  online = true;
  const before = orchestrator.getMemoryRecord(rec.id).updatedAt;
  await orchestrator.flushMemoryQueue({ retryAll: true });
  assert.equal(store.get(rec.documentId), 'The spare key is with the neighbour');
  assert.equal(orchestrator.getMemoryRecord(rec.id).updatedAt, before, 'sending it is not an edit');

  // Forgotten while Hindsight refuses: the deletion stays queued until it works.
  await orchestrator.updateMemory(rec.id, { importance: 1 }, ownerActor);
  deletesWork = false;
  const gone = await orchestrator.forgetMemory(rec.id, ownerActor);
  assert.match(gone.disclosure, /as soon as Hindsight can be reached/);
  await orchestrator.flushMemoryQueue({ retryAll: true });
  assert.equal(orchestrator.pendingQueueCount(), 1);
  deletesWork = true;
  await orchestrator.flushMemoryQueue({ retryAll: true });
  assert.equal(store.has(rec.documentId), false);
  assert.equal(orchestrator.pendingQueueCount(), 0);

  // A superseded memory leaves Hindsight too.
  const old = await orchestrator.retainMemory({ content: 'The dentist is on Elm Street', scope: 'global', syncNow: true }, ownerActor);
  assert.equal(store.has(old.documentId), true);
  await orchestrator.updateMemory(old.id, { status: 'superseded' }, ownerActor);
  await orchestrator.flushMemoryQueue({ retryAll: true });
  assert.equal(store.has(old.documentId), false);
});

test('v2: a note with a stray % in a link can still be read', () => {
  vault.writeVaultNote('Notes/Growth.md', '# Growth\n\nSee [the 50% plan](50%.md) for more.', ownerHistory);
  assert.match(vault.readVaultNote('Notes/Growth.md').content, /50% plan/);
});

test('v2: the memory files, the fact ledger and the Second Brain agree', async () => {
  const facts = await import('../../server/src/memory.ts');
  const { profileDir } = await import('../../server/src/hermes/client.ts');
  const { memoryDir } = await import('../../server/src/hermes/profiles.ts');
  const { getAgentCore } = await import('../../server/src/agents.ts');
  const alpha = getAgentCore('agent-alpha');
  fs.mkdirSync(profileDir(alpha.profile), { recursive: true });
  fs.mkdirSync(memoryDir(alpha.profile), { recursive: true });
  const file = (name) => fs.readFileSync(path.join(memoryDir(alpha.profile), name), 'utf8');
  const settle = () => new Promise((r) => setTimeout(r, 20));

  // A pinned memory is in every agent's file, and is never taken for the agent's own note.
  const pinned = await orchestrator.retainMemory({ content: 'The owner lives in Lisbon', scope: 'global', pinnedCore: true }, ownerActor);
  facts.renderAllFiles();
  assert.match(file('USER.md'), /lives in Lisbon/);
  const first = file('USER.md');
  facts.reconcileAgentFiles(alpha);
  facts.renderAllFiles();
  assert.equal(file('USER.md'), first, 'nothing rewrites it differently');
  assert.equal(facts.listFacts().some((f) => f.text.includes('Lisbon')), false);

  // Said once, stored in both: correcting or forgetting either one does it everywhere.
  const both = async (text) => {
    const rec = await orchestrator.retainMemory({ content: text, scope: 'global' }, ownerActor);
    return { rec, fact: facts.addFact({ text, scope: 'shared', basis: 'stated', source: { kind: 'chat' } }, ownerHistory) };
  };
  const a = await both('The owner is allergic to walnuts');
  await orchestrator.updateMemory(a.rec.id, { content: 'The owner is allergic to cashews', supersedeOld: true }, ownerActor);
  assert.equal(facts.getFact(a.fact.id).text, 'The owner is allergic to cashews');
  facts.renderAllFiles();
  assert.match(file('USER.md'), /cashews/);
  assert.doesNotMatch(file('USER.md'), /walnuts/);
  const live = orchestrator.listMemoryRecords({ q: 'cashews', status: 'active' })[0];
  await orchestrator.forgetMemory(live.id, ownerActor);
  assert.equal(facts.getFact(a.fact.id), null);
  facts.renderAllFiles();
  assert.doesNotMatch(file('USER.md'), /cashews/);

  const b = await both('The owner drives a green van');
  facts.updateFact(b.fact.id, { scope: 'agent', agentId: 'agent-beta' }, ownerHistory);
  await settle();
  assert.equal(orchestrator.getMemoryRecord(b.rec.id).scope, 'agent');
  assert.equal(orchestrator.getMemoryRecord(b.rec.id).agentId, 'agent-beta');
  facts.forgetFact(b.fact.id, ownerHistory);
  await settle();
  assert.equal(orchestrator.getMemoryRecord(b.rec.id), null);

  // Another agent's private fact with the same words is not the owner's shared one.
  const own = facts.addFact({ text: 'Fridays are for reports', scope: 'agent', agentId: 'agent-beta', basis: 'inferred', source: { kind: 'chat' } }, ownerHistory);
  const c = await orchestrator.retainMemory({ content: 'Fridays are for reports', scope: 'global' }, ownerActor);
  await orchestrator.forgetMemory(c.id, ownerActor);
  assert.ok(facts.getFact(own.id));

  // Unpinned and forgotten: gone from the file, and not brought back from it.
  await orchestrator.forgetMemory(pinned.id, ownerActor);
  facts.reconcileAgentFiles(alpha);
  assert.doesNotMatch(file('USER.md'), /Lisbon/);
  assert.equal(facts.listFacts().some((f) => f.text.includes('Lisbon')), false);

  // Deleting an agent takes its private memories with it.
  const priv = await orchestrator.retainMemory({ content: 'Beta keeps the build log', scope: 'agent', agentId: 'agent-beta' }, betaActor);
  await orchestrator.forgetAgentMemories('agent-beta');
  assert.equal(orchestrator.getMemoryRecord(priv.id), null);
});
