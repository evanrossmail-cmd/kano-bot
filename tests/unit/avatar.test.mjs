import assert from 'node:assert/strict';
import { test } from 'node:test';
import { avatarState, reactionFrom } from '../../web/src/avatar/state.ts';
const agent = { status: 'ready', lastActivityAt: 1000 };
const live = (state, kind) => ({ state, activity: kind ? { kind, text: '' } : null, chatId: 'chat', agentId: 'agent' });
test('avatar follows actual tools, approval and offline events, never TTS preparation', () => {
  assert.equal(avatarState(agent, live('running', 'computer'), true, false), 'computer');
  assert.equal(avatarState(agent, live('waiting', 'computer'), true, false), 'waiting');
  assert.equal(avatarState(agent, live('running', 'speaking'), true, false), 'working');
  assert.equal(avatarState(agent, live('running', 'computer'), false, false), 'offline');
  assert.equal(avatarState({ ...agent, status: 'needs_model' }, null, true, false), 'offline');
  assert.equal(avatarState(agent, null, true, false, { listening: true }), 'listening');
  assert.equal(avatarState(agent, null, true, false, { speaking: true }), 'speaking');
});
test('avatar success is one brief event, never replayed from old completed state', () => {
  const result = reactionFrom(live('running'), live('completed'), 2000);
  assert.equal(result.mood, 'success');
  assert.equal(avatarState(agent, null, true, false, undefined, result, 2200), 'success');
  assert.equal(avatarState(agent, null, true, false, undefined, result, 4000), 'idle');
  assert.equal(reactionFrom(live('completed'), live('completed'), 5000), undefined);
  assert.equal(reactionFrom(undefined, live('completed'), 5000), undefined);
  assert.equal(reactionFrom(live('running'), live('cancelled'), 5000), undefined);
});
test('avatar failure persists until a new real run, and approval takes priority', () => {
  const result = reactionFrom(live('running'), live('failed'), 2000);
  assert.equal(avatarState(agent, null, true, false, undefined, result, 10000), 'error');
  assert.equal(avatarState(agent, live('running', 'researching'), true, false, undefined, result), 'researching');
  assert.equal(avatarState(agent, live('waiting'), true, false, undefined, result), 'waiting');
});

test('available agents stay attentive regardless of inactivity or computer state', () => {
  for (const lastActivityAt of [0, Date.now() - 86400000, Date.now()]) {
    assert.equal(avatarState({ ...agent, lastActivityAt, computer: { status: 'stopped' } }, null, true, false), 'idle');
  }
});
