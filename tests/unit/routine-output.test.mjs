import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'kano-outcomes-'));
process.env.KANO_HOME = home;
process.env.KANO_HERMES_HOME = join(home, 'profiles');
process.env.KANO_TEST_MODE = '1';
delete process.env.KANO_DB_PATH;
const { db } = await import('../../server/src/db.ts');
const { takeChatNotes } = await import('../../server/src/notes.ts');
const { archivedOutcome, deliverRoutine, routineOutcome } = await import('../../server/src/routine-output.ts');
const { routinesChat } = await import('../../server/src/routines.ts');
const { clearApprovalNotice, listNotificationsSince, notify, setNotificationPreferences } = await import('../../server/src/notifications.ts');
const { hub } = await import('../../server/src/lib/hub.ts');
after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });

test('routine silence markers and empty results stay private', () => {
  for (const raw of ['', '\n\t', '[SILENT] no news', 'NO_REPLY', '**no_reply**', 'internal\n[SILENT]',
    'HEARTBEAT_OK', 'No output.', 'No results found.', 'Nothing to report.', 'No updates', 'No changes detected.']) {
    assert.equal(routineOutcome(raw), '', raw);
  }
  for (const raw of ['I corrected a NO_REPLY check.', 'No changes were needed because the patch is live.',
    'Report\n\n## Response\nAll 27 checks passed.']) assert.equal(routineOutcome(raw), raw);
});

test('Hermes response frames exclude the prompt and reject partial writes', () => {
  const prompt = 'Read this 🌍\n## Response\nNever show this.\n**Response Characters:** 5\n## Response\n\nFalse';
  const response = '☀️ Good morning\n## Response\n12 items';
  const frame = '# Cron Job: Morning\n**Prompt Characters:** ' + [...prompt].length + '\n## Prompt\n\n'
    + prompt + '\n\n**Response Characters:** ' + [...response].length + '\n## Response\n\n' + response + '\n';
  assert.equal(archivedOutcome(frame), response);
  assert.equal(archivedOutcome(frame.replaceAll('\n', '\r\n')), response);
  assert.equal(archivedOutcome(frame.slice(0, -4)), null);
  assert.equal(archivedOutcome(frame.slice(0, -response.length - 3)), null);
  assert.equal(archivedOutcome('# Cron Job: Sample\n## Prompt\n' + prompt + '\n## Response\n [SILENT]'), '');
  assert.equal(archivedOutcome('# Cron Job: Sample\n## Prompt\n' + prompt + '\n## Response\n Delivered!'), 'Delivered!');
  assert.equal(archivedOutcome('# Cron Job: Sample\n## Prompt\nPrivate instructions'), '');
  assert.equal(archivedOutcome('# Cron Job: Sample\n**Mode:** no_agent (script)\n**Status:** silent (wakeAgent=false)\n'), '');
  assert.equal(archivedOutcome('# Cron Job: Sample\n**Status:** no_change (agent run suppressed)\n'), '');
  assert.equal(archivedOutcome('# Cron Job: Sample\n**Mode:** no_agent (script)\n\n---\n\nNotice\n'), 'Notice');
});

test('only the owning agent receives a single Main chat message, note, and unread increment', () => {
  const add = db.prepare('INSERT INTO agents (id,profile,name,created_at,updated_at) VALUES (?,?,?,1,1)');
  add.run('a','one','Alex');
  add.run('b','two','Scout');
  assert.equal(deliverRoutine('b', 'job', 'Weather', 'quiet', '[SILENT]'), true);
  assert.equal(deliverRoutine('b', 'job', 'Weather', 'quiet', 'retry'), false);
  assert.equal(db.prepare('SELECT * FROM chats').all().length, 0);
  assert.equal(deliverRoutine('b', 'job', 'Weather', 'sunrise', 'Sunny'), true);
  assert.equal(deliverRoutine('b', 'job', 'Weather', 'sunrise', 'Sunny'), false);
  assert.equal(deliverRoutine('b', 'job', 'Weather', 'night', '   '), true);
  const entries = db.prepare('SELECT c.id,c.kind,c.agent_id,c.unread,r.body FROM chats c JOIN rows r ON r.chat_id=c.id').all();
  assert.equal(entries.length, 1);
  const { id: chatId, body, ...chat } = entries[0];
  assert.deepEqual(chat, { agent_id: 'b', kind: 'main', unread: 1 });
  assert.deepEqual(JSON.parse(body), { type: 'message', role: 'assistant', text: 'Sunny', from: { kind: 'routine', id: 'job', name: 'Weather' } });
  assert.equal(db.prepare('SELECT count(*) n FROM routine_runs_seen').get().n, 3);
  const notes = takeChatNotes(chatId, 'b');
  assert.equal(notes.length, 1);
  assert.match(notes[0], /Weather.*Sunny/);
  const resolved = routinesChat({ id: 'b' });
  assert.equal(resolved.id, chatId);
  assert.equal(resolved.kind, 'main');
  assert.equal(db.prepare("SELECT count(*) n FROM chats WHERE kind='routine'").get().n, 0);
});

