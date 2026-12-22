import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import YAML from 'yaml';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanobot-curator-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const curator = await import('../../server/src/curator.ts');
const slash = await import('../../server/src/slash.ts');

test('Curator validators accept valid IDs and reject CLI flags / traversal', () => {
  assert.equal(curator.isValidSkillName('my-custom-skill_1.2'), true);
  assert.equal(curator.isValidSkillName('--all-unmanaged'), false);
  assert.equal(curator.isValidSkillName('../escape'), false);
  assert.equal(curator.isValidSkillName('a/b'), false);
  assert.equal(curator.isValidSkillName('bad name'), false);

  assert.equal(curator.isValidBackupId('2026-12-03T18-30-00Z'), true);
  assert.equal(curator.isValidBackupId('2026-12-03T18-30-00Z-02'), true);
  assert.equal(curator.isValidBackupId('../etc'), false);
  assert.equal(curator.isValidBackupId('--yes'), false);

  assert.equal(curator.isValidLedgerEntryId('a1b2c3d4e5f6'), true);
  assert.equal(curator.isValidLedgerEntryId('--id'), false);
  assert.equal(curator.isValidLedgerEntryId('not-hex!'), false);
});

test('cleanHermesOutput strips ANSI codes and noisy Command helper lines', () => {
  const cleaned = curator.cleanHermesOutput(
    '  Command helper: helper output was not a KEY=VALUE map; nothing to apply\n\x1b[32mcurator: ENABLED\x1b[0m\nruns: 2\n',
    '',
  );
  assert.equal(cleaned, 'curator: ENABLED\nruns: 2');
});

test('readCuratorConfig & writeCuratorConfig preserve unrelated YAML keys and clamp bounds', () => {
  const profile = 'kanoalpha';
  const pDir = path.join(tmp, 'hermes', 'profiles', profile);
  fs.mkdirSync(pDir, { recursive: true });
  const cfgPath = path.join(pDir, 'config.yaml');
  fs.writeFileSync(cfgPath, YAML.stringify({
    model: { provider: 'anthropic', default: 'claude-sonnet-4-6' },
    timezone: 'Europe/London',
  }));

  // Defaults when curator block is absent
  assert.deepEqual(curator.readCuratorConfig(profile), curator.DEFAULT_CURATOR_CONFIG);

  // Write custom values including out-of-bounds values that should clamp
  const updated = curator.writeCuratorConfig(profile, {
    enabled: false,
    intervalHours: 0, // clamps to 1
    minIdleHours: 4.5,
    staleAfterDays: 10,
    archiveAfterDays: 45,
    consolidate: true,
    pruneBuiltins: true,
    backupEnabled: true,
    backupKeep: 5,
  });
  assert.equal(updated.enabled, false);
  assert.equal(updated.intervalHours, 1);
  assert.equal(updated.minIdleHours, 4.5);
  assert.equal(updated.staleAfterDays, 10);
  assert.equal(updated.archiveAfterDays, 45);
  assert.equal(updated.consolidate, true);
  assert.equal(updated.pruneBuiltins, true);
  assert.equal(updated.backupKeep, 5);

  // Unrelated config keys must remain intact
  const parsed = YAML.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.equal(parsed.model.provider, 'anthropic');
  assert.equal(parsed.timezone, 'Europe/London');
  assert.equal(parsed.curator.consolidate, true);
  assert.equal(parsed.curator.backup.keep, 5);
});

