import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-power-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';

const dbMod = await import('../../server/src/db.ts');
const agentsMod = await import('../../server/src/agents.ts');
const chatsMod = await import('../../server/src/chats.ts');
const fileCreate = await import('../../server/src/file-create.ts');
const fileExtract = await import('../../server/src/file-extract.ts');
const watchersMod = await import('../../server/src/watchers.ts');
const forgeMod = await import('../../server/src/custom-tools.ts');
const sandboxMod = await import('../../server/src/sandbox.ts');
const slashMod = await import('../../server/src/slash.ts');
const macosMod = await import('../../server/src/macos-native.ts');
const policyMod = await import('../../server/src/policy.ts');
const vaultMod = await import('../../server/src/vault.ts');
const attachmentsMod = await import('../../server/src/attachments.ts');

after(() => {
  watchersMod.stopWatcherEngine();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const mainAgent = await agentsMod.createAgent({
  name: 'Clive',
  role: 'Main assistant',
  description: 'Test agent',
  provider: 'test',
  model: 'test-model',
  isMain: true,
});
const mainChat = chatsMod.ensureMainChat(mainAgent.id);

// 1. Real File Creation (.xlsx, .docx, .pptx) + Round-Trip Extraction
test('file creation: generates valid XLSX with formulas and round-trips via extractFileContent', async () => {
  const buf = fileCreate.createXlsxBuffer([
    {
      name: 'Budget',
      rows: [
        ['Category', 'Q1', 'Q2', 'Total'],
        ['Cloud', 1200, 1450, '=SUM(B2:C2)'],
        ['AI APIs', 300, 420, '=SUM(B3:C3)'],
      ],
    },
    {
      name: 'Notes',
      rows: [['Owner', 'Evan'], ['Status', 'Active']],
    },
  ]);
  assert.equal(buf[0], 0x50); // 'P'
  assert.equal(buf[1], 0x4b); // 'K'
  const outPath = path.join(tmp, 'budget.xlsx');
  fs.writeFileSync(outPath, buf);
  const extracted = fileExtract.extractFileContent(outPath, 'budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(extracted.ok, true);
  assert.ok(extracted.text.includes('Cloud'));
  assert.ok(extracted.text.includes('1450'));
  assert.ok(extracted.text.includes('AI APIs'));
});

test('file creation: generates valid DOCX and round-trips via extractFileContent', async () => {
  const md = '# Quarterly Brief\n\n## Highlights\n\n- Revenue grew 42%\n- Churn dropped below 2%\n\nAll teams hit targets.';
  const buf = fileCreate.createDocxBuffer('Quarterly Brief', md);
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);
  const outPath = path.join(tmp, 'brief.docx');
  fs.writeFileSync(outPath, buf);
  const extracted = fileExtract.extractFileContent(outPath, 'brief.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(extracted.ok, true);
  assert.ok(extracted.text.includes('Quarterly Brief'));
  assert.ok(extracted.text.includes('Revenue grew 42%'));
  assert.ok(extracted.text.includes('All teams hit targets.'));
});

test('file creation: generates valid PPTX slide deck ZIP archive', () => {
  const buf = fileCreate.createPptxBuffer('Kanto Roadmap', [
    { title: 'Vision', bullets: ['Private local-first agents', 'Real deliverables'] },
    { title: 'Milestones', bullets: ['Tool Forge', 'Watchers', 'Deep Research'] },
  ]);
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);
  assert.ok(buf.length > 500);
  assert.ok(buf.toString('latin1').includes('ppt/slides/slide1.xml'));
  assert.ok(buf.toString('latin1').includes('ppt/slides/slide2.xml'));
});

// 2. Stateful Watchers: Diffing, Price/Keyword/Regex Conditions & CRUD
test('watchers: diffing, price extraction, conditions, and CRUD lifecycle', () => {
  const diff = watchersMod.computeLineDiff('Price: $1,999\nStatus: Out of stock', 'Price: $1,599\nStatus: In stock');
  assert.ok(diff.includes('- Price: $1,999'));
  assert.ok(diff.includes('+ Price: $1,599'));

  const prices = watchersMod.extractPrices('Was $2,499.00, now $1,799.50 USD');
  assert.deepEqual(prices, [2499, 1799.5]);

  const belowHit = watchersMod.evaluateWatcherCondition('price_below', '1850', 'Price: $2,100', 'Price: $1,799.50');
  assert.equal(belowHit.matched, true);

  const belowMiss = watchersMod.evaluateWatcherCondition('price_below', '1500', 'Price: $2,100', 'Price: $1,799.50');
  assert.equal(belowMiss.matched, false);

  const containsHit = watchersMod.evaluateWatcherCondition('contains', 'in stock', 'Sold out', 'Item is now In Stock!');
  assert.equal(containsHit.matched, true);

  const regexHit = watchersMod.evaluateWatcherCondition('regex', 'v2\\.[0-9]+', 'v1.9', 'Released v2.4 today');
  assert.equal(regexHit.matched, true);

  // The rest of the page changing is no reason to report the same thing again.
  const again = (type, value, before, after) => watchersMod.evaluateWatcherCondition(type, value, before, after).matched;
  assert.equal(again('price_below', '1850', 'Price: $1,799. 3 left', 'Price: $1,799. 2 left'), false);
  assert.equal(again('price_below', '1850', 'Price: $1,799', 'Price: $1,599'), true);
  assert.equal(again('price_below', '1850', '', 'Price: $1,799'), true);
  assert.equal(again('regex', 'v2\\.[0-9]+', 'v2.4, 10 downloads', 'v2.4, 11 downloads'), false);
  assert.equal(again('regex', 'v2\\.[0-9]+', 'v2.4', 'v2.5'), true);

  const w = watchersMod.createWatcher({
    name: 'Release Monitor',
    kind: 'web',
    target: 'https://example.com/releases',
    conditionType: 'contains',
    conditionValue: 'v3.0',
    intervalSec: 600,
    agentId: mainAgent.id,
  });
  assert.equal(w.name, 'Release Monitor');
  assert.equal(w.enabled, true);

  const updated = watchersMod.updateWatcher(w.id, { enabled: false, intervalSec: 1200 });
  assert.equal(updated?.enabled, false);
  assert.equal(updated?.intervalSec, 1200);

  // Pointing it at another page starts from a new baseline instead of comparing the two.
  dbMod.db.prepare("UPDATE watchers SET last_hash='h', last_snapshot='old page' WHERE id=?").run(w.id);
  assert.equal(watchersMod.updateWatcher(w.id, { name: 'Renamed' })?.lastHash, 'h');
  assert.equal(watchersMod.updateWatcher(w.id, { target: 'https://example.com/news' })?.lastHash, '');

  assert.ok(watchersMod.listWatchers().some((x) => x.id === w.id));
  watchersMod.deleteWatcher(w.id);
  assert.ok(!watchersMod.listWatchers().some((x) => x.id === w.id));
});

// 3. Tool Forge (Custom Tools): Node & Python execution + Vault secret scrubbing
test('tool forge: creates, runs Node & Python tools, injects & scrubs Vault secrets', async () => {
  await vaultMod.createSecret({
    name: 'forge_test_key',
    service: 'test',
    kind: 'api_key',
    value: 'sk-super-secret-value-999',
    agentIds: [mainAgent.id],
  });

  const nodeTool = forgeMod.createCustomTool({
    name: 'double_and_leak_check',
    description: 'Doubles n and echoes secret to verify scrubbing',
    runtime: 'node',
    secretNames: ['forge_test_key'],
    code: `
      const args = JSON.parse(process.env.KANO_TOOL_ARGS || '{}');
      const key = process.env.KANO_SECRET_FORGE_TEST_KEY || '';
      console.log(JSON.stringify({ doubled: Number(args.n || 0) * 2, hadKey: key.length > 10, leaked: key }));
    `,
  });
  const nodeRes = await forgeMod.runCustomTool(nodeTool.name, { n: 21 }, mainAgent);
  assert.equal(nodeRes.ok, true);
  assert.equal(nodeRes.output.doubled, 42);
  assert.equal(nodeRes.output.hadKey, true);
  assert.equal(nodeRes.output.leaked, '[REDACTED]');
  assert.ok(!nodeRes.stdout.includes('sk-super-secret-value-999'));

  const pyTool = forgeMod.createCustomTool({
    name: 'py_sum_list',
    description: 'Sums a list of numbers in Python',
    runtime: 'python',
    code: `
import json, os
args = json.loads(os.environ.get("KANO_TOOL_ARGS", "{}"))
nums = args.get("nums", [])
print(json.dumps({"total": sum(nums)}))
`,
  });
  const pyRes = await forgeMod.runCustomTool(pyTool.name, { nums: [10, 20, 12] }, mainAgent);
  assert.equal(pyRes.ok, true);
  assert.equal(pyRes.output.total, 42);

  forgeMod.deleteCustomTool(nodeTool.id);
  forgeMod.deleteCustomTool(pyTool.id);
  assert.equal(forgeMod.listCustomTools().length, 0);
});

// 4. Persistent Sandboxed Code & Data Runner
test('sandbox: persists files across runs and auto-attaches outputs/ artifacts', async () => {
  // Stage a chat attachment into the sandbox
  const csvAtt = attachmentsMod.saveAttachmentBuffer(mainChat.id, 'sales.csv', Buffer.from('month,rev\nJan,100\nFeb,250\n'), 'text/csv');

  const run1 = await sandboxMod.runSandboxCode({
    chatId: mainChat.id,
    runtime: 'node',
    attachmentIds: [csvAtt.id],
    code: `
      const fs = require('node:fs');
      const lines = fs.readFileSync('files/sales.csv', 'utf8').trim().split('\\n').slice(1);
      const total = lines.reduce((sum, l) => sum + Number(l.split(',')[1]), 0);
      fs.writeFileSync('state.json', JSON.stringify({ total }));
      console.log('total=' + total);
    `,
  });
  assert.equal(run1.ok, true, run1.stderr || run1.error);
  assert.ok(run1.stdout.includes('total=350'));

  // Run 2 reads persisted state.json using ESM and writes an SVG chart to outputs/
  const run2 = await sandboxMod.runSandboxCode({
    chatId: mainChat.id,
    runtime: 'node',
    code: `
      import fs from 'node:fs';
      const { total } = JSON.parse(fs.readFileSync('state.json', 'utf8'));
      fs.writeFileSync('outputs/revenue.svg', '<svg xmlns="http://www.w3.org/2000/svg"><text>' + total + '</text></svg>');
      console.log('exported=' + total);
    `,
  });
  assert.equal(run2.ok, true, run2.stderr || run2.error);
  assert.equal(run2.newAttachments.length, 1);
  assert.equal(run2.newAttachments[0].name, 'revenue.svg');
  assert.equal(run2.newAttachments[0].mime, 'image/svg+xml');

  const listing = sandboxMod.listSandboxFiles(mainChat.id);
  assert.equal(listing.hasState, true);
  assert.ok(listing.files.some((f) => f.relPath === 'files/sales.csv'));
  assert.ok(listing.outputs.some((f) => f.relPath === 'outputs/revenue.svg'));

  sandboxMod.resetSandbox(mainChat.id);
  const afterReset = sandboxMod.listSandboxFiles(mainChat.id);
  assert.equal(afterReset.files.length, 0);
  assert.equal(afterReset.outputs.length, 0);
  assert.equal(afterReset.hasState, false);
});

// 5. Deep Research Slash Command & Policy Categories
test('slash & policy: /research is registered and power tool categories resolve properly', () => {
  assert.ok(slashMod.SLASH_COMMANDS.some((c) => c.name === 'research'));
  const parsed = slashMod.parseSlashInput('/research Local LLM inference tradeoffs --pdf --deep');
  assert.equal(parsed?.command, 'research');
  assert.equal(parsed?.args, 'Local LLM inference tradeoffs --pdf --deep');

  assert.equal(policyMod.toolCategory('sandbox_exec'), 'terminal');
  assert.equal(policyMod.toolCategory('forge_create_tool'), 'terminal');
  assert.equal(policyMod.toolCategory('export_file'), 'files');
  assert.equal(policyMod.toolCategory('mac_active_context'), 'computer');
  assert.equal(policyMod.toolCategory('mac_mail_search'), 'apps');
  assert.equal(policyMod.toolCategory('create_watcher'), 'web');
  assert.equal(policyMod.toolCategory('deep_research'), 'web');
});

// 6. Native macOS Finder & Mail Settings Gating
test('macos native: finder & mail settings persist and gate cleanly', () => {
  const initial = macosMod.getMacosNativeSettings();
  assert.equal(typeof initial.finder, 'boolean');
  assert.equal(typeof initial.mail, 'boolean');

  const updated = macosMod.setMacosNativeSettings({ enabled: true, finder: true, mail: true });
  assert.equal(updated.finder, true);
  assert.equal(updated.mail, true);

  const disabled = macosMod.setMacosNativeSettings({ finder: false, mail: false });
  assert.equal(disabled.finder, false);
  assert.equal(disabled.mail, false);
});