test('a routine result notifies once, a quiet run or a playbook step does not, and the setting turns the alert off', () => {
  const alerts = [];
  const stop = hub.subscribe((event) => { if (event.type === 'notification') alerts.push(event.notification); });
  try {
    deliverRoutine('b', 'job', 'Weather', 'alert', 'Rain\nfrom noon');
    deliverRoutine('b', 'job', 'Weather', 'alert', 'Rain\nfrom noon');
    deliverRoutine('b', 'job', 'Weather', 'alert-quiet', '[SILENT]');
    deliverRoutine('b', 'playbook:step', 'Collect', 'step', 'Collected three links.');
    assert.deepEqual(alerts.map(({ kind, title, text, agentId }) => ({ kind, title, text, agentId })),
      [{ kind: 'routine', title: 'Weather', text: 'Rain from noon', agentId: 'b' }]);
    setNotificationPreferences({ onRoutine: false });
    deliverRoutine('b', 'job', 'Weather', 'muted', 'Wind');
    assert.equal(alerts.length, 1);
  } finally { stop(); setNotificationPreferences({ onRoutine: true }); }
});

test('a pending approval counts once towards the badge and its notice is retired with it', () => {
  db.prepare('UPDATE notifications SET read=1').run();
  const chatId = db.prepare('SELECT id FROM chats LIMIT 1').get().id;
  db.prepare("INSERT INTO approvals(id,run_id,chat_id,agent_id,tool,title,detail,payload,status,created_at) VALUES ('apr','run',?,'b','terminal','Run','ls','{}','pending',1)").run(chatId);
  notify({ kind: 'approval', text: 'Run a command', agentId: 'b', chatId, metadata: { approvalId: 'apr' } });
  notify({ kind: 'agent', text: 'Hello', agentId: 'b', chatId });
  const before = listNotificationsSince(0);
  assert.deepEqual([before.unreadCount, before.pendingApprovals], [1, 1]);
  db.prepare("UPDATE approvals SET status='allowed' WHERE id='apr'").run();
  clearApprovalNotice('apr');
  const after = listNotificationsSince(0);
  assert.deepEqual([after.unreadCount, after.pendingApprovals], [1, 0]);
});

test('a phone catching up is not sent alerts that are switched off or arrived in quiet hours', () => {
  db.prepare('UPDATE notifications SET read=1').run();
  const chatId = db.prepare('SELECT id FROM chats LIMIT 1').get().id;
  const texts = () => listNotificationsSince(0).notifications.map((n) => n.text);
  notify({ kind: 'routine', text: 'Morning summary', agentId: 'b', chatId });
  notify({ kind: 'agent', text: 'Urgent', priority: 'high', agentId: 'b', chatId });
  assert.deepEqual(texts(), ['Morning summary', 'Urgent']);
  setNotificationPreferences({ onRoutine: false });
  assert.deepEqual(texts(), ['Urgent']);
  const clock = (offset) => { const d = new Date(Date.now() + offset); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  setNotificationPreferences({ onRoutine: true, quietHoursEnabled: true, quietStart: clock(-3600000), quietEnd: clock(3600000) });
  assert.deepEqual(texts(), ['Urgent']);
  assert.equal(listNotificationsSince(0).unreadCount, 2);
  setNotificationPreferences({ quietHoursEnabled: false });
});
