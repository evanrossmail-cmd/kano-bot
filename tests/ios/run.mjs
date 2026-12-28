// Exercise the phone's Swift client against a private test install over HTTPS.
// The loopback certificate is trusted only by this child process.
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { serveHTTPS } from './https.mjs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { Kanto } from '../integration/harness.mjs';

const kano = new Kanto({ port: 19187, hermesPort: 19188, modelPort: 19189 });
const file = name => join(kano.home, name);
let proxy;
try {
  // Compile exactly the SwiftUI files linked by the phone target, including the shared Mac views.
  const target = process.arch === 'arm64' ? 'arm64-apple-macos14' : 'x86_64-apple-macos14';
  const project = 'mobile/ios/Kanto.xcodeproj/project.pbxproj';
  const { objects } = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', project]));
  const app = Object.values(objects).find(item => item.isa === 'PBXNativeTarget' && item.name === 'Kanto');
  const phase = app.buildPhases.map(key => objects[key]).find(item => item.isa === 'PBXSourcesBuildPhase');
  const sources = phase.files.map(key => join('mobile/ios', objects[objects[key].fileRef].path));
  execFileSync('swiftc', ['-parse-as-library', '-target', target, '-typecheck', ...sources], { stdio: 'inherit' });
  console.log('Type-checked the phone target’s SwiftUI sources using the macOS SDK.');
  const swift = sources.filter(path => !path.endsWith('/KantoApp.swift'));
  execFileSync('swiftc', ['-parse-as-library', '-target', target,
    ...swift, 'tests/ios/Smoke.swift', '-o', file('smoke')], { stdio: 'inherit' });
  await kano.start();
  const workspace = await kano.setup();
  const history = workspace.chats[workspace.agents[0].id][0].id;
  // Seed two pages of history without asking the model to run 125 times.
  const db = new Database(file('data/kano.db'));
  try {
    db.transaction(() => {
      const insert = db.prepare("INSERT INTO rows(chat_id,seq,updated_seq,kind,body,created_at) VALUES (?,?,?,'message',?,?)");
      const start = db.prepare('SELECT next_seq FROM chats WHERE id=?').get(history).next_seq;
      for (let seq = start; seq < start + 125; seq++) {
        insert.run(history, seq, seq, JSON.stringify({ type: 'message', role: 'assistant', text: 'Earlier message ' + seq }), Date.now());
      }
      db.prepare('INSERT INTO rows_fts(text, chat_id, seq) VALUES (?, ?, ?)').run('Earlier message ' + start, history, start);
      db.prepare('UPDATE chats SET next_seq=?, rev=?, unread=1 WHERE id=?').run(start + 125, start + 124, history);
    })();
  } finally { db.close(); }
  await kano.post('/rules', { agentId: workspace.agents[0].id, tool: 'save_document', effect: 'ask' });
  proxy = await serveHTTPS(kano, history);
  writeFileSync(file('sample.txt'), 'Attached from Kanto on iPhone.');
  await new Promise((resolve, reject) => {
    const child = spawn(file('smoke'), [String(proxy.address().port), file('cert.der'), file('sample.txt')],
      { stdio: 'inherit', timeout: 180_000 });
    child.on('error', reject);
    child.on('exit', (code, signal) => code === 0 ? resolve() : reject(Error('Phone test failed (' + (signal ?? code) + ')')));
  });
  const docs = await kano.get('/documents');
  assert(docs.some(d => d.title === 'Allowed on phone'));
  assert(!docs.some(d => d.title === 'Denied on phone'));
  console.log('Verified the resulting documents on the Mac.');
} finally {
  proxy?.closeAllConnections();
  proxy?.close();
  await kano.destroy();
}
