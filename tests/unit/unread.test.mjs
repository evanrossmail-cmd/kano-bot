// Unit tests for unread badge accounting across chats, agents, and chat-scoped notifications.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'kano-unread-unit-'));
process.env.KANO_HOME = home;
process.env.KANO_TEST_MODE = '1';
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { db, now } = await import('../../server/src/db.ts');
const { getAgent } = await import('../../server/src/agents.ts');
const { appendRow, createChat, ensureMainChat, getChat, markRead } = await import('../../server/src/chats.ts');
const { hub } = await import('../../server/src/lib/hub.ts');
const { listNotifications, notify } = await import('../../server/src/notifications.ts');

function insertAgent(id, profile, name) {
  const t = now();
  db.prepare(
    `INSERT INTO agents(id, profile, name, role, description, avatar_shape, avatar_color, is_main, pinned, sort, created_at, updated_at)
     VALUES (?, ?, ?, '', '', 'orb', 'amber', 0, 0, 0, ?, ?)`,
  ).run(id, profile, name, t, t);
}

test('agent unread counts only its main/chat threads and excludes group, team, and experiment chats', () => {
  insertAgent('agt_a', 'alpha', 'Alpha');
  insertAgent('agt_b', 'beta', 'Beta');
  const main = ensureMainChat('agt_a');
  const side = createChat('agt_a', 'chat', 'Side thread');
  const group = createChat('agt_a', 'group', 'Team', { memberIds: ['agt_a', 'agt_b'] });
  const team = createChat('agt_a', 'team', 'Alpha and Beta', { peerAgentId: 'agt_b' });
  const exp = createChat('agt_a', 'experiment', 'Lab run');

  appendRow(main.id, 'message', { type: 'message', role: 'assistant', text: 'hi' }, { unread: true });
  appendRow(side.id, 'message', { type: 'message', role: 'assistant', text: 'also hi' }, { unread: true });
  appendRow(group.id, 'message', { type: 'message', role: 'assistant', text: 'group msg' }, { unread: true });
  appendRow(team.id, 'message', { type: 'message', role: 'assistant', text: 'team msg' }, { unread: true });
  appendRow(exp.id, 'message', { type: 'message', role: 'assistant', text: 'exp msg' }, { unread: true });

  assert.equal(getChat(group.id)?.unread, 1);
  assert.equal(getChat(team.id)?.unread, 1);
  assert.equal(getChat(exp.id)?.unread, 1);
  assert.equal(getAgent('agt_a')?.unread, 2);
  assert.equal(getAgent('agt_b')?.unread, 0);
});

test('appendRow({ unread: true }) emits a chat event and markRead clears chat unread plus chat-scoped notifications', () => {
  insertAgent('agt_c', 'gamma', 'Gamma');
  const main = ensureMainChat('agt_c');
  const other = createChat('agt_c', 'chat', 'Other');

  const events = [];
  const off = hub.subscribe((ev) => events.push(ev));
  try {
    appendRow(main.id, 'message', { type: 'message', role: 'assistant', text: 'ping' }, { unread: true });
    assert.ok(events.some((e) => e.type === 'chat' && e.chat.id === main.id && e.chat.unread === 1));

    notify({ kind: 'task', text: 'Done in main', agentId: 'agt_c', chatId: main.id });
    notify({ kind: 'task', text: 'Done elsewhere', agentId: 'agt_c', chatId: other.id });

    events.length = 0;
    markRead(main.id);

    assert.equal(getChat(main.id)?.unread, 0);
    assert.equal(getAgent('agt_c')?.unread, 0);
    assert.ok(events.some((e) => e.type === 'chat' && e.chat.id === main.id && e.chat.unread === 0));
    assert.ok(events.some((e) => e.type === 'changed' && e.what === 'notifications'));

    const notices = listNotifications();
    assert.equal(notices.find((n) => n.chatId === main.id)?.read, true);
    assert.equal(notices.find((n) => n.chatId === other.id)?.read, false);

    // Calling markRead again on an already-read chat should not emit duplicate events.
    events.length = 0;
    markRead(main.id);
    assert.equal(events.length, 0);
  } finally {
    off();
  }
});
