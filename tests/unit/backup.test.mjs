import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const script = path.resolve(import.meta.dirname, '../../scripts/kano-backup.sh');
const old = (day) => `kano-backup-202601${String(day).padStart(2, '0')}-120000.tar.gz`;

function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-backup-test-'));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.mkdirSync(path.join(dir, 'backups'));
  return dir;
}
const run = (dir, args = [], env = {}) => execFileSync(script, args, { env: { PATH: process.env.PATH, HOME: dir, KANO_HOME: dir, ...env }, encoding: 'utf8' });

test('a backup keeps the five newest and nothing but its own archives is removed', () => {
  const dir = home();
  const backups = path.join(dir, 'backups');
  const others = ['kano-db-before-signin-20260101.db', 'kano-backup-20260101-120000-keep.tar.gz', 'kano-backup-mine.tar.gz'];
  for (const f of [...[1, 2, 3, 4, 5, 6, 7].map(old), ...others]) fs.writeFileSync(path.join(backups, f), 'x');
  run(dir);
  const left = fs.readdirSync(backups);
  for (const f of [...[4, 5, 6, 7].map(old), ...others]) assert.ok(left.includes(f), `${f} kept`);
  assert.equal(left.length, 5 + others.length);
  fs.rmSync(dir, { recursive: true });
});

test('a folder named by hand is never cleaned, 0 keeps all, and a bad number stops before anything happens', () => {
  const dir = home();
  const elsewhere = path.join(dir, 'disk');
  fs.mkdirSync(elsewhere);
  for (const d of [elsewhere, path.join(dir, 'backups')]) for (let i = 1; i <= 7; i++) fs.writeFileSync(path.join(d, old(i)), 'x');
  run(dir, [elsewhere]);
  assert.equal(fs.readdirSync(elsewhere).length, 8);
  run(dir, [], { KANO_BACKUPS_KEEP: '0' });
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 8);
  assert.throws(() => execFileSync(script, [], { env: { PATH: process.env.PATH, HOME: dir, KANO_HOME: dir, KANO_BACKUPS_KEEP: 'few' }, stdio: 'pipe' }));
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 8);
  fs.rmSync(dir, { recursive: true });
});
