// Runs the shipping app against a disposable server and simulator. No personal credentials or data.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { Kanto } from '../integration/harness.mjs';
import { serveHTTPS } from './https.mjs';

const developer = '/Applications/Xcode.app/Contents/Developer';
const workspaceOnly = process.argv.includes('--workspace-only');
if (!process.env.DEVELOPER_DIR && existsSync(developer)) process.env.DEVELOPER_DIR = developer;
const sim = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', maxBuffer: 4194304 }).trim();
const { runtimes } = JSON.parse(sim('list', 'runtimes', '-j'));
const model = process.env.KANO_SIMULATOR_MODEL;
const matches = type => model ? type.name === model : /^iPhone \d+$/.test(type.name);
const runtime = runtimes.filter(r => r.isAvailable && r.identifier.includes('.iOS-'))
  .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))
  .find(r => r.supportedDeviceTypes.some(matches));
const phone = runtime?.supportedDeviceTypes.find(matches);
if (!phone) throw new Error('Install an iOS Simulator runtime supporting ' + (model || 'iPhone') + ' in Xcode first.');
const kano = new Kanto({ port: 19190, hermesPort: 19191, modelPort: 19192,
  env: { NODE_OPTIONS: '--import=' + new URL('../standins/recovery.mjs', import.meta.url).href } });
let id, proxy;

async function seed() {
  const space = await kano.setup('Alex');
  const main = space.agents[0];
  const chat = space.chats[main.id].find(chat => chat.kind === 'main');
  const agents = [
    ['Scout', 'Research', 'spark', 'amber'], ['Atlas', 'Planning', 'tile', 'sky'],
    ['Pip', 'Writing', 'drop', 'coral'], ['Moss', 'Notes', 'leaf', 'moss']
  ];
  for (const [name, role, avatarShape, avatarColor] of agents) {
    await kano.post('/agents', { name, role, avatarShape, avatarColor, pinned: ['Scout', 'Atlas'].includes(name) });
  }
  await kano.post('/agents/' + main.id + '/chats', { title: 'Reading list' });
  const lines = [
    ...Array.from({ length: 28 }, (_, i) => 'Earlier design review note ' + (i + 1) + '.'),
    'What should we cover at the design review?',
    'Start with the first screen people see. Can they find their agent and send a message without help?',
    'What about smaller phones?',
    'Try a long reply with the keyboard open. Check that the newest line stays visible and the send button is still within reach.'
  ];
  const db = new Database(join(kano.home, 'data/kano.db'));
  try {
    db.transaction(() => {
      const insert = db.prepare("INSERT INTO rows(chat_id,seq,updated_seq,kind,body,created_at) VALUES (?,?,?,'message',?,?)");
      let seq = db.prepare('SELECT next_seq FROM chats WHERE id=?').get(chat.id).next_seq;
      lines.forEach((text, i) => {
        const body = { type: 'message', role: i % 2 ? 'assistant' : 'user', text };
        insert.run(chat.id, seq, seq, JSON.stringify(body), Date.now() - (lines.length - i) * 60000);
        seq++;
      });
      db.prepare('UPDATE chats SET next_seq=?, rev=? WHERE id=?').run(seq, seq - 1, chat.id);
      const atlas = db.prepare("SELECT c.id, c.next_seq FROM chats c JOIN agents a ON a.id = c.agent_id WHERE a.name = 'Atlas' AND c.kind = 'main'").get();
      if (atlas) {
        let aseq = atlas.next_seq;
        const insertAny = db.prepare('INSERT INTO rows(chat_id,seq,updated_seq,kind,body,created_at) VALUES (?,?,?,?,?,?)');
        insertAny.run(atlas.id, aseq, aseq, 'message', JSON.stringify({
          type: 'message', role: 'assistant',
          text: '### Controls\n\n1. **THRUST** — boost forward\n2. `SPACE` — stabilize\n\n```swift\nlet speed = 42\n```'
        }), Date.now() - 120000);
        aseq++;
        insertAny.run(atlas.id, aseq, aseq, 'card', JSON.stringify({
          type: 'card', card: 'artifact', kind: 'html', title: 'FPV Gate Runner', height: 220,
          content: '<!doctype html><html><body style="margin:0;background:#111;color:#8f8;font:15px monospace;padding:16px"><h1>FPV GATE RUNNER READY</h1><p>Tap thrust to fly through gates.</p></body></html>'
        }), Date.now() - 60000);
        aseq++;
        db.prepare('UPDATE chats SET next_seq=?, rev=? WHERE id=?').run(aseq, aseq - 1, atlas.id);
      }
    })();
  } finally { db.close(); }
}

try {
  id = sim('create', 'Kanto UI Tests', phone.identifier, runtime.identifier);
  console.log('Running on', phone.name, runtime.version, id);
  sim('bootstatus', id, '-b');
  await kano.start();
  await seed();
  execFileSync(process.execPath, ['--import', 'tsx', 'tests/standins/enroll.mjs'], { env: kano.env() });
  await kano.post('/auth/recovery/request');
  const codeFromInbox = readFileSync(join(kano.home, 'test-inbox'), 'utf8');
  proxy = await serveHTTPS(kano);
  sim('keychain', id, 'add-root-cert', join(kano.home, 'cert.der'));
  const build = resolve('mobile/ios/build');
  mkdirSync(build, { recursive: true });
  const result = join(mkdtempSync(join(build, 'ui-')), 'Kanto.xcresult');
  const code = await new Promise((done, fail) => {
    const child = spawn('xcodebuild', ['test', '-project', 'mobile/ios/Kanto.xcodeproj', '-scheme', 'Kanto',
      '-jobs', '1',
      ...(workspaceOnly ? ['-only-testing:KantoUITests/KantoUITests/testWorkspace'] : []),
      '-destination', 'platform=iOS Simulator,id=' + id, '-derivedDataPath', build,
      '-parallel-testing-enabled', 'NO', '-resultBundlePath', result], {
      stdio: 'inherit', timeout: 1200000, // The first build alone can take five minutes.
      env: { ...process.env, TEST_RUNNER_KANO_FIXTURE_PORT: String(proxy.address().port),
        TEST_RUNNER_KANO_FIXTURE_CODE: codeFromInbox }
    });
    child.once('error', fail);
    child.once('exit', done);
  });
  if (code !== 0) throw Error('Kanto UI tests failed. See ' + result);
  const summary = JSON.parse(execFileSync('xcrun', ['xcresulttool', 'get', 'test-results', 'summary', '--path', result]));
  if (summary.skippedTests || summary.passedTests < (workspaceOnly ? 1 : 2)) throw Error('The full workspace test did not run. See ' + result);
} finally {
  proxy?.closeAllConnections();
  proxy?.close();
  if (id) {
    try { sim('shutdown', id); } catch { /* already stopped */ }
    sim('delete', id);
  }
  await kano.destroy();
}
