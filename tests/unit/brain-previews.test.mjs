// Unit tests for Second Brain preview pipeline:
// - Obsidian Markdown preprocessing (frontmatter, wikilinks, embeds, code-block preservation, macOS custom scheme)
// - HTTP route payload contracts across /brain/vault, /brain/vault/note (+ ?resolve=1), /brain/vault/attachments/:name,
//   /brain/memories/search, /brain/memories/reflect, /brain/activity filter aliases, /brain/overview,
//   /brain/librarian/run, and /brain/hindsight/flush.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-brain-previews-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { db, now } = await import('../../server/src/db.ts');
const { sha256 } = await import('../../server/src/lib/ids.ts');
const { updateHindsightSettings } = await import('../../server/src/hindsight/service.ts');
const { brainApi } = await import('../../server/src/routes/brain.ts');
const vault = await import('../../server/src/vault-notes.ts');
const { stripFrontmatter, preprocessObsidianMarkdown } = await import('../../web/src/lib/vault-markdown.ts');

updateHindsightSettings({ mode: 'disabled' });

// Seed an authenticated owner session so Hono route handlers accept requests
const SESSION_TOKEN = 'test-brain-preview-session';
const ts = now();
db.prepare('INSERT OR REPLACE INTO owner(id, name, pass_hash, created_at) VALUES (1, ?, ?, ?)').run('Owner', 'scrypt$test', ts);
db.prepare('INSERT INTO auth_sessions(token_hash, label, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)')
  .run(sha256(SESSION_TOKEN), 'unit-test', ts, ts, ts + 3600_000);

function req(urlPath, init = {}) {
  const headers = new Headers(init.headers ?? {});
  headers.set('cookie', `kano_session=${SESSION_TOKEN}`);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  return brainApi.request(`/brain${urlPath}`, { ...init, headers });
}

test('vault-markdown: strips LF & CRLF YAML frontmatter without breaking horizontal rules', () => {
  const lf = '---\ntitle: Spec\ntags: [a, b]\n---\n\n# Heading\n\n---\n\nParagraph';
  assert.equal(stripFrontmatter(lf), '# Heading\n\n---\n\nParagraph');

  const crlf = '---\r\ntitle: Spec\r\n---\r\n\r\nBody line';
  assert.equal(stripFrontmatter(crlf), 'Body line');

  const hrOnly = '# Heading\n\n---\n\nBelow rule';
  assert.equal(stripFrontmatter(hrOnly), hrOnly);
});

test('vault-markdown: transforms wikilinks & image embeds while preserving fenced and inline code', () => {
  const raw = [
    '---',
    'title: Preview Test',
    '---',
    '',
    'See [[Research/Architecture]] and [[Daily/Log|Today]].',
    'Image: ![[diagram.png|400]] and named ![[shot.jpg|System Diagram]] and note embed ![[Specs/API]].',
    'Inline code `[[NotALink]]` and `![[not-an-image.png]]` stay literal.',
    '```markdown',
    '[[CodeBlockLink]]',
    '![[code-img.png]]',
    '```',
  ].join('\n');

  const webOut = preprocessObsidianMarkdown(raw);
  assert.ok(!webOut.includes('title: Preview Test'), 'frontmatter stripped');
  assert.ok(webOut.includes('[Research/Architecture](kano-wikilink://open/Research%2FArchitecture)'));
  assert.ok(webOut.includes('[Today](kano-wikilink://open/Daily%2FLog)'));
  assert.ok(webOut.includes('![diagram.png](/api/brain/vault/attachments/diagram.png)'), 'numeric width hint not used as alt');
  assert.ok(webOut.includes('![System Diagram](/api/brain/vault/attachments/shot.jpg)'));
  assert.ok(webOut.includes('[Specs/API](kano-wikilink://open/Specs%2FAPI)'));
  assert.ok(webOut.includes('`[[NotALink]]`'), 'inline code untouched');
  assert.ok(webOut.includes('`![[not-an-image.png]]`'), 'inline embed untouched');
  assert.ok(webOut.includes('[[CodeBlockLink]]'), 'fenced code wikilink untouched');
  assert.ok(webOut.includes('![[code-img.png]]'), 'fenced code embed untouched');

  // Native macOS WKWebView custom scheme rewriting (including standard markdown images pointing at /api/brain/vault/attachments)
  const macOut = preprocessObsidianMarkdown(
    `${raw}\n\nStandard image: ![Chart](/api/brain/vault/attachments/chart.webp)`,
    { attachmentBase: 'kano-vault://attachments' },
  );
  assert.ok(macOut.includes('![diagram.png](kano-vault://attachments/diagram.png)'));
  assert.ok(macOut.includes('![Chart](kano-vault://attachments/chart.webp)'));
});

