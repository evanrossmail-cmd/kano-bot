import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_PRESETS, presetById, presetForRole } from '../../server/src/presets.ts';
import { BASE_TOOLSETS, LOCAL_TOOLSETS, OPTIONAL_TOOLSETS } from '../../server/src/agents.ts';
import { defaultSoul, presetSoulSection } from '../../server/src/hermes/profiles.ts';

test('presets have unique ids and roles, and only known toolsets', () => {
  assert.equal(new Set(AGENT_PRESETS.map((p) => p.id)).size, AGENT_PRESETS.length);
  assert.equal(new Set(AGENT_PRESETS.map((p) => p.role.toLowerCase())).size, AGENT_PRESETS.length);
  const known = new Set([...BASE_TOOLSETS, ...OPTIONAL_TOOLSETS]);
  for (const p of AGENT_PRESETS) {
    for (const t of p.extraToolsets) assert.ok(known.has(t), `${p.id}: unknown toolset ${t}`);
    // Local shell/file tools follow the execution scope, never the preset's own list.
    for (const t of LOCAL_TOOLSETS) assert.ok(!p.extraToolsets.includes(t), `${p.id}: ${t} must come from execTarget`);
  }
});

test('the coder preset runs locally and its habits land in the soul', () => {
  const coder = presetById('coder');
  assert.equal(coder?.execTarget, 'local');
  assert.equal(presetForRole('  coder '), coder);
  assert.equal(presetForRole('Main assistant'), null);
  const soul = defaultSoul('Bob', 'Coder', '', 'Evan');
  assert.match(soul, /## As a coder/);
  for (const h of coder.habits) assert.ok(soul.includes(`- ${h}`));
  assert.deepEqual(presetSoulSection('Travel planner'), []);
  assert.doesNotMatch(defaultSoul('Ann', 'Travel planner', '', 'Evan'), /## As a/);
});
