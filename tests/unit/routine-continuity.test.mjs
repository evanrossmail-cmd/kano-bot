import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanobot-routine-continuity-'));
process.env.KANO_HOME = tmp;
process.env.KANO_HERMES_HOME = path.join(tmp, 'hermes');
process.env.KANO_HERMES_INSTALL = path.join(tmp, 'no-hermes');

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const routines = await import('../../server/src/routines.ts');

test('hasContinuity detects Hermes context_from self/jobId and boolean continuity', () => {
  assert.equal(routines.hasContinuity({ id: 'abc123def456', context_from: ['self'] }), true);
  assert.equal(routines.hasContinuity({ id: 'abc123def456', context_from: 'SELF' }), true);
  assert.equal(routines.hasContinuity({ id: 'abc123def456', context_from: ['deadbeef0001', 'self'] }), true);
  assert.equal(routines.hasContinuity({ id: 'abc123def456', context_from: ['abc123def456'] }), true);
  assert.equal(routines.hasContinuity({ id: 'abc123def456', continuity: true }), true);

  assert.equal(routines.hasContinuity({ id: 'abc123def456', context_from: ['deadbeef0001'] }), false);
  assert.equal(routines.hasContinuity({ id: 'abc123def456', context_from: [] }), false);
  assert.equal(routines.hasContinuity({ id: 'abc123def456' }), false);
  assert.equal(routines.hasContinuity(null), false);
});

test('applyContinuityRefs adds/removes self while preserving external context_from refs', () => {
  assert.deepEqual(routines.applyContinuityRefs(undefined, 'job1', true), ['self']);
  assert.deepEqual(routines.applyContinuityRefs(['self'], 'job1', true), ['self']);
  assert.deepEqual(routines.applyContinuityRefs(['upstream999'], 'job1', true), ['upstream999', 'self']);

  assert.deepEqual(routines.applyContinuityRefs(['upstream999', 'self'], 'job1', false), ['upstream999']);
  assert.deepEqual(routines.applyContinuityRefs(['job1', 'upstream999'], 'job1', false), ['upstream999']);
  assert.equal(routines.applyContinuityRefs(['self'], 'job1', false), null);
  assert.equal(routines.applyContinuityRefs(null, 'job1', false), null);
});

test('writeContinuityToJobsFile updates jobs.json atomically and rejects invalid IDs', () => {
  const profile = 'kanotest';
  const cronDir = path.join(tmp, 'hermes', 'profiles', profile, 'cron');
  fs.mkdirSync(cronDir, { recursive: true });
  const jobsPath = path.join(cronDir, 'jobs.json');
  fs.writeFileSync(
    jobsPath,
    JSON.stringify({
      jobs: [
        { id: 'aabbccddeeff', name: 'Morning digest', context_from: ['112233445566'] },
        { id: '112233445566', name: 'Upstream collector' },
      ],
    }, null, 2),
  );

  // Enable continuity: adds 'self' while keeping upstream ref
  routines.writeContinuityToJobsFile(profile, 'aabbccddeeff', true);
  let parsed = JSON.parse(fs.readFileSync(jobsPath, 'utf8'));
  assert.deepEqual(parsed.jobs[0].context_from, ['112233445566', 'self']);
  assert.equal(parsed.jobs[1].context_from, undefined);

  // Disable continuity: removes 'self' while keeping upstream ref
  routines.writeContinuityToJobsFile(profile, 'aabbccddeeff', false);
  parsed = JSON.parse(fs.readFileSync(jobsPath, 'utf8'));
  assert.deepEqual(parsed.jobs[0].context_from, ['112233445566']);

  // Enable then disable on job with no other refs removes context_from cleanly
  routines.writeContinuityToJobsFile(profile, '112233445566', true);
  parsed = JSON.parse(fs.readFileSync(jobsPath, 'utf8'));
  assert.deepEqual(parsed.jobs[1].context_from, ['self']);

  routines.writeContinuityToJobsFile(profile, '112233445566', false);
  parsed = JSON.parse(fs.readFileSync(jobsPath, 'utf8'));
  assert.equal('context_from' in parsed.jobs[1], false);

  // Rejects invalid / flag-like IDs
  assert.throws(() => routines.writeContinuityToJobsFile(profile, '--evil', true), /Invalid routine ID/);
  assert.throws(() => routines.writeContinuityToJobsFile(profile, '../escape', true), /Invalid routine ID/);
});
