import assert from 'node:assert/strict';
import { test } from 'node:test';

const tc = await import('../../server/src/turn-context.ts');

test('per-turn context is only used once a profile\'s plugin has proven it collects it', () => {
  assert.equal(tc.turnContextReady('kanoa'), false, 'unknown until the plugin collects once');
  // A collection with nothing staged (for example the agent's first turn) still proves the hook works.
  assert.equal(tc.collectTurnContext('kanoa', 'sess-1'), '');
  assert.equal(tc.turnContextReady('kanoa'), true);
});

test('staged context goes to the matching profile and session only, and a collected run keeps the channel', () => {
  tc.collectTurnContext('kanob', 'warm');
  tc.stageTurnContext('sess-b', 'run_b1', 'kanob', '<kano_turn>time</kano_turn>');
  assert.equal(tc.collectTurnContext('kanoz', 'sess-b'), '', 'another profile never receives it');
  assert.equal(tc.collectTurnContext('kanob', 'sess-other'), '', 'another session never receives it');
  assert.equal(tc.collectTurnContext('kanob', 'sess-b'), '<kano_turn>time</kano_turn>');
  tc.settleTurnContext('sess-b', 'run_b1', true);
  assert.equal(tc.turnContextReady('kanob'), true);
  assert.equal(tc.collectTurnContext('kanob', 'sess-b'), '', 'cleared when the run ends');
});

test('a started run whose context was never collected sends context in the instructions again, until the plugin collects once more', () => {
  tc.collectTurnContext('kanoc', 'warm');
  tc.stageTurnContext('sess-c', 'run_c1', 'kanoc', 'ctx');
  tc.settleTurnContext('sess-c', 'run_c2', true); // a different run in that session does not settle it
  assert.equal(tc.turnContextReady('kanoc'), true);
  tc.settleTurnContext('sess-c', 'run_c1', true);
  assert.equal(tc.turnContextReady('kanoc'), false, 'missed collection turns the channel off');
  tc.collectTurnContext('kanoc', 'sess-c');
  assert.equal(tc.turnContextReady('kanoc'), true, 'and the next collection turns it back on');
});

test('a run Hermes never started does not count against the plugin', () => {
  tc.collectTurnContext('kanod', 'warm');
  tc.stageTurnContext('sess-d', 'run_d1', 'kanod', 'ctx');
  tc.settleTurnContext('sess-d', 'run_d1', false);
  assert.equal(tc.turnContextReady('kanod'), true);
});
