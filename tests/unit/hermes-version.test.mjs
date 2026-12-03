import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { taggedVersion } from '../../server/src/hermes/version.ts';

test('the Hermes version comes from its local release tag, even when its remote never answers', async (t) => {
  // A remote that accepts connections and then says nothing, like a stalled GitHub.
  let connections = 0;
  const sockets = new Set();
  const stalled = net.createServer((socket) => { connections++; sockets.add(socket); socket.on('error', () => {}); });
  await new Promise((resolve) => stalled.listen(0, '127.0.0.1', resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-version-'));
  t.after(() => { for (const s of sockets) s.destroy(); stalled.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('remote', 'add', 'origin', `http://127.0.0.1:${stalled.address().port}/hermes.git`);
  git('commit', '-q', '--allow-empty', '-m', 'release');
  git('tag', '-a', 'v1.2.3', '-m', 'v1.2.3');
  git('tag', 'canary-9');
  const started = Date.now();
  assert.equal(await taggedVersion(dir), '1.2.3');
  assert.ok(Date.now() - started < 3000, 'it does not wait');
  // A commit past the release is not that release, so it must not be reported as one.
  git('commit', '-q', '--allow-empty', '-m', 'later work');
  assert.equal(await taggedVersion(dir), null);
  assert.equal(await taggedVersion(path.join(dir, 'missing')), null);
  assert.equal(connections, 0, 'the remote is never contacted');
});