test('brain routes: vault listing, note payload shape, wikilink resolve=1, version restore, and attachment MIME', async () => {
  // Write a note via PUT /vault/note
  const put1 = await req('/vault/note', {
    method: 'PUT',
    body: JSON.stringify({
      path: 'Research/Second Brain.md',
      content: '---\ntitle: Second Brain\ntags: [memory, vault]\naliases: [SB]\n---\n\n# Second Brain\n\nLinks to [[Inbox/Welcome]].\n',
      reason: 'Initial draft',
    }),
  });
  assert.equal(put1.status, 200);
  const put1Body = await put1.json();
  assert.equal(put1Body.path, 'Research/Second Brain.md', 'flat fields preserved');
  assert.equal(put1Body.note?.path, 'Research/Second Brain.md', 'wrapped note object provided');
  assert.ok(put1Body.note?.content.includes('# Second Brain'));

  // Update note to generate a version entry
  const put2 = await req('/vault/note', {
    method: 'PUT',
    body: JSON.stringify({
      path: 'Research/Second Brain.md',
      content: '---\ntitle: Second Brain\ntags: [memory, vault]\naliases: [SB]\n---\n\n# Second Brain\n\nUpdated body with ![[preview.png]].\n',
      reason: 'Added diagram',
    }),
  });
  assert.equal(put2.status, 200);

  // GET /vault returns both root and vaultPath
  const listRes = await req('/vault');
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.ok(listBody.root && listBody.vaultPath && listBody.root === listBody.vaultPath, 'returns both root and vaultPath');
  assert.ok(listBody.notes.some((n) => n.path === 'Research/Second Brain.md'));

  // GET /vault/note returns wrapped note + flat fields + versions with summary & reason
  const getRes = await req(`/vault/note?path=${encodeURIComponent('Research/Second Brain.md')}`);
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.note?.title, 'Second Brain');
  assert.equal(getBody.title, 'Second Brain');
  assert.ok(getBody.note?.content.includes('Updated body'));
  assert.ok(Array.isArray(getBody.versions) && getBody.versions.length >= 1);
  assert.ok(getBody.versions[0].summary, 'version includes summary');
  assert.equal(getBody.versions[0].reason, getBody.versions[0].summary, 'version includes reason alias');

  // GET /vault/note?path=SB&resolve=1 resolves cross-folder alias/title wikilinks
  const resolvedRes = await req('/vault/note?path=SB&resolve=1');
  assert.equal(resolvedRes.status, 200);
  const resolvedBody = await resolvedRes.json();
  assert.equal(resolvedBody.note?.path, 'Research/Second Brain.md');

  // POST /vault/restore restores the earlier version and returns wrapped + flat payload
  const initialVer = getBody.versions[getBody.versions.length - 1];
  const restoreRes = await req('/vault/restore', {
    method: 'POST',
    body: JSON.stringify({ path: 'Research/Second Brain.md', versionId: initialVer.id }),
  });
  assert.equal(restoreRes.status, 200);
  const restoreBody = await restoreRes.json();
  assert.ok(restoreBody.note?.content.includes('Links to [[Inbox/Welcome]]'));

  // Attachment endpoint returns real image MIME type & nosniff header
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  vault.saveVaultAttachment('preview.png', pngBytes);
  const attRes = await req('/vault/attachments/preview.png');
  assert.equal(attRes.status, 200);
  assert.equal(attRes.headers.get('content-type'), 'image/png');
  assert.equal(attRes.headers.get('x-content-type-options'), 'nosniff');

  // SVG attachment includes sandbox CSP header
  vault.saveVaultAttachment('icon.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
  const svgRes = await req('/vault/attachments/icon.svg');
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');
  assert.ok(svgRes.headers.get('content-security-policy')?.includes('sandbox'));
});