test('curator settings are not written over a config file that cannot be read', () => {
  const dir = path.join(tmp, 'hermes', 'profiles', 'kano_broken');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'config.yaml');
  const text = 'model:\n  default: gpt-6\n  provider: "openai\ncurator: [\n';
  fs.writeFileSync(file, text);
  assert.throws(() => curator.writeCuratorConfig('kano_broken', { enabled: false }), /cannot be read, so nothing was changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('getAgentCuratorSnapshot reads skills, provenance, archives, backups, ledger, and guards report path', () => {
  const profile = 'kanobeta';
  const pDir = path.join(tmp, 'hermes', 'profiles', profile);
  const sDir = path.join(pDir, 'skills');
  fs.mkdirSync(path.join(sDir, 'agent-helper'), { recursive: true });
  fs.mkdirSync(path.join(sDir, 'manual-skill'), { recursive: true });
  fs.mkdirSync(path.join(sDir, 'apple-notes'), { recursive: true });
  fs.mkdirSync(path.join(sDir, '.archive', 'old-skill'), { recursive: true });
  fs.mkdirSync(path.join(sDir, '.curator_backups', '2026-12-01T10-00-00Z'), { recursive: true });
  fs.mkdirSync(path.join(pDir, 'logs', 'curator'), { recursive: true });

  fs.writeFileSync(path.join(sDir, 'agent-helper', 'SKILL.md'), '---\nname: agent-helper\n---\n# Helper\n');
  fs.writeFileSync(path.join(sDir, 'manual-skill', 'SKILL.md'), '---\nname: manual-skill\n---\n# Manual\n');
  fs.writeFileSync(path.join(sDir, 'apple-notes', 'SKILL.md'), '---\nname: apple-notes\n---\n# Notes\n');
  fs.writeFileSync(path.join(sDir, '.bundled_manifest'), 'apple-notes:abc123\n');

  fs.writeFileSync(path.join(sDir, '.usage.json'), JSON.stringify({
    'agent-helper': {
      created_by: 'agent',
      state: 'stale',
      pinned: true,
      locked: false,
      use_count: 5,
      view_count: 2,
      patch_count: 1,
      last_used_at: '2026-11-15T10:00:00+00:00',
    },
    'old-skill': {
      created_by: 'agent',
      state: 'archived',
      archived_at: '2026-11-28T09:00:00+00:00',
      use_count: 1,
      view_count: 0,
      patch_count: 0,
    },
  }));

  const reportFile = path.join(pDir, 'logs', 'curator', '20261201-100000');
  fs.writeFileSync(reportFile, 'Curator report: archived 1 skill\n');

  fs.writeFileSync(path.join(sDir, '.curator_state'), JSON.stringify({
    last_run_at: '2026-12-01T10:00:00+00:00',
    last_run_duration_seconds: 1.4,
    last_run_summary: 'auto: archived 1; llm: skipped',
    last_report_path: reportFile,
    paused: false,
    run_count: 3,
  }));

  fs.writeFileSync(path.join(sDir, '.curator_backups', '2026-12-01T10-00-00Z', 'skills.tar.gz'), 'fake-tar-bytes');
  fs.writeFileSync(path.join(sDir, '.curator_backups', '2026-12-01T10-00-00Z', 'manifest.json'), JSON.stringify({
    id: '2026-12-01T10-00-00Z',
    reason: 'pre-run',
    created_at: '2026-12-01T10:00:00+00:00',
    archive_bytes: 2048,
    skill_files: 12,
  }));

  fs.writeFileSync(path.join(sDir, '.curator_ledger.jsonl'), [
    JSON.stringify({ id: 'aa11bb22cc33', ts: '2026-12-01T10:00:01+00:00', actor: 'curator', action: 'archive', skill: 'old-skill', evidence: { reason: 'idle 35d' } }),
    JSON.stringify({ id: 'dd44ee55ff66', ts: '2026-12-02T12:00:00+00:00', actor: 'user', action: 'pin', skill: 'agent-helper', evidence: {} }),
  ].join('\n') + '\n');

  const agent = { id: 'agent_beta', name: 'Beta', profile };
  const snap = curator.getAgentCuratorSnapshot(agent);

  assert.equal(snap.state.runCount, 3);
  assert.equal(snap.lastReport, 'Curator report: archived 1 skill');
  assert.equal(snap.counts.total, 4);
  assert.equal(snap.counts.managed, 2); // agent-helper + old-skill
  assert.equal(snap.counts.stale, 1);
  assert.equal(snap.counts.archived, 1);
  assert.equal(snap.counts.pinned, 1);
  assert.equal(snap.counts.unmanaged, 1); // manual-skill
  assert.equal(snap.counts.bundled, 1); // apple-notes
  assert.equal(snap.backups.length, 1);
  assert.equal(snap.backups[0].id, '2026-12-01T10-00-00Z');
  assert.equal(snap.backups[0].skillFiles, 12);
  assert.equal(snap.ledger.length, 2);
  assert.equal(snap.ledger[0].id, 'dd44ee55ff66'); // newest first
  assert.equal(snap.ledger[1].detail, 'idle 35d');

  // Path traversal guard: never read files outside the profile directory
  assert.equal(curator.readLastReport(profile, '/etc/passwd'), null);
});

test('pause/resume and pin/lock/adopt fallbacks work cleanly without Hermes installed', async () => {
  const profile = 'kanogamma';
  const sDir = path.join(tmp, 'hermes', 'profiles', profile, 'skills');
  fs.mkdirSync(path.join(sDir, 'draft-tool'), { recursive: true });
  fs.writeFileSync(path.join(sDir, 'draft-tool', 'SKILL.md'), '---\nname: draft-tool\n---\n# Draft\n');
  const agent = { id: 'agent_gamma', name: 'Gamma', profile };

  let res = await curator.setAgentCuratorPaused(agent, true);
  assert.equal(res.ok, true);
  assert.equal(res.snapshot.state.paused, true);

  res = await curator.setAgentCuratorPaused(agent, false);
  assert.equal(res.snapshot.state.paused, false);

  res = await curator.runAgentSkillAction(agent, 'draft-tool', 'adopt');
  let skill = res.snapshot.skills.find((s) => s.name === 'draft-tool');
  assert.equal(skill?.managed, true);
  assert.equal(skill?.unmanaged, false);

  res = await curator.runAgentSkillAction(agent, 'draft-tool', 'pin');
  skill = res.snapshot.skills.find((s) => s.name === 'draft-tool');
  assert.equal(skill?.pinned, true);

  res = await curator.runAgentSkillAction(agent, 'draft-tool', 'lock');
  skill = res.snapshot.skills.find((s) => s.name === 'draft-tool');
  assert.equal(skill?.locked, true);

  await assert.rejects(() => curator.runAgentSkillAction(agent, '--evil', 'pin'), /Invalid skill name/);
});

test('/curator is registered in SLASH_COMMANDS', () => {
  const cmd = slash.SLASH_COMMANDS.find((c) => c.name === 'curator');
  assert.ok(cmd, 'expected /curator in SLASH_COMMANDS');
  assert.match(cmd.usage, /dry-run/);
});
