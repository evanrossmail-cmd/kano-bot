import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import zlib from 'node:zlib';

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-versatility-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');
process.env.KANO_TEST_MODE = '1';

await import('../../server/src/db.ts');
const agentsMod = await import('../../server/src/agents.ts');
const chatsMod = await import('../../server/src/chats.ts');
const fileExtract = await import('../../server/src/file-extract.ts');
const notifications = await import('../../server/src/notifications.ts');
const hubMod = await import('../../server/src/lib/hub.ts');
const mcpClient = await import('../../server/src/mcp-client.ts');
const browserMod = await import('../../server/src/browser.ts');
const macosMod = await import('../../server/src/macos-native.ts');
const playbooksMod = await import('../../server/src/playbooks.ts');
const vaultMod = await import('../../server/src/vault.ts');
const policyMod = await import('../../server/src/policy.ts');

after(() => {
  mcpClient.shutdownMcpClients();
  browserMod.shutdownBrowser();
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

/** Minimal valid ZIP archive builder for testing DOCX & XLSX extractors. */
function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    const comp = zlib.deflateRawSync(dataBuf);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(0, 14); // crc ignored by reader
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('file extraction parses CSV, synthetic DOCX, and synthetic XLSX', async () => {
  const csvPath = path.join(tmp, 'sales.csv');
  fs.writeFileSync(csvPath, 'Region,Revenue,Growth\n"North, US",125000,14%\nEMEA,98000,9%\n');
  const csvRes = fileExtract.extractFileContent(csvPath, 'sales.csv', 'text/csv');
  assert.equal(csvRes.ok, true);
  assert.equal(csvRes.format, 'csv');
  assert.match(csvRes.text, /\| Region \| Revenue \| Growth \|/);
  assert.match(csvRes.text, /North, US/);

  const docxPath = path.join(tmp, 'brief.docx');
  const docxXml = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Quarterly Strategy</w:t></w:r></w:p><w:p><w:r><w:t>Expand MCP &amp; Playbooks</w:t></w:r></w:p></w:body></w:document>`;
  fs.writeFileSync(docxPath, makeZip([{ name: 'word/document.xml', content: docxXml }]));
  const docxRes = fileExtract.extractFileContent(docxPath, 'brief.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(docxRes.ok, true);
  assert.equal(docxRes.format, 'docx');
  assert.match(docxRes.text, /Quarterly Strategy/);
  assert.match(docxRes.text, /Expand MCP & Playbooks/);

  const xlsxPath = path.join(tmp, 'metrics.xlsx');
  const sharedStrings = `<?xml version="1.0"?><sst><si><t>Quarter</t></si><si><t>ARR</t></si><si><t>Q1</t></si><si><t>Q2</t></si></sst>`;
  const sheet1 = `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>420</v></c></row><row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>580</v></c></row></sheetData></worksheet>`;
  fs.writeFileSync(xlsxPath, makeZip([
    { name: 'xl/sharedStrings.xml', content: sharedStrings },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1 },
  ]));
  const xlsxRes = fileExtract.extractFileContent(xlsxPath, 'metrics.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(xlsxRes.ok, true);
  assert.equal(xlsxRes.format, 'xlsx');
  assert.match(xlsxRes.text, /Quarter/);
  assert.match(xlsxRes.text, /580/);
});

test('notifications support quiet hours, preferences, and real-time notification SSE event', () => {
  const prefs = notifications.setNotificationPreferences({
    desktopEnabled: true,
    quietHoursEnabled: true,
    quietStart: '22:00',
    quietEnd: '07:00',
    onPlaybook: true,
    onRunComplete: false,
  });
  assert.equal(prefs.quietHoursEnabled, true);
  assert.equal(notifications.isInQuietHours(prefs, new Date('2026-04-01T23:30:00')), true);
  assert.equal(notifications.isInQuietHours(prefs, new Date('2026-04-01T02:15:00')), true);
  assert.equal(notifications.isInQuietHours(prefs, new Date('2026-04-01T14:00:00')), false);

  const seen = [];
  const off = hubMod.hub.subscribe((ev) => {
    if (ev.type === 'notification') seen.push(ev.notification);
  });
  const created = notifications.notify({
    kind: 'playbook',
    title: 'Report Ready',
    text: 'Quarterly synthesis complete',
    priority: 'high',
    agentId: mainAgent.id,
    chatId: mainChat.id,
  });
  off();
  assert.equal(created.title, 'Report Ready');
  assert.equal(created.priority, 'high');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].id, created.id);
});

test('MCP Hub resolves vault: placeholders and runs a real stdio JSON-RPC MCP server', async () => {
  await vaultMod.createSecret({
    name: 'mcp_demo_token',
    service: 'demo',
    kind: 'api_key',
    value: 'sk-live-secret-999',
    agentIds: [mainAgent.id],
  });

  const resolvedHeaders = await mcpClient.resolveVaultMap({
    Authorization: 'Bearer vault:mcp_demo_token',
    'X-Plain': 'ok',
  });
  assert.equal(resolvedHeaders.Authorization, 'Bearer sk-live-secret-999');
  assert.equal(resolvedHeaders['X-Plain'], 'ok');

  assert.equal(mcpClient.isReadOnlyMcpTool('list_issues'), true);
  assert.equal(mcpClient.isReadOnlyMcpTool('create_issue'), false);

  const sseMsg = mcpClient.parseSseJsonRpc('event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\n\n', 2);
  assert.equal(sseMsg.id, 2);

  // Spin up a minimal stdio MCP server script via node -e to verify end-to-end initialize, tools/list, and tools/call
  const mockScript = path.join(tmp, 'mock-mcp.mjs');
  fs.writeFileSync(mockScript, `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1.0' } } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo_env', description: 'Echo input & token check', inputSchema: { type: 'object', properties: { msg: { type: 'string' } } } }] } }) + '\\n');
  } else if (msg.method === 'tools/call') {
    const hasSecret = process.env.TEST_TOKEN === 'sk-live-secret-999';
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + (msg.params?.arguments?.msg ?? '') + ':secret=' + hasSecret }] } }) + '\\n');
  }
});
`);

  const srv = mcpClient.createMcpServer({
    name: 'Mock MCP',
    transport: 'stdio',
    command: process.execPath,
    args: [mockScript],
    env: { TEST_TOKEN: 'vault:mcp_demo_token' },
    agentIds: [mainAgent.id],
  });

  const synced = await mcpClient.syncMcpServer(srv.id);
  assert.equal(synced.ok, true);
  assert.equal(synced.tools.length, 1);
  assert.equal(synced.tools[0].name, 'echo_env');

  const callOut = await mcpClient.callMcpTool(mainAgent, srv.id, 'echo_env', { msg: 'hello' });
  assert.equal(callOut.isError, false);
  assert.equal(callOut.text, 'echo:hello:secret=true');
  mcpClient.closeMcpConnection(srv.id);
});

test('structured browser URL validation and macOS native capability gating work', () => {
  assert.equal(browserMod.isValidBrowserUrl('example.com/docs').ok, true);
  assert.equal(browserMod.isValidBrowserUrl('file:///etc/passwd').ok, false);
  assert.equal(browserMod.isValidBrowserUrl('javascript:alert(1)').ok, false);
  assert.equal(policyMod.toolCategory('browser_open'), 'computer');
  assert.equal(policyMod.toolCategory('mcp_call_tool'), 'apps');
  assert.equal(policyMod.toolCategory('mac_calendar_list'), 'apps');
  assert.equal(policyMod.toolCategory('mac_clipboard_read'), 'computer');

  const updated = macosMod.setMacosNativeSettings({ enabled: true, calendar: false, shortcuts: true });
  assert.equal(updated.calendar, false);
  assert.equal(updated.shortcuts, true);
  assert.equal(macosMod.isMacosCapabilityEnabled('calendar'), false);
  if (process.platform === 'darwin') {
    assert.equal(macosMod.isMacosCapabilityEnabled('shortcuts'), true);
  }
});

test('multi-step Playbooks support template interpolation, conditions, approval pause/resume, and completion', async () => {
  assert.equal(
    playbooksMod.interpolatePlaybookTemplate('Hi {{input}} -> {{steps.s1.output}} ({{prev}})', {
      input: 'Q2',
      playbook: 'Demo',
      prev: 'DONE',
      outputs: { s1: 'STEP1' },
    }),
    'Hi Q2 -> STEP1 (DONE)',
  );
  assert.equal(playbooksMod.evaluateCondition('All tests passed', 'contains', 'passed'), true);
  assert.equal(playbooksMod.evaluateCondition('All tests passed', 'not_contains', 'failed'), true);

  const pb = playbooksMod.createPlaybook({
    name: 'Release Pipeline',
    description: 'Draft, gate, approve, notify',
    agentId: mainAgent.id,
    steps: [
      { id: 'draft', title: 'Draft notes', kind: 'agent', prompt: 'Draft release for {{input}}' },
      { id: 'check', title: 'Ensure READY', kind: 'condition', sourceStepId: 'draft', operator: 'contains', matchValue: 'READY' },
      { id: 'gate', title: 'Owner signoff', kind: 'approval', message: 'Approve: {{steps.draft.output}}' },
      { id: 'ship', title: 'Publish', kind: 'agent', prompt: 'Publish based on: {{steps.draft.output}}' },
      { id: 'ping', title: 'Notify', kind: 'notify', message: 'Shipped: {{steps.ship.output}}' },
    ],
  });

  const run = playbooksMod.startPlaybookRun(pb.id, {
    input: 'v2.4',
    chatId: mainChat.id,
    sync: true,
    agentRunner: async ({ prompt, step }) => {
      if (step.id === 'draft') return `READY release notes for ${prompt}`;
      if (step.id === 'ship') return `PUBLISHED (${prompt.slice(0, 24)})`;
      return 'ok';
    },
  });

  const paused = await playbooksMod.drivePlaybookRun(run.id);
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(paused.currentStepIndex, 2);
  assert.equal(paused.stepResults[0].status, 'completed');
  assert.equal(paused.stepResults[1].status, 'completed');
  assert.equal(paused.stepResults[2].status, 'awaiting_approval');

  const completed = await playbooksMod.approvePlaybookRun(run.id, { sync: true });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.stepResults[2].status, 'completed');
  assert.equal(completed.stepResults[3].status, 'completed');
  assert.equal(completed.stepResults[4].status, 'completed');
  assert.match(completed.stepResults[4].output, /Shipped: PUBLISHED/);

  // Test condition short-circuit
  const run2 = playbooksMod.startPlaybookRun(pb.id, {
    input: 'v2.5',
    chatId: mainChat.id,
    sync: true,
    agentRunner: async () => 'NOT_YET',
  });
  const shortCircuited = await playbooksMod.drivePlaybookRun(run2.id);
  assert.equal(shortCircuited.status, 'completed');
  assert.equal(shortCircuited.stepResults[1].status, 'completed');
  assert.equal(shortCircuited.stepResults[2].status, 'skipped');
  assert.equal(shortCircuited.stepResults[3].status, 'skipped');
});

test('a silent playbook step finishes in history without owner messages or notifications', async () => {
  const pb = playbooksMod.createPlaybook({
    name: 'Quiet check', agentId: mainAgent.id, description: 'No alerts when there is no result',
    steps: [
      { id: 'check', title: 'Monitor', kind: 'agent', prompt: 'Check for changes' },
      { id: 'notify', title: 'Notify', kind: 'notify', message: '{{prev}}' },
    ],
  });
  const before = chatsMod.listRows(mainChat.id);
  const notices = notifications.listNotifications();
  const run = playbooksMod.startPlaybookRun(pb.id, {
    sync: true, chatId: mainChat.id, agentRunner: async () => '[SILENT]',
  });
  const result = await playbooksMod.drivePlaybookRun(run.id);
  assert.equal(result.status, 'completed');
  assert.equal(result.stepResults[0].output, '');
  assert.deepEqual(chatsMod.listRows(mainChat.id), before);
  assert.deepEqual(notifications.listNotifications(), notices);
});

test('cancelling a playbook while a step is working keeps it cancelled', async () => {
  const pb = playbooksMod.createPlaybook({
    name: 'Cancel me', agentId: mainAgent.id,
    steps: [
      { id: 'one', title: 'First', kind: 'agent', prompt: 'Work' },
      { id: 'two', title: 'Second', kind: 'agent', prompt: 'More work' },
    ],
  });
  const asked = [];
  let finish;
  const start = () => playbooksMod.startPlaybookRun(pb.id, {
    sync: true, chatId: mainChat.id,
    agentRunner: ({ step }) => { asked.push(step.id); return new Promise((resolve, reject) => { finish = { resolve, reject }; }); },
  });
  for (const end of ['resolve', 'reject']) {
    asked.length = 0;
    const run = start();
    const driving = playbooksMod.drivePlaybookRun(run.id);
    playbooksMod.cancelPlaybookRun(run.id);
    finish[end](end === 'resolve' ? 'Done anyway' : new Error('stopped by you'));
    assert.equal((await driving).status, 'cancelled');
    assert.equal(playbooksMod.getPlaybookRun(run.id).status, 'cancelled');
    assert.deepEqual(asked, ['one']);
  }
  assert.equal(playbooksMod.getPlaybook(pb.id).runCount, 2, 'each run is counted once');
});

test('a playbook run cut off by a restart is settled, and one whose steps were changed says so', async () => {
  const pb = playbooksMod.createPlaybook({
    name: 'Interrupted', agentId: mainAgent.id,
    steps: [{ id: 'gate', title: 'Sign-off', kind: 'approval' }, { id: 'ship', title: 'Ship', kind: 'agent', prompt: 'Ship' }],
  });
  const left = playbooksMod.startPlaybookRun(pb.id, { sync: true, chatId: mainChat.id });
  const waiting = playbooksMod.startPlaybookRun(pb.id, { sync: true, chatId: mainChat.id, agentRunner: async () => 'ok' });
  await playbooksMod.drivePlaybookRun(waiting.id);
  playbooksMod.recoverPlaybookRuns();
  assert.equal(playbooksMod.getPlaybookRun(left.id).status, 'failed');
  assert.match(playbooksMod.getPlaybookRun(left.id).error, /restarted/);
  assert.equal(playbooksMod.getPlaybookRun(waiting.id).status, 'awaiting_approval', 'an approval can still be given');

  playbooksMod.updatePlaybook(pb.id, { steps: [{ id: 'only', title: 'Other', kind: 'notify', message: 'Hi' }] });
  const done = await playbooksMod.approvePlaybookRun(waiting.id, { sync: true });
  assert.equal(done.status, 'failed');
  assert.match(done.error, /was changed while the run was waiting/);
});