test('brain routes: memories search/reflect, overview cold-start fallback, activity aliases, librarian & flush', async () => {
  // Retain a memory via POST /memories
  const addRes = await req('/memories', {
    method: 'POST',
    body: JSON.stringify({
      content: 'Second Brain previews must render Obsidian Markdown, wikilinks, and embedded images.',
      scope: 'global',
      epistemicType: 'user_explicit',
      importance: 3,
    }),
  });
  assert.equal(addRes.status, 201);
  const memory = await addRes.json();
  assert.ok(memory?.id);

  // Update memory to create a 'correct' activity event
  const patchRes = await req(`/memories/${memory.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      content: 'Second Brain previews render Obsidian Markdown, wikilinks, and images on both Web and macOS.',
      supersedeOld: true,
    }),
  });
  assert.equal(patchRes.status, 200);

  // GET /memories/search returns both results and items
  const searchRes = await req('/memories/search?q=Obsidian%20Markdown');
  assert.equal(searchRes.status, 200);
  const searchBody = await searchRes.json();
  assert.ok(Array.isArray(searchBody.results) && searchBody.results.length >= 1, 'results array populated');
  assert.equal(searchBody.results.length, searchBody.items.length, 'items mirrors results');

  // POST /memories/reflect returns both answer and text
  const reflectRes = await req('/memories/reflect', {
    method: 'POST',
    body: JSON.stringify({ query: 'Obsidian Markdown previews' }),
  });
  assert.equal(reflectRes.status, 200);
  const reflectBody = await reflectRes.json();
  assert.equal(typeof reflectBody.answer, 'string');
  assert.equal(reflectBody.answer, reflectBody.text);
  assert.ok(reflectBody.answer.length > 0);

  // Activity filter aliases work for 'vault' and 'update'
  const vaultActRes = await req('/activity?kind=vault');
  assert.equal(vaultActRes.status, 200);
  const vaultAct = await vaultActRes.json();
  assert.ok(vaultAct.events.length >= 1, 'vault alias matches vault_write events');

  const updateActRes = await req('/activity?kind=update');
  assert.equal(updateActRes.status, 200);
  const updateAct = await updateActRes.json();
  assert.ok(updateAct.events.length >= 1, 'update alias matches correct events');

  // Overview falls back to disk vault listing even if vault_index is cleared
  db.prepare('DELETE FROM vault_index').run();
  const overviewRes = await req('/overview');
  assert.equal(overviewRes.status, 200);
  const overviewBody = await overviewRes.json();
  assert.ok(overviewBody.counts.documents >= 1, 'cold-start overview counts vault notes on disk');
  assert.ok(overviewBody.recentDocs.length >= 1, 'cold-start overview lists recent vault notes');
  assert.ok(overviewBody.health.baseUrl !== undefined && overviewBody.health.queuePending !== undefined);

  // Librarian run returns human-readable message alongside stats summary
  const libRes = await req('/librarian/run', { method: 'POST', body: '{}' });
  assert.equal(libRes.status, 200);
  const libBody = await libRes.json();
  assert.equal(typeof libBody.message, 'string');
  assert.ok(libBody.message.length > 0);

  // Flush returns both processed and flushed counts
  const flushRes = await req('/hindsight/flush', { method: 'POST', body: '{}' });
  assert.equal(flushRes.status, 200);
  const flushBody = await flushRes.json();
  assert.equal(flushBody.flushed, flushBody.processed);
});

test('brain routes: a new note never replaces one that is there, and projects of the same name keep apart', async () => {
  const json = async (p, init) => { const r = await req(p, init); return { status: r.status, body: await r.json() }; };
  const put = (b) => json('/vault/note', { method: 'PUT', body: JSON.stringify(b) });
  assert.equal((await put({ path: 'Notes/Plan.md', content: '# Plan\n\nMine.\n', create: true })).status, 200);
  const again = await put({ path: 'Notes/Plan', content: '# Plan\n\nTemplate.\n', create: true });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /already a note/);
  assert.match((await json('/vault/note?path=Notes%2FPlan.md')).body.note.content, /Mine\./);
  assert.equal((await put({ path: 'Notes/Plan.md', content: '# Plan\n\nEdited.\n' })).status, 200, 'an edit still saves');

  // The owner's own notes may already sit where a project's folder goes.
  await put({ path: 'Projects/orbit-2/Overview.md', content: '# My own overview\n' });
  const make = (name) => json('/projects', { method: 'POST', body: JSON.stringify({ name }) });
  const [a, b] = [(await make('Orbit: 2')).body, (await make('Orbit: 2')).body];
  assert.equal(a.vaultFolder, 'Projects/orbit-2');
  assert.notEqual(b.vaultFolder, a.vaultFolder);
  assert.equal(vault.readVaultNote('Projects/orbit-2/Overview.md').content, '# My own overview\n');
  const second = vault.readVaultNote(`${b.vaultFolder}/Overview.md`);
  assert.equal(second.title, 'Orbit: 2');
  assert.equal(second.frontmatter?.project_id ?? second.projectId, b.id, 'a colon in the name keeps the note tied to its project');
});

test('brain: a fact and its memory are one node, names in any alphabet are found, and saving again resets nothing', async () => {
  const brain = await import('../../server/src/brain.ts');
  const owner = { kind: 'owner', id: 'owner', name: 'You' };
  const text = 'Zoë keeps the spare keys at Café Größe';
  brain.upsertEntity({ kind: 'person', name: 'Zoë' }, owner);
  const res = await req('/retain', { method: 'POST', body: JSON.stringify({ text, category: 'home', entities: ['Zoë'], importance: 3 }) });
  assert.equal(res.status, 201);
  const fact = await res.json();
  brain.brainRetain({ text }, owner);
  const row = db.prepare('SELECT category, entities, importance FROM facts WHERE id=?').get(fact.id);
  assert.deepEqual([row.category, JSON.parse(row.entities), row.importance], ['home', ['Zoë'], 3]);

  brain.brainRetain({ text: 'The gate code is known only to Zoë, not to Zoëlle' }, owner);
  const g = await (await req('/connections')).json();
  assert.equal(g.nodes.filter((n) => n.detail === text).length, 1);
  const zoe = g.nodes.find((n) => n.type === 'person' && n.label === 'Zoë');
  const gate = g.nodes.find((n) => n.detail.startsWith('The gate code'));
  assert.ok(g.edges.some((e) => e.from === gate.id && e.to === zoe.id), 'a name ending in ë is recognised');
  assert.equal(brain.brainRecall('Größe', { includeGraph: false })[0]?.rawId, fact.id);
});
